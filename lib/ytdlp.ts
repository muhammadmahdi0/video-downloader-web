import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, chmodSync } from 'node:fs';
import { mkdir, writeFile, readdir, stat, rm, readFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

let ytdlpPromise: Promise<string> | null = null;

export function ffmpegPath(): string | null {
  const candidates = [
    process.env.FFMPEG_PATH,
    path.join(process.cwd(), 'node_modules/@ffmpeg-installer/linux-x64/ffmpeg'),
    '/usr/bin/ffmpeg',
  ].filter(Boolean) as string[];
  for (const c of candidates) if (existsSync(c)) return c;
  return null;
}

export async function ensureYtdlp(): Promise<string> {
  if (ytdlpPromise) return ytdlpPromise;
  ytdlpPromise = (async () => {
    const candidates = [
      process.env.YTDLP_PATH,
      path.join(process.cwd(), 'bin/yt-dlp'),
      path.join(os.tmpdir(), 'yt-dlp'),
    ].filter(Boolean) as string[];
    for (const c of candidates) if (existsSync(c)) return c;
    const dest = path.join(os.tmpdir(), 'yt-dlp');
    const res = await fetch(
      'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux',
      { redirect: 'follow' }
    );
    if (!res.ok || !res.body) throw new Error('Could not download yt-dlp (HTTP ' + res.status + ')');
    await pipeline(Readable.fromWeb(res.body as any), createWriteStream(dest));
    chmodSync(dest, 0o755);
    return dest;
  })();
  return ytdlpPromise;
}

export function validateUrl(raw: string): string {
  const url = new URL(raw.trim());
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only http/https links are supported');
  const host = url.hostname.toLowerCase();
  if (
    host === 'localhost' || host.endsWith('.local') || host === 'metadata.google.internal' ||
    /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host === '0.0.0.0' || host === '::1' ||
    /^169\.254\./.test(host)
  ) throw new Error('This address is not allowed');
  return url.toString();
}

export function isUrl(s: string) {
  return /^https?:\/\/\S+$/i.test(s.trim());
}


export function normalizeCookies(input: string): string {
  const text = input.trim();
  const lines: string[] = [];
  const seen = new Set<string>();
  const push = (domain: string, sub: string, path: string, secure: string, expiry: string, name: string, value: string) => {
    const key = domain + '|' + name;
    if (seen.has(key)) return;
    seen.add(key);
    lines.push([domain, sub, path || '/', secure, expiry || '0', name, value].join('\t'));
  };
  const addWithScopeFix = (domain: string, sub: string, path: string, secure: string, expiry: string, name: string, value: string) => {
    push(domain, sub, path, secure, expiry, name, value);
    // Cookie exports often scope cookies to the exact host (e.g. vimeo.com,
    // includeSubdomains=FALSE), so yt-dlp never sends them to api/player
    // subdomains and Vimeo answers 404. Add a dotted-domain copy.
    const bare = domain.replace(/^\./, '');
    if (/^(vimeo|youtube|google|facebook|instagram|tiktok)\.com$/.test(bare) && !domain.startsWith('.')) {
      push('.' + bare, 'TRUE', path, secure, expiry, name, value);
    }
  };
  if (text.startsWith('[')) {
    try {
      for (const c of JSON.parse(text)) {
        if (!c || !c.name || !c.domain) continue;
        addWithScopeFix(String(c.domain), String(c.domain).startsWith('.') ? 'TRUE' : 'FALSE',
          c.path || '/', c.secure ? 'TRUE' : 'FALSE',
          String(Math.floor(c.expirationDate || 0)), String(c.name), String(c.value ?? ''));
      }
      if (lines.length) return '# Netscape HTTP Cookie File\n' + lines.join('\n') + '\n';
    } catch {}
  }
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || (line.startsWith('#') && !line.startsWith('#HttpOnly_'))) continue;
    const clean = line.replace(/^#HttpOnly_/, '');
    const parts = clean.split('\t');
    if (parts.length >= 7) {
      addWithScopeFix(parts[0], parts[1], parts[2], parts[3], parts[4], parts[5], parts.slice(6).join('\t'));
    }
  }
  return lines.length ? '# Netscape HTTP Cookie File\n' + lines.join('\n') + '\n' : input;
}

async function cookiesFile(cookies?: string): Promise<string | null> {
  if (!cookies || !cookies.trim()) return null;
  const dir = await mkdir(path.join(os.tmpdir(), 'vdw-' + crypto.randomUUID()), { recursive: true }).then(
    () => path.join(os.tmpdir(), 'vdw-' + crypto.randomUUID())
  ).catch(() => os.tmpdir());
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'cookies.txt');
  await writeFile(file, normalizeCookies(cookies), { mode: 0o600 });
  return file;
}

