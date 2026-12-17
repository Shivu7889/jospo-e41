import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { getTodayIST } from '@/lib/date';
import {
  extractQrNextSeq,
  normalizeBrandQrData,
  normalizePlant,
  resolveModelBrandHeader,
  resolveModelBrandPrefix,
  resolveModelManufacturingPlant,
  DEFAULT_PLANT_ID,
} from '@/lib/plants';
import { invalidateCache } from '@/lib/serverCache';
import { registerPrintedSerialBatch } from '@/lib/serial-lifecycle';

export const dynamic = 'force-dynamic';

function withQrNextSeqTag(description, nextSeq) {
  const cleanBase = String(description || '')
    .replace(/\[QR_NEXT_SEQ:\s*\d+\]/gi, '')
    .trim();
  const tag = `[QR_NEXT_SEQ: ${Math.max(1, parseInt(nextSeq, 10) || 1)}]`;
  return cleanBase ? `${cleanBase} ${tag}`.trim() : tag;
}

function generateServerBatchToken() {
  const yyMmDd = getTodayIST().replace(/-/g, '').slice(2);
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let rand = '';
  for (let i = 0; i < 4; i += 1) {
    rand += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `${yyMmDd}-${rand}`;
}

async function resolveModelAndMaxSeq(adminDb, { modelId = null, modelCode = '' }) {
  let modelQuery = adminDb
    .from('cooler_models')
    .select('id, name, code, qr_data, description, manufacturing_plant');

  if (modelId) {
    modelQuery = modelQuery.eq('id', modelId);
  } else if (modelCode) {
    modelQuery = modelQuery.ilike('code', String(modelCode).trim());
  } else {
    return { error: 'model_id or model_code is required', status: 400 };
  }

  let { data: model, error: mErr } = await modelQuery.maybeSingle();
  if (mErr && (mErr.code === 'PGRST204' || mErr.message?.includes('manufacturing_plant'))) {
    let fbQuery = adminDb.from('cooler_models').select('id, name, code, qr_data, description');
    fbQuery = modelId ? fbQuery.eq('id', modelId) : fbQuery.ilike('code', String(modelCode).trim());
    const fbRes = await fbQuery.maybeSingle();
    model = fbRes.data;
    mErr = fbRes.error;
  }

  if (mErr) {
    return { error: mErr.message, status: 400 };
  }
  if (!model) {
    return { error: 'Cooler model not found', status: 404 };
  }

  const persistedSeq = extractQrNextSeq(model);
  let maxSerialNum = 0;

  try {
    const { data: serialRows } = await adminDb
      .from('dispatch_serials')
      .select('serial_number')
      .eq('model_id', model.id)
      .order('created_at', { ascending: false })
      .limit(250);

    for (const row of serialRows || []) {
      const sn = String(row.serial_number || '').trim();
      const tailMatch = sn.match(/(\d{1,7})$/);
      if (tailMatch && tailMatch[1]) {
        const num = parseInt(tailMatch[1], 10);
        if (!Number.isNaN(num) && num > maxSerialNum && num < 9000000) {
          maxSerialNum = num;
        }
      }
    }
  } catch (e) {
    // Graceful if dispatch_serials table absent
  }

  return {
    model,
    nextSeq: Math.max(persistedSeq, maxSerialNum + 1),
  };
}

export async function GET(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'production', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase } = auth;
    const adminDb = createAdminSupabase() || supabase;

    const { searchParams } = new URL(request.url);
    const modelId = searchParams.get('model_id');
    const modelCode = searchParams.get('model_code');

    const res = await resolveModelAndMaxSeq(adminDb, { modelId, modelCode });
    if (res.error) {
      return NextResponse.json({ error: res.error }, { status: res.status || 400 });
    }

    return NextResponse.json({
      success: true,
      model_id: res.model.id,
      model_code: res.model.code,
      next_seq: res.nextSeq,
    });
  } catch (err) {
    console.error('API /models/qr-sequence GET error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const auth = await authenticateRequest({
      allowedRoles: ['owner', 'admin', 'production', 'dispatch'],
      fresh: true,
    });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;

    const body = await request.json().catch(() => ({}));
    const modelId = body.model_id || null;
    const modelCode = body.model_code || '';
    const requestedCount = Math.min(Math.max(parseInt(body.count, 10) || 1, 1), 500);
    const minStart = Math.max(parseInt(body.start_seq, 10) || 1, 1);
    const mode = body.mode === 'single' ? 'single' : 'batch';

    const res = await resolveModelAndMaxSeq(adminDb, { modelId, modelCode });
    if (res.error) {
      return NextResponse.json({ error: res.error }, { status: res.status || 400 });
    }

    const startSeq = Math.max(res.nextSeq, minStart);
    const endSeq = startSeq + requestedCount - 1;
    const nextSeq = endSeq + 1;
    const updatedDescription = withQrNextSeqTag(res.model.description, nextSeq);

    const { error: updErr } = await adminDb
      .from('cooler_models')
      .update({
        description: updatedDescription,
        updated_at: new Date().toISOString(),
      })
      .eq('id', res.model.id);

    if (updErr) {
      return NextResponse.json({ error: updErr.message }, { status: 400 });
    }

    const mfgPlant = normalizePlant(
      body.plant || resolveModelManufacturingPlant(res.model, DEFAULT_PLANT_ID)
    );
    const brandHeader =
      String(body.brand_header || '').trim().toUpperCase() || resolveModelBrandHeader(res.model);
    const brandPrefix = resolveModelBrandPrefix({
      name: brandHeader,
      code: '',
      qr_data: brandHeader,
    });
    const payloadTag = brandPrefix === 'JOSPO' ? 'JSP' : brandPrefix;
    const modelBaseQr = (
      normalizeBrandQrData(res.model, brandHeader) ||
      res.model.code ||
      res.model.name ||
      'MODEL'
    )
      .trim()
      .replace(/\|/g, '-');

    const batchToken =
      mode === 'single'
        ? `${getTodayIST().replace(/-/g, '').slice(2)}-SINGLE`
        : String(body.batch_token || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '') ||
          generateServerBatchToken();

    let registered = { batch: null, serials: [] };
    try {
      registered = await registerPrintedSerialBatch(adminDb, {
        model: res.model,
        plant: mfgPlant,
        startSeq,
        endSeq,
        batchToken,
        brandHeader,
        payloadTag,
        modelBaseQr,
        employee,
        mode,
      });
    } catch (regErr) {
      console.warn('Non-fatal serial registry allocation log error:', regErr?.message);
    }

    invalidateCache('models_');

    return NextResponse.json({
      success: true,
      model_id: res.model.id,
      model_code: res.model.code,
      start_seq: startSeq,
      end_seq: endSeq,
      next_seq: nextSeq,
      batch_token: batchToken,
      serials: registered.serials,
      batch: registered.batch,
    });
  } catch (err) {
    console.error('API /models/qr-sequence POST error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}
