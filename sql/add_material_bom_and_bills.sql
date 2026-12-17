-- ============================================================================
-- Jospo Enterprise - Material Bills & BOM Performance Indexes
-- Note: Material Bills Storage bucket ('material-bills') and BOM tags work
-- zero-config automatically via Next.js API routes. Run this optional script
-- in Supabase SQL Editor for faster production->BOM backflush lookups.
-- ============================================================================

-- 1. Speed up BOM backflush cleanup/reconciliation on production_entries delete/edit
CREATE INDEX IF NOT EXISTS idx_stock_transactions_ref_type
  ON public.stock_transactions(reference_id, transaction_type);

-- 2. Speed up per-plant raw material transaction scans
CREATE INDEX IF NOT EXISTS idx_stock_transactions_model_id_id
  ON public.stock_transactions(model_id, id);