export function runYtdlp(args: string[], timeoutMs = 55000): Promise<{ stdout: string; stderr: string }> {
  return ensureYtdlp().then(
    (bin) =>
      new Promise((resolve, reject) => {
        const child = spawn(bin, args, { env: { ...process.env, HOME: os.tmpdir() } });
        let stdout = '', stderr = '';
        const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('yt-dlp timed out')); }, timeoutMs);
        child.stdout.on('data', (d) => { stdout += d; if (stdout.length > 60_000_000) child.kill('SIGKILL'); });
        child.stderr.on('data', (d) => { stderr += d; });
        child.on('error', (e) => { clearTimeout(timer); reject(e); });
        child.on('close', (code) => {
          clearTimeout(timer);
          if (code === 0) resolve({ stdout, stderr });
          else reject(new Error(cleanError(stderr) || 'yt-dlp exited with code ' + code));
        });
      })
  );
}

export function cleanError(stderr: string) {
  const lines = stderr.split('\n').filter((l) => l.includes('ERROR'));
  return (lines[lines.length - 1] || stderr.trim().split('\n').pop() || '').replace(/^ERROR:\s*/, '').slice(0, 400);
}

function normalizeFormat(f: any) {
  return {
    format_id: String(f.format_id),
    ext: f.ext || '',
    resolution: f.resolution || (f.height ? f.width + 'x' + f.height : f.format_note || ''),
    width: f.width || null, height: f.height || null, fps: f.fps || null,
    vcodec: f.vcodec || 'none', acodec: f.acodec || 'none',
    filesize: f.filesize || f.filesize_approx || null,
    tbr: f.tbr || null, abr: f.abr || null,
    format_note: f.format_note || '',
    language: f.language || null,
  };
}

function normalizeEntry(e: any) {
  return {
    id: e.id || '', title: e.title || 'Untitled',
    url: e.webpage_url || e.url || '',
    uploader: e.uploader || e.channel || e.playlist_uploader || '',
    duration: e.duration || null,
    thumbnail: e.thumbnail || (e.thumbnails && e.thumbnails.length ? e.thumbnails[e.thumbnails.length - 1].url : null),
    view_count: e.view_count || null,
    upload_date: e.upload_date || null,
  };
}


export function vimeoAlternate(raw: string): string | null {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (host === 'vimeo.com' || host === 'www.vimeo.com') {
      const m = u.pathname.match(/^\/(\d+)(?:\/([a-z0-9]+))?\/?$/i);
      if (!m) return null;
      return 'https://player.vimeo.com/video/' + m[1] + (m[2] ? '?h=' + m[2] : '');
    }
    if (host === 'player.vimeo.com') {
      const m = u.pathname.match(/^\/video\/(\d+)\/?$/);
      if (!m) return null;
      const h = u.searchParams.get('h');
      return 'https://vimeo.com/' + m[1] + (h ? '/' + h : '');
    }
  } catch {}
  return null;
}
export function isVimeo(raw: string) {
  try { return /(^|\.)vimeo\.com$/i.test(new URL(raw).hostname); } catch { return false; }
}
export function friendlyError(msg: string, url = '', hadCookies = false): string {
  if (isVimeo(url) && /404/i.test(msg)) {
    return 'Vimeo returned 404 for this video even though it exists \u2014 it is most likely ' +
      'embed-only (it only plays on the course/website that embeds it, e.g. Qlearn). ' +
      'Paste the URL of the page where the video plays into the \u201cEmbedding page URL\u201d ' +
      'field under the search box (or paste that page link directly), then try again.';
  }
  if (isVimeo(url) && hadCookies && /403|logged-in|impersonate|401/i.test(msg)) {
    return 'Vimeo still refused the request even with cookies (' + msg.replace(/^\[vimeo\]\s*\d+:\s*/, '').slice(0, 120) + '). ' +
      'The cookies are probably not a logged-in Vimeo session, expired, or were exported ' +
      'while logged out. Log in on vimeo.com, re-export cookies.txt from that tab, paste it ' +
      'again in More \u2192 Cookies, and retry.';
  }
  if (isVimeo(url) && /403|logged-in|impersonate|401|404/i.test(msg)) {
    return 'Vimeo is blocking this server\'s IP address, so it refuses anonymous downloads. ' +
      'Fix: log in to vimeo.com (a free account works), export a cookies.txt from your browser, ' +
      'paste it in More \u2192 Cookies, then try the link again.';
  }
  if (/sign in to confirm|not a bot|captcha/i.test(msg)) {
    return 'The site is asking the server to prove it is not a bot. ' +
      'Paste logged-in cookies.txt in More \u2192 Cookies and try again.';
  }
  if (/HTTP Error 403/i.test(msg)) {
    return 'The site blocked the server (HTTP 403) \u2014 its IP may be flagged as a data center. ' +
      'Logged-in cookies (More \u2192 Cookies) usually fix this.';
  }
  return msg;
}
function proxyArgs(): string[] {
  return process.env.YTDLP_PROXY ? ['--proxy', process.env.YTDLP_PROXY] : [];
}

