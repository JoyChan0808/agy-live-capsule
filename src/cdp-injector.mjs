import fs from 'node:fs/promises';
import { BUNDLE_VERSION, DEVTOOLS_PORT_FILE, PORT } from './config.mjs';
import { overlayBundleFor } from './overlay-bundle.mjs';

async function targets() {
  const [port] = (await fs.readFile(DEVTOOLS_PORT_FILE, 'utf8')).trim().split(/\r?\n/);
  return fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(2500) }).then((r) => r.json());
}

async function evaluate(wsUrl, expression) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timeout = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      reject(new Error('CDP timeout'));
    }, 3000);
    ws.onopen = () =>
      ws.send(
        JSON.stringify({
          id: 1,
          method: 'Runtime.evaluate',
          params: { expression, returnByValue: true },
        })
      );
    ws.onmessage = (event) => {
      clearTimeout(timeout);
      try {
        ws.close();
      } catch {}
      try {
        resolve(JSON.parse(event.data));
      } catch {
        resolve(null);
      }
    };
    ws.onerror = (err) => {
      clearTimeout(timeout);
      reject(err);
    };
  });
}

export async function injectOnce({ force = false } = {}) {
  const all = await targets();
  const expr = overlayBundleFor(PORT, { version: BUNDLE_VERSION, force });
  const pages = all.filter((t) => t.type === 'page' && /^https:\/\/127\.0\.0\.1:/.test(t.url));
  await Promise.all(pages.map((t) => evaluate(t.webSocketDebuggerUrl, expr).catch(() => {})));
  return pages.length;
}

export function startInjector() {
  injectOnce({ force: true }).catch(() => {});
  return setInterval(() => injectOnce({ force: false }).catch(() => {}), 5000);
}
