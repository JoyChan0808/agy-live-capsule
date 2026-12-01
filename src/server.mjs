import http from 'node:http';
import { BUNDLE_VERSION, HOST, PORT } from './config.mjs';
import { getProjectsAndDaily, getQuotas, getTrajectory } from './metrics.mjs';

function send(res, code, body) {
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
  });
  res.end(JSON.stringify(body));
}

export function createServer({ onShutdown } = {}) {
  let server;
  server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return send(res, 204, {});
    const url = new URL(req.url, `http://${HOST}:${PORT}`);
    const force = url.searchParams.get('force') === '1';
    try {
      if (url.pathname === '/api/health') {
        return send(res, 200, { ok: true, app: 'agy-live-capsule', version: BUNDLE_VERSION, pid: process.pid });
      }
      if (url.pathname === '/api/shutdown' && req.method === 'POST') {
        send(res, 200, { ok: true, shuttingDown: true });
        setTimeout(() => {
          try {
            server.close();
          } catch {}
          onShutdown?.();
        }, 20);
        return;
      }
      if (url.pathname === '/api/status') {
        return send(res, 200, {
          ok: true,
          updatedAt: new Date().toISOString(),
          ...(await getQuotas(force)),
          ...(await getTrajectory(url.searchParams.get('cascadeId'), force)),
        });
      }
      if (url.pathname === '/api/projects') {
        return send(res, 200, { ok: true, ...(await getProjectsAndDaily(force)) });
      }
      return send(res, 404, { ok: false, error: 'Not found' });
    } catch (error) {
      return send(res, 503, { ok: false, error: error.message });
    }
  });
  return server;
}

export async function startServer(options = {}) {
  const server = createServer(options);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, HOST, resolve);
  });
  const close = () => server.close();
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
  return server;
}
