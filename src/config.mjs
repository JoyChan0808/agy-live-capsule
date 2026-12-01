import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PORT = Number(process.env.AGY_CAPSULE_PORT || 18789);
export const HOST = '127.0.0.1';
export const ANTIGRAVITY_DIR = path.join(os.homedir(), '.gemini', 'antigravity');
export const CLI_ANTIGRAVITY_DIR = path.join(os.homedir(), '.gemini', 'antigravity-cli');
export const CACHE_DIR =
  process.env.AGY_CAPSULE_CACHE_DIR ||
  (process.platform === 'win32' && fs.existsSync('E:\\Antigravity')
    ? 'E:\\Antigravity\\cache\\agy-live-capsule'
    : path.join(ANTIGRAVITY_DIR, 'sidecar_data', 'agy-live-capsule'));
export const PROJECT_CACHE_PATH = path.join(CACHE_DIR, 'project-cache.json');
export const CONVERSATIONS_DB = path.join(ANTIGRAVITY_DIR, 'conversation_summaries.db');
export const CLI_CONVERSATIONS_DB = path.join(CLI_ANTIGRAVITY_DIR, 'conversation_summaries.db');
export const CONVERSATION_DB_DIRS = [
  path.join(CLI_ANTIGRAVITY_DIR, 'conversations'),
  path.join(ANTIGRAVITY_DIR, 'conversations'),
];
export const APPDATA_DIR = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
export const DEVTOOLS_PORT_FILE =
  process.platform === 'darwin'
    ? path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity', 'DevToolsActivePort')
    : process.platform === 'linux'
      ? path.join(os.homedir(), '.config', 'Antigravity', 'DevToolsActivePort')
      : path.join(APPDATA_DIR, 'Antigravity', 'DevToolsActivePort');
export const BUNDLE_VERSION = '1.0.10';
