import { createWriteStream, existsSync, chmodSync, mkdirSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
const dir = new URL('../bin/', import.meta.url).pathname;
mkdirSync(dir, { recursive: true });
const dest = dir + 'yt-dlp';
if (!existsSync(dest)) {
  try {
    const res = await fetch('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux', { redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error('HTTP ' + res.status);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(dest));
    chmodSync(dest, 0o755);
    console.log('yt-dlp downloaded to bin/yt-dlp');
  } catch (e) {
    console.warn('yt-dlp download skipped (will fetch at runtime):', e.message);
  }
}
