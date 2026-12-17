import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { getTodayIST } from '@/lib/date';
import { ALL_PLANTS_ID, isOwnerUser, normalizePlant, DEFAULT_PLANT_ID } from '@/lib/plants';
import {
  MATERIAL_BILL_BUCKET,
  MAX_BILL_UPLOAD_BYTES,
  ALLOWED_BILL_MIME_TYPES,
  ensureMaterialBillBucket,
  getPlantStorageSlug,
  resolvePlantFromStorageSlug,
  isValidBillStoragePath,
  getExtensionFromMime,
  getMimeFromPath,
} from '@/lib/material-bills';

export const dynamic = 'force-dynamic';

/**
 * POST /api/raw-materials/bill
 * Upload a supplier bill / challan image or PDF to the private Supabase Storage bucket
 */
export async function POST(request) {
  try {
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'production', 'dispatch'],
      fresh: true,
    });
    if (auth.error) return auth.error;
    const { employee } = auth;

    const adminDb = createAdminSupabase();
    if (!adminDb) {
      return NextResponse.json(
        { success: false, error: 'Storage service key is unavailable on server.' },
        { status: 500 }
      );
    }

    const formData = await request.formData();
    const file = formData.get('file');
    const requestedPlantRaw = formData.get('plant');

    if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
      return NextResponse.json(
        { success: false, error: 'Please select a valid bill photo or PDF file.' },
        { status: 400 }
      );
    }

    const mimeType = String(file.type || '').toLowerCase();
    if (!ALLOWED_BILL_MIME_TYPES.has(mimeType)) {
      return NextResponse.json(
        { success: false, error: 'Only JPG, PNG, WEBP images or PDF bills are supported.' },
        { status: 400 }
      );
    }

    if (Number(file.size || 0) <= 0) {
      return NextResponse.json({ success: false, error: 'Uploaded file is empty.' }, { status: 400 });
    }
    if (Number(file.size || 0) > MAX_BILL_UPLOAD_BYTES) {
      return NextResponse.json(
        { success: false, error: 'Bill file too large. Maximum size is 4 MB.' },
        { status: 400 }
      );
    }

    const isOwner = isOwnerUser(employee);
    const empPlant =
      employee?.plant && employee.plant !== ALL_PLANTS_ID ? normalizePlant(employee.plant) : null;
    const reqPlant =
      requestedPlantRaw && String(requestedPlantRaw).toUpperCase() !== ALL_PLANTS_ID
        ? normalizePlant(String(requestedPlantRaw))
        : null;

    if (!isOwner && empPlant && reqPlant && reqPlant !== empPlant) {
      return NextResponse.json(
        { success: false, error: `Unauthorized: You can only upload bills for ${empPlant} plant.` },
        { status: 403 }
      );
    }

    const targetPlant = !isOwner && empPlant ? empPlant : (reqPlant || empPlant || DEFAULT_PLANT_ID);
    const slug = getPlantStorageSlug(targetPlant);
    const todayStr = getTodayIST();
    const ext = getExtensionFromMime(mimeType, file.name);
    const rand = Math.random().toString(36).slice(2, 8);
    const storagePath = `${slug}/${todayStr}/${Date.now()}-${rand}.${ext}`;

    await ensureMaterialBillBucket(adminDb);

    const bytes = new Uint8Array(await file.arrayBuffer());
    const { error: uploadErr } = await adminDb.storage
      .from(MATERIAL_BILL_BUCKET)
      .upload(storagePath, bytes, {
        contentType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
        upsert: false,
      });

    if (uploadErr) {
      throw uploadErr;
    }

    return NextResponse.json(
      {
        success: true,
        path: storagePath,
        url: `/api/raw-materials/bill?path=${encodeURIComponent(storagePath)}`,
        mime_type: mimeType,
        plant: targetPlant,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('API /api/raw-materials/bill POST error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to upload bill image' },
      { status: 500 }
    );
  }
}

/**
 * GET /api/raw-materials/bill?path=...
 * Authenticated proxy stream for private material bill images/PDFs
 */
export async function GET(request) {
  try {
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'production', 'dispatch'],
    });
    if (auth.error) return auth.error;
    const { employee } = auth;

    const { searchParams } = new URL(request.url);
    const path = String(searchParams.get('path') || '').trim();
    if (!isValidBillStoragePath(path)) {
      return NextResponse.json({ success: false, error: 'Invalid bill file path.' }, { status: 400 });
    }

    const pathPlant = resolvePlantFromStorageSlug(path.split('/')[0]);
    const isOwner = isOwnerUser(employee);
    const empPlant =
      employee?.plant && employee.plant !== ALL_PLANTS_ID ? normalizePlant(employee.plant) : null;

    if (!isOwner && empPlant && pathPlant && empPlant !== pathPlant) {
      return NextResponse.json(
        { success: false, error: `Forbidden: Bill belongs to ${pathPlant} plant.` },
        { status: 403 }
      );
    }

    const adminDb = createAdminSupabase();
    if (!adminDb) {
      return NextResponse.json(
        { success: false, error: 'Storage service key is unavailable on server.' },
        { status: 500 }
      );
    }

    const { data: blob, error: dlErr } = await adminDb.storage
      .from(MATERIAL_BILL_BUCKET)
      .download(path);

    if (dlErr || !blob) {
      return NextResponse.json(
        { success: false, error: dlErr?.message || 'Bill file not found.' },
        { status: 404 }
      );
    }

    const buffer = Buffer.from(await blob.arrayBuffer());
    const mimeType = blob.type || getMimeFromPath(path);
    const fileName = path.split('/').pop() || 'bill';

    return new NextResponse(buffer, {
      status: 200,
      headers: {
        'Content-Type': mimeType,
        'Content-Disposition': `inline; filename="${fileName}"`,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'SAMEORIGIN',
      },
    });
  } catch (error) {
    console.error('API /api/raw-materials/bill GET error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to load bill image' },
      { status: 500 }
    );
  }
}
