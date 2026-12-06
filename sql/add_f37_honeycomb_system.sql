-- ==============================================================================
-- F37 HONEYCOMB PAD MANUFACTURING PLANT SYSTEM
-- 1. f37_honeycomb_models (Per-model Back Silli & Side Silli specs + Pad Stock)
-- 2. f37_production_logs (Silli-based production -> Back & Side Pads)
-- 3. f37_dispatches & f37_dispatch_items (Dispatch by Back Qty & Side Qty to plants)
-- 4. f37_raw_materials & f37_raw_material_logs (Roll, Glue, Resin + Add New)
-- Run this idempotent script in Supabase Dashboard -> SQL Editor
-- ==============================================================================

-- 1. Honeycomb Models & Silli Yield Configuration
CREATE TABLE IF NOT EXISTS public.f37_honeycomb_models (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_name TEXT NOT NULL,
  model_code TEXT UNIQUE NOT NULL,
  back_silli_spec TEXT,
  back_pads_per_silli NUMERIC(10,2) NOT NULL DEFAULT 1,
  side_silli_spec TEXT,
  side_pads_per_silli NUMERIC(10,2) NOT NULL DEFAULT 1,
  back_stock INTEGER NOT NULL DEFAULT 0,
  side_stock INTEGER NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_f37_models_active ON public.f37_honeycomb_models(is_active, model_name);

-- 2. Silli-Based Production Logs
CREATE TABLE IF NOT EXISTS public.f37_production_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id UUID NOT NULL REFERENCES public.f37_honeycomb_models(id) ON DELETE CASCADE,
  production_date DATE NOT NULL,
  pad_type TEXT NOT NULL CHECK (pad_type IN ('BACK', 'SIDE')),
  silli_qty NUMERIC(10,2) NOT NULL CHECK (silli_qty > 0),
  pads_per_silli NUMERIC(10,2) NOT NULL,
  pads_produced INTEGER NOT NULL CHECK (pads_produced >= 0),
  notes TEXT,
  recorded_by UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_f37_prod_date ON public.f37_production_logs(production_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_f37_prod_model ON public.f37_production_logs(model_id);

-- 3. Honeycomb Dispatches (to E41 G2, D4, C116, or external)
CREATE TABLE IF NOT EXISTS public.f37_dispatches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dispatch_date DATE NOT NULL,
  destination_plant TEXT NOT NULL,
  vehicle_number TEXT,
  challan_number TEXT,
  remarks TEXT,
  dispatched_by UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_f37_dispatch_date ON public.f37_dispatches(dispatch_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS public.f37_dispatch_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dispatch_id UUID NOT NULL REFERENCES public.f37_dispatches(id) ON DELETE CASCADE,
  model_id UUID NOT NULL REFERENCES public.f37_honeycomb_models(id) ON DELETE RESTRICT,
  back_qty INTEGER NOT NULL DEFAULT 0 CHECK (back_qty >= 0),
  side_qty INTEGER NOT NULL DEFAULT 0 CHECK (side_qty >= 0)
);

CREATE INDEX IF NOT EXISTS idx_f37_dispatch_items_dispatch ON public.f37_dispatch_items(dispatch_id);

-- 4. Raw Materials (Roll, Glue, Resin & custom materials)
CREATE TABLE IF NOT EXISTS public.f37_raw_materials (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT UNIQUE NOT NULL,
  category TEXT NOT NULL DEFAULT 'General',
  unit TEXT NOT NULL DEFAULT 'kg',
  current_stock NUMERIC(12,2) NOT NULL DEFAULT 0,
  min_stock NUMERIC(12,2) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.f37_raw_material_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  material_id UUID NOT NULL REFERENCES public.f37_raw_materials(id) ON DELETE CASCADE,
  log_date DATE NOT NULL,
  txn_type TEXT NOT NULL CHECK (txn_type IN ('IN', 'OUT')),
  quantity NUMERIC(12,2) NOT NULL CHECK (quantity > 0),
  party_or_reason TEXT,
  recorded_by UUID REFERENCES public.employees(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_f37_rm_logs_date ON public.f37_raw_material_logs(log_date DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_f37_rm_logs_material ON public.f37_raw_material_logs(material_id);

-- Pre-seed default raw materials (Roll, Glue, Resin)
INSERT INTO public.f37_raw_materials (name, category, unit, current_stock, min_stock)
VALUES
  ('Craft Paper Roll', 'Roll', 'kg', 0, 100),
  ('Honeycomb Glue', 'Glue', 'kg', 0, 50),
  ('Resin', 'Resin', 'kg', 0, 50)
ON CONFLICT (name) DO NOTHING;

-- Enable RLS & Policies
ALTER TABLE public.f37_honeycomb_models ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.f37_production_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.f37_dispatches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.f37_dispatch_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.f37_raw_materials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.f37_raw_material_logs ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'f37_honeycomb_models',
    'f37_production_logs',
    'f37_dispatches',
    'f37_dispatch_items',
    'f37_raw_materials',
    'f37_raw_material_logs'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS "%s_read_auth" ON public.%I;', t, t);
    EXECUTE format('CREATE POLICY "%s_read_auth" ON public.%I FOR SELECT TO authenticated USING (true);', t, t);

    EXECUTE format('DROP POLICY IF EXISTS "%s_write_auth" ON public.%I;', t, t);
    EXECUTE format(
      'CREATE POLICY "%s_write_auth" ON public.%I FOR ALL TO authenticated USING (
        EXISTS (
          SELECT 1 FROM public.employees e
          WHERE e.id = auth.uid()
            AND e.role IN (''owner'', ''admin'', ''production'', ''dispatch'')
            AND e.is_active = true
        )
      ) WITH CHECK (
        EXISTS (
          SELECT 1 FROM public.employees e
          WHERE e.id = auth.uid()
            AND e.role IN (''owner'', ''admin'', ''production'', ''dispatch'')
            AND e.is_active = true
        )
      );',
      t, t
    );
  END LOOP;
END $$;
