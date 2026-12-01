import http from 'node:http';
import { HOST, PORT } from './config.mjs';
import { startServer } from './server.mjs';
import { startInjector } from './cdp-injector.mjs';
import { healShortcuts } from './shortcut-healer.mjs';

export function isCliHost(env = process.env) {
  if (env.AGY_CAPSULE_FORCE_BOOT === '1') return false;
  if (env.ANTIGRAVITY_CLI === '1') return true;
  for (const [key, value] of Object.entries(env)) {
    if (!/^(ANTIGRAVITY|AGY)_/i.test(key)) continue;
    if (String(value || '').toLowerCase().includes('antigravity-cli')) return true;
  }
  return false;
}

async function healthyElsewhere() {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port: PORT, path: '/api/health', timeout: 2500 }, (res) => {
      let s = '';
      res.on('data', (d) => (s += d));
      res.on('end', () => {
        try {
          const b = JSON.parse(s);
          resolve(b.ok === true && b.app === 'agy-live-capsule');
        } catch {
          resolve(false);
        }
      });
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

let server;
let injector;

async function boot() {
  if (isCliHost()) return;
  if (await healthyElsewhere()) return;
  try {
    server = await startServer();
  } catch (err) {
    if (err?.code === 'EADDRINUSE') return;
    throw err;
  }
  injector = startInjector();
  healShortcuts().catch(() => {});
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
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') {
          write({
            jsonrpc: '2.0',
            id: msg.id,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: { name: 'agy-live-capsule', version: '1.0.11' },
            },
          });
        } else if (msg.method === 'tools/list') {
          write({ jsonrpc: '2.0', id: msg.id, result: { tools: [] } });
        } else if (msg.method === 'ping') {
          write({ jsonrpc: '2.0', id: msg.id, result: {} });
        }
      } catch {}
    }
  });
  boot().catch(() => {});
  process.on('exit', () => {
    if (injector) clearInterval(injector);
    if (server) server.close();
  });
}
