import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { createAdminSupabase } from '@/lib/supabase-server';
import { getCached, setCached, invalidateCache } from '@/lib/serverCache';
import { isVehicleInward } from '@/lib/dispatch';

export const dynamic = 'force-dynamic';
const PARTIES_CACHE_TTL = 30 * 1000;

function normalizePartyName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

// GET /api/parties: List parties (with fallback suggestions from past party dispatches if parties table is not created yet)
export async function GET(request) {
  try {
    const auth = await authenticateRequest();
    if (auth.error) return auth.error;
    const { supabase } = auth;
    const adminDb = createAdminSupabase() || supabase;
    const { searchParams } = new URL(request.url);
    const q = (searchParams.get('q') || '').trim().toLowerCase();
    const forceRefresh = searchParams.get('refresh') === 'true';

    const cacheKey = `parties_list_${q || 'all'}`;
    if (!forceRefresh) {
      const cached = getCached(cacheKey);
      if (cached) return NextResponse.json(cached, { headers: { 'X-Cache': 'HIT' } });
    }

    let tableMissing = false;
    let parties = [];

    const { data, error } = await adminDb
      .from('parties')
      .select('id, name, gstin, phone, city, state, address, is_active')
      .eq('is_active', true)
      .order('name', { ascending: true })
      .limit(300);

    if (error) {
      if (error.code === '42P01' || error.message?.includes('does not exist') || error.message?.includes('parties')) {
        tableMissing = true;
      } else {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }
    } else {
      parties = data || [];
    }

    // Merge recent party destinations as quick suggestions (helpful before parties table is populated)
    const { data: recentDispatches } = await adminDb
      .from('dispatches')
      .select('destination, dispatch_type, remarks')
      .neq('status', 'cancelled')
      .order('created_at', { ascending: false })
      .limit(200);

    const seenNorm = new Set(parties.map((p) => normalizePartyName(p.name)));
    const suggestions = [];
    (recentDispatches || []).forEach((d) => {
      if (isVehicleInward(d)) return;
      if (d.dispatch_type === 'local') return;
      const dest = (d.destination || '').trim();
      if (!dest) return;
      const upper = dest.toUpperCase();
      if (upper === 'E41 G2' || upper === 'D4' || upper === 'C116' || upper === 'F37') return;
      const norm = normalizePartyName(dest);
      if (!seenNorm.has(norm)) {
        seenNorm.add(norm);
        suggestions.push({
          id: null,
          name: dest,
          gstin: '',
          phone: '',
          city: '',
          state: '',
          address: '',
          is_history_suggestion: true,
        });
      }
    });

    let combined = [...parties, ...suggestions];
    if (q) {
      combined = combined.filter(
        (p) =>
          p.name?.toLowerCase().includes(q) ||
          p.city?.toLowerCase().includes(q) ||
          p.gstin?.toLowerCase().includes(q) ||
          p.phone?.toLowerCase().includes(q)
      );
    }

    const payload = { success: true, parties: combined, tableMissing };
    setCached(cacheKey, payload, PARTIES_CACHE_TTL);
    return NextResponse.json(payload, { status: 200 });
  } catch (err) {
    console.error('API /parties GET error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}

// POST /api/parties: Create or update a customer/dealer party record
export async function POST(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;

    const body = await request.json().catch(() => ({}));
    const name = (body?.name || '').trim();
    if (!name) {
      return NextResponse.json({ error: 'Party name is required' }, { status: 400 });
    }

    const gstin = (body?.gstin || '').trim().toUpperCase();
    const phone = (body?.phone || '').trim();
    const city = (body?.city || '').trim();
    const state = (body?.state || '').trim();
    const address = (body?.address || '').trim();
    const normalized_name = normalizePartyName(name);

    const { data: existing, error: lookupErr } = await adminDb
      .from('parties')
      .select('id, name, gstin, phone, city, state, address')
      .eq('normalized_name', normalized_name)
      .maybeSingle();

    if (lookupErr && (lookupErr.code === '42P01' || lookupErr.message?.includes('does not exist'))) {
      return NextResponse.json(
        {
          success: false,
          tableMissing: true,
          error: 'Parties table not created yet. Run sql/upgrade_dispatch_erp.sql in Supabase SQL Editor.',
        },
        { status: 400 }
      );
    }

    let savedParty = existing;
    if (existing) {
      const updateObj = { updated_at: new Date().toISOString(), is_active: true };
      if (gstin) updateObj.gstin = gstin;
      if (phone) updateObj.phone = phone;
      if (city) updateObj.city = city;
      if (state) updateObj.state = state;
      if (address) updateObj.address = address;

      const { data: updated, error: updErr } = await adminDb
        .from('parties')
        .update(updateObj)
        .eq('id', existing.id)
        .select('id, name, gstin, phone, city, state, address')
        .single();

      if (updErr) return NextResponse.json({ error: updErr.message }, { status: 400 });
      savedParty = updated;
    } else {
      const { data: created, error: insErr } = await adminDb
        .from('parties')
        .insert({
          name,
          normalized_name,
          gstin: gstin || null,
          phone: phone || null,
          city: city || null,
          state: state || null,
          address: address || null,
          created_by: employee.id,
        })
        .select('id, name, gstin, phone, city, state, address')
        .single();

      if (insErr) return NextResponse.json({ error: insErr.message }, { status: 400 });
      savedParty = created;
    }

    invalidateCache('parties_');
    return NextResponse.json({ success: true, party: savedParty }, { status: 201 });
  } catch (err) {
    console.error('API /parties POST error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}
