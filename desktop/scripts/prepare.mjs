// Downloads yt-dlp and copies ffmpeg into src-tauri/bin for bundling.
import { cpSync, existsSync, mkdirSync, rmSync, chmodSync, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const root = path.dirname(desktopDir);
const isWin = process.platform === 'win32';
const isMac = process.platform === 'darwin';

const binDir = path.join(desktopDir, 'src-tauri', 'bin');
rmSync(binDir, { recursive: true, force: true });
mkdirSync(binDir, { recursive: true });

const ytdlpAsset = isWin ? 'yt-dlp.exe' : isMac ? 'yt-dlp_macos' : 'yt-dlp_linux';
const ytdlpDest = path.join(binDir, isWin ? 'yt-dlp.exe' : 'yt-dlp');
const res = await fetch(
  `https://github.com/yt-dlp/yt-dlp/releases/latest/download/${ytdlpAsset}`,
  { redirect: 'follow' }
);
if (!res.ok || !res.body) throw new Error(`yt-dlp download failed: HTTP ${res.status}`);
await pipeline(Readable.fromWeb(res.body), createWriteStream(ytdlpDest));
if (!isWin) chmodSync(ytdlpDest, 0o755);
console.log('yt-dlp prepared:', ytdlpAsset);

const ffmpegPkg = isWin ? 'win32-x64' : isMac ? 'darwin-x64' : 'linux-x64';
const ffmpegSrc = path.join(root, 'node_modules', '@ffmpeg-installer', ffmpegPkg, isWin ? 'ffmpeg.exe' : 'ffmpeg');
if (existsSync(ffmpegSrc)) {
  const dest = path.join(binDir, isWin ? 'ffmpeg.exe' : 'ffmpeg');
  cpSync(ffmpegSrc, dest);
  if (!isWin) chmodSync(dest, 0o755);
  console.log('ffmpeg prepared from', ffmpegPkg);
} else {
  console.warn('ffmpeg not found at', ffmpegSrc);
}
