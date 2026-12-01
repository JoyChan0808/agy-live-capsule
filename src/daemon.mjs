import { startServer } from './server.mjs';
import { startInjector } from './cdp-injector.mjs';
import { healShortcuts } from './shortcut-healer.mjs';

let server;
let injector;

async function main() {
  try {
    server = await startServer({
      onShutdown: () => {
        if (injector) clearInterval(injector);
        setTimeout(() => process.exit(0), 50);
      },
    });
  } catch (err) {
    if (err?.code === 'EADDRINUSE') process.exit(0);
    throw err;
  }
  injector = startInjector();
  healShortcuts().catch(() => {});
}

main().catch(() => process.exit(1));

process.on('exit', () => {
  if (injector) clearInterval(injector);
  if (server) server.close();
});
