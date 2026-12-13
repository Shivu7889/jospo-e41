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

const BRIDGE_BASE_URL = 'http://127.0.0.1:47821';
const BG_QUEUE_STORAGE_KEY = 'jospo_bg_scan_queue_v1';
const SERIAL_AUTOCONNECT_KEY = 'jospo_serial_gun_autoconnect';
const BRIDGE_AUTODETECT_KEY = 'jospo_bridge_enabled';
const SCANNER_ARMED_KEY = 'jospo_scanner_armed_v1';

export function ScannerProvider({ children }) {
  const { showToast } = useToast();

  // Explicit armed gate: stray/accidental scans when no dispatch loading is active are ignored
  const [scannerArmed, setScannerArmed] = useState(false);
  const scannerArmedRef = useRef(false);

  // Browser Web Serial (COM / SPP) state kept alive across all app routes
  const [serialSupported, setSerialSupported] = useState(false);
  const [serialConnected, setSerialConnected] = useState(false);
  const [serialConnecting, setSerialConnecting] = useState(false);

  // Desktop Background Scanner Bridge (127.0.0.1:47821) state
  const [bridgeRunning, setBridgeRunning] = useState(false);
  const [bridgeConnectionState, setBridgeConnectionState] = useState('disconnected');
  const [bridgeActivePort, setBridgeActivePort] = useState('');
  const [bridgeAvailablePorts, setBridgeAvailablePorts] = useState([]);
  const [bridgeLastError, setBridgeLastError] = useState('');
  const [bridgeChecking, setBridgeChecking] = useState(false);

  // Queued scans caught while Dispatch page wasn't open / active
  const [queuedScans, setQueuedScans] = useState([]);

  const serialPortRef = useRef(null);
  const serialReaderRef = useRef(null);
  const serialKeepReadingRef = useRef(false);
  const serialConnectingRef = useRef(false);

  const scanConsumerRef = useRef(null);
  const queueRef = useRef([]);
  const isDrainingRef = useRef(false);
  const handledBridgeIdsRef = useRef(new Set());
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

  const ackBridgeIds = useCallback(async (ids) => {
    if (!Array.isArray(ids) || ids.length === 0) return;
    try {
      await fetch(`${BRIDGE_BASE_URL}/ack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids }),
      });
    } catch {}
  }, []);

  const drainQueue = useCallback(async () => {
    if (isDrainingRef.current) return;
    if (!scanConsumerRef.current) return;
    if (queueRef.current.length === 0) return;

    isDrainingRef.current = true;
    const bridgeIdsToAck = [];
    let busyRetries = 0;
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
              // Consumer remained busy/paused; preserve item at front of queue for next drain
              break;
            }
            await new Promise((r) => setTimeout(r, 50));
            continue;
          }
          busyRetries = 0;
          const remaining = queueRef.current.slice(1);
          persistQueue(remaining);
          if (nextItem.bridgeId) {
            bridgeIdsToAck.push(nextItem.bridgeId);
          }
        } catch (err) {
          console.warn('Error draining queued scan:', err);
          const remaining = queueRef.current.slice(1);
          persistQueue(remaining);
        }
      }
    } finally {
      isDrainingRef.current = false;
      if (bridgeIdsToAck.length > 0) {
        ackBridgeIds(bridgeIdsToAck);
      }
    }
  }, [persistQueue, ackBridgeIds]);

  const receiveExternalScan = useCallback(
    (rawCode, meta = {}) => {
      if (!scannerArmedRef.current) {
        return;
      }
      const clean = String(rawCode || '').trim();
      if (clean.length < 2) return;

      const entry = {
        id: meta.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        code: clean,
        source: meta.source || 'gun',
        bridgeId: meta.bridgeId || null,
        scannedAt: meta.scannedAt || new Date().toISOString(),
      };

      const next = [...queueRef.current, entry].slice(-500);
      persistQueue(next);

      if (scanConsumerRef.current) {
        drainQueue();
      } else {
        playBackgroundBeep();
      }
    },
    [persistQueue, drainQueue, playBackgroundBeep]
  );

  const BRIDGE_CONSUMER_LOCK_KEY = 'jospo_scanner_consumer_heartbeat_v1';

  const registerScanConsumer = useCallback((fn) => {
    scanConsumerRef.current = fn;
    try {
      if (typeof window !== 'undefined') {
        localStorage.setItem(BRIDGE_CONSUMER_LOCK_KEY, String(Date.now()));
      }
    } catch {}
    return () => {
      if (scanConsumerRef.current === fn) {
        scanConsumerRef.current = null;
        try {
          if (typeof window !== 'undefined') {
            localStorage.removeItem(BRIDGE_CONSUMER_LOCK_KEY);
          }
        } catch {}
      }
    };
  }, []);

  const applyQueuedScans = useCallback(async () => {
    await drainQueue();
  }, [drainQueue]);

  const armScanner = useCallback(async () => {
    scannerArmedRef.current = true;
    setScannerArmed(true);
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
    try {
      await fetch(`${BRIDGE_BASE_URL}/arm`, { method: 'POST' });
    } catch {}
  }, []);

  const disarmScanner = useCallback(
    async ({ clearQueue = false } = {}) => {
      scannerArmedRef.current = false;
      setScannerArmed(false);
      if (clearQueue) {
        persistQueue([]);
      }
      if (typeof window !== 'undefined') {
        try {
          localStorage.removeItem(SCANNER_ARMED_KEY);
          channelRef.current?.postMessage({
            sender: tabIdRef.current,
            type: 'arm_sync',
            armed: false,
          });
        } catch {}
      }
      try {
        await fetch(`${BRIDGE_BASE_URL}/disarm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ clearQueue }),
        });
      } catch {}
    },
    [persistQueue]
  );

  const clearQueuedScans = useCallback(async () => {
    persistQueue([]);
    if (bridgeRunning) {
      try {
        await fetch(`${BRIDGE_BASE_URL}/clear`, { method: 'POST' });
      } catch {}
    }
  }, [persistQueue, bridgeRunning]);

  // Hydrate armed flag, browser queue & cross-tab BroadcastChannel
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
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

    return () => {
      window.removeEventListener('storage', handleStorage);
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
    async (existingPort = null) => {
      if (typeof navigator === 'undefined' || !('serial' in navigator)) {
        showToast('Web Serial requires Chrome or Edge on Desktop.', 'warning');
        return;
      }
      if (serialConnectingRef.current || serialPortRef.current) return;

      serialConnectingRef.current = true;
      setSerialConnecting(true);

      try {
        const port = existingPort || (await navigator.serial.requestPort());
        if (!port.readable) {
          await port.open({ baudRate: 9600 });
        }

        serialPortRef.current = port;
        serialKeepReadingRef.current = true;
        setSerialConnected(true);
        setSerialConnecting(false);
        serialConnectingRef.current = false;

        try {
          localStorage.setItem(SERIAL_AUTOCONNECT_KEY, '1');
        } catch {}

        if (!existingPort) {
          showToast(
            '🟢 Background COM Gun connected! Scans work across tabs, desktops & other pages.',
            'success'
          );
        }

        const decoder = new TextDecoder('utf-8');
        let lineBuffer = '';

        while (port.readable && serialKeepReadingRef.current) {
          const reader = port.readable.getReader();
          serialReaderRef.current = reader;
          try {
            while (serialKeepReadingRef.current) {
              const { value, done } = await reader.read();
              if (done) break;
              if (value) {
                lineBuffer += decoder.decode(value, { stream: true });
                const lines = lineBuffer.split(/[\r\n]+/);
                lineBuffer = lines.pop() || '';
                for (const rawLine of lines) {
                  const cleanLine = rawLine.trim();
                  if (cleanLine.length >= 3) {
                    receiveExternalScan(cleanLine, { source: 'web-serial' });
                  }
                }
              }
            }
          } catch (readErr) {
            if (serialKeepReadingRef.current) {
              console.warn('Web Serial stream ended:', readErr);
            }
            break;
          } finally {
            try {
              reader.releaseLock();
            } catch {}
            serialReaderRef.current = null;
          }
        }
      } catch (err) {
        if (err?.name !== 'NotFoundError' && !existingPort) {
          showToast(err?.message || 'Could not connect serial barcode gun.', 'error');
        }
      } finally {
        serialKeepReadingRef.current = false;
        serialConnectingRef.current = false;
        setSerialConnecting(false);
        setSerialConnected(false);
        serialPortRef.current = null;
      }
    },
    [showToast, receiveExternalScan]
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
      disconnectSerialScanner(false);
    };
  }, [connectSerialScanner, disconnectSerialScanner]);

  // ==================== DESKTOP BRIDGE (127.0.0.1:47821) ====================
  const syncFromBridge = useCallback(
    async (manual = false) => {
      if (manual) setBridgeChecking(true);
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1500);
        const statusRes = await fetch(`${BRIDGE_BASE_URL}/status`, {
          signal: controller.signal,
        });
        clearTimeout(timer);

        if (!statusRes.ok) throw new Error('Bridge unreachable');
        const statusData = await statusRes.json();

        setBridgeRunning(true);
        setBridgeConnectionState(statusData.connectionState || 'disconnected');
        setBridgeActivePort(statusData.activePort || '');
        setBridgeAvailablePorts(Array.isArray(statusData.availablePorts) ? statusData.availablePorts : []);
        setBridgeLastError(statusData.lastError || '');

        try {
          localStorage.setItem(BRIDGE_AUTODETECT_KEY, '1');
        } catch {}

        // Keep Desktop Bridge armed state synced with website
        if (scannerArmedRef.current && !statusData.armed) {
          fetch(`${BRIDGE_BASE_URL}/arm`, { method: 'POST' }).catch(() => {});
        } else if (!scannerArmedRef.current && statusData.armed) {
          fetch(`${BRIDGE_BASE_URL}/disarm`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clearQueue: false }),
          }).catch(() => {});
        }

        if (scanConsumerRef.current) {
          try {
            localStorage.setItem(BRIDGE_CONSUMER_LOCK_KEY, String(Date.now()));
          } catch {}
        }

        const otherTabConsumingBridge = (() => {
          if (scanConsumerRef.current) return false;
          try {
            const ts = Number(localStorage.getItem(BRIDGE_CONSUMER_LOCK_KEY) || 0);
            return ts > 0 && Date.now() - ts < 6000;
          } catch {
            return false;
          }
        })();

        if (statusData.pendingCount > 0 && scannerArmedRef.current && !otherTabConsumingBridge) {
          const scansRes = await fetch(`${BRIDGE_BASE_URL}/scans`);
          if (scansRes.ok) {
            const scansData = await scansRes.json();
            const incoming = Array.isArray(scansData.scans) ? scansData.scans : [];
            const ackDirectly = [];
            for (const item of incoming) {
              if (!item?.id || handledBridgeIdsRef.current.has(item.id)) continue;
              handledBridgeIdsRef.current.add(item.id);
              if (scanConsumerRef.current) {
                receiveExternalScan(item.code, {
                  id: `bridge-${item.id}`,
                  bridgeId: item.id,
                  source: 'bridge',
                  scannedAt: item.scannedAt,
                });
              } else {
                receiveExternalScan(item.code, {
                  id: `bridge-${item.id}`,
                  bridgeId: item.id,
                  source: 'bridge',
                  scannedAt: item.scannedAt,
                });
                ackDirectly.push(item.id);
              }
            }
            if (ackDirectly.length > 0 && !scanConsumerRef.current) {
              // Keep browser localStorage queue persisted even if acknowledged on bridge
              ackBridgeIds(ackDirectly);
            }
          }
        }

        if (manual) {
          showToast(
            statusData.connectionState === 'connected'
              ? `🟢 Desktop Bridge connected (${statusData.activePort})`
              : '🟢 Desktop Bridge detected! Select your scanner COM port below.',
            'success'
          );
        }
        return true;
      } catch {
        setBridgeRunning(false);
        setBridgeConnectionState('disconnected');
        if (manual) {
          showToast(
            'Desktop Bridge not running on this PC yet. Start Start-Jospo-Scanner script first.',
            'warning'
          );
        }
        return false;
      } finally {
        if (manual) setBridgeChecking(false);
      }
    },
    [receiveExternalScan, ackBridgeIds, showToast]
  );

  const connectBridgePort = useCallback(
    async (portName, baudRate = 9600) => {
      try {
        const res = await fetch(`${BRIDGE_BASE_URL}/connect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ port: portName, baudRate }),
        });
        const data = await res.json();
        await syncFromBridge(false);
        if (data.success) {
          showToast(`🟢 Background Scanner connected on ${portName}`, 'success');
        } else {
          showToast(data.lastError || `Could not open port ${portName}`, 'error');
        }
        return data.success;
      } catch {
        showToast('Desktop Bridge is not running.', 'error');
        return false;
      }
    },
    [syncFromBridge, showToast]
  );

  const disconnectBridgePort = useCallback(async () => {
    try {
      await fetch(`${BRIDGE_BASE_URL}/disconnect`, { method: 'POST' });
      await syncFromBridge(false);
    } catch {}
  }, [syncFromBridge]);

  // Initial check & continuous polling when Desktop Bridge is active/enabled
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let shouldPoll = false;
    try {
      shouldPoll = localStorage.getItem(BRIDGE_AUTODETECT_KEY) === '1';
    } catch {}

    // Always try one lightweight check on boot (in case user started Bridge for the first time)
    syncFromBridge(false).then((detected) => {
      if (detected) shouldPoll = true;
    });

    const interval = setInterval(() => {
      if (shouldPoll || bridgeRunning) {
        syncFromBridge(false);
      }
    }, 1200);

    const onReturn = () => {
      if (document.visibilityState === 'visible') {
        syncFromBridge(false);
      }
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);

    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [bridgeRunning, syncFromBridge]);

  const value = useMemo(
    () => ({
      scannerArmed,
      armScanner,
      disarmScanner,
      serialSupported,
      serialConnected,
      serialConnecting,
      connectSerialScanner,
      disconnectSerialScanner,
      bridgeRunning,
      bridgeConnectionState,
      bridgeActivePort,
      bridgeAvailablePorts,
      bridgeLastError,
      bridgeChecking,
      syncFromBridge,
      connectBridgePort,
      disconnectBridgePort,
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
      connectSerialScanner,
      disconnectSerialScanner,
      bridgeRunning,
      bridgeConnectionState,
      bridgeActivePort,
      bridgeAvailablePorts,
      bridgeLastError,
      bridgeChecking,
      syncFromBridge,
      connectBridgePort,
      disconnectBridgePort,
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
