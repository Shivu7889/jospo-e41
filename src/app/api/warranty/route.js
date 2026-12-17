import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { ALL_PLANTS_ID, DEFAULT_PLANT_ID, isOwnerUser, normalizePlant } from '@/lib/plants';
import {
  createWarrantyRmaClaim,
  listWarrantyDashboardData,
  lookupSerialFullLifecycle,
  resolveWarrantyRmaClaim,
} from '@/lib/serial-lifecycle';

export const dynamic = 'force-dynamic';

/**
 * GET /api/warranty
 * - ?q=<serial_or_qr> -> Full 5-stage Factory-to-Customer Serial & Warranty Lifecycle lookup
 * - ?plant=<plant>    -> Claims list, QR print batches registry, and Repair/Damaged bucket balances
 */
export async function GET(request) {
  try {
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'dispatch', 'production'],
    });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;

    const isOwner = isOwnerUser(employee);
    const empPlant =
      employee?.plant && employee.plant !== ALL_PLANTS_ID ? normalizePlant(employee.plant) : null;

    const { searchParams } = new URL(request.url);
    const q = (searchParams.get('q') || '').trim();
    const plantParam = searchParams.get('plant');

    let targetPlant =
      plantParam && plantParam.toUpperCase() === ALL_PLANTS_ID
        ? ALL_PLANTS_ID
        : plantParam
        ? normalizePlant(plantParam)
        : empPlant || ALL_PLANTS_ID;

    if (!isOwner && empPlant) {
      targetPlant = empPlant;
    }

    if (q) {
      const results = await lookupSerialFullLifecycle(adminDb, q, {
        plantScope: !isOwner && empPlant ? empPlant : ALL_PLANTS_ID,
      });
      return NextResponse.json({ success: true, query: q, results });
    }

    const dashboard = await listWarrantyDashboardData(adminDb, { plant: targetPlant });
    return NextResponse.json({
      success: true,
      plant: targetPlant,
      ...dashboard,
    });
  } catch (error) {
    console.error('API /api/warranty GET error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to load warranty data' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/warranty
 * Log a Customer Return / Warranty Inspection claim into Resellable, Repair, or Damaged bucket.
 */
export async function POST(request) {
  try {
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'dispatch', 'production'],
      fresh: true,
    });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;

    const isOwner = isOwnerUser(employee);
    const empPlant =
      employee?.plant && employee.plant !== ALL_PLANTS_ID ? normalizePlant(employee.plant) : null;

    const body = await request.json().catch(() => ({}));
    const reqPlant =
      body.plant && String(body.plant).toUpperCase() !== ALL_PLANTS_ID
        ? normalizePlant(body.plant)
        : null;

    if (!isOwner && empPlant && reqPlant && reqPlant !== empPlant) {
      return NextResponse.json(
        { success: false, error: `Unauthorized: You can only record returns for ${empPlant} plant.` },
        { status: 403 }
      );
    }

    const targetPlant = !isOwner && empPlant ? empPlant : (reqPlant || empPlant || DEFAULT_PLANT_ID);
    const claim = await createWarrantyRmaClaim(adminDb, {
      rawQrOrSerial: body.raw_qr || body.serial_query || body.serial_number || '',
      serial_number: body.serial_number || '',
      model_id: body.model_id || null,
      plant: targetPlant,
      bucket: body.bucket || body.resolution_bucket || 'repair',
      issue_description: body.issue_description || '',
      party_name: body.party_name || '',
      customer_name: body.customer_name || '',
      customer_phone: body.customer_phone || '',
      notes: body.notes || '',
      employee,
    });

    return NextResponse.json(
      {
        success: true,
        message: `Return / Warranty entry logged (${claim.resolution_bucket.toUpperCase()} bucket) for SN ${claim.serial_number}.`,
        claim,
      },
      { status: 201 }
    );
  } catch (error) {
    console.error('API /api/warranty POST error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to log return claim' },
      { status: 400 }
    );
  }
}

/**
 * PATCH /api/warranty
 * Resolve / move a unit between Repair -> Resellable / Damaged / Scrapped buckets.
 */
export async function PATCH(request) {
  try {
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'dispatch', 'production'],
      fresh: true,
    });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;

    const body = await request.json().catch(() => ({}));
    const claimId = body.claim_id || body.id;
    const resolutionAction = body.action || body.resolution_action;

    if (!claimId || !resolutionAction) {
      return NextResponse.json(
        { success: false, error: 'claim_id and resolution action are required.' },
        { status: 400 }
      );
    }

    const updated = await resolveWarrantyRmaClaim(adminDb, {
      claimId,
      resolutionAction,
      notes: body.notes || '',
      employee,
    });

    return NextResponse.json({
      success: true,
      message: `Updated RMA bucket to ${updated.resolution_bucket.toUpperCase()}.`,
      claim: updated,
    });
  } catch (error) {
    console.error('API /api/warranty PATCH error:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to update warranty claim' },
      { status: 400 }
    );
  }
}
