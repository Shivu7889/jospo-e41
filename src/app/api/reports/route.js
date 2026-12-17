import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import { getTodayIST } from '@/lib/date';
import { getCached, setCached, isFeatureDisabled, markFeatureDisabled, isMissingSchemaError } from '@/lib/serverCache';
import { fetchAllPaginated } from '@/lib/stockQuery';
import { resolveDispatchType, isVehicleInward } from '@/lib/dispatch';
import {
  resolvePlantFromRecord,
  resolveDestinationPlant,
  resolveTransactionPlant,
  normalizePlant,
  resolveModelManufacturingPlant,
  isModelVisibleInPlantStock,
  isRawMaterialModel,
  isAuxiliaryStockPlant,
  isOwnerUser,
  ALL_PLANTS_ID,
  cleanPlantRemarks,
} from '@/lib/plants';

export const dynamic = 'force-dynamic';
const REPORTS_CACHE_TTL = 30 * 1000;

function extractThekedar(row) {
  if (row.contractor_name && typeof row.contractor_name === 'string' && row.contractor_name.trim()) {
    return row.contractor_name.trim();
  }
  if (row.remarks && typeof row.remarks === 'string') {
    const match = row.remarks.match(/\[(?:Thekedar|Contractor):\s*([^\]]+)\]/i) ||
                  row.remarks.match(/(?:Thekedar|Contractor):\s*([^\n,;]+)/i);
    if (match && match[1]) {
      return match[1].trim();
    }
  }
  return 'General Assembly';
}

