# Video Downloader (Web)

A web version of the [YTDLnis](https://github.com/deniscerri/ytdlnis) Android app by
Denis Çerri — same Material 3 design and features, running in the browser and
deployable on Vercel. Per the original project's terms, this derivative does not
use the YTDLnis name.

Download audio, video or run custom [yt-dlp](https://github.com/yt-dlp/yt-dlp)
commands on 1000+ websites.

## Features

- **Home** — paste a link or search; result card with one-tap audio/video download,
  search history, incognito mode, quick download
- **Download card** — Audio / Video / Command tabs, title & author editing,
  container choice (mp3, m4a, opus, flac, wav, mp4, mkv, webm), full format list
  with codec and size, embed subtitles/chapters/metadata/thumbnail, SponsorBlock
  (remove or mark), split by chapters (ZIP), cut by timestamps, schedule, save for later
- **Playlists & search results** — select items, bulk type/quality, download all
- **Downloads** — history cards with sorting, Audio/Video/Command filters, search,
  re-download, export
- **Queue** — concurrent downloads with progress, pause/resume, retry,
  saved and scheduled downloads
- **More** — Settings (theme, accent color, defaults, filename template,
  processing, folder, updating, advanced custom arguments), Terminal,
  command templates, observe sources (playlists/channels), cookies support,
  download logs, backup & restore

## How it works

Next.js app. API routes run the official yt-dlp binary (downloaded at install
time, or fetched at runtime as a fallback) plus FFmpeg for merging, converting,
cutting and embedding. All user data (history, queue, settings, cookies) is
stored in the browser's localStorage only.

## Run locally

```bash
npm install
npm run dev
```

## Deploy

Push to GitHub and import the repo in Vercel — no configuration needed.
Note: serverless time limits apply, so very large downloads may time out on
free plans.

## License

GNU GPL v3.0 — see [LICENSE](LICENSE). Original app © Denis Çerri.
Only download content you have the right to download.

### Vimeo 403 errors

Vimeo blocks anonymous downloads from data-center IPs (the
`Got HTTP Error 403 when using impersonate target...` error). The app
automatically retries Vimeo links in both `vimeo.com/<id>` and
`player.vimeo.com/video/<id>` forms, and deploys to the Singapore region.
If Vimeo still blocks the server, log in to vimeo.com (free account),
export a `cookies.txt` from your browser and paste it in **More → Cookies**.
Alternatively set a `YTDLP_PROXY` environment variable (e.g. a residential
proxy) in your Vercel project settings.

## Desktop app

Lightweight Tauri desktop version (Windows / macOS / Linux) — system WebView
and a Rust backend, so it starts fast and uses little RAM. yt-dlp and FFmpeg
are bundled; no server time limits, downloads go to
`~/Downloads/Video Downloader`. Grab installers from the
[GitHub Releases](../../releases), or build locally (needs Rust):

```bash
npm ci --ignore-scripts
cd desktop && npm install && node scripts/prepare.mjs && npx tauri icon build/icon.png && npm run build
```

Pushing a `v*.*.*` tag builds all three platforms in GitHub Actions and
publishes them to a GitHub Release automatically.