export async function fetchInfo(input: string, cookies?: string, referer?: string) {
  const query = input.trim();
  const target = isUrl(query) ? validateUrl(query) : 'ytsearch15:' + query;
  const baseArgs = ['-J', '--flat-playlist', '--no-warnings', '--socket-timeout', '20', ...proxyArgs()];
  if (process.env.YTDLP_INSECURE_TLS === '1') baseArgs.push('--no-check-certificates');
  const cf = await cookiesFile(cookies);
  if (cf) baseArgs.push('--cookies', cf);
  if (referer) baseArgs.push('--referer', validateUrl(referer));
  else if (isVimeo(target)) baseArgs.push('--referer', 'https://vimeo.com/');
  const ff = ffmpegPath();
  if (ff) baseArgs.push('--ffmpeg-location', ff);
  // Vimeo: www links need a logged-in session, the embed (player) form often
  // works anonymously; with cookies the www form is better. Try both.
  const alt = isUrl(query) ? vimeoAlternate(target) : null;
  const attempts = alt
    ? (alt.includes('player.vimeo.com') ? [alt, target] : [target, alt])
    : [target];
  let stdout = '';
  let lastError: any = null;
  for (const attempt of attempts) {
    try {
      ({ stdout } = await runYtdlp([...baseArgs, '--', attempt]));
      lastError = null;
      break;
    } catch (e: any) { lastError = e; }
  }
  if (lastError) throw new Error(friendlyError(lastError.message, target, Boolean(cookies)));
  const data = JSON.parse(stdout);
  if (data.entries && (data._type === 'playlist' || data.entries.length)) {
    const entries = data.entries.filter(Boolean).map(normalizeEntry);
    // A search or a real playlist
    return {
      isPlaylist: true, isSearch: !isUrl(query),
      id: data.id || '', title: data.title || (isUrl(query) ? 'Playlist' : 'Search results'),
      uploader: data.uploader || data.channel || '',
      thumbnail: entries[0]?.thumbnail || null,
      webpage_url: data.webpage_url || query,
      extractor: data.extractor_key || data.extractor || '',
      entries, formats: [], duration: null, referer: referer || null,
      subtitles: [], chapters: [],
    };
  }
  const formats = (data.formats || []).map(normalizeFormat);
  return {
    isPlaylist: false, isSearch: false,
    id: data.id || '', title: data.title || 'Untitled',
    uploader: data.uploader || data.channel || data.creator || '',
    duration: data.duration || null,
    thumbnail: data.thumbnail || null,
    webpage_url: data.webpage_url || query,
    extractor: data.extractor_key || data.extractor || '',
    view_count: data.view_count || null,
    upload_date: data.upload_date || null,
    description: (data.description || '').slice(0, 2000),
    formats,
    subtitles: Object.keys(data.subtitles || {}),
    automatic_captions: Object.keys(data.automatic_captions || {}).slice(0, 30),
    chapters: (data.chapters || []).map((c: any) => ({ title: c.title, start_time: c.start_time, end_time: c.end_time })),
    entries: [], referer: referer || null,
  };
}

export interface DownloadOptions {
  url: string;
  type: 'audio' | 'video' | 'command';
  formatId?: string;
  container?: string;
  title?: string;
  author?: string;
  filenameTemplate?: string;
  embedSubtitles?: boolean;
  subtitleLang?: string;
  embedChapters?: boolean;
  embedMetadata?: boolean;
  embedThumbnail?: boolean;
  sponsorBlock?: 'remove' | 'mark' | '';
  splitByChapters?: boolean;
  cutStart?: string;
  cutEnd?: string;
  commandArgs?: string[];
  cookies?: string;
  customArgs?: string;
  progressive?: boolean;
  noRewrite?: boolean;
  referer?: string;
}

