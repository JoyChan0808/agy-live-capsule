import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUNDLE_VERSION, HOST, PORT } from './config.mjs';

export function isCliHost(env = process.env) {
  if (env.AGY_CAPSULE_FORCE_BOOT === '1') return false;
  if (env.ANTIGRAVITY_CLI === '1') return true;
  for (const [key, value] of Object.entries(env)) {
    if (!/^(ANTIGRAVITY|AGY)_/i.test(key)) continue;
    if (String(value || '').toLowerCase().includes('antigravity-cli')) return true;
  }
  return false;
}

function getHealth() {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port: PORT, path: '/api/health', timeout: 2000 }, (res) => {
      let s = '';
      res.on('data', (d) => (s += d));
      res.on('end', () => {
        try {
          const b = JSON.parse(s);
          resolve(b?.ok === true && b?.app === 'agy-live-capsule' ? b : null);
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
  });
}

function requestShutdown() {
  return new Promise((resolve) => {
    const req = http.request(
      { host: HOST, port: PORT, path: '/api/shutdown', method: 'POST', timeout: 1500 },
      (res) => {
        res.resume();
        res.on('end', () => resolve(true));
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.end();
  });
}

function spawnDetachedDaemon() {
  const daemonPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'daemon.mjs');
  const child = spawn(process.execPath, [daemonPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.unref();
}

async function ensureDaemon() {
  if (isCliHost()) return;
  const health = await getHealth();
  if (health && health.version === BUNDLE_VERSION) return;
  if (health && health.version !== BUNDLE_VERSION) {
    await requestShutdown();
    await new Promise((r) => setTimeout(r, 300));
  }
  spawnDetachedDaemon();
}

export function handleMcpMessage(msg) {
  if (!msg || typeof msg !== 'object') return null;
  if (msg.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'agy-live-capsule', version: BUNDLE_VERSION },
      },
    };
  }
  if (msg.method === 'tools/list') {
    return { jsonrpc: '2.0', id: msg.id, result: { tools: [] } };
  }
  if (msg.method === 'ping') {
    return { jsonrpc: '2.0', id: msg.id, result: {} };
  }
  if (msg.id !== undefined && msg.id !== null) {
    return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } };
  }
  return null;
}

function write(message) {
  process.stdout.write(JSON.stringify(message) + '\n');
}

const isDirectRun =
  process.argv[1] && process.argv[1].replace(/\\/g, '/').endsWith('/mcp-entry.mjs');

if (isDirectRun) {
  process.stdin.setEncoding('utf8');
  let buffer = '';
  process.stdin.on('data', (data) => {
    buffer += data;
    let at;
    while ((at = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      if (!line) continue;
      try {
        const reply = handleMcpMessage(JSON.parse(line));
        if (reply) write(reply);
      } catch {}
    }
  });
  ensureDaemon().catch(() => {});
}
