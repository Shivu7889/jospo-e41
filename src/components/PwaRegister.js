'use client';

import { useEffect } from 'react';

const CHUNK_RELOAD_KEY = 'jospo_chunk_reload_at';
const CHUNK_RELOAD_COOLDOWN_MS = 30 * 1000;

function isChunkLoadFailure(eventOrError) {
  const err = eventOrError?.reason || eventOrError?.error || eventOrError;
  const name = err?.name || '';
  const msg = String(err?.message || eventOrError?.message || err || '');
  const targetSrc = eventOrError?.target?.src || eventOrError?.target?.href || '';

  return (
    name === 'ChunkLoadError' ||
    /Loading chunk [\w-]+ failed/i.test(msg) ||
    /Failed to fetch dynamically imported module/i.test(msg) ||
    /Importing a module script failed/i.test(msg) ||
    (typeof targetSrc === 'string' && targetSrc.includes('/_next/static/chunks/'))
  );
}

function triggerSingleChunkReload() {
  if (typeof window === 'undefined') return;
  try {
    const lastReload = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || 0);
    if (lastReload && Date.now() - lastReload < CHUNK_RELOAD_COOLDOWN_MS) {
      return;
    }
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
  } catch {
    // Proceed cleanly if sessionStorage is restricted
  }

  const doReload = () => window.location.reload();
  if ('caches' in window) {
    caches
      .keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .catch(() => {})
      .finally(doReload);
  } else {
    doReload();
  }
}

export default function PwaRegister() {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    }

    const handleError = (event) => {
      if (isChunkLoadFailure(event)) {
        triggerSingleChunkReload();
      }
    };

    const handleRejection = (event) => {
      if (isChunkLoadFailure(event)) {
        triggerSingleChunkReload();
      }
    };

    window.addEventListener('error', handleError, true);
    window.addEventListener('unhandledrejection', handleRejection);
    return () => {
      window.removeEventListener('error', handleError, true);
      window.removeEventListener('unhandledrejection', handleRejection);
    };
  }, []);

  return null;
}
