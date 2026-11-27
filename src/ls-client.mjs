import fs from 'node:fs/promises';
import path from 'node:path';
import { ANTIGRAVITY_DIR } from './config.mjs';

let connection = null;

function isPidAlive(pid) {
  if (!pid || !Number.isInteger(Number(pid))) return false;
  try {
    process.kill(Number(pid), 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

async function probeConnection(address, csrf) {
  try {
    const res = await fetch(`http://${address}/exa.language_server_pb.LanguageServerService/GetUserStatus`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-codeium-csrf-token': csrf },
      body: '{}',
      signal: AbortSignal.timeout(1500),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function envConnection() {
  const address = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  return address && csrf ? { address, csrf } : null;
}

async function discoverDaemonHubConnection() {
  const daemonDir = path.join(ANTIGRAVITY_DIR, 'daemon');
  let names;
  try {
    names = await fs.readdir(daemonDir);
  } catch {
    return null;
  }
  const hubFiles = names.filter((n) => /^hub_\d+\.json$/i.test(n));
  const entries = [];
  for (const name of hubFiles) {
    const fullPath = path.join(daemonDir, name);
    try {
      const [stat, raw] = await Promise.all([fs.stat(fullPath), fs.readFile(fullPath, 'utf8')]);
      const data = JSON.parse(raw);
      if (data?.httpPort && data?.csrfToken) {
        entries.push({ mtimeMs: stat.mtimeMs, pid: data.pid, address: `127.0.0.1:${data.httpPort}`, csrf: data.csrfToken });
      }
    } catch {}
  }
  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  // Try alive PIDs first, then any remaining newest entries
  const ordered = [
    ...entries.filter((e) => isPidAlive(e.pid)),
    ...entries.filter((e) => !isPidAlive(e.pid)),
  ];
  for (const cand of ordered) {
    if (await probeConnection(cand.address, cand.csrf)) {
      return { address: cand.address, csrf: cand.csrf };
    }
  }
  return null;
}

export async function getConnection({ refresh = false } = {}) {
  if (!refresh && connection) return connection;
  const envConn = envConnection();
  if (envConn && (await probeConnection(envConn.address, envConn.csrf))) {
    connection = envConn;
    return connection;
  }
  connection = await discoverDaemonHubConnection();
  return connection;
}

export async function rpc(method, body = {}) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await getConnection({ refresh: attempt > 0 });
    if (!current) throw new Error('Antigravity language server connection unavailable');
    try {
      const response = await fetch(`http://${current.address}/exa.language_server_pb.LanguageServerService/${method}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-codeium-csrf-token': current.csrf },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) throw new Error(`Language server HTTP ${response.status}`);
      return await response.json();
    } catch (error) {
      connection = null;
      if (attempt) throw error;
    }
  }
}

export const retrieveUserQuotaSummary = () => rpc('RetrieveUserQuotaSummary', {});
export const getUserStatus = () => rpc('GetUserStatus', {});
export const getCascadeTrajectory = (cascadeId) => rpc('GetCascadeTrajectory', { cascadeId });
