import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'agy-live-capsule');

try {
  const stat = await fs.lstat(target);
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    throw new Error(`Refusing non-directory or symlink deploy target: ${target}`);
  }
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

await fs.mkdir(target, { recursive: true });
for (const name of ['plugin.json', 'mcp_config.json']) {
  await fs.copyFile(path.join(root, name), path.join(target, name));
}
await fs.cp(path.join(root, 'src'), path.join(target, 'src'), {
  recursive: true,
  filter: (source) => !source.includes('node_modules') && !source.includes('.cache'),
});
console.log(`Deployed agy-live-capsule to ${target}`);