export async function GET(request) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin'] });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const { searchParams } = new URL(request.url);

    const type = searchParams.get('type') || 'daily_production';
    const date = searchParams.get('date') || getTodayIST();
    const [istY, istM] = getTodayIST().split('-').map((v) => parseInt(v, 10));
    const month = parseInt(searchParams.get('month') || String(istM), 10);
    const year = parseInt(searchParams.get('year') || String(istY), 10);
    const requestedPlant = searchParams.get('plant') || '';
    const canViewAll = isOwnerUser(employee);
    const plant =
      !canViewAll && employee?.plant && employee.plant !== ALL_PLANTS_ID
        ? normalizePlant(employee.plant)
        : requestedPlant;
    const forceRefresh = searchParams.get('refresh') === 'true';

    const cacheKey = `reports_${plant}_${searchParams.toString().replace(/&?refresh=true/, '')}`;
    if (!forceRefresh) {
      const cached = getCached(cacheKey);
      if (cached) {
        return NextResponse.json(cached, { headers: { 'X-Cache': 'HIT' } });
      }
    }

    // 1. Daily Production Report
    if (type === 'daily_production') {
      const dailySelect = `
        id,
        quantity,
        production_date,
        remarks,
        created_at,
        cooler_models (
          id,
          name,
          code,
          qr_data
        ),
        employees (
          id,
          name
        )
      `;
      let { data, error } = await fetchAllPaginated(() =>
        supabase
          .from('production_entries')
          .select(
            isFeatureDisabled('prod_plant')
              ? dailySelect
              : `plant, contractor_name, ${dailySelect}`
          )
          .eq('production_date', date)
          .order('created_at', { ascending: false })
      );

      if (error && isMissingSchemaError(error)) {
        markFeatureDisabled('prod_plant');
        const fbDaily = await fetchAllPaginated(() =>
          supabase
            .from('production_entries')
            .select(dailySelect)
            .eq('production_date', date)
            .order('created_at', { ascending: false })
        );
        data = fbDaily.data;
        error = fbDaily.error;
      }

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      const rawRows = (data || []).map((row) => ({
        id: row.id,
        production_date: row.production_date,
        plant: resolvePlantFromRecord(row),
        model_code: row.cooler_models?.code || '—',
        model_name: row.cooler_models?.name || 'Cooler Model',
        quantity: row.quantity,
        employee_name: row.employees?.name || 'Staff',
        remarks: cleanPlantRemarks(row.remarks || ''),
        created_at: row.created_at,
      }));

      const targetPlant = plant && plant !== ALL_PLANTS_ID ? normalizePlant(plant) : null;
      const rows = !targetPlant
        ? rawRows.filter((r) => r.plant !== 'F37')
        : rawRows.filter((r) => r.plant === targetPlant);

      const totalQuantity = rows.reduce((sum, r) => sum + r.quantity, 0);

      const dailyProdPayload = {
        report_type: 'daily_production',
        date,
        plant,
        total_quantity: totalQuantity,
        data: rows,
      };
      setCached(cacheKey, dailyProdPayload, REPORTS_CACHE_TTL);
      return NextResponse.json(dailyProdPayload);
    }

    // 2. Dispatch Report
    if (type === 'dispatch' || type === 'daily_dispatch') {
      const startDate = searchParams.get('start_date') || searchParams.get('date') || date;
      const endDate = searchParams.get('end_date') || searchParams.get('date') || date;

      let { data, error } = await fetchAllPaginated(() =>
        supabase
          .from('dispatches')
          .select(`
            id,
            vehicle_number,
            from_location,
            destination,
            dispatch_date,
            status,
            remarks,
            employees!dispatches_employee_id_fkey (
              id,
              name
            ),
            dispatch_items (
              id,
              quantity,
              loaded_plant,
              cooler_models (
                id,
                name,
                code
              )
            )
          `)
          .eq('status', 'confirmed')
          .gte('dispatch_date', startDate)
          .lte('dispatch_date', endDate)
          .order('dispatch_date', { ascending: false })
          .order('created_at', { ascending: false })
      );

      if (error && (error.message?.includes('relationship') || error.message?.includes('loaded_plant') || error.code === 'PGRST200' || error.code === 'PGRST204')) {
        const fallback = await fetchAllPaginated(() =>
          supabase
            .from('dispatches')
            .select(`
              id,
              vehicle_number,
              from_location,
              destination,
              dispatch_date,
              status,
              remarks,
              dispatch_items (
                id,
                quantity,
                cooler_models (
                  id,
                  name,
                  code
                )
              )
            `)
            .eq('status', 'confirmed')
            .gte('dispatch_date', startDate)
            .lte('dispatch_date', endDate)
            .order('dispatch_date', { ascending: false })
            .order('created_at', { ascending: false })
        );
        data = fallback.data;
        error = fallback.error;
      }

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      // Flatten confirmed dispatch items for tabular display (attributed by item.loaded_plant when co-loaded)
      const rows = [];
      let totalQuantity = 0;

      (data || []).forEach((d) => {
        if (isVehicleInward(d)) return;
        const originPlant = resolvePlantFromRecord(d);
        const destPlant = resolveDestinationPlant(d);
        const targetPlant = plant && plant !== ALL_PLANTS_ID ? normalizePlant(plant) : null;

        const cleanRem = cleanPlantRemarks(d.remarks || '');

        if (!d.dispatch_items || d.dispatch_items.length === 0) {
          if (targetPlant && destPlant && destPlant === targetPlant) return;
          if (targetPlant ? originPlant !== targetPlant : originPlant === 'F37') return;
          rows.push({
            dispatch_id: d.id,
            vehicle_number: d.vehicle_number,
            from_location: originPlant,
            destination: d.destination,
            destination_plant: destPlant,
            dispatch_date: d.dispatch_date,
            model_code: '—',
            model_name: 'No items',
            quantity: 0,
            status: d.status,
            employee_name: d.employees?.name || 'Staff',
            remarks: cleanRem,
          });
        } else {
          d.dispatch_items.forEach((item) => {
            const itemPlant = item.loaded_plant ? normalizePlant(item.loaded_plant) : originPlant;
            if (targetPlant ? itemPlant !== targetPlant : itemPlant === 'F37') return;
            rows.push({
              dispatch_id: d.id,
              vehicle_number: d.vehicle_number,
              from_location: itemPlant,
              destination: d.destination,
              destination_plant: destPlant,
              dispatch_date: d.dispatch_date,
              model_code: item.cooler_models?.code || '—',
              model_name: item.cooler_models?.name || 'Cooler Model',
              quantity: item.quantity,
              status: d.status,
              employee_name: d.employees?.name || 'Staff',
              remarks: cleanRem,
            });
            totalQuantity += Number(item.quantity) || 0;
          });
        }
      });

      const dispatchPayload = {
        report_type: 'dispatch',
        date,
        start_date: startDate,
        end_date: endDate,
        plant,
        total_confirmed_quantity: totalQuantity,
        data: rows,
      };
      setCached(cacheKey, dispatchPayload, REPORTS_CACHE_TTL);
      return NextResponse.json(dispatchPayload);
    }

    // 3. Monthly Summary (Production vs Dispatch by Day, plant-scoped)
    if (type === 'monthly_summary') {
      const pad = (n) => String(n).padStart(2, '0');
      const startDate = `${year}-${pad(month)}-01`;
      const daysInMonth = new Date(year, month, 0).getDate();
      const endDate = `${year}-${pad(month)}-${pad(daysInMonth)}`;
      const targetPlant = plant && plant !== ALL_PLANTS_ID ? normalizePlant(plant) : null;

      // Fetch production & confirmed dispatches in parallel (paginated to prevent 1000-row limit)
      const skipDispTypeCol = isFeatureDisabled('disp_type_col');
      let [prodRes, dispRes] = await Promise.all([
        fetchAllPaginated(() =>
          supabase
            .from('production_entries')
            .select(isFeatureDisabled('prod_plant') ? 'production_date, quantity, remarks' : 'production_date, quantity, plant, remarks')
            .gte('production_date', startDate)
            .lte('production_date', endDate)
        ),
        fetchAllPaginated(() =>
          supabase
            .from('dispatches')
            .select(
              skipDispTypeCol
                ? `
              dispatch_date,
              status,
              from_location,
              destination,
              remarks,
              dispatch_items (
                quantity,
                loaded_plant
              )
            `
                : `
              dispatch_date,
              status,
              from_location,
              destination,
              destination_plant,
              dispatch_type,
              remarks,
              dispatch_items (
                quantity,
                loaded_plant
              )
            `
            )
            .eq('status', 'confirmed')
            .gte('dispatch_date', startDate)
            .lte('dispatch_date', endDate)
        ),
      ]);

      if (dispRes.error && isMissingSchemaError(dispRes.error)) {
        markFeatureDisabled('disp_type_col');
        dispRes = await fetchAllPaginated(() =>
          supabase
            .from('dispatches')
            .select(`
              dispatch_date,
              status,
              from_location,
              destination,
              remarks,
              dispatch_items (
                quantity
              )
            `)
            .eq('status', 'confirmed')
            .gte('dispatch_date', startDate)
            .lte('dispatch_date', endDate)
        );
      }

      if (prodRes.error) {
        return NextResponse.json({ error: prodRes.error.message }, { status: 400 });
      }
      if (dispRes.error) {
        return NextResponse.json({ error: dispRes.error.message }, { status: 400 });
      }

      const prodData = prodRes.data;
      const dispData = dispRes.data;

      // Aggregate day by day
      const dailyMap = {};
      for (let day = 1; day <= daysInMonth; day++) {
        const dStr = `${year}-${pad(month)}-${pad(day)}`;
        dailyMap[dStr] = {
          date: dStr,
          day,
          production: 0,
          dispatch: 0,
          net_change: 0,
        };
      }

      (prodData || []).forEach((p) => {
        const recPlant = resolvePlantFromRecord(p);
        if (targetPlant ? recPlant !== targetPlant : recPlant === 'F37') return;
        if (dailyMap[p.production_date]) {
          dailyMap[p.production_date].production += p.quantity;
        }
      });

      (dispData || []).forEach((d) => {
        if (isVehicleInward(d)) return;
        const originPlant = resolvePlantFromRecord(d);
        const destPlant = resolveDestinationPlant(d);
        const isLocalTransfer = resolveDispatchType(d) === 'local' || (destPlant && destPlant !== originPlant);
        // In consolidated All-3-Plants summary, internal transfers between E41/D4/C116 cancel out at company level
        if (!targetPlant && isLocalTransfer && destPlant !== 'F37') return;

        let totalDisp = 0;
        (d.dispatch_items || []).forEach((item) => {
          const itemPlant = item.loaded_plant ? normalizePlant(item.loaded_plant) : originPlant;
          if (targetPlant ? itemPlant === targetPlant : itemPlant !== 'F37') {
            totalDisp += Number(item.quantity) || 0;
          }
        });
        if (dailyMap[d.dispatch_date]) {
          dailyMap[d.dispatch_date].dispatch += totalDisp;
        }
      });

      let totalMonthlyProduction = 0;
      let totalMonthlyDispatch = 0;

      const dailySummary = Object.values(dailyMap).map((entry) => {
        const net = entry.production - entry.dispatch;
        totalMonthlyProduction += entry.production;
        totalMonthlyDispatch += entry.dispatch;
        return {
          ...entry,
          net_change: net,
        };
      });

      const monthlyPayload = {
        report_type: 'monthly_summary',
        month,
        year,
        plant,
        start_date: startDate,
        end_date: endDate,
        totals: {
          production: totalMonthlyProduction,
          dispatch: totalMonthlyDispatch,
          net_change: totalMonthlyProduction - totalMonthlyDispatch,
        },
        data: dailySummary,
      };
      setCached(cacheKey, monthlyPayload, REPORTS_CACHE_TTL);
      return NextResponse.json(monthlyPayload);
    }

    // 4. Model-wise Stock Report (plant-scoped & paginated)
    if (type === 'model_stock') {
      const targetPlant = plant && plant !== ALL_PLANTS_ID ? normalizePlant(plant) : ALL_PLANTS_ID;

      const [modelsRes, txRes] = await Promise.all([
        supabase
          .from('cooler_models')
          .select('id, name, code, description, manufacturing_plant, is_active')
          .eq('is_active', true)
          .order('code', { ascending: true }),
        fetchAllPaginated(() =>
          supabase
            .from('stock_transactions')
            .select('model_id, transaction_type, quantity, plant, notes')
        ),
      ]);

      if (modelsRes.error) {
        return NextResponse.json({ error: modelsRes.error.message }, { status: 400 });
      }
      if (txRes.error) {
        return NextResponse.json({ error: txRes.error.message }, { status: 400 });
      }

      const txStats = {};
      (txRes.data || []).forEach((tx) => {
        const p = resolveTransactionPlant(tx);
        if (isAuxiliaryStockPlant(p) || /\[RM_(?:IN|USE|BOM)\]|\[RMA_(?:REPAIR|DAMAGED)\]/i.test(tx.notes || '')) return;
        if (targetPlant === ALL_PLANTS_ID ? p === 'F37' : p !== targetPlant) return;

        if (!txStats[tx.model_id]) {
          txStats[tx.model_id] = {
            current_stock: 0,
            total_production: 0,
            total_dispatch: 0,
            total_adjustments: 0,
          };
        }
        const qty = Number(tx.quantity) || 0;
        txStats[tx.model_id].current_stock += qty;
        if (tx.transaction_type === 'production') {
          txStats[tx.model_id].total_production += qty;
        } else if (tx.transaction_type === 'dispatch' || tx.transaction_type === 'dispatch_reversal') {
          txStats[tx.model_id].total_dispatch += -qty;
        } else if (
          tx.transaction_type === 'adjustment' ||
          tx.transaction_type === 'transfer_in' ||
          tx.transaction_type === 'transfer_out'
        ) {
          txStats[tx.model_id].total_adjustments += qty;
        }
      });

      const modelStockList = (modelsRes.data || [])
        .filter((m) => {
          const st = txStats[m.id]?.current_stock || 0;
          return isModelVisibleInPlantStock(m, targetPlant, st);
        })
        .map((m) => {
          const stats = txStats[m.id] || {
            current_stock: 0,
            total_production: 0,
            total_dispatch: 0,
            total_adjustments: 0,
          };
          return {
            model_id: m.id,
            model_code: m.code,
            model_name: m.name,
            manufacturing_plant: resolveModelManufacturingPlant(m),
            current_stock: stats.current_stock,
            total_production_all_time: stats.total_production,
            total_dispatch_all_time: stats.total_dispatch,
            net_adjustments_all_time: stats.total_adjustments,
          };
        });

      const modelStockPayload = {
        report_type: 'model_stock',
        plant: targetPlant,
        generated_at: new Date().toISOString(),
        data: modelStockList,
      };
      setCached(cacheKey, modelStockPayload, REPORTS_CACHE_TTL);
      return NextResponse.json(modelStockPayload);
    }

    // 5. Production Report (Unified with Date, Thekedar & Model filters)
    if (type === 'production' || type === 'thekedar_production' || type === 'contractor_production') {
      const todayStr = getTodayIST();
      const pad = (n) => String(n).padStart(2, '0');
      const defaultStartDate = `${year}-${pad(month)}-01`;

      const startDate = searchParams.get('start_date') || searchParams.get('date') || defaultStartDate;
      const endDate = searchParams.get('end_date') || searchParams.get('date') || todayStr;
      const selectedThekedar = searchParams.get('thekedar') || searchParams.get('contractor_name') || 'all';
      const selectedModelId = searchParams.get('model_id') || 'all';

      const selectQuery = `
        id,
        quantity,
        production_date,
        remarks,
        created_at,
        model_id,
        employee_id,
        cooler_models (
          id,
          name,
          code
        ),
        employees (
          id,
          name
        )
      `;

      let [prodMainRes, modelsRes, contractorsRes] = await Promise.all([
        fetchAllPaginated(() => {
          let q = supabase
            .from('production_entries')
            .select(isFeatureDisabled('prod_plant') ? `contractor_name, ${selectQuery}` : `contractor_name, plant, ${selectQuery}`)
            .gte('production_date', startDate)
            .lte('production_date', endDate)
            .order('production_date', { ascending: false })
            .order('created_at', { ascending: false });
          if (selectedModelId !== 'all') {
            q = q.eq('model_id', selectedModelId);
          }
          return q;
        }),
        supabase
          .from('cooler_models')
          .select('id, name, code, manufacturing_plant, description, is_active')
          .eq('is_active', true)
          .order('name'),
        supabase.from('contractors').select('name, plant').eq('is_active', true),
      ]);
      if (contractorsRes.error && isMissingSchemaError(contractorsRes.error)) {
        contractorsRes = await supabase.from('contractors').select('name').eq('is_active', true);
      }

      let { data, error } = prodMainRes;

      // Fallback if contractor_name or plant column doesn't exist yet
      if (error && (error.message?.includes('contractor_name') || error.message?.includes('plant') || error.code === 'PGRST204')) {
        const fallbackResult = await fetchAllPaginated(() => {
          let fbQ = supabase
            .from('production_entries')
            .select(selectQuery)
            .gte('production_date', startDate)
            .lte('production_date', endDate)
            .order('production_date', { ascending: false })
            .order('created_at', { ascending: false });
          if (selectedModelId !== 'all') {
            fbQ = fbQ.eq('model_id', selectedModelId);
          }
          return fbQ;
        });
        data = fallbackResult.data;
        error = fallbackResult.error;
      }

      if (error) {
        return NextResponse.json({ error: error.message }, { status: 400 });
      }

      const allThekedarsSet = new Set();
      const allRows = (data || []).map((row, index) => {
        const thekedar = extractThekedar(row);
        if (thekedar) allThekedarsSet.add(thekedar);

        const cleanRemarks = (row.remarks || '')
          .replace(/\[(?:Thekedar|Contractor):\s*[^\]]+\]/gi, '')
          .trim();

        return {
          id: row.id,
          serial_no: index + 1,
          production_date: row.production_date,
          plant: resolvePlantFromRecord(row),
          thekedar_name: thekedar,
          contractor_name: thekedar,
          model_id: row.model_id,
          model_code: row.cooler_models?.code || '—',
          model_name: row.cooler_models?.name || 'Cooler Model',
          quantity: row.quantity,
          employee_name: row.employees?.name || 'Staff',
          remarks: cleanPlantRemarks(cleanRemarks),
          created_at: row.created_at,
        };
      });

      // Filter by plant first if requested
      const targetPlant = plant && plant !== ALL_PLANTS_ID ? normalizePlant(plant) : null;
      const plantFilteredRows = !targetPlant
        ? allRows.filter((r) => r.plant !== 'F37')
        : allRows.filter((r) => r.plant === targetPlant);

      const plantThekedarsSet = new Set(
        plantFilteredRows.map((r) => r.thekedar_name).filter(Boolean)
      );

      // Filter by thekedar if requested
      const filteredRows = selectedThekedar === 'all'
        ? plantFilteredRows
        : plantFilteredRows.filter((r) => r.thekedar_name.toLowerCase() === selectedThekedar.toLowerCase());

      const totalQuantity = filteredRows.reduce((sum, r) => sum + r.quantity, 0);

      // Group by Thekedar summary
      const byThekedar = {};
      filteredRows.forEach((r) => {
        const thekedarName = r.thekedar_name || r.contractor_name || 'General / Unassigned';
        if (!byThekedar[thekedarName]) {
          byThekedar[thekedarName] = {
            thekedar_name: thekedarName,
            contractor_name: thekedarName,
            total_quantity: 0,
            entry_count: 0,
            models: {},
          };
        }
        byThekedar[thekedarName].total_quantity += r.quantity;
        byThekedar[thekedarName].entry_count += 1;

        const mCode = r.model_code || 'Model';
        if (!byThekedar[thekedarName].models[mCode]) {
          byThekedar[thekedarName].models[mCode] = {
            code: mCode,
            name: r.model_name || mCode,
            quantity: 0,
          };
        }
        byThekedar[thekedarName].models[mCode].quantity += r.quantity;
      });

      // Group by Model summary
      const byModel = {};
      filteredRows.forEach((r) => {
        if (!byModel[r.model_code]) {
          byModel[r.model_code] = {
            model_code: r.model_code,
            model_name: r.model_name,
            total_quantity: 0,
            entry_count: 0,
          };
        }
        byModel[r.model_code].total_quantity += r.quantity;
        byModel[r.model_code].entry_count += 1;
      });

      const rawCatalogModels = (modelsRes?.data || []).filter((m) => !isRawMaterialModel(m));
      const catalogModels = !targetPlant
        ? rawCatalogModels.filter((m) => resolveModelManufacturingPlant(m) !== 'F37')
        : rawCatalogModels.filter((m) => resolveModelManufacturingPlant(m) === targetPlant);

      const allKnownThekedars = new Set(plantThekedarsSet);
      (contractorsRes?.data || []).forEach((c) => {
        const cPlant = normalizePlant(c.plant);
        if (targetPlant ? cPlant !== targetPlant : cPlant === 'F37') return;
        if (c.name && c.name.trim()) allKnownThekedars.add(c.name.trim());
      });

      const finalizedThekedars = Array.from(allKnownThekedars).sort();

      const productionPayload = {
        report_type: 'production',
        start_date: startDate,
        end_date: endDate,
        selected_thekedar: selectedThekedar,
        selected_model_id: selectedModelId,
        total_quantity: totalQuantity,
        total_entries: filteredRows.length,
        thekedar_count: Object.keys(byThekedar).length,
        thekedar_list: finalizedThekedars,
        models_list: catalogModels,
        by_thekedar: Object.values(byThekedar).sort((a, b) => b.total_quantity - a.total_quantity),
        by_model: Object.values(byModel).sort((a, b) => b.total_quantity - a.total_quantity),
        summary: {
          total_quantity: totalQuantity,
          total_entries: filteredRows.length,
          thekedar_count: Object.keys(byThekedar).length,
          thekedar_list: finalizedThekedars,
        },
        data: filteredRows,
      };
      setCached(cacheKey, productionPayload, REPORTS_CACHE_TTL);
      return NextResponse.json(productionPayload);
    }

    return NextResponse.json(
      { error: `Unknown report type: ${type}` },
      { status: 400 }
    );
  } catch (err) {
    console.error('API /reports GET error:', err);
    return NextResponse.json({ error: err.message || 'Internal Server Error' }, { status: 500 });
  }
}
