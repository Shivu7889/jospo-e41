'use client';

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useCallback,
  useMemo,
} from 'react';
import { useToast } from '@/components/Toast';

const ScannerContext = createContext(null);

const BG_QUEUE_STORAGE_KEY = 'jospo_bg_scan_queue_v1';
const SERIAL_AUTOCONNECT_KEY = 'jospo_serial_gun_autoconnect';
const SERIAL_BAUD_KEY = 'jospo_serial_baud_v1';
const SCANNER_ARMED_KEY = 'jospo_scanner_armed_v1';
const ALLOWED_BAUD_RATES = [9600, 115200, 38400, 19200];

export function ScannerProvider({ children }) {
  const { showToast } = useToast();

  // Explicit armed gate: stray/accidental scans when no dispatch loading is active are ignored
  const [scannerArmed, setScannerArmed] = useState(false);
  const scannerArmedRef = useRef(false);

  // Browser Web Serial (COM / SPP) state kept alive across all app routes
  const [serialSupported, setSerialSupported] = useState(false);
  const [serialConnected, setSerialConnected] = useState(false);
  const [serialConnecting, setSerialConnecting] = useState(false);
  const [serialRxCount, setSerialRxCount] = useState(0);
  const [serialBaudRate, setSerialBaudRateState] = useState(9600);
  const [serialLastRaw, setSerialLastRaw] = useState('');
  const [serialLastError, setSerialLastError] = useState('');
  const [serialIgnoredCount, setSerialIgnoredCount] = useState(0);
  const [serialLastStatus, setSerialLastStatus] = useState(null);

  // Queued scans caught while Dispatch page wasn't open / active
  const [queuedScans, setQueuedScans] = useState([]);

  const serialPortRef = useRef(null);
  const serialReaderRef = useRef(null);
  const serialKeepReadingRef = useRef(false);
  const serialConnectingRef = useRef(false);
  const serialBaudRateRef = useRef(9600);
  const autoBaudSwitchedRef = useRef(false);

  const scanConsumerRef = useRef(null);
  const queueRef = useRef([]);
  const isDrainingRef = useRef(false);
  const retryRoundsRef = useRef(0);
  const drainRetryTimerRef = useRef(null);
  const channelRef = useRef(null);
  const tabIdRef = useRef(`scn-${Math.random().toString(36).slice(2, 9)}`);

  const persistQueue = useCallback((nextQueue) => {
    queueRef.current = nextQueue;
    setQueuedScans(nextQueue);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(BG_QUEUE_STORAGE_KEY, JSON.stringify(nextQueue));
        channelRef.current?.postMessage({
          sender: tabIdRef.current,
          type: 'queue_sync',
          queue: nextQueue,
        });
      } catch {}
    }
  }, []);

  const playBackgroundBeep = useCallback(() => {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(987.77, ctx.currentTime);
      gain.gain.setValueAtTime(0.16, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.12);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.12);
    } catch {}
  }, []);

  const drainQueue = useCallback(async () => {
    if (isDrainingRef.current) return;
    if (!scanConsumerRef.current) return;
    if (queueRef.current.length === 0) {
      retryRoundsRef.current = 0;
      return;
    }

    if (drainRetryTimerRef.current) {
      clearTimeout(drainRetryTimerRef.current);
      drainRetryTimerRef.current = null;
    }

    isDrainingRef.current = true;
    let busyRetries = 0;
    let stalledOnBusy = false;
    try {
      while (queueRef.current.length > 0 && scanConsumerRef.current) {
        const nextItem = queueRef.current[0];

        try {
          const handled = await scanConsumerRef.current(nextItem.code, {
            source: 'gun',
            fromQueue: true,
          });
          if (handled === false) {
            busyRetries += 1;
            if (busyRetries >= 15) {
              // Consumer remained busy/paused; preserve item at front of queue for delayed retry
              stalledOnBusy = true;
              break;
            }
            await new Promise((r) => setTimeout(r, 50));
            continue;
          }
          if (handled && typeof handled === 'object' && handled.status) {
            setSerialLastStatus({
              code: nextItem.code,
              status: handled.status,
              message: handled.message || '',
              at: Date.now(),
            });
          } else {
            setSerialLastStatus({
              code: nextItem.code,
              status: 'processed',
              message: 'Sent to truck',
              at: Date.now(),
            });
          }
          busyRetries = 0;
          retryRoundsRef.current = 0;
          const remaining = queueRef.current.slice(1);
          persistQueue(remaining);
        } catch (err) {
          console.warn('Error draining queued scan:', err);
          const remaining = queueRef.current.slice(1);
          persistQueue(remaining);
        }
      }
    } finally {
      isDrainingRef.current = false;
      if (
        stalledOnBusy &&
        scannerArmedRef.current &&
        scanConsumerRef.current &&
        queueRef.current.length > 0 &&
        retryRoundsRef.current < 5
      ) {
        retryRoundsRef.current += 1;
        drainRetryTimerRef.current = setTimeout(() => {
          drainRetryTimerRef.current = null;
          drainQueue();
        }, 300);
      }
    }
  }, [persistQueue]);

  const receiveExternalScan = useCallback(
    (rawCode, meta = {}) => {
      const clean = String(rawCode || '').trim();
      if (clean.length < 2) return;

      if (!scannerArmedRef.current) {
        if (meta.source === 'web-serial') {
          setSerialIgnoredCount((c) => c + 1);
          setSerialLastStatus({
            code: clean,
            status: 'paused',
            message: 'Scanner Paused — click Resume Scanning',
            at: Date.now(),
          });
        }
        return;
      }

      const entry = {
        id: meta.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        code: clean,
        source: meta.source || 'gun',
        scannedAt: meta.scannedAt || new Date().toISOString(),
      };

      const next = [...queueRef.current, entry].slice(-500);
      persistQueue(next);

      if (scanConsumerRef.current) {
        drainQueue();
      } else {
        setSerialLastStatus({
          code: clean,
          status: 'queued',
          message: 'Saved in queue (Step 2 Scan Box not active)',
          at: Date.now(),
        });
        playBackgroundBeep();
      }
    },
    [persistQueue, drainQueue, playBackgroundBeep]
  );

  // Register active consumer (used by /dispatch/new Step 2).
  const registerScanConsumer = useCallback(
    (fn) => {
      scanConsumerRef.current = fn;
      if (scannerArmedRef.current && queueRef.current.length > 0) {
        setTimeout(() => drainQueue(), 0);
      }
      return () => {
        if (scanConsumerRef.current === fn) {
          scanConsumerRef.current = null;
        }
      };
    },
    [drainQueue]
  );

  const armScanner = useCallback(() => {
    scannerArmedRef.current = true;
    setScannerArmed(true);
    setSerialIgnoredCount(0);
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(SCANNER_ARMED_KEY, '1');
        channelRef.current?.postMessage({
          sender: tabIdRef.current,
          type: 'arm_sync',
          armed: true,
        });
      } catch {}
    }
    if (scanConsumerRef.current && queueRef.current.length > 0) {
      setTimeout(() => drainQueue(), 0);
    }
  }, [drainQueue]);

  const applyQueuedScans = useCallback(async () => {
    if (!scannerArmedRef.current) {
      armScanner();
    }
    await drainQueue();
  }, [armScanner, drainQueue]);

  const disarmScanner = useCallback(
    ({ clearQueue = false } = {}) => {
      scannerArmedRef.current = false;
      setScannerArmed(false);
      if (clearQueue) {
        persistQueue([]);
      }
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(SCANNER_ARMED_KEY, 'paused');
          channelRef.current?.postMessage({
            sender: tabIdRef.current,
            type: 'arm_sync',
            armed: false,
          });
        } catch {}
      }
    },
    [persistQueue]
  );

  const clearQueuedScans = useCallback(() => {
    persistQueue([]);
  }, [persistQueue]);

  // Hydrate armed flag, browser queue & cross-tab BroadcastChannel
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      const savedBaud = Number(localStorage.getItem(SERIAL_BAUD_KEY));
      if (ALLOWED_BAUD_RATES.includes(savedBaud)) {
        serialBaudRateRef.current = savedBaud;
        setSerialBaudRateState(savedBaud);
      }

      const savedArmed = localStorage.getItem(SCANNER_ARMED_KEY) === '1';
      scannerArmedRef.current = savedArmed;
      setScannerArmed(savedArmed);

      const saved = localStorage.getItem(BG_QUEUE_STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) {
          queueRef.current = parsed;
          setQueuedScans(parsed);
        }
      }
    } catch {}

    let ch = null;
    try {
      if ('BroadcastChannel' in window) {
        ch = new BroadcastChannel('jospo_scanner_queue_sync');
        channelRef.current = ch;
        ch.onmessage = (e) => {
          const msg = e?.data;
          if (!msg || msg.sender === tabIdRef.current) return;
          if (msg.type === 'arm_sync') {
            const nextArmed = Boolean(msg.armed);
            scannerArmedRef.current = nextArmed;
            setScannerArmed(nextArmed);
          } else if (msg.type === 'queue_sync' && Array.isArray(msg.queue)) {
            queueRef.current = msg.queue;
            setQueuedScans(msg.queue);
            if (scanConsumerRef.current && scannerArmedRef.current && msg.queue.length > 0) {
              drainQueue();
            }
          }
        };
      }
    } catch {}

    const handleStorage = (e) => {
      if (e.key === SCANNER_ARMED_KEY) {
        const nextArmed = e.newValue === '1';
        scannerArmedRef.current = nextArmed;
        setScannerArmed(nextArmed);
        return;
      }
      if (e.key !== BG_QUEUE_STORAGE_KEY || !e.newValue) return;
      try {
        const parsed = JSON.parse(e.newValue);
        if (Array.isArray(parsed)) {
          queueRef.current = parsed;
          setQueuedScans(parsed);
          if (scanConsumerRef.current && scannerArmedRef.current && parsed.length > 0) {
            drainQueue();
          }
        }
      } catch {}
    };
    window.addEventListener('storage', handleStorage);

    const handleResumeDrain = () => {
      if (
        typeof document !== 'undefined' &&
        document.visibilityState === 'visible' &&
        scanConsumerRef.current &&
        scannerArmedRef.current &&
        queueRef.current.length > 0
      ) {
        drainQueue();
      }
    };
    window.addEventListener('focus', handleResumeDrain);
    document.addEventListener('visibilitychange', handleResumeDrain);

    return () => {
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('focus', handleResumeDrain);
      document.removeEventListener('visibilitychange', handleResumeDrain);
      try {
        ch?.close();
      } catch {}
      channelRef.current = null;
    };
  }, [drainQueue]);

  // ==================== WEB SERIAL (IN-BROWSER COM/SPP) ====================
  const disconnectSerialScanner = useCallback(async (clearAutoConnect = false) => {
    serialKeepReadingRef.current = false;
    if (clearAutoConnect && typeof window !== 'undefined') {
      try {
        localStorage.removeItem(SERIAL_AUTOCONNECT_KEY);
      } catch {}
    }
    try {
      await serialReaderRef.current?.cancel();
    } catch {}
    serialReaderRef.current = null;
    try {
      await serialPortRef.current?.close();
    } catch {}
    serialPortRef.current = null;
    setSerialConnected(false);
    setSerialConnecting(false);
    serialConnectingRef.current = false;
  }, []);

  const connectSerialScanner = useCallback(
    async (existingPort = null, overrideBaud = null) => {
      if (typeof navigator === 'undefined' || !('serial' in navigator)) {
        showToast('Web Serial requires Chrome or Edge on Desktop.', 'warning');
        return;
      }
      if (serialConnectingRef.current || serialPortRef.current) return;

      serialConnectingRef.current = true;
      setSerialConnecting(true);
      setSerialLastError('');

      const activeBaud =
        overrideBaud && ALLOWED_BAUD_RATES.includes(Number(overrideBaud))
          ? Number(overrideBaud)
          : serialBaudRateRef.current || 9600;

      try {
        const port = existingPort || (await navigator.serial.requestPort());
        if (!port.readable) {
          await port.open({ baudRate: activeBaud });
        }

        serialPortRef.current = port;
        serialKeepReadingRef.current = true;
        setSerialConnected(true);
        setSerialConnecting(false);
        setSerialLastError('');
        serialConnectingRef.current = false;

        try {
          localStorage.setItem(SERIAL_AUTOCONNECT_KEY, '1');
        } catch {}

        const explicitlyPaused =
          typeof window !== 'undefined' && localStorage.getItem(SCANNER_ARMED_KEY) === 'paused';

        if (!existingPort) {
          armScanner();
          showToast(
            '🟢 Background COM Gun connected! Scans work across tabs, desktops & minimized browser.',
            'success'
          );
        } else {
          if (!explicitlyPaused && !scannerArmedRef.current) {
            armScanner();
          }
          if (queueRef.current.length > 0 && scannerArmedRef.current && scanConsumerRef.current) {
            setTimeout(() => drainQueue(), 0);
          }
        }

        const decoder = new TextDecoder('utf-8');
        let lineBuffer = '';
        let flushTimer = null;
        let shouldSwitchTo115200 = false;

        const sanitizeSerialChunk = (text) =>
          // Strip non-delimiting ASCII control bytes (NUL, STX, ETX, etc.) while keeping CR/LF/TAB
          String(text || '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');

        const emitSerialLine = (rawLine) => {
          const cleanLine = String(rawLine || '').trim();
          if (cleanLine.length >= 2) {
            setSerialRxCount((c) => c + 1);
            setSerialLastRaw(cleanLine);
            receiveExternalScan(cleanLine, { source: 'web-serial' });
          }
        };

        const flushIdleBuffer = () => {
          if (flushTimer) {
            clearTimeout(flushTimer);
            flushTimer = null;
          }
          if (lineBuffer.trim().length >= 2) {
            const pending = lineBuffer;
            lineBuffer = '';
            emitSerialLine(pending);
          }
        };

        while (port.readable && serialKeepReadingRef.current) {
          const reader = port.readable.getReader();
          serialReaderRef.current = reader;
          try {
            while (serialKeepReadingRef.current) {
              const { value, done } = await reader.read();
              if (done) {
                flushIdleBuffer();
                break;
              }
              if (value) {
                if (flushTimer) {
                  clearTimeout(flushTimer);
                  flushTimer = null;
                }
                const decodedChunk = sanitizeSerialChunk(decoder.decode(value, { stream: true }));
                // Auto-detect wrong 9600 baud (garbled UTF-8 replacement chars) and retry once at 115200
                if (
                  activeBaud === 9600 &&
                  !autoBaudSwitchedRef.current &&
                  decodedChunk.includes('\uFFFD')
                ) {
                  autoBaudSwitchedRef.current = true;
                  shouldSwitchTo115200 = true;
                  serialKeepReadingRef.current = false;
                  lineBuffer = '';
                  break;
                }
                lineBuffer += decodedChunk;
                const lines = lineBuffer.split(/[\r\n\t]+/);
                lineBuffer = lines.pop() || '';
                for (const rawLine of lines) {
                  emitSerialLine(rawLine);
                }
                if (lineBuffer.trim().length >= 2) {
                  flushTimer = setTimeout(flushIdleBuffer, 250);
                }
              }
            }
          } catch (readErr) {
            flushIdleBuffer();
            if (serialKeepReadingRef.current) {
              const errMsg = readErr?.message || 'USB-COM stream disconnected.';
              setSerialLastError(errMsg);
              console.warn('Web Serial stream ended:', readErr);
            }
            break;
          } finally {
            if (flushTimer) {
              clearTimeout(flushTimer);
              flushTimer = null;
            }
            try {
              reader.releaseLock();
            } catch {}
            serialReaderRef.current = null;
          }
          if (shouldSwitchTo115200) break;
        }
        if (shouldSwitchTo115200) {
          try {
            await port.close();
          } catch {}
          serialPortRef.current = null;
          serialKeepReadingRef.current = false;
          serialConnectingRef.current = false;
          serialBaudRateRef.current = 115200;
          setSerialBaudRateState(115200);
          if (typeof window !== 'undefined') {
            try {
              localStorage.setItem(SERIAL_BAUD_KEY, '115200');
            } catch {}
          }
          setTimeout(() => connectSerialScanner(port, 115200), 100);
          return;
        }
      } catch (err) {
        if (err?.name !== 'NotFoundError') {
          const friendlyMsg =
            err?.name === 'InvalidStateError' || err?.name === 'NetworkError'
              ? 'COM port busy/failed to open. Close any other tab or app using this port, or replug USB gun.'
              : err?.message || 'Could not connect serial barcode gun.';
          setSerialLastError(friendlyMsg);
          if (!existingPort) {
            showToast(friendlyMsg, 'error');
          }
        }
      } finally {
        serialKeepReadingRef.current = false;
        serialConnectingRef.current = false;
        setSerialConnecting(false);
        setSerialConnected(false);
        serialPortRef.current = null;
      }
    },
    [showToast, receiveExternalScan, armScanner, drainQueue]
  );

  const changeSerialBaudRate = useCallback(
    async (nextBaud) => {
      const parsed = Number(nextBaud);
      if (!ALLOWED_BAUD_RATES.includes(parsed)) return;
      serialBaudRateRef.current = parsed;
      setSerialBaudRateState(parsed);
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(SERIAL_BAUD_KEY, String(parsed));
        } catch {}
      }

      if (serialPortRef.current || serialConnected) {
        const existingPort = serialPortRef.current;
        await disconnectSerialScanner(false);
        if (existingPort) {
          await connectSerialScanner(existingPort, parsed);
          showToast(`COM Baud switched to ${parsed}`, 'info');
        }
      }
    },
    [serialConnected, disconnectSerialScanner, connectSerialScanner, showToast]
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
    const supported = 'serial' in navigator;
    setSerialSupported(supported);

    if (supported) {
      try {
        if (localStorage.getItem(SERIAL_AUTOCONNECT_KEY) === '1') {
          navigator.serial
            .getPorts()
            .then((ports) => {
              if (ports && ports.length > 0 && !serialPortRef.current) {
                connectSerialScanner(ports[0]);
              }
            })
            .catch(() => {});
        }
      } catch {}
    }

    return () => {
      if (drainRetryTimerRef.current) {
        clearTimeout(drainRetryTimerRef.current);
        drainRetryTimerRef.current = null;
      }
      disconnectSerialScanner(false);
    };
  }, [connectSerialScanner, disconnectSerialScanner]);

  const value = useMemo(
    () => ({
      scannerArmed,
      armScanner,
      disarmScanner,
      serialSupported,
      serialConnected,
      serialConnecting,
      serialRxCount,
      serialBaudRate,
      changeSerialBaudRate,
      serialLastRaw,
      serialLastError,
      serialIgnoredCount,
      serialLastStatus,
      connectSerialScanner,
      disconnectSerialScanner,
      queuedScans,
      queuedCount: queuedScans.length,
      applyQueuedScans,
      clearQueuedScans,
      registerScanConsumer,
    }),
    [
      scannerArmed,
      armScanner,
      disarmScanner,
      serialSupported,
      serialConnected,
      serialConnecting,
      serialRxCount,
      serialBaudRate,
      changeSerialBaudRate,
      serialLastRaw,
      serialLastError,
      serialIgnoredCount,
      serialLastStatus,
      connectSerialScanner,
      disconnectSerialScanner,
      queuedScans,
      applyQueuedScans,
      clearQueuedScans,
      registerScanConsumer,
    ]
  );

  return <ScannerContext.Provider value={value}>{children}</ScannerContext.Provider>;
}

export function useScanner() {
  return useContext(ScannerContext);
}
