'use client';

import { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { getSupabase } from '@/lib/supabase';
import {
  PLANTS,
  ALL_PLANTS_ID,
  DEFAULT_PLANT_ID,
  normalizePlant,
  isOwnerUser,
  resolveDestinationPlant,
  resolveTransferStatus,
  isInboundEnabledForPlant,
} from '@/lib/plants';

const PlantContext = createContext(null);

const STORAGE_KEY = 'jospo_active_plant';

export function PlantProvider({ children }) {
  const { employee, loading: authLoading } = useAuth();
  const supabase = getSupabase();

  const isOwner = useMemo(() => isOwnerUser(employee), [employee]);
  const userPlant = useMemo(() => {
    if (!employee) return DEFAULT_PLANT_ID;
    if (isOwner && employee.plant === 'ALL') return ALL_PLANTS_ID;
    return normalizePlant(employee.plant);
  }, [employee, isOwner]);

  // Active plant state (SSR-safe default, hydrated post-mount)
  const [activePlant, setActivePlantState] = useState(DEFAULT_PLANT_ID);
  const [inboundTransfersCount, setInboundTransfersCount] = useState(0);
  const [loadingTransfers, setLoadingTransfers] = useState(false);

  // Sync activePlant based on role / userPlant once auth resolves (prevents wrong-plant flash)
  useEffect(() => {
    if (authLoading) return;

    if (!isOwner) {
      setActivePlantState(userPlant);
      if (typeof window !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, userPlant);
      }
    } else {
      if (typeof window !== 'undefined') {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved && (saved === ALL_PLANTS_ID || PLANTS.some((p) => p.id === saved))) {
          setActivePlantState(saved);
        } else {
          setActivePlantState(ALL_PLANTS_ID);
        }
      }
    }
  }, [authLoading, isOwner, userPlant]);

  // Set active plant with permission check
  const setActivePlant = useCallback(
    (newPlant) => {
      if (!isOwner) {
        console.warn('Plant switching is restricted to Owner/Super Admin.');
        return;
      }
      const normalized = newPlant === ALL_PLANTS_ID ? ALL_PLANTS_ID : normalizePlant(newPlant);
      setActivePlantState(normalized);
      if (typeof window !== 'undefined') {
        localStorage.setItem(STORAGE_KEY, normalized);
      }
    },
    [isOwner]
  );

  // Old pending Accept/Send transfer alerts are removed (replaced by manual/scan Vehicle Inward)
  const fetchInboundTransfersCount = useCallback(async () => {
    setInboundTransfersCount(0);
  }, []);

  useEffect(() => {
    fetchInboundTransfersCount();
  }, [fetchInboundTransfersCount]);

  const value = useMemo(
    () => ({
      activePlant,
      setActivePlant,
      isOwner,
      userPlant,
      allPlants: PLANTS,
      inboundTransfersCount,
      refreshInboundTransfersCount: fetchInboundTransfersCount,
      loadingTransfers,
    }),
    [
      activePlant,
      setActivePlant,
      isOwner,
      userPlant,
      inboundTransfersCount,
      fetchInboundTransfersCount,
      loadingTransfers,
    ]
  );

  return <PlantContext.Provider value={value}>{children}</PlantContext.Provider>;
}

export function usePlant() {
  const context = useContext(PlantContext);
  if (!context) {
    throw new Error('usePlant must be used within a PlantProvider');
  }
  return context;
}
