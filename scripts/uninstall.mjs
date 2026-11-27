import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const target = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-live-capsule');
await fs.rm(target, { recursive: true, force: true });
console.log(`Removed plugin directory: ${target}`);
console.log('Restart Antigravity to clear the topbar capsule from any open window.');
