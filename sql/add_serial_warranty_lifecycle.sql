-- ============================================================================
-- Jospo Enterprise - Factory-to-Customer Serial & Warranty Lifecycle Schema
-- Note: Next.js API routes also run a zero-config Storage fallback automatically
-- if these tables haven't been created yet. Run this script in Supabase SQL
-- Editor for indexed high-scale PostgreSQL querying across 100k+ serials.
-- ============================================================================

-- 1. Cooler Serial Registry (Printed -> Produced -> In Stock -> Dispatched -> Return/RMA)
CREATE TABLE IF NOT EXISTS public.cooler_serial_registry (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  serial_number TEXT NOT NULL,
  unique_key TEXT NOT NULL UNIQUE,
  raw_qr TEXT,
  model_id UUID REFERENCES public.cooler_models(id) ON DELETE SET NULL,
  model_code TEXT NOT NULL,
  qr_data TEXT,
  plant TEXT NOT NULL DEFAULT 'E41 G2',
  batch_token TEXT,
  brand_header TEXT,
  status TEXT NOT NULL DEFAULT 'printed' CHECK (
    status IN (
      'printed',
      'produced',
      'in_stock',
      'dispatched',
      'returned_resellable',
      'returned_repair',
      'returned_damaged',
      'scrapped'
    )
  ),
  printed_at TIMESTAMPTZ,
  printed_by UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  production_entry_id UUID REFERENCES public.production_entries(id) ON DELETE SET NULL,
  contractor_name TEXT,
  produced_date DATE,
  qc_status TEXT DEFAULT 'pending',
  dispatch_id UUID REFERENCES public.dispatches(id) ON DELETE SET NULL,
  party_name TEXT,
  dispatched_at TIMESTAMPTZ,
  warranty_months INTEGER NOT NULL DEFAULT 12,
  warranty_start_date DATE,
  warranty_end_date DATE,
  last_return_bucket TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_serial_reg_serial ON public.cooler_serial_registry(serial_number);
CREATE INDEX IF NOT EXISTS idx_serial_reg_model ON public.cooler_serial_registry(model_id, status);
CREATE INDEX IF NOT EXISTS idx_serial_reg_plant ON public.cooler_serial_registry(plant, status);
CREATE INDEX IF NOT EXISTS idx_serial_reg_batch ON public.cooler_serial_registry(batch_token);
CREATE INDEX IF NOT EXISTS idx_serial_reg_dispatch ON public.cooler_serial_registry(dispatch_id);

-- 2. Warranty & Return (RMA) Inspection Claims
CREATE TABLE IF NOT EXISTS public.warranty_rma_claims (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  serial_number TEXT NOT NULL,
  unique_key TEXT,
  model_id UUID REFERENCES public.cooler_models(id) ON DELETE SET NULL,
  model_code TEXT,
  model_name TEXT,
  plant TEXT NOT NULL DEFAULT 'E41 G2',
  source_dispatch_id UUID REFERENCES public.dispatches(id) ON DELETE SET NULL,
  party_name TEXT,
  customer_name TEXT,
  customer_phone TEXT,
  issue_description TEXT NOT NULL,
  resolution_bucket TEXT NOT NULL CHECK (
    resolution_bucket IN ('repair', 'damaged', 'resellable', 'replaced', 'scrapped')
  ),
  warranty_status TEXT NOT NULL DEFAULT 'in_warranty' CHECK (
    warranty_status IN ('in_warranty', 'out_of_warranty', 'factory_stock', 'void')
  ),
  contractor_name TEXT,
  produced_date DATE,
  manufactured_plant TEXT,
  dispatch_date DATE,
  challan_number TEXT,
  handled_by UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  handled_by_name TEXT,
  resolved_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rma_serial ON public.warranty_rma_claims(serial_number);
CREATE INDEX IF NOT EXISTS idx_rma_bucket ON public.warranty_rma_claims(plant, resolution_bucket);

ALTER TABLE public.cooler_serial_registry ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.warranty_rma_claims ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "serial_registry_read_auth" ON public.cooler_serial_registry;
CREATE POLICY "serial_registry_read_auth"
  ON public.cooler_serial_registry FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "warranty_rma_read_auth" ON public.warranty_rma_claims;
CREATE POLICY "warranty_rma_read_auth"
  ON public.warranty_rma_claims FOR SELECT
  TO authenticated
  USING (true);
