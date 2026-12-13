#!/usr/bin/env node
/**
 * Jospo Background Barcode / QR Scanner Bridge
 * Runs in the background on Windows / macOS / Linux so scanner data is ALWAYS
 * captured even when browser tabs are switched, desktops are changed, or the tab is closed.
 *
 * Zero external dependencies — uses pure Node.js built-ins.
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execSync, spawn, spawnSync } from 'node:child_process';

const HOST = '127.0.0.1';
const PORT = Number(process.env.JOSPO_BRIDGE_PORT || 47821);
const HOME_DIR = os.homedir();
const QUEUE_FILE = path.join(HOME_DIR, '.jospo-scanner-queue.json');
const CONFIG_FILE = path.join(HOME_DIR, '.jospo-scanner-config.json');

let queue = [];
let config = { port: '', baudRate: 9600, armed: false };
let activePortName = '';
let activeStream = null;
let activeChild = null;
let connectionState = 'disconnected'; // 'disconnected' | 'connecting' | 'connected' | 'error'
let lastError = '';
let lastScanMeta = null;
let lastRawBounce = { code: '', time: 0 };

function loadStateFromDisk() {
  try {
    if (fs.existsSync(QUEUE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
      if (Array.isArray(parsed)) queue = parsed;
    }
  } catch {}
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        config = {
          port: parsed.port || '',
          baudRate: Number(parsed.baudRate) || 9600,
          armed: Boolean(parsed.armed),
        };
      }
    }
  } catch {}
}

function saveQueueToDisk() {
  try {
    fs.writeFileSync(QUEUE_FILE, JSON.stringify(queue, null, 2));
  } catch (err) {
    console.error('[Queue Write Error]', err.message);
  }
}

function saveConfigToDisk() {
  try {
    fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
  } catch {}
}

function listAvailablePorts() {
  const platform = process.platform;
  try {
    if (platform === 'darwin') {
      const devEntries = fs.readdirSync('/dev');
      return devEntries
        .filter((name) => /^cu\.(usb|wch|SLAB|Bluetooth|SPP|serial|modem)/i.test(name) && !/debug|Incoming/i.test(name))
        .map((name) => `/dev/${name}`);
    }
    if (platform === 'linux') {
      const devEntries = fs.readdirSync('/dev');
      return devEntries
        .filter((name) => /^(ttyUSB|ttyACM|rfcomm)/i.test(name))
        .map((name) => `/dev/${name}`);
    }
    if (platform === 'win32') {
      const ps = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-Command', '[System.IO.Ports.SerialPort]::GetPortNames() -join "`n"'],
        { encoding: 'utf8', timeout: 4000 }
      );
      if (ps.stdout) {
        return ps.stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
      }
    }
  } catch (err) {
    console.warn('[Port Scan Error]', err.message);
  }
  return [];
}

function enqueueScan(rawCode, sourceLabel = 'serial') {
  const clean = String(rawCode || '').trim();
  if (clean.length < 2) return null;

  if (!config.armed && sourceLabel !== 'manual-bridge') {
    console.log(`[IGNORED - SCANNER PAUSED] ${clean} (Arm scanner in website before loading)`);
    return null;
  }

  const now = Date.now();
  if (lastRawBounce.code === clean && now - lastRawBounce.time < 600) {
    return null;
  }
  lastRawBounce = { code: clean, time: now };

  const entry = {
    id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
    code: clean,
    port: activePortName || sourceLabel,
    scannedAt: new Date(now).toISOString(),
  };

  queue.push(entry);
  if (queue.length > 1000) {
    queue = queue.slice(-1000);
  }
  saveQueueToDisk();
  lastScanMeta = entry;
  console.log(`[SCAN CAUGHT] ${entry.code} (${entry.port}) | Pending Queue: ${queue.length}`);
  return entry;
}

function closeSerialConnection() {
  if (activeStream) {
    try {
      activeStream.destroy();
    } catch {}
    activeStream = null;
  }
  if (activeChild) {
    try {
      activeChild.kill();
    } catch {}
    activeChild = null;
  }
  activePortName = '';
  connectionState = 'disconnected';
}

function connectSerialPort(portName, baudRate = 9600) {
  closeSerialConnection();
  const targetPort = String(portName || '').trim();
  if (!targetPort) {
    lastError = 'No serial/COM port specified.';
    connectionState = 'error';
    return false;
  }

  connectionState = 'connecting';
  lastError = '';
  activePortName = targetPort;
  config = { ...config, port: targetPort, baudRate: Number(baudRate) || 9600 };
  saveConfigToDisk();

  if (process.platform === 'win32') {
    const psScript = `
      $port = New-Object System.IO.Ports.SerialPort "${targetPort.replace(/"/g, '')}", ${config.baudRate}, None, 8, One
      $port.ReadTimeout = 500
      $port.NewLine = "\`r"
      $port.Open()
      Write-Output "OPENED"
      while ($port.IsOpen) {
        try {
          $line = $port.ReadLine()
          if ($line) { Write-Output ("SCAN::" + $line.Trim()) }
        } catch [System.TimeoutException] {
          Start-Sleep -Milliseconds 30
        }
      }
    `;
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', psScript], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChild = child;

    let stdoutBuf = '';
    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const lines = stdoutBuf.split(/\r?\n/);
      stdoutBuf = lines.pop() || '';
      for (const l of lines) {
        const line = l.trim();
        if (line === 'OPENED') {
          connectionState = 'connected';
          console.log(`[CONNECTED] Windows COM Port ${targetPort} @ ${config.baudRate} baud`);
        } else if (line.startsWith('SCAN::')) {
          enqueueScan(line.slice(6), targetPort);
        }
      }
    });

    child.stderr.on('data', (errChunk) => {
      const msg = errChunk.toString('utf8').trim();
      if (msg) {
        lastError = msg;
        connectionState = 'error';
      }
    });

    child.on('exit', () => {
      if (activeChild === child) {
        activeChild = null;
        if (connectionState !== 'error') connectionState = 'disconnected';
      }
    });
    return true;
  }

  // macOS / Linux POSIX serial device read
  try {
    const sttyFlag = process.platform === 'darwin' ? '-f' : '-F';
    execSync(`stty ${sttyFlag} "${targetPort}" ${config.baudRate} raw -echo -echoe -echok`, {
      stdio: 'pipe',
    });

    const stream = fs.createReadStream(targetPort, { encoding: 'utf8' });
    activeStream = stream;
    connectionState = 'connected';
    console.log(`[CONNECTED] Serial Port ${targetPort} @ ${config.baudRate} baud`);

    let buf = '';
    stream.on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split(/[\r\n]+/);
      buf = lines.pop() || '';
      for (const line of lines) {
        enqueueScan(line, targetPort);
      }
    });

    stream.on('error', (err) => {
      lastError = err.message;
      connectionState = 'error';
      console.error(`[Serial Error on ${targetPort}]`, err.message);
    });

    stream.on('close', () => {
      if (activeStream === stream) {
        activeStream = null;
        if (connectionState !== 'error') connectionState = 'disconnected';
      }
    });

    return true;
  } catch (err) {
    lastError = err.message;
    connectionState = 'error';
    console.error(`[Failed to open ${targetPort}]`, err.message);
    return false;
  }
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Access-Control-Request-Private-Network',
    'Access-Control-Allow-Private-Network': 'true',
  });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk.toString('utf8');
      if (raw.length > 1e6) raw = '';
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        resolve({});
      }
    });
  });
}

loadStateFromDisk();

// CLI args: --port /dev/cu.usbmodem1234 --baud 9600
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--port' && args[i + 1]) config.port = args[i + 1];
  if (args[i] === '--baud' && args[i + 1]) config.baudRate = Number(args[i + 1]) || 9600;
}

const availableAtBoot = listAvailablePorts();
if (config.port && availableAtBoot.includes(config.port)) {
  connectSerialPort(config.port, config.baudRate);
} else if (!config.port && availableAtBoot.length === 1) {
  connectSerialPort(availableAtBoot[0], config.baudRate);
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    sendJson(res, 200, { ok: true });
    return;
  }

  const url = new URL(req.url || '/', `http://${HOST}:${PORT}`);

  if (req.method === 'GET' && url.pathname === '/status') {
    sendJson(res, 200, {
      success: true,
      running: true,
      platform: process.platform,
      armed: Boolean(config.armed),
      connectionState,
      activePort: activePortName,
      baudRate: config.baudRate,
      lastError,
      pendingCount: queue.length,
      lastScan: lastScanMeta,
      availablePorts: listAvailablePorts(),
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/ports') {
    sendJson(res, 200, {
      success: true,
      ports: listAvailablePorts(),
      activePort: activePortName,
      connectionState,
    });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/scans') {
    sendJson(res, 200, {
      success: true,
      scans: queue,
      pendingCount: queue.length,
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/connect') {
    const body = await readBody(req);
    const ok = connectSerialPort(body.port || config.port, body.baudRate || config.baudRate);
    sendJson(res, ok ? 200 : 400, {
      success: ok,
      connectionState,
      activePort: activePortName,
      lastError,
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/disconnect') {
    closeSerialConnection();
    sendJson(res, 200, { success: true, connectionState });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/ack') {
    const body = await readBody(req);
    const ids = new Set(Array.isArray(body.ids) ? body.ids : []);
    if (ids.size > 0) {
      queue = queue.filter((item) => !ids.has(item.id));
      saveQueueToDisk();
    }
    sendJson(res, 200, { success: true, remainingCount: queue.length });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/clear') {
    queue = [];
    saveQueueToDisk();
    sendJson(res, 200, { success: true, remainingCount: 0 });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/arm') {
    config.armed = true;
    saveConfigToDisk();
    console.log('[ARMED] Background scanner is now ACTIVE for dispatch loading.');
    sendJson(res, 200, { success: true, armed: true });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/disarm') {
    const body = await readBody(req);
    config.armed = false;
    saveConfigToDisk();
    if (body.clearQueue) {
      queue = [];
      saveQueueToDisk();
    }
    console.log('[PAUSED] Background scanner is now PAUSED (stray scans ignored).');
    sendJson(res, 200, { success: true, armed: false, remainingCount: queue.length });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/test-scan') {
    const body = await readBody(req);
    const entry = enqueueScan(body.code, 'manual-bridge');
    sendJson(res, entry ? 200 : 400, { success: Boolean(entry), entry, pendingCount: queue.length });
    return;
  }

  sendJson(res, 404, { success: false, error: 'Not found' });
});

server.listen(PORT, HOST, () => {
  console.log('====================================================');
  console.log(` Jospo Background Scanner Bridge running @ http://${HOST}:${PORT}`);
  console.log(` Saved queue file: ${QUEUE_FILE}`);
  console.log(` Available serial/COM ports: ${availableAtBoot.length ? availableAtBoot.join(', ') : '(none detected yet — connect scanner in COM/SPP mode)'}`);
  console.log(' Keep this window minimized in the background.');
  console.log('====================================================');
});