const BLOCKED_FLAGS = [
  '--exec', '--exec-before-download', '--config-location', '--config-locations',
  '--batch-file', '--cookies-from-browser', '--netrc', '--netrc-location',
  '--plugin-dirs', '--ffmpeg-location', '--downloader', '--external-downloader',
  '--print-to-file', '--load-info-json', '--write-info-json', '--cache-dir',
  '--proxy', '--source-address', '--xff', '--impersonate',
];

export function parseCommandArgs(command: string): string[] {
  // shell-like tokenizer (quotes supported), no shell involved
  const tokens: string[] = [];
  let cur = '', quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (/\s/.test(ch)) { if (cur) { tokens.push(cur); cur = ''; } }
    else cur += ch;
  }
  if (cur) tokens.push(cur);
  const args: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === 'yt-dlp' || t === 'youtube-dl') continue;
    if (/^https?:\/\//i.test(t)) continue; // URL comes from the card
    const flag = t.split('=')[0];
    if (BLOCKED_FLAGS.includes(flag)) throw new Error('Flag not allowed on the web version: ' + flag);
    if (flag === '-o' || flag === '--output' || flag === '-P' || flag === '--paths') { i++; continue; }
    if (flag === '--cookies') { i++; continue; }
    args.push(t);
  }
  return args;
}

function sanitizeName(name: string) {
  return name.replace(/[\\/:*?"<>|]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 150) || 'download';
}

export function outputName(opts: DownloadOptions, ext: string) {
  let name = opts.filenameTemplate || '%(title)s';
  name = name
    .replace(/%\(title\)s/g, opts.title || 'download')
    .replace(/%\(uploader\)s/g, opts.author || '')
    .replace(/%\(ext\)s/g, ext)
    .replace(/%\([^)]+\)[a-z]/g, '');
  name = sanitizeName(name.replace(/\.[a-z0-9]{2,5}$/i, ''));
  return name + '.' + ext;
}

export function needsProcessing(opts: DownloadOptions) {
  if (isVimeo(opts.url)) return true;
  if (opts.type === 'command' || opts.splitByChapters || opts.cutStart || opts.cutEnd) return true;
  if (opts.sponsorBlock || opts.embedSubtitles || opts.embedChapters || opts.embedMetadata || opts.embedThumbnail) return true;
  if (opts.container && opts.container !== 'original') return true;
  if (opts.type === 'video' && !opts.progressive) return true;
  if (!opts.formatId) return true;
  return false;
}

export async function buildDownloadArgs(opts: DownloadOptions, outTemplate: string | null) {
  const args: string[] = ['--no-warnings', '--no-playlist', '--socket-timeout', '20', '--retries', '3', '--concurrent-fragments', '8', ...proxyArgs()];
  if (process.env.YTDLP_INSECURE_TLS === '1') args.push('--no-check-certificates');
  const ff = ffmpegPath();
  if (ff) args.push('--ffmpeg-location', ff);
  const cf = await cookiesFile(opts.cookies);
  if (cf) args.push('--cookies', cf);
  if (opts.referer) args.push('--referer', validateUrl(opts.referer));
  else if (isVimeo(opts.url)) args.push('--referer', 'https://vimeo.com/');

  if (opts.type === 'command') {
    args.push(...(opts.commandArgs || []));
  } else if (opts.type === 'audio') {
    if (opts.formatId) args.push('-f', opts.formatId);
    else args.push('-f', 'bestaudio/best');
    if (opts.container && opts.container !== 'original') {
      args.push('-x', '--audio-format', opts.container, '--audio-quality', '0');
    }
  } else {
    const audioSel = opts.container === 'mp4' ? 'bestaudio[ext=m4a]/bestaudio' : 'bestaudio';
    if (opts.formatId) {
      // pair video-only formats with best audio automatically
      args.push('-f', opts.formatId.includes('+') || opts.formatId === 'best' || opts.formatId === 'worst'
        ? opts.formatId
        : opts.formatId + '+(' + audioSel + ')/' + opts.formatId + '/best');
    } else if (opts.container === 'mp4') {
      args.push('-f', 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/bestvideo+bestaudio/best');
    } else args.push('-f', 'bestvideo+bestaudio/best');
    if (opts.container && opts.container !== 'original') args.push('--merge-output-format', opts.container);
  }

  if (opts.embedSubtitles) args.push('--embed-subs', '--sub-langs', (opts.subtitleLang || 'en') + '.*');
  if (opts.embedChapters) args.push('--embed-chapters');
  if (opts.embedMetadata) args.push('--embed-metadata');
  if (opts.embedThumbnail) args.push('--embed-thumbnail');
  if (opts.sponsorBlock === 'remove') args.push('--sponsorblock-remove', 'all');
  if (opts.sponsorBlock === 'mark') args.push('--sponsorblock-mark', 'all');
  if (opts.splitByChapters) args.push('--split-chapters');
  if (opts.cutStart || opts.cutEnd) {
    args.push('--download-sections', '*' + (opts.cutStart || '0') + '-' + (opts.cutEnd || 'inf'), '--force-keyframes-at-cuts');
  }
  if (opts.customArgs && opts.type !== 'command') args.push(...parseCommandArgs(opts.customArgs));
  if (outTemplate) args.push('-o', outTemplate);
  let finalUrl = validateUrl(opts.url);
  if (!opts.noRewrite) {
    const alt = vimeoAlternate(finalUrl);
    if (alt && alt.includes('player.vimeo.com')) finalUrl = alt;
  }
  args.push('--', finalUrl);
  return args;
}

// Minimal stored (uncompressed) ZIP writer for split-by-chapters results
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buf: Buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function zipStore(files: { name: string; data: Buffer }[]): Buffer {
  const chunks: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const crc = crc32(f.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(f.data.length, 18); local.writeUInt32LE(f.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, f.data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8); cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(f.data.length, 20); cen.writeUInt32LE(f.data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28); cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + f.data.length;
  }
  const centralBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, centralBuf, end]);
}

