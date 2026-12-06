-- ==============================================================================
-- JOSPO ENTERPRISE ERP UPGRADE — DISPATCH BATCH 1 & BATCH 2
-- 1. Parties / Dealers Master Table (parties)
-- 2. Dispatch Logistics, Compliance & Sequential Challan Columns (dispatches)
-- 3. Box-Level Serial Number Traceability & Cross-Truck Lock (dispatch_serials)
-- 4. Indian FY Sequential Challan Generator Function (next_dispatch_challan_number)
-- Run this idempotent script in Supabase Dashboard -> SQL Editor
-- ==============================================================================

-- 1. Parties / Customers Master Table
CREATE TABLE IF NOT EXISTS public.parties (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  normalized_name TEXT UNIQUE NOT NULL,
  gstin TEXT,
  phone TEXT,
  city TEXT,
  state TEXT,
  address TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_parties_active_name ON public.parties(is_active, name);
CREATE INDEX IF NOT EXISTS idx_parties_normalized_name ON public.parties(normalized_name);

ALTER TABLE public.parties ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "parties_read_authenticated" ON public.parties;
CREATE POLICY "parties_read_authenticated"
  ON public.parties FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "parties_write_dispatch_admin_owner" ON public.parties;
CREATE POLICY "parties_write_dispatch_admin_owner"
  ON public.parties FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.employees e
      WHERE e.id = auth.uid() AND e.role IN ('owner', 'admin', 'dispatch') AND e.is_active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.employees e
      WHERE e.id = auth.uid() AND e.role IN ('owner', 'admin', 'dispatch') AND e.is_active = true
    )
  );

-- 2. Sequential Challan Number Generator (MSA/YY-YY/DC/0001)
CREATE SEQUENCE IF NOT EXISTS public.dispatch_challan_seq START 1;

CREATE OR REPLACE FUNCTION public.next_dispatch_challan_number()
RETURNS TEXT AS $$
DECLARE
  v_seq BIGINT;
  v_now TIMESTAMPTZ := NOW() AT TIME ZONE 'Asia/Kolkata';
  v_yr INT := EXTRACT(YEAR FROM v_now)::INT;
  v_mo INT := EXTRACT(MONTH FROM v_now)::INT;
  v_fy_start INT;
  v_fy_end INT;
BEGIN
  v_seq := nextval('public.dispatch_challan_seq');
  IF v_mo >= 4 THEN
    v_fy_start := v_yr % 100;
    v_fy_end := (v_yr + 1) % 100;
  ELSE
    v_fy_start := (v_yr - 1) % 100;
    v_fy_end := v_yr % 100;
  END IF;

  RETURN format(
    'MSA/%s-%s/DC/%s',
    lpad(v_fy_start::TEXT, 2, '0'),
    lpad(v_fy_end::TEXT, 2, '0'),
    lpad(v_seq::TEXT, 4, '0')
  );
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

GRANT EXECUTE ON FUNCTION public.next_dispatch_challan_number() TO authenticated;
GRANT EXECUTE ON FUNCTION public.next_dispatch_challan_number() TO service_role;

-- 3. Add Compliance, Multi-Plant & Logistics Columns to dispatches
ALTER TABLE public.dispatches
  ADD COLUMN IF NOT EXISTS dispatch_type TEXT DEFAULT 'party',
  ADD COLUMN IF NOT EXISTS destination_plant TEXT,
  ADD COLUMN IF NOT EXISTS transfer_status TEXT DEFAULT 'completed',
  ADD COLUMN IF NOT EXISTS is_coloading BOOLEAN DEFAULT false,
  ADD COLUMN IF NOT EXISTS next_loading_plant TEXT,
  ADD COLUMN IF NOT EXISTS coloading_status TEXT DEFAULT 'not_applicable',
  ADD COLUMN IF NOT EXISTS challan_number TEXT,
  ADD COLUMN IF NOT EXISTS party_id UUID REFERENCES public.parties(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS driver_name TEXT,
  ADD COLUMN IF NOT EXISTS driver_phone TEXT,
  ADD COLUMN IF NOT EXISTS transporter_name TEXT,
  ADD COLUMN IF NOT EXISTS lr_number TEXT,
  ADD COLUMN IF NOT EXISTS eway_bill_no TEXT,
  ADD COLUMN IF NOT EXISTS invoice_number TEXT,
  ADD COLUMN IF NOT EXISTS seal_number TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_dispatches_challan_number
  ON public.dispatches(challan_number)
  WHERE challan_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dispatches_party_id ON public.dispatches(party_id);
CREATE INDEX IF NOT EXISTS idx_dispatches_lr_number ON public.dispatches(lr_number);

-- 4. Box-Level Serial Number Traceability & Cross-Truck Duplicate Lock
CREATE TABLE IF NOT EXISTS public.dispatch_serials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dispatch_id UUID NOT NULL REFERENCES public.dispatches(id) ON DELETE CASCADE,
  model_id UUID NOT NULL REFERENCES public.cooler_models(id) ON DELETE CASCADE,
  model_code TEXT,
  serial_number TEXT NOT NULL,
  unique_key TEXT NOT NULL,
  loaded_plant TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Enforce that the same cooler serial box cannot simultaneously be active in two trucks
-- When a dispatch is cancelled, its dispatch_serials rows get is_active = false so the box can be re-loaded.
CREATE UNIQUE INDEX IF NOT EXISTS idx_dispatch_serials_active_unique
  ON public.dispatch_serials(unique_key)
  WHERE is_active = true;

CREATE INDEX IF NOT EXISTS idx_dispatch_serials_dispatch_id ON public.dispatch_serials(dispatch_id);
CREATE INDEX IF NOT EXISTS idx_dispatch_serials_serial_number ON public.dispatch_serials(serial_number);
CREATE INDEX IF NOT EXISTS idx_dispatch_serials_model_id ON public.dispatch_serials(model_id);

ALTER TABLE public.dispatch_serials ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "dispatch_serials_read_authenticated" ON public.dispatch_serials;
CREATE POLICY "dispatch_serials_read_authenticated"
  ON public.dispatch_serials FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "dispatch_serials_write_dispatch_admin_owner" ON public.dispatch_serials;
CREATE POLICY "dispatch_serials_write_dispatch_admin_owner"
  ON public.dispatch_serials FOR ALL
  TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.employees e
      WHERE e.id = auth.uid() AND e.role IN ('owner', 'admin', 'dispatch') AND e.is_active = true
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.employees e
      WHERE e.id = auth.uid() AND e.role IN ('owner', 'admin', 'dispatch') AND e.is_active = true
    )
  );
