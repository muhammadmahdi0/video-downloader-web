// Builds the Next.js UI as a static export into desktop/dist-frontend.
// API routes are moved aside during the export (desktop uses Rust commands).
import { cpSync, existsSync, renameSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const root = path.dirname(desktopDir);
const apiDir = path.join(root, 'app', 'api');
const apiBak = path.join(root, 'app-api-bak');
const moved = existsSync(apiDir);
if (moved) renameSync(apiDir, apiBak);
try {
  const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, NEXT_EXPORT: '1' },
  });
  if (result.status !== 0) process.exit(result.status || 1);
} finally {
  if (moved && existsSync(apiBak)) renameSync(apiBak, apiDir);
}
const dest = path.join(desktopDir, 'dist-frontend');
rmSync(dest, { recursive: true, force: true });
cpSync(path.join(root, 'out'), dest, { recursive: true });
console.log('frontend prepared:', dest);
