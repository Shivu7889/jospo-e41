import { NextResponse } from 'next/server';
import { authenticateRequest } from '@/lib/auth';
import {
  isCoLoadingDispatch,
  resolveCoLoadingStatus,
  resolveNextLoadingPlant,
  formatDispatchRemarks,
  resolveDispatchType,
} from '@/lib/dispatch';
import { normalizePlant, matchExplicitPlant, isOwnerUser, resolveTransactionPlant } from '@/lib/plants';
import { createAdminSupabase } from '@/lib/supabase-server';
import { clearStockCache } from '@/app/api/stock/route';
import { invalidateCache, isMissingSchemaError } from '@/lib/serverCache';

export const dynamic = 'force-dynamic';

/**
 * POST /api/dispatch/[id]/coload
 * Handles secondary plant loading for a multi-plant co-loading vehicle.
 * Deducts stock from the second plant and marks the dispatch as fully loaded.
 */
export async function POST(request, { params }) {
  try {
    const auth = await authenticateRequest({ allowedRoles: ['owner', 'admin', 'dispatch'], fresh: true });
    if (auth.error) return auth.error;
    const { supabase, employee } = auth;
    const adminDb = createAdminSupabase() || supabase;
    const { id } = params;

    const body = await request.json().catch(() => ({}));
    const {
      items = [],
      notes = '',
      is_final_stop = true,
      next_plant = null,
    } = body;

    // Merge and validate integer positive quantities
    const mergedSafeMap = new Map();
    if (Array.isArray(items)) {
      for (const it of items) {
        if (!it || !it.model_id) continue;
        const q = Number(it.quantity);
        if (!Number.isInteger(q) || q <= 0) {
          return NextResponse.json(
            { error: 'Co-load item quantities must be positive integers.' },
            { status: 400 }
          );
        }
        if (mergedSafeMap.has(it.model_id)) {
          mergedSafeMap.get(it.model_id).quantity += q;
        } else {
          mergedSafeMap.set(it.model_id, { ...it, quantity: q });
        }
      }
    }
    const safeItems = Array.from(mergedSafeMap.values());

    const isFinal = Boolean(is_final_stop) || !next_plant;
    const nextStopPlant = isFinal ? null : matchExplicitPlant(next_plant);
    if (!isFinal && (!nextStopPlant || nextStopPlant === 'F37' || nextStopPlant === 'ALL')) {
      return NextResponse.json(
        { error: 'Invalid next plant selected for co-loading.' },
        { status: 400 }
      );
    }

    // If 0 items are loaded, user must either select a next plant to forward to or mark as final stop
    if (safeItems.length === 0 && !isFinal && !nextStopPlant) {
      return NextResponse.json(
        { error: 'Please specify items to load, or select the next plant to move this vehicle to.' },
        { status: 400 }
      );
    }

    // 1. Fetch dispatch with existing items
    let { data: dispatch, error: fetchErr } = await adminDb
      .from('dispatches')
      .select(`
        *,
        dispatch_items(
          id,
          model_id,
          quantity,
          loaded_plant,
          loaded_by,
          cooler_models(id, name, code)
        )
      `)
      .eq('id', id)
      .single();

    if (fetchErr && isMissingSchemaError(fetchErr)) {
      const fbDispatch = await adminDb
        .from('dispatches')
        .select(`
          *,
          dispatch_items(
            id,
            model_id,
            quantity,
            cooler_models(id, name, code)
          )
        `)
        .eq('id', id)
        .single();
      dispatch = fbDispatch.data;
      fetchErr = fbDispatch.error;
    }

    if (fetchErr || !dispatch) {
      return NextResponse.json({ error: 'Dispatch not found.' }, { status: 404 });
    }

    if (dispatch.status !== 'confirmed') {
      return NextResponse.json(
        { error: `Cannot load items: Dispatch is currently in "${dispatch.status}" status.` },
        { status: 400 }
      );
    }

    if (!isCoLoadingDispatch(dispatch) || resolveDispatchType(dispatch) !== 'party') {
      return NextResponse.json(
        { error: 'Co-loading is only allowed on Party dispatches marked for Multi-Plant Co-Loading.' },
        { status: 400 }
      );
    }

    const currentStatus = resolveCoLoadingStatus(dispatch);

    const originPlant = normalizePlant(dispatch.from_location);
    const scheduledNextPlant = resolveNextLoadingPlant(dispatch);
    const userPlant = employee.plant && employee.plant !== 'ALL' ? matchExplicitPlant(employee.plant) : null;
    const isOwner = isOwnerUser(employee);
    const canOverridePlant = isOwner || (employee.role === 'admin' && !userPlant);

    if (!canOverridePlant && body.loading_plant && userPlant && matchExplicitPlant(body.loading_plant) !== userPlant) {
      return NextResponse.json(
        { error: `Unauthorized: You are bound to ${userPlant} Plant and cannot co-load stock from ${matchExplicitPlant(body.loading_plant)}.` },
        { status: 403 }
      );
    }

    // Determine the loading plant (plant-bound users including plant admins stay bound to their assigned plant)
    const rawLoadingCandidate = canOverridePlant && body.loading_plant
      ? matchExplicitPlant(body.loading_plant)
      : (userPlant || scheduledNextPlant);
    const loadingPlant = rawLoadingCandidate && rawLoadingCandidate !== 'ALL' ? rawLoadingCandidate : null;

    if (!loadingPlant || loadingPlant === 'F37') {
      return NextResponse.json(
        { error: 'Please select a valid cooler plant (E41 G2, D4, or C116) for secondary loading.' },
        { status: 400 }
      );
    }

    // Check if vehicle has already visited or is scheduled to visit loadingPlant (never match null via normalizePlant)
    const secondPlantNorm = dispatch.second_plant ? matchExplicitPlant(dispatch.second_plant) : null;
    const thirdPlantNorm = dispatch.third_plant ? matchExplicitPlant(dispatch.third_plant) : null;
    const hasVisitedPlant =
      (scheduledNextPlant && loadingPlant === scheduledNextPlant) ||
      (secondPlantNorm && loadingPlant === secondPlantNorm) ||
      (thirdPlantNorm && loadingPlant === thirdPlantNorm) ||
      (dispatch.dispatch_items || []).some((it) => (it.loaded_plant ? normalizePlant(it.loaded_plant) : originPlant) === loadingPlant);

    if (currentStatus === 'fully_loaded' && !hasVisitedPlant && !canOverridePlant) {
      return NextResponse.json(
        { error: 'This vehicle has already completed all loading stops and is fully dispatched.' },
        { status: 400 }
      );
    }

    if (!canOverridePlant && !hasVisitedPlant && scheduledNextPlant && loadingPlant !== scheduledNextPlant) {
      return NextResponse.json(
        {
          error: `Unauthorized: This vehicle is scheduled for loading at ${scheduledNextPlant} Plant. Your active plant is ${loadingPlant} Plant.`,
        },
        { status: 403 }
      );
    }

    if (loadingPlant === originPlant && !canOverridePlant) {
      return NextResponse.json(
        { error: `Secondary loading must occur at a different plant than origin plant (${originPlant}).` },
        { status: 400 }
      );
    }

    // 2. Fetch previous items loaded at loadingPlant for this dispatch
    const previousPlantItems = (dispatch.dispatch_items || []).filter(
      (it) => (it.loaded_plant ? normalizePlant(it.loaded_plant) : originPlant) === loadingPlant
    );

    const oldTotals = {};
    previousPlantItems.forEach((it) => {
      oldTotals[it.model_id] = (oldTotals[it.model_id] || 0) + Number(it.quantity);
    });

    const newTotals = {};
    safeItems.forEach((it) => {
      newTotals[it.model_id] = (newTotals[it.model_id] || 0) + Number(it.quantity);
    });

    // Advance dispatch mode: Negative stock is allowed when co-loading items

    const nowIso = new Date().toISOString();

    // Pre-validate unloaded_items BEFORE Step 3/4/5 mutate dispatch_items or stock_transactions
    const unloadedEntries = new Map();
    if (Array.isArray(body.unloaded_items)) {
      for (const u of body.unloaded_items) {
        if (!u || !u.model_id) continue;
        const q = Number(u.quantity);
        if (!Number.isInteger(q) || q < 0) {
          return NextResponse.json(
            { error: 'Unloaded quantity must be a whole number.' },
            { status: 400 }
          );
        }
        if (q === 0) continue;
        const fromPlantNorm = u.from_plant ? normalizePlant(u.from_plant) : '';
        const entryKey = `${u.model_id}::${fromPlantNorm}`;
        const prevEntry = unloadedEntries.get(entryKey);
        if (prevEntry) {
          prevEntry.quantity += q;
        } else {
          unloadedEntries.set(entryKey, { modelId: u.model_id, fromPlant: fromPlantNorm, quantity: q });
        }
      }
    }

    const validatedUnloads = [];
    for (const entry of unloadedEntries.values()) {
      const priorItem = (dispatch.dispatch_items || []).find((it) => {
        if (it.model_id !== entry.modelId) return false;
        const itemPlant = it.loaded_plant ? normalizePlant(it.loaded_plant) : originPlant;
        if (itemPlant === loadingPlant) return false;
        if (entry.fromPlant && itemPlant !== entry.fromPlant) return false;
        return true;
      });
      if (!priorItem) continue;
      const maxQty = Math.max(0, Number(priorItem.quantity) || 0);
      if (entry.quantity > maxQty) {
        return NextResponse.json(
          { error: `Cannot offload ${entry.quantity} units — only ${maxQty} units exist on board for this model.` },
          { status: 400 }
        );
      }
      validatedUnloads.push({
        ...entry,
        priorItem,
        priorItemPlant: priorItem.loaded_plant ? normalizePlant(priorItem.loaded_plant) : originPlant,
      });
    }

    // 3. Remove previous items loaded at loadingPlant from dispatch_items (saving backup for rollback)
    const otherPlantModelIds = new Set(
      (dispatch.dispatch_items || [])
        .filter((it) => (it.loaded_plant ? normalizePlant(it.loaded_plant) : originPlant) !== loadingPlant)
        .map((it) => it.model_id)
    );
    const duplicateModel = safeItems.find((it) => otherPlantModelIds.has(it.model_id));
    if (duplicateModel) {
      return NextResponse.json(
        {
          error:
            'This cooler model is already loaded on this vehicle from a prior plant stop. Combine or edit it directly instead of duplicating across stops.',
        },
        { status: 409 }
      );
    }

    if (previousPlantItems.length > 0) {
      const prevIds = previousPlantItems.map((p) => p.id).filter(Boolean);
      if (prevIds.length > 0) {
        await adminDb.from('dispatch_items').delete().in('id', prevIds);
      } else {
        await adminDb.from('dispatch_items').delete().eq('dispatch_id', id).eq('loaded_plant', loadingPlant);
      }
    }

    // 4. Insert updated line items for loadingPlant into dispatch_items (abort & rollback before touching stock if insert fails)
    if (safeItems.length > 0) {
      const rowsToInsert = safeItems.map((item) => ({
        dispatch_id: id,
        model_id: item.model_id,
        quantity: Math.abs(Number(item.quantity)),
        loaded_plant: loadingPlant,
        loaded_by: employee.id,
      }));

      let { error: itemInsertErr } = await adminDb
        .from('dispatch_items')
        .insert(rowsToInsert);

      if (
        itemInsertErr &&
        (itemInsertErr.message?.includes('loaded_plant') ||
          itemInsertErr.message?.includes('loaded_by') ||
          itemInsertErr.code === 'PGRST204' ||
          itemInsertErr.code === '42703')
      ) {
        const fbRes = await adminDb.from('dispatch_items').insert(
          rowsToInsert.map(({ loaded_plant, loaded_by, ...rest }) => rest)
        );
        itemInsertErr = fbRes.error;
      }

      if (itemInsertErr) {
        // Restore prior plant items on failure so dispatch_items stays intact and stock isn't deducted
        if (previousPlantItems.length > 0) {
          const restoreRows = previousPlantItems.map((p) => ({
            dispatch_id: id,
            model_id: p.model_id,
            quantity: p.quantity,
            loaded_plant: p.loaded_plant || loadingPlant,
            loaded_by: p.loaded_by || employee.id,
          }));
          const { error: rErr } = await adminDb.from('dispatch_items').insert(restoreRows);
          if (rErr && isMissingSchemaError(rErr)) {
            await adminDb
              .from('dispatch_items')
              .insert(restoreRows.map(({ loaded_plant, loaded_by, ...rest }) => rest));
          }
        }
        return NextResponse.json(
          { error: `Failed to save co-loaded items: ${itemInsertErr.message}` },
          { status: itemInsertErr.code === '23505' ? 409 : 400 }
        );
      }
    }

    // 5. Synchronize stock transactions for loadingPlant (Live Plant Inventory Reconciliation)
    // Snapshot prior stock deductions first so any failure restores dispatch_items & stock_transactions
    let { data: allPriorDispatchTxs, error: prevTxFetchErr } = await adminDb
      .from('stock_transactions')
      .select('id, model_id, transaction_type, quantity, reference_id, employee_id, plant, notes')
      .eq('reference_id', id)
      .eq('transaction_type', 'dispatch');

    if (prevTxFetchErr && (prevTxFetchErr.message?.includes('plant') || prevTxFetchErr.code === 'PGRST204' || prevTxFetchErr.code === '42703')) {
      const fbPrev = await adminDb
        .from('stock_transactions')
        .select('id, model_id, transaction_type, quantity, reference_id, employee_id, notes')
        .eq('reference_id', id)
        .eq('transaction_type', 'dispatch');
      allPriorDispatchTxs = fbPrev.data;
    }

    const priorPlantTxIds = (allPriorDispatchTxs || [])
      .filter((tx) => {
        const txPlant = tx.plant
          ? normalizePlant(tx.plant)
          : normalizePlant(tx.notes?.match(/\[Plant:\s*([^\]]+)\]/i)?.[1] || originPlant);
        return txPlant === loadingPlant;
      })
      .map((tx) => tx.id)
      .filter(Boolean);

    const priorPlantTxsBackup = (allPriorDispatchTxs || [])
      .filter((tx) => priorPlantTxIds.includes(tx.id))
      .map(({ id: _txId, ...rest }) => rest);

    if (priorPlantTxIds.length > 0) {
      await adminDb.from('stock_transactions').delete().in('id', priorPlantTxIds);
    }

    const restoreCoLoadItemsAndStock = async () => {
      const { error: delNewErr } = await adminDb
        .from('dispatch_items')
        .delete()
        .eq('dispatch_id', id)
        .eq('loaded_plant', loadingPlant);
      if (delNewErr && isMissingSchemaError(delNewErr) && safeItems.length > 0) {
        await adminDb
          .from('dispatch_items')
          .delete()
          .eq('dispatch_id', id)
          .in('model_id', safeItems.map((s) => s.model_id));
      }
      if (previousPlantItems.length > 0) {
        const restoreRows = previousPlantItems.map((p) => ({
          dispatch_id: id,
          model_id: p.model_id,
          quantity: p.quantity,
          loaded_plant: p.loaded_plant || loadingPlant,
          loaded_by: p.loaded_by || employee.id,
        }));
        const { error: rErr } = await adminDb.from('dispatch_items').insert(restoreRows);
        if (rErr && isMissingSchemaError(rErr)) {
          await adminDb
            .from('dispatch_items')
            .insert(restoreRows.map(({ loaded_plant, loaded_by, ...rest }) => rest));
        }
      }
      if (priorPlantTxsBackup.length > 0) {
        const { error: rTxErr } = await adminDb.from('stock_transactions').insert(priorPlantTxsBackup);
        if (rTxErr && isMissingSchemaError(rTxErr)) {
          await adminDb
            .from('stock_transactions')
            .insert(priorPlantTxsBackup.map(({ plant, ...rest }) => rest));
        }
      }
    };

    // Inserting new deductions debits newly filled items from loadingPlant
    if (safeItems.length > 0) {
      const stockDeductions = safeItems.map((item) => ({
        model_id: item.model_id,
        quantity: -Math.abs(Number(item.quantity)),
        transaction_type: 'dispatch',
        reference_id: id,
        employee_id: employee.id,
        plant: loadingPlant,
        notes: `[Party Dispatch - Co-Load] Loaded at ${loadingPlant} Plant (Vehicle: ${dispatch.vehicle_number})${
          notes ? ` - ${notes.trim()}` : ''
        }`,
      }));

      let { error: stockErr } = await adminDb
        .from('stock_transactions')
        .insert(stockDeductions);

      if (stockErr && (stockErr.message?.includes('plant') || stockErr.code === 'PGRST204' || stockErr.code === '42703')) {
        const fbRes = await adminDb.from('stock_transactions').insert(
          stockDeductions.map(({ plant, ...rest }) => ({
            ...rest,
            notes: `[Party Dispatch - Co-Load] [Plant: ${plant}] Loaded (Vehicle: ${dispatch.vehicle_number})`,
          }))
        );
        stockErr = fbRes.error;
      }

      if (stockErr) {
        await restoreCoLoadItemsAndStock();
        return NextResponse.json(
          { error: `Failed to deduct co-loading stock: ${stockErr.message}` },
          { status: 500 }
        );
      }
    }

    // 6. Handle validated unloaded items from prior stops (coolers unloaded into loadingPlant warehouse)
    let totalUnloadedQty = 0;
    if (validatedUnloads.length > 0) {
      for (const { modelId, quantity: qtyToUnload, priorItem, priorItemPlant } of validatedUnloads) {
        totalUnloadedQty += qtyToUnload;

        if (priorItem.quantity <= qtyToUnload) {
          await adminDb.from('dispatch_items').delete().eq('id', priorItem.id);
        } else {
          await adminDb
            .from('dispatch_items')
            .update({ quantity: priorItem.quantity - qtyToUnload })
            .eq('id', priorItem.id);
        }

        // Pair offload into balanced transfer_out (priorItemPlant) + transfer_in (loadingPlant)
        // and reduce priorItemPlant customer dispatch deduction so future edits never double-credit stock
        let { data: originDispTxs, error: odtErr } = await adminDb
          .from('stock_transactions')
          .select('id, model_id, transaction_type, employee_id, reference_id, quantity, plant, notes')
          .eq('reference_id', id)
          .eq('model_id', modelId)
          .eq('transaction_type', 'dispatch');

        if (odtErr && isMissingSchemaError(odtErr)) {
          const fbOdt = await adminDb
            .from('stock_transactions')
            .select('id, model_id, transaction_type, employee_id, reference_id, quantity, notes')
            .eq('reference_id', id)
            .eq('model_id', modelId)
            .eq('transaction_type', 'dispatch');
          originDispTxs = fbOdt.data;
        }

        const matchingOriginTx = (originDispTxs || []).find(
          (tx) => resolveTransactionPlant(tx) === priorItemPlant && Number(tx.quantity) < 0
        );
        if (matchingOriginTx) {
          const remainingDispNeg = Number(matchingOriginTx.quantity) + qtyToUnload;
          if (remainingDispNeg >= 0) {
            await adminDb.from('stock_transactions').delete().eq('id', matchingOriginTx.id);
          } else {
            await adminDb
              .from('stock_transactions')
              .update({ quantity: remainingDispNeg })
              .eq('id', matchingOriginTx.id);
          }
        }

        const transferOutTx = {
          model_id: modelId,
          transaction_type: 'transfer_out',
          quantity: -qtyToUnload,
          reference_id: id,
          employee_id: employee.id,
          plant: priorItemPlant,
          notes: `[Co-Load Unloaded] Offloaded from ${priorItemPlant} into ${loadingPlant} Plant (Vehicle: ${dispatch.vehicle_number})`,
        };
        let { error: transferOutErr } = await adminDb.from('stock_transactions').insert(transferOutTx);
        if (transferOutErr) {
          const { plant, ...restOut } = transferOutTx;
          const fbOut = await adminDb.from('stock_transactions').insert({
            ...restOut,
            transaction_type: 'adjustment',
            notes: `[Transfer-Out] [Plant: ${plant}] ${restOut.notes}`,
          });
          transferOutErr = fbOut.error;
        }
        if (transferOutErr) {
          if (matchingOriginTx) {
            await adminDb.from('stock_transactions').upsert({ ...matchingOriginTx });
          }
          if (priorItem.quantity <= qtyToUnload) {
            await adminDb.from('dispatch_items').insert({
              dispatch_id: id,
              model_id: priorItem.model_id,
              quantity: priorItem.quantity,
              loaded_plant: priorItem.loaded_plant || originPlant,
              loaded_by: priorItem.loaded_by || employee.id,
            });
          } else {
            await adminDb.from('dispatch_items').update({ quantity: priorItem.quantity }).eq('id', priorItem.id);
          }
          return NextResponse.json(
            { error: `Failed to record offload transfer-out ledger: ${transferOutErr.message}` },
            { status: 500 }
          );
        }

        // Credit stock to loadingPlant warehouse (with schema fallback)
        const offloadTx = {
          model_id: modelId,
          transaction_type: 'transfer_in',
          quantity: qtyToUnload,
          reference_id: id,
          employee_id: employee.id,
          plant: loadingPlant,
          notes: `[Co-Load Unloaded] Coolers offloaded into ${loadingPlant} Plant warehouse (Vehicle: ${dispatch.vehicle_number})`,
        };
        let { error: offloadErr } = await adminDb.from('stock_transactions').insert(offloadTx);
        if (offloadErr) {
          const { plant, ...rest } = offloadTx;
          const fbOffload = await adminDb.from('stock_transactions').insert({
            ...rest,
            transaction_type: 'adjustment',
            notes: `[Transfer-In] [Plant: ${plant}] ${rest.notes}`,
          });
          offloadErr = fbOffload.error;
        }
        if (offloadErr) {
          // Restore priorItem quantity & origin dispatch tx so dispatch_items and stock never drift apart
          await adminDb
            .from('stock_transactions')
            .delete()
            .eq('reference_id', id)
            .eq('model_id', modelId)
            .lt('quantity', 0)
            .in('transaction_type', ['transfer_out', 'adjustment']);
          if (matchingOriginTx) {
            await adminDb.from('stock_transactions').upsert({ ...matchingOriginTx });
          }
          if (priorItem.quantity <= qtyToUnload) {
            await adminDb.from('dispatch_items').insert({
              dispatch_id: id,
              model_id: priorItem.model_id,
              quantity: priorItem.quantity,
              loaded_plant: priorItem.loaded_plant || originPlant,
              loaded_by: priorItem.loaded_by || employee.id,
            });
          } else {
            await adminDb
              .from('dispatch_items')
              .update({ quantity: priorItem.quantity })
              .eq('id', priorItem.id);
          }
          return NextResponse.json(
            { error: `Failed to credit offloaded stock: ${offloadErr.message}` },
            { status: 500 }
          );
        }
      }
    }

    // 7. Determine whether vehicle is fully loaded or heading to 3rd plant
    const newStatus = isFinal ? 'fully_loaded' : 'part_loaded';

    // Track Stop 2 vs Stop 3 plant
    const hasSecondPlant = Boolean(dispatch.second_plant);
    const isThirdPlant = hasSecondPlant && dispatch.second_plant !== loadingPlant;

    const secondPlantValue = hasSecondPlant ? dispatch.second_plant : loadingPlant;
    const thirdPlantValue = isThirdPlant ? loadingPlant : (dispatch.third_plant || null);

    const existingErpMeta = (dispatch.remarks || '').match(/\[ERP_META:[^\]]+\]/i)?.[0] || '';
    const updatedRemarksBase = formatDispatchRemarks(dispatch.remarks, resolveDispatchType(dispatch), {
      isCoLoading: true,
      nextLoadingPlant: nextStopPlant,
      status: newStatus,
      secondPlant: secondPlantValue,
      thirdPlant: thirdPlantValue,
      loadedPlantTag: safeItems.length > 0 ? loadingPlant : null,
      loadedItemIds: safeItems.map((it) => it.model_id),
    });
    const updatedRemarks = existingErpMeta ? `${updatedRemarksBase} ${existingErpMeta}`.trim() : updatedRemarksBase;

    const effectiveNotes = notes
      ? notes.trim()
      : safeItems.length === 0
      ? isFinal
        ? `No coolers loaded at ${loadingPlant} Plant. Vehicle dispatched directly to destination.`
        : `Items not in stock at ${loadingPlant} Plant. Vehicle moved to ${nextStopPlant} Plant for loading.`
      : null;

    const updatePayload = {
      is_coloading: true,
      coloading_status: newStatus,
      next_loading_plant: nextStopPlant,
      remarks: updatedRemarks,
      updated_at: nowIso,
    };

    if (!hasSecondPlant || dispatch.second_plant === loadingPlant) {
      updatePayload.second_plant = loadingPlant;
      updatePayload.second_plant_employee_id = employee.id;
      updatePayload.second_plant_confirmed_at = nowIso;
      if (effectiveNotes) updatePayload.second_plant_notes = effectiveNotes;
    } else if (isThirdPlant || dispatch.third_plant === loadingPlant) {
      updatePayload.third_plant = loadingPlant;
      updatePayload.third_plant_employee_id = employee.id;
      updatePayload.third_plant_confirmed_at = nowIso;
      if (effectiveNotes) updatePayload.third_plant_notes = effectiveNotes;
    }

    let { error: updateErr } = await adminDb
      .from('dispatches')
      .update(updatePayload)
      .eq('id', id);

    if (updateErr) {
      console.warn('Direct dispatch update failed, retrying fallback without third_plant columns:', updateErr.message);
      const fallbackPayload = {
        is_coloading: true,
        coloading_status: newStatus,
        next_loading_plant: nextStopPlant,
        remarks: updatedRemarks,
        updated_at: nowIso,
      };
      if (!hasSecondPlant || dispatch.second_plant === loadingPlant) {
        fallbackPayload.second_plant = loadingPlant;
        fallbackPayload.second_plant_confirmed_at = nowIso;
        if (effectiveNotes) fallbackPayload.second_plant_notes = effectiveNotes;
      }
      let { error: fbUpdateErr } = await adminDb
        .from('dispatches')
        .update(fallbackPayload)
        .eq('id', id);

      if (fbUpdateErr && isMissingSchemaError(fbUpdateErr)) {
        const bareRes = await adminDb
          .from('dispatches')
          .update({ remarks: updatedRemarks, updated_at: nowIso })
          .eq('id', id);
        fbUpdateErr = bareRes.error;
      }

      if (fbUpdateErr) {
        return NextResponse.json(
          { error: `Failed to update vehicle routing state: ${fbUpdateErr.message}` },
          { status: 500 }
        );
      }
    }

    if (dispatch.plan_id && isFinal) {
      try {
        await adminDb
          .from('dispatch_plans')
          .update({
            status: 'completed',
            linked_dispatch_id: id,
            updated_at: nowIso,
          })
          .eq('id', dispatch.plan_id);
      } catch (e) {}
    }

    const addedQty = safeItems.reduce((acc, it) => acc + Number(it.quantity), 0);
    const otherPlantsQty = Math.max(
      0,
      (dispatch.dispatch_items || [])
        .filter((it) => (it.loaded_plant ? normalizePlant(it.loaded_plant) : originPlant) !== loadingPlant)
        .reduce((acc, it) => acc + Number(it.quantity), 0) - totalUnloadedQty
    );
    const totalVehicleQty = otherPlantsQty + addedQty;

    let responseMessage = '';
    if (addedQty === 0) {
      responseMessage = isFinal
        ? `Vehicle ${dispatch.vehicle_number} finalized from ${loadingPlant} Plant with 0 additional items (${totalVehicleQty} total units on board).`
        : `Vehicle ${dispatch.vehicle_number} has been moved from ${loadingPlant} Plant to ${nextStopPlant} Plant for loading (${totalVehicleQty} units on board).`;
    } else {
      responseMessage = isFinal
        ? `Successfully loaded ${addedQty} cooler(s) from ${loadingPlant} Plant! Vehicle ${dispatch.vehicle_number} is now FULLY LOADED (${totalVehicleQty} total units dispatched to party).`
        : `Successfully loaded ${addedQty} cooler(s) from ${loadingPlant} Plant! Vehicle ${dispatch.vehicle_number} has been dispatched to ${nextStopPlant} Plant for final loading (${totalVehicleQty} units loaded so far).`;
    }

    clearStockCache();
    invalidateCache('dispatch_', 'planning_');

    return NextResponse.json({
      success: true,
      message: responseMessage,
      loading_plant: loadingPlant,
      added_quantity: addedQty,
      total_vehicle_quantity: totalVehicleQty,
      is_final_stop: isFinal,
      next_loading_plant: nextStopPlant,
      confirmed_at: nowIso,
    });
  } catch (err) {
    console.error('API /dispatch/[id]/coload error:', err);
    return NextResponse.json(
      { error: err.message || 'Internal Server Error during co-loading' },
      { status: 500 }
    );
  }
}
