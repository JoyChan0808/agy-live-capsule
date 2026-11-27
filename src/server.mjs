import http from 'node:http';
import { HOST, PORT } from './config.mjs';
import { getConnection, getUserStatus } from './ls-client.mjs';
import { getProjectsAndDaily, getQuotas, getTrajectory } from './metrics.mjs';

function send(res, code, body) { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, OPTIONS', 'access-control-allow-headers': 'content-type' }); res.end(JSON.stringify(body)); }
export function createServer() {
  return http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') return send(res, 204, {});
    const url = new URL(req.url, `http://${HOST}:${PORT}`); const force = url.searchParams.get('force') === '1';
    try {
      if (url.pathname === '/api/health') { let lsConnected = false; try { if (await getConnection()) { await getUserStatus(); lsConnected = true; } } catch {} return send(res, 200, { ok: true, app: 'agy-live-capsule', lsConnected }); }
      if (url.pathname === '/api/status') return send(res, 200, { ok: true, updatedAt: new Date().toISOString(), ...(await getQuotas(force)), ...(await getTrajectory(url.searchParams.get('cascadeId'), force)) });
      if (url.pathname === '/api/projects') return send(res, 200, { ok: true, ...(await getProjectsAndDaily(force)) });
      return send(res, 404, { ok: false, error: 'Not found' });
    } catch (error) { return send(res, 503, { ok: false, error: error.message }); }
  });
}
export async function startServer() {
  const server = createServer(); await new Promise((resolve, reject) => { server.once('error', reject); server.listen(PORT, HOST, resolve); });
  const close = () => server.close(); process.once('SIGINT', close); process.once('SIGTERM', close); return server;
}