export async function downloadToBuffer(opts: DownloadOptions): Promise<{ data: Buffer; filename: string; contentType: string }> {
  const dir = path.join(os.tmpdir(), 'vdw-dl-' + crypto.randomUUID());
  await mkdir(dir, { recursive: true });
  try {
    const template = opts.splitByChapters
      ? path.join(dir, '%(chapter_number)03d - %(chapter_title)s.%(ext)s')
      : path.join(dir, 'file.%(ext)s');
    try {
      const args = await buildDownloadArgs(opts, template);
      await runYtdlp(args, 290000);
    } catch (e: any) {
      const alt = vimeoAlternate(opts.url);
      if (!alt) throw new Error(friendlyError(e.message, opts.url, Boolean(opts.cookies)));
      try {
        // first attempt used the player form; retry with the www form (or vice versa)
        const retryUrl = opts.url.includes('player.vimeo.com') ? alt : opts.url;
        const args = await buildDownloadArgs({ ...opts, url: retryUrl, noRewrite: true }, template);
        await runYtdlp(args, 290000);
      } catch (e2: any) {
        throw new Error(friendlyError(e2.message, opts.url, Boolean(opts.cookies)));
      }
    }
    const names = (await readdir(dir)).filter((n) => !n.endsWith('.part'));
    if (!names.length) throw new Error('Download produced no file');
    if (names.length > 1 || opts.splitByChapters) {
      const files = [];
      for (const n of names.sort()) files.push({ name: n, data: await readFile(path.join(dir, n)) });
      return { data: zipStore(files), filename: outputName(opts, 'zip'), contentType: 'application/zip' };
    }
    const name = names[0];
    const ext = name.split('.').pop() || 'bin';
    const data = await readFile(path.join(dir, name));
    const types: Record<string, string> = {
      mp4: 'video/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mp3: 'audio/mpeg',
      m4a: 'audio/mp4', opus: 'audio/opus', ogg: 'audio/ogg', flac: 'audio/flac', wav: 'audio/wav',
    };
    return { data, filename: outputName(opts, ext), contentType: types[ext] || 'application/octet-stream' };
  } finally {
    rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function streamDownload(opts: DownloadOptions): Promise<ReadableStream> {
  const bin = await ensureYtdlp();
  const args = await buildDownloadArgs(opts, '-');
  const child = spawn(bin, args, { env: { ...process.env, HOME: os.tmpdir() } });
  let stderr = '';
  child.stderr.on('data', (d) => { stderr += d; });
  return new ReadableStream({
    start(controller) {
      child.stdout.on('data', (chunk) => controller.enqueue(new Uint8Array(chunk)));
      child.stdout.on('end', () => controller.close());
      child.on('error', (e) => controller.error(e));
      child.on('close', (code) => {
        if (code !== 0) {
          try { controller.error(new Error(cleanError(stderr) || 'Download failed')); } catch {}
        }
      });
    },
    cancel() { child.kill('SIGKILL'); },
  });
}

export async function ytdlpVersion() {
  try {
    const { stdout } = await runYtdlp(['--version'], 15000);
    return stdout.trim();
  } catch { return null; }
}
