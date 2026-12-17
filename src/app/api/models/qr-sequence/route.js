import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { extractQrNextSeq } from '@/lib/plants';
import { invalidateCache } from '@/lib/serverCache';

export const dynamic = 'force-dynamic';

function withQrNextSeqTag(description, nextSeq) {
  const cleanBase = String(description || '')
    .replace(/\[QR_NEXT_SEQ:\s*\d+\]/gi, '')
    .trim();
  const tag = `[QR_NEXT_SEQ: ${Math.max(1, parseInt(nextSeq, 10) || 1)}]`;
  return cleanBase ? `${cleanBase} ${tag}`.trim() : tag;
}

async function resolveModelAndMaxSeq(adminDb, { modelId = null, modelCode = '' }) {
  let modelQuery = adminDb
    .from('cooler_models')
    .select('id, code, description');

  if (modelId) {
    modelQuery = modelQuery.eq('id', modelId);
  } else if (modelCode) {
    modelQuery = modelQuery.ilike('code', String(modelCode).trim());
  } else {
    return { error: 'model_id or model_code is required', status: 400 };
  }

  const { data: model, error: mErr } = await modelQuery.maybeSingle();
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
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'production', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase } = auth;
    const adminDb = createAdminSupabase() || supabase;

    const body = await request.json().catch(() => ({}));
    const modelId = body.model_id || null;
    const modelCode = body.model_code || '';
    const requestedCount = Math.min(Math.max(parseInt(body.count, 10) || 1, 1), 500);
    const minStart = Math.max(parseInt(body.start_seq, 10) || 1, 1);

    const res = await resolveModelAndMaxSeq(adminDb, { modelId, modelCode });
    if (res.error) {
      return NextResponse.json({ error: res.error }, { status: res.status || 400 });
    }

    const startSeq = Math.max(res.nextSeq, minStart);
    const nextSeq = startSeq + requestedCount;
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

    invalidateCache('models_');

    return NextResponse.json({
      success: true,
      model_id: res.model.id,
      model_code: res.model.code,
      start_seq: startSeq,
      end_seq: nextSeq - 1,
      next_seq: nextSeq,
    });
  } catch (err) {
    console.error('API /models/qr-sequence POST error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}
