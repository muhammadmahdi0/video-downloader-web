'use client';
import React, { useEffect, useRef, useState } from 'react';

/* ---------- helpers ---------- */
const Icon = ({ n, fill, style }: any) => (
  <span className={'material-symbols-rounded' + (fill ? ' fill' : '')} style={style}>{n}</span>
);
function fmtDur(s: any) {
  if (!s && s !== 0) return '';
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(sec).padStart(2, '0');
}
function fmtSpeed(bps: any) {
  if (!bps || bps <= 0) return '';
  return fmtSize(bps) + '/s';
}
function fmtEta(s: any) {
  if (!s || s <= 0 || !isFinite(s)) return '';
  if (s < 60) return Math.round(s) + 's left';
  if (s < 3600) return Math.floor(s / 60) + 'm ' + Math.round(s % 60) + 's left';
  return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm left';
}
function fmtSize(b: any) {
  if (!b) return '';
  const u = ['B', 'KB', 'MB', 'GB']; let i = 0;
  while (b >= 1024 && i < 3) { b /= 1024; i++; }
  return b.toFixed(b >= 100 ? 0 : 1) + ' ' + u[i];
}
function fmtDate(ts: number) {
  return new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
function load(key: string, fallback: any) {
  try { const v = localStorage.getItem('vdw_' + key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function save(key: string, v: any) { try { localStorage.setItem('vdw_' + key, JSON.stringify(v)); } catch {} }

const ACCENTS: any = {
  purple: { dark: ['#d0bcff', '#381e72', '#4a4458', '#eaddff'], light: ['#6750a4', '#ffffff', '#eaddff', '#21005d'] },
  blue: { dark: ['#a8c7fa', '#062e6f', '#0842a0', '#d3e3fd'], light: ['#0b57d0', '#ffffff', '#d3e3fd', '#041e49'] },
  green: { dark: ['#a6d8a8', '#0d3818', '#1e4d2b', '#c4eec5'], light: ['#2e7d32', '#ffffff', '#c8e6c9', '#0d3818'] },
  pink: { dark: ['#ffb0c8', '#5e1132', '#7a2a4a', '#ffd9e3'], light: ['#c2185b', '#ffffff', '#ffd9e3', '#5e1132'] },
  orange: { dark: ['#ffb77c', '#4d2600', '#6b3a0a', '#ffdcc2'], light: ['#e65100', '#ffffff', '#ffe0b2', '#4d2600'] },
  teal: { dark: ['#7fd8d0', '#003734', '#0a4f4a', '#b2f0ea'], light: ['#00796b', '#ffffff', '#b2dfdb', '#003734'] },
};


/* Desktop (Tauri) bridge: same UI, native Rust backend instead of /api routes */
const isTauri = () => typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__);
async function tauriInvoke(cmd: string, args?: any) {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke(cmd, args);
}
async function pickDownloadFolder() {
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ directory: true, multiple: false, title: 'Choose download folder' });
  return typeof picked === 'string' ? picked : null;
}
async function fetchHealth() {
  if (isTauri()) return tauriInvoke('health');
  return (await fetch('/api/health')).json();
}

const DEFAULT_SETTINGS = {
  theme: 'dark', accent: 'purple', incognito: false,
  defaultType: 'video', audioContainer: 'mp3', videoContainer: 'mp4',
  concurrent: 2, filenameTemplate: '%(title)s', quickDownload: false, quickType: 'video',
  customArgs: '', cookies: '', downloadFolder: '',
  embedSubtitles: false, embedMetadata: true, embedThumbnail: false, embedChapters: false,
  sponsorBlock: '', saveThumbnail: false, subtitleLang: 'en',
  defaultCommand: '-f "bestvideo+bestaudio/best" --embed-thumbnail',
};

/* ---------- main ---------- */
export default function Home() {
  const [tab, setTab] = useState('home');
  const [loaded, setLoaded] = useState(false);
  const [settings, setSettings] = useState<any>(DEFAULT_SETTINGS);
  const [history, setHistory] = useState<any[]>([]);
  const [queue, setQueue] = useState<any[]>([]);
  const [templates, setTemplates] = useState<any[]>([
    { id: 't1', name: 'Best video + thumbnail', command: '-f "bestvideo+bestaudio/best" --embed-thumbnail' },
    { id: 't2', name: 'Audio MP3', command: '-x --audio-format mp3 --embed-thumbnail --embed-metadata' },
    { id: 't3', name: '720p MP4', command: '-f "bestvideo[height<=720]+bestaudio/best[height<=720]" --merge-output-format mp4' },
  ]);
  const [observe, setObserve] = useState<any[]>([]);
  const [logs, setLogs] = useState<any[]>([]);
  const [searchHistory, setSearchHistory] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [info, setInfo] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [sheet, setSheet] = useState<any>(null); // {info, type} | {playlist: info}
  const [snack, setSnack] = useState('');
  const [update, setUpdate] = useState<any>(null); // {version, url} when a newer desktop release exists
  const [updateState, setUpdateState] = useState<any>({ phase: 'idle', percent: 0, error: '' });
  const [moreView, setMoreView] = useState('main');
  const [settingsView, setSettingsView] = useState('main');
  const abortRef = useRef<any>({});
  const queueRef = useRef<any[]>([]);
  queueRef.current = queue;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const showSnack = (msg: string) => { setSnack(msg); setTimeout(() => setSnack(''), msg.length > 90 ? 9000 : 4200); };
  const addLog = (msg: string) => {
    if (settingsRef.current.incognito) return;
    setLogs((l) => [{ id: uid(), time: Date.now(), msg }, ...l].slice(0, 200));
  };

  /* persistence */
  useEffect(() => {
    setSettings({ ...DEFAULT_SETTINGS, ...load('settings', {}) });
    setHistory(load('history', []));
    setQueue(load('queue', []).map((q: any) => q.status === 'running' ? { ...q, status: 'paused', progress: 0 } : q));
    setTemplates(load('templates', templates));
    setObserve(load('observe', []));
    setLogs(load('logs', []));
    setSearchHistory(load('searchHistory', []));
    const params = new URLSearchParams(location.search);
    const shared = params.get('url') || params.get('text');
    if (shared) setQuery(shared);
    setLoaded(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  /* desktop: auto-check for a newer release on open */
  useEffect(() => {
    if (!isTauri()) return;
    (async () => {
      try {
        const { getVersion } = await import('@tauri-apps/api/app');
        const current = await getVersion();
        const res = await fetch('https://api.github.com/repos/muhammadmahdi0/video-downloader-web/releases/latest');
        if (!res.ok) return;
        const rel = await res.json();
        const latest = String(rel.tag_name || '').replace(/^v/, '');
        if (!latest) return;
        const newer = latest.split('.').map(Number);
        const mine = current.split('.').map(Number);
        const isNewer = newer.some((n: number, i: number) => n > (mine[i] || 0) &&
          newer.slice(0, i).every((m: number, j: number) => m === (mine[j] || 0)));
        if (!isNewer) return;
        if (localStorage.getItem('vdw-update-dismissed') === latest) return;
        const ua = navigator.userAgent;
        const want = /Windows/.test(ua) ? 'setup.exe' : /Mac/.test(ua) ? '.app.tar.gz' : '.AppImage';
        const asset = (rel.assets || []).find((a: any) => a.name.endsWith(want));
        setUpdate({ version: latest, url: asset?.browser_download_url || rel.html_url });
      } catch { /* offline or rate-limited: stay silent */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (loaded) save('settings', settings); }, [settings, loaded]);
  useEffect(() => { if (loaded) save('history', history); }, [history, loaded]);
  useEffect(() => { if (loaded) save('queue', queue); }, [queue, loaded]);
  useEffect(() => { if (loaded) save('templates', templates); }, [templates, loaded]);
  useEffect(() => { if (loaded) save('observe', observe); }, [observe, loaded]);
  useEffect(() => { if (loaded) save('logs', logs); }, [logs, loaded]);
  useEffect(() => { if (loaded) save('searchHistory', searchHistory); }, [searchHistory, loaded]);

  /* theme */
  useEffect(() => {
    const apply = () => {
      const dark = settings.theme === 'dark' || (settings.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      const a = (ACCENTS[settings.accent] || ACCENTS.purple)[dark ? 'dark' : 'light'];
      const r = document.documentElement.style;
      r.setProperty('--primary', a[0]); r.setProperty('--on-primary', a[1]);
      r.setProperty('--primary-container', a[2]); r.setProperty('--secondary-container', a[2]);
      r.setProperty('--on-primary-container', a[3]);
    };
    apply();
    const mq = matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings.theme, settings.accent]);

  /* ---------- fetching ---------- */
  async function fetchInfo(input: string, referer?: string) {
    if (isTauri()) {
      return tauriInvoke('fetch_info', {
        input, cookies: settingsRef.current.cookies || null, referer: referer || null,
      });
    }
    const res = await fetch('/api/info', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: input, cookies: settingsRef.current.cookies || undefined, referer: referer || undefined }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Failed to fetch data');
    return data;
  }

  async function submitSearch(input?: string, referer?: string) {
    const q = (input ?? query).trim();
    if (!q) return;
    setQuery(q);
    if (!settings.incognito) setSearchHistory((h) => [q, ...h.filter((x) => x !== q)].slice(0, 20));
    setLoading(true); setInfo(null);
    try {
      const data = await fetchInfo(q, referer);
      setInfo(data);
      addLog('Fetched data: ' + data.title);
      if (settings.quickDownload && !data.isPlaylist && /^https?:\/\//.test(q)) {
        enqueue({
          url: data.webpage_url, title: data.title, author: data.uploader, thumbnail: data.thumbnail,
          duration: data.duration, type: settings.quickType,
          container: settings.quickType === 'audio' ? settings.audioContainer : settings.videoContainer,
        });
        showSnack('Quick download started');
      }
    } catch (e: any) {
      showSnack(e.message);
      addLog('Fetch failed: ' + q + ' — ' + e.message);
    } finally { setLoading(false); }
  }

  async function openEntry(entry: any) {
    setLoading(true);
    try {
      const data = await fetchInfo(entry.url);
      if (data.isPlaylist) { setInfo(data); setTab('home'); }
      else setSheet({ info: data, type: settings.defaultType });
    } catch (e: any) { showSnack(e.message); }
    finally { setLoading(false); }
  }

  /* ---------- download engine ---------- */
  function enqueue(opts: any, when: 'now' | 'saved' | 'scheduled' = 'now', scheduledAt?: number) {
    const item = {
      id: uid(), status: when === 'now' ? 'queued' : when, progress: 0,
      date: Date.now(), scheduledAt: scheduledAt || null,
      filenameTemplate: settingsRef.current.filenameTemplate,
      customArgs: settingsRef.current.customArgs || undefined,
      ...opts,
    };
    setQueue((q) => [item, ...q]);
    addLog('Queued (' + item.type + '): ' + item.title);
    return item;
  }

  async function runDownload(item: any) {
    const ctrl = new AbortController();
    abortRef.current[item.id] = ctrl;
    setQueue((q) => q.map((x) => x.id === item.id ? { ...x, status: 'running', progress: 0, speed: 0, eta: 0, error: '' } : x));
    try {
      if (isTauri()) {
        const { listen } = await import('@tauri-apps/api/event');
        const unlisten = await listen('download-progress', (e: any) => {
          if (e.payload?.id !== item.id) return;
          setQueue((q) => q.map((x) => x.id === item.id
            ? { ...x, progress: e.payload.percent || 0, received: e.payload.received,
                speed: e.payload.speed || 0, eta: e.payload.eta || 0 } : x));
        });
        abortRef.current[item.id] = { abort: () => { tauriInvoke('cancel_download', { id: item.id }).catch(() => {}); } };
        try {
          const result: any = await tauriInvoke('download', {
            id: item.id,
            opts: { ...item, cookies: settingsRef.current.cookies || undefined,
              downloadFolder: settingsRef.current.downloadFolder || undefined },
          });
          setQueue((q) => q.filter((x) => x.id !== item.id));
          if (!settingsRef.current.incognito) {
            setHistory((h) => [{
              id: uid(), title: item.title, author: item.author, thumbnail: item.thumbnail,
              duration: item.duration, date: Date.now(), type: item.type, url: item.url,
              formatLabel: item.formatLabel || item.container || '', opts: { ...item, id: undefined, status: undefined },
            }, ...h].slice(0, 500));
          }
          addLog('Downloaded: ' + result.filename);
          showSnack('Downloaded to ' + result.path);
        } finally { unlisten(); }
        return;
      }
      const res = await fetch('/api/download', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctrl.signal,
        body: JSON.stringify({ ...item, cookies: settingsRef.current.cookies || undefined }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error || 'Download failed (HTTP ' + res.status + ')');
      }
      const total = Number(res.headers.get('Content-Length') || 0);
      const disp = res.headers.get('Content-Disposition') || '';
      const m = disp.match(/filename\*=UTF-8''([^;]+)/);
      const filename = m ? decodeURIComponent(m[1]) : (item.title || 'download');
      const reader = res.body!.getReader();
      const chunks: any[] = []; let received = 0;
      let lastTime = Date.now(); let lastReceived = 0; let speed = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value); received += value.length;
        const now = Date.now();
        if (now - lastTime >= 500) {
          speed = (received - lastReceived) / ((now - lastTime) / 1000);
          lastTime = now; lastReceived = received;
        }
        const pct = total ? Math.round((received / total) * 100) : 0;
        const eta = total && speed > 0 ? (total - received) / speed : 0;
        setQueue((q) => q.map((x) => x.id === item.id ? { ...x, progress: pct, received, speed, eta } : x));
      }
      const blob = new Blob(chunks);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      if (settingsRef.current.saveThumbnail && item.thumbnail) {
        const t = document.createElement('a');
        t.href = item.thumbnail; t.download = (item.title || 'thumbnail') + '.jpg'; t.target = '_blank';
        document.body.appendChild(t); t.click(); t.remove();
      }
      setQueue((q) => q.filter((x) => x.id !== item.id));
      if (!settingsRef.current.incognito) {
        setHistory((h) => [{
          id: uid(), title: item.title, author: item.author, thumbnail: item.thumbnail,
          duration: item.duration, date: Date.now(), type: item.type, url: item.url,
          formatLabel: item.formatLabel || item.container || '', opts: { ...item, id: undefined, status: undefined },
        }, ...h].slice(0, 500));
      }
      addLog('Downloaded: ' + filename);
      showSnack('Downloaded: ' + filename);
    } catch (e: any) {
      if (e.name === 'AbortError' || String(e).includes('cancelled')) return; // pause/cancel handled by caller
      setQueue((q) => q.map((x) => x.id === item.id ? { ...x, status: 'failed', error: e.message, progress: 0 } : x));
      addLog('Download failed: ' + item.title + ' — ' + e.message);
      showSnack('Download failed: ' + e.message);
    } finally {
      delete abortRef.current[item.id];
    }
  }

  /* queue processor + scheduler */
  useEffect(() => {
    if (!loaded) return;
    const running = queue.filter((q) => q.status === 'running').length;
    const next = queue.filter((q) => q.status === 'queued').slice(-Math.max(0, settings.concurrent - running));
    next.forEach((item) => { if (!abortRef.current[item.id]) runDownload(item); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queue, loaded, settings.concurrent]);

  useEffect(() => {
    const t = setInterval(() => {
      setQueue((q) => q.map((x) =>
        x.status === 'scheduled' && x.scheduledAt && x.scheduledAt <= Date.now()
          ? { ...x, status: 'queued' } : x));
    }, 15000);
    return () => clearInterval(t);
  }, []);

  const queueAction = (item: any, action: string) => {
    if (action === 'pause') {
      abortRef.current[item.id]?.abort();
      setQueue((q) => q.map((x) => x.id === item.id ? { ...x, status: 'paused', progress: 0 } : x));
    } else if (action === 'resume' || action === 'retry' || action === 'start') {
      setQueue((q) => q.map((x) => x.id === item.id ? { ...x, status: 'queued', error: '' } : x));
    } else if (action === 'cancel' || action === 'delete') {
      abortRef.current[item.id]?.abort();
      setQueue((q) => q.filter((x) => x.id !== item.id));
    }
  };

  const runningCount = queue.filter((q) => q.status === 'running' || q.status === 'queued').length;

  return (
    <div className="app">
      <div className="main">
        {update && (
          <div style={{
            display: 'flex', alignItems: 'center', gap: 12, margin: '14px 16px 0',
            padding: '12px 16px', borderRadius: 16, background: 'var(--primary-container)',
            color: 'var(--on-primary-container)', fontSize: 14.5,
          }}>
            <Icon n="system_update" style={{ fontSize: 24 }} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>Update available: v{update.version}</b>
              <div style={{ opacity: 0.85 }}>
                {updateState.phase === 'downloading'
                  ? 'Downloading update… ' + updateState.percent + '%'
                  : updateState.phase === 'installing'
                    ? 'Installing… the app will restart by itself.'
                    : updateState.phase === 'error'
                      ? 'Update failed: ' + updateState.error
                      : 'It will download and install inside the app, then restart.'}
              </div>
              {updateState.phase === 'downloading' && (
                <div className="progress" style={{ marginTop: 8 }}>
                  <div style={{ width: updateState.percent + '%' }} /></div>
              )}
            </div>
            {updateState.phase === 'idle' && (
              <button className="text-btn" style={{ fontWeight: 600 }} onClick={async () => {
                setUpdateState({ phase: 'downloading', percent: 0, error: '' });
                const { listen } = await import('@tauri-apps/api/event');
                const unlisten = await listen('update-progress', (e: any) => {
                  const percent = e.payload?.percent || 0;
                  setUpdateState({ phase: percent >= 100 ? 'installing' : 'downloading', percent, error: '' });
                });
                try {
                  await tauriInvoke('download_and_install_update', { url: update.url });
                  setUpdateState({ phase: 'installing', percent: 100, error: '' });
                } catch (e: any) {
                  setUpdateState({ phase: 'error', percent: 0, error: String(e) });
                } finally { unlisten(); }
              }}>
                Update now
              </button>
            )}
            {updateState.phase === 'error' && (
              <button className="text-btn" style={{ fontWeight: 600 }}
                onClick={() => tauriInvoke('open_url', { url: update.url }).catch(() => {})}>
                Download in browser
              </button>
            )}
            {updateState.phase !== 'downloading' && updateState.phase !== 'installing' && (
              <button className="icon-btn" aria-label="Dismiss update"
                onClick={() => { localStorage.setItem('vdw-update-dismissed', update.version); setUpdate(null); }}>
                <Icon n="close" />
              </button>
            )}
          </div>
        )}
        {tab === 'home' && (
          <HomeTab query={query} setQuery={setQuery} info={info} loading={loading}
            submitSearch={submitSearch} setSheet={setSheet} settings={settings} setSettings={setSettings}
            searchHistory={searchHistory} setSearchHistory={setSearchHistory} openEntry={openEntry}
            showSnack={showSnack} goMore={(v: string) => { setTab('more'); setMoreView(v); }} />
        )}
        {tab === 'downloads' && (
          <DownloadsTab history={history} setHistory={setHistory} enqueue={enqueue}
            openEntry={openEntry} showSnack={showSnack} goQueue={() => setTab('queue')} />
        )}
        {tab === 'queue' && (
          <QueueTab queue={queue} queueAction={queueAction} setQueue={setQueue} />
        )}
        {tab === 'more' && (
          <MoreTab view={moreView} setView={setMoreView} settings={settings} setSettings={setSettings}
            settingsView={settingsView} setSettingsView={setSettingsView}
            templates={templates} setTemplates={setTemplates}
            observe={observe} setObserve={setObserve} fetchInfo={fetchInfo} enqueue={enqueue}
            logs={logs} setLogs={setLogs} showSnack={showSnack} addLog={addLog}
            history={history} setHistory={setHistory} queue={queue} setQueue={setQueue}
            searchHistory={searchHistory} setSearchHistory={setSearchHistory}
            goQueue={() => setTab('queue')} />
        )}
      </div>

      {sheet && !sheet.playlist && (
        <DownloadSheet info={sheet.info} initialType={sheet.type} settings={settings} templates={templates}
          onClose={() => setSheet(null)}
          onDownload={(opts: any, when: any, at: any) => {
            enqueue(opts, when, at); setSheet(null);
            showSnack(when === 'saved' ? 'Saved for later' : when === 'scheduled' ? 'Download scheduled' : 'Download queued');
            if (when === 'now') setTab('queue');
          }} />
      )}
      {sheet && sheet.playlist && (
        <PlaylistSheet info={sheet.playlist} settings={settings} onClose={() => setSheet(null)}
          openEntry={(e: any) => { setSheet(null); openEntry(e); }}
          onDownloadAll={(items: any[]) => {
            items.forEach((o) => enqueue(o)); setSheet(null); setTab('queue');
            showSnack(items.length + ' downloads queued');
          }} />
      )}
      {loading && tab !== 'home' && (
        <div className="snackbar"><span className="spinner" style={{ display: 'inline-block', verticalAlign: -6, marginRight: 10 }} />Fetching data…</div>
      )}
      {snack && <div className="snackbar">{snack}</div>}

      <nav className="bottom-nav"><div className="bottom-nav-inner">
        {[
          ['home', 'home', 'Home'], ['downloads', 'download', 'Downloads'],
          ['queue', 'downloading', 'Queue'], ['more', 'more_horiz', 'More'],
        ].map(([key, icon, label]) => (
          <button key={key} className={'nav-item' + (tab === key ? ' active' : '')}
            onClick={() => { setTab(key); if (key === 'more') { setMoreView('main'); setSettingsView('main'); } }}>
            <span className="pill"><Icon n={icon} fill={tab === key} /></span>
            {label}
            {key === 'queue' && runningCount > 0 && <span className="nav-badge">{runningCount}</span>}
          </button>
        ))}
      </div></nav>
    </div>
  );
}

/* ---------- Home ---------- */
function HomeTab({ query, setQuery, info, loading, submitSearch, setSheet, settings, setSettings, searchHistory, setSearchHistory, openEntry, showSnack, goMore }: any) {
  const [menu, setMenu] = useState(false);
  const [referer, setReferer] = useState('');
  const [showReferer, setShowReferer] = useState(false);
  const paste = async () => {
    try { const t = await navigator.clipboard.readText(); if (t) { setQuery(t); submitSearch(t); } }
    catch { showSnack('Clipboard access denied — paste the link manually'); }
  };
  return (
    <div>
      <div className="topbar">
        <h1>Video Downloader</h1>
        <div className="rel">
          <button className="icon-btn" onClick={() => setMenu(!menu)} aria-label="Menu"><Icon n="more_vert" /></button>
          {menu && (
            <div className="menu-pop" onClick={() => setMenu(false)}>
              <button onClick={paste}><Icon n="content_paste" />Paste link</button>
              <button onClick={() => setSettings({ ...settings, incognito: !settings.incognito })}>
                <Icon n="visibility_off" />Incognito mode {settings.incognito ? '· On' : '· Off'}
              </button>
              <button onClick={() => goMore('terminal')}><Icon n="terminal" />Terminal</button>
              <button onClick={() => goMore('settings')}><Icon n="settings" />Settings</button>
            </div>
          )}
        </div>
      </div>

      <form className="search-pill" onSubmit={(e) => { e.preventDefault(); submitSearch(undefined, referer || undefined); }}>
        <Icon n="search" />
        <input value={query} onChange={(e) => setQuery(e.target.value)}
          placeholder="Search or insert URL" inputMode="url" autoComplete="off" />
        {query
          ? <button type="button" className="icon-btn" onClick={() => setQuery('')} aria-label="Clear"><Icon n="close" /></button>
          : <button type="button" className="icon-btn" onClick={paste} aria-label="Paste"><Icon n="content_paste" /></button>}
        <button className="search-go" disabled={loading || !query.trim()}>
          {loading ? 'Loading…' : 'Go'}
        </button>
      </form>

      {(showReferer || /vimeo\.com/.test(query)) && (
        <div className="field">
          <label>Embedding page URL (for embed-only videos, e.g. course pages)</label>
          <input value={referer} onChange={(e) => setReferer(e.target.value)}
            placeholder="https://example.com/course/lesson-1" inputMode="url" />
        </div>
      )}
      {!showReferer && !/vimeo\.com/.test(query) && (
        <button className="text-btn" style={{ marginTop: -12 }} onClick={() => setShowReferer(true)}>
          Embed-only video? Add embedding page URL</button>
      )}
      {loading && <div className="loading-row"><span className="spinner" />Fetching data with yt-dlp…</div>}

      {info && !info.isPlaylist && (
        <div>
          <div className="media-card" onClick={() => setSheet({ info, type: settings.defaultType })}>
            {info.thumbnail && <img className="thumb" src={info.thumbnail} alt="" />}
            <div className="scrim" />
            <div className="card-title">{info.title}</div>
            {info.uploader && <div className="card-author" style={{ top: 'auto', bottom: 52 }}>{info.uploader}</div>}
            <div className="card-duration">{fmtDur(info.duration)}</div>
            <div className="card-actions" onClick={(e) => e.stopPropagation()}>
              <button className="square-btn" aria-label="Download audio" onClick={() => setSheet({ info, type: 'audio' })}><Icon n="music_note" /></button>
              <button className="square-btn" aria-label="Download video" onClick={() => setSheet({ info, type: 'video' })}><Icon n="videocam" /></button>
            </div>
          </div>
          <div className="chips">
            {info.extractor && <span className="chip"><Icon n="public" />{info.extractor}</span>}
            {info.view_count != null && <span className="chip"><Icon n="visibility" />{Number(info.view_count).toLocaleString()} views</span>}
            <button className="chip" onClick={() => setSheet({ info, type: 'command' })}><Icon n="terminal" />Command</button>
            <button className="chip" onClick={() => { navigator.clipboard.writeText(info.webpage_url); showSnack('Link copied'); }}><Icon n="content_copy" />Copy link</button>
            <a className="chip" href={info.webpage_url} target="_blank" rel="noreferrer" style={{ textDecoration: 'none' }}><Icon n="open_in_new" />Open original</a>
          </div>
          {info.description && <p style={{ color: 'var(--muted)', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{info.description}</p>}
        </div>
      )}

      {info && info.isPlaylist && (
        <div>
          <div className="topbar" style={{ paddingTop: 0 }}>
            <h1 style={{ fontSize: 24 }}>{info.title}</h1>
            <button className="filled-btn" onClick={() => setSheet({ playlist: info })}>
              <Icon n="download" />Download
            </button>
          </div>
          <p style={{ color: 'var(--muted)', marginTop: 0 }}>
            {info.entries.length} items{info.uploader ? ' · ' + info.uploader : ''}
          </p>
          {info.entries.map((e: any, i: number) => (
            <button key={i} className="entry" onClick={() => openEntry(e)}>
              <span className="entry-thumb">
                {e.thumbnail && <img src={e.thumbnail} alt="" loading="lazy" />}
                {e.duration ? <span className="entry-dur">{fmtDur(e.duration)}</span> : null}
              </span>
              <span className="entry-title" style={{ flex: 1 }}>{e.title}
                {e.uploader && <span style={{ display: 'block', color: 'var(--muted)', fontSize: 13.5, fontWeight: 400 }}>{e.uploader}</span>}
              </span>
              <Icon n="videocam" style={{ color: 'var(--muted)', fontSize: 26 }} />
            </button>
          ))}
        </div>
      )}

      {!info && !loading && searchHistory.length > 0 && (
        <div>
          <div className="section-label">Search history</div>
          {searchHistory.map((h: string, i: number) => (
            <button key={i} className="history-chip" onClick={() => submitSearch(h)}>
              <Icon n="history" /><span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{h}</span>
            </button>
          ))}
          <button className="text-btn" onClick={() => setSearchHistory([])}>Clear search history</button>
        </div>
      )}
      {!info && !loading && searchHistory.length === 0 && (
        <div className="empty">
          <Icon n="download_for_offline" />
          <p>Paste a link from YouTube, Instagram, TikTok,<br />X, Facebook and 1000+ other websites</p>
        </div>
      )}
    </div>
  );
}

/* ---------- Download sheet ---------- */
function DownloadSheet({ info, initialType, settings, templates, onClose, onDownload }: any) {
  const [type, setType] = useState(initialType || 'video');
  const [title, setTitle] = useState(info.title || '');
  const [author, setAuthor] = useState(info.uploader || '');
  const [container, setContainer] = useState(
    (initialType === 'audio' ? settings.audioContainer : settings.videoContainer) || 'original');
  const [formatId, setFormatId] = useState<string>('');
  const [command, setCommand] = useState(settings.defaultCommand || '');
  const [embedSubs, setEmbedSubs] = useState(settings.embedSubtitles);
  const [embedChapters, setEmbedChapters] = useState(settings.embedChapters);
  const [embedMetadata, setEmbedMetadata] = useState(settings.embedMetadata);
  const [embedThumb, setEmbedThumb] = useState(settings.embedThumbnail);
  const [sponsor, setSponsor] = useState(settings.sponsorBlock || '');
  const [split, setSplit] = useState(false);
  const [cut, setCut] = useState(false);
  const [cutStart, setCutStart] = useState('');
  const [cutEnd, setCutEnd] = useState('');
  const [schedule, setSchedule] = useState('');
  const [showSchedule, setShowSchedule] = useState(false);
  const [freeSpace, setFreeSpace] = useState('');

  useEffect(() => {
    setContainer(type === 'audio' ? settings.audioContainer : settings.videoContainer);
    setFormatId('');
  }, [type]); // eslint-disable-line
  useEffect(() => {
    (navigator as any).storage?.estimate?.().then((e: any) => {
      if (e?.quota) setFreeSpace('Free space: ' + fmtSize(e.quota - (e.usage || 0)));
    }).catch(() => {});
  }, []);

  const videoFormats = (info.formats || [])
    .filter((f: any) => f.vcodec && f.vcodec !== 'none')
    .sort((a: any, b: any) => (b.height || 0) - (a.height || 0) || (b.tbr || 0) - (a.tbr || 0));
  const audioFormats = (info.formats || [])
    .filter((f: any) => (!f.vcodec || f.vcodec === 'none') && f.acodec && f.acodec !== 'none')
    .sort((a: any, b: any) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0));
  const formats = type === 'audio' ? audioFormats : videoFormats;
  const selected = formats.find((f: any) => f.format_id === formatId);

  const buildOpts = () => ({
    url: info.webpage_url, title, author, thumbnail: info.thumbnail, duration: info.duration,
    type,
    formatId: type === 'command' ? undefined : (formatId || undefined),
    progressive: selected ? Boolean(selected.acodec && selected.acodec !== 'none') : false,
    ext: selected?.ext,
    container: type === 'command' ? undefined : container,
    command: type === 'command' ? command : undefined,
    embedSubtitles: embedSubs, subtitleLang: settings.subtitleLang,
    embedChapters, embedMetadata, embedThumbnail: embedThumb,
    sponsorBlock: sponsor, splitByChapters: split,
    cutStart: cut ? cutStart : '', cutEnd: cut ? cutEnd : '',
    referer: info.referer || undefined,
    formatLabel: type === 'command' ? 'Command'
      : selected ? (type === 'audio' ? (selected.abr ? Math.round(selected.abr) + ' kbps' : selected.ext) : (selected.height ? selected.height + 'p' : selected.resolution))
      : 'Best quality',
  });

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />
        {info.thumbnail && (
          <div style={{ borderRadius: 20, overflow: 'hidden', marginBottom: 16, background: '#000' }}>
            <img src={info.thumbnail} alt="" style={{ width: '100%', maxHeight: 260, objectFit: 'cover', display: 'block' }} />
          </div>
        )}
        <div className="sheet-head">
          <div style={{ flex: 1 }}>
            <h2>Download</h2>
            <div className="sub">Adjust Download</div>
          </div>
          <button className="tonal-circle" aria-label="Save for later" title="Save for later"
            onClick={() => onDownload(buildOpts(), 'saved')}><Icon n="bookmark" /></button>
          <button className="tonal-circle" aria-label="Schedule" title="Schedule"
            onClick={() => setShowSchedule(!showSchedule)}><Icon n="schedule" /></button>
          <button className="filled-btn"
            onClick={() => schedule
              ? onDownload(buildOpts(), 'scheduled', new Date(schedule).getTime())
              : onDownload(buildOpts(), 'now')}>
            <Icon n="download" />{schedule ? 'Schedule' : 'Download'}
          </button>
        </div>
        {showSchedule && (
          <div className="field" style={{ marginTop: 14 }}>
            <label>Schedule for</label>
            <input type="datetime-local" value={schedule} onChange={(e) => setSchedule(e.target.value)} />
          </div>
        )}

        <div className="tabs">
          {[['audio', 'Audio'], ['video', 'Video'], ['command', 'Command']].map(([k, label]) => (
            <button key={k} className={'tab' + (type === k ? ' active' : '')} onClick={() => setType(k)}>{label}</button>
          ))}
        </div>

        <div className="field"><label>Title</label>
          <input value={title} onChange={(e) => setTitle(e.target.value)} /></div>
        <div className="field-row">
          <div className="field"><label>Author</label>
            <input value={author} onChange={(e) => setAuthor(e.target.value)} /></div>
          {type !== 'command' && (
            <div className="field"><label>Container</label>
              <select value={container} onChange={(e) => setContainer(e.target.value)}>
                <option value="original">Original</option>
                {(type === 'audio' ? ['mp3', 'm4a', 'opus', 'ogg', 'flac', 'wav'] : ['mp4', 'mkv', 'webm'])
                  .map((c) => <option key={c} value={c}>{c}</option>)}
              </select></div>
          )}
        </div>

        {type !== 'command' && (
          <>
            <div className="section-label">{type === 'audio' ? 'Audio Quality' : 'Video Quality'}</div>
            <button className={'format-item' + (!formatId ? ' selected' : '')} onClick={() => setFormatId('')}>
              <span className="ext-badge">{type === 'audio' ? '♪' : 'HD'}</span>
              <span className="format-main">
                <span className="format-res">Best Quality</span>
                <span className="badges"><span className="badge">Recommended</span></span>
              </span>
              {!formatId && <Icon n="check_circle" fill style={{ color: 'var(--primary)', fontSize: 26 }} />}
            </button>
            {formats.map((f: any) => (
              <button key={f.format_id} className={'format-item' + (formatId === f.format_id ? ' selected' : '')}
                onClick={() => setFormatId(f.format_id)}>
                <span className="ext-badge">{f.ext}</span>
                <span className="format-main">
                  <span className="format-res">
                    {type === 'audio'
                      ? ((f.abr || f.tbr || 0) >= 160 ? 'HIGH AUDIO' : (f.abr || f.tbr || 0) >= 80 ? 'MEDIUM AUDIO' : 'LOW AUDIO')
                      : (f.height ? f.height + 'P' : f.resolution || f.format_note)}
                  </span>
                  <span className="badges">
                    <span className="badge">{type === 'audio' ? f.acodec : String(f.vcodec).split('.')[0]}</span>
                    {f.fps ? <span className="badge">{Math.round(f.fps)} fps</span> : null}
                    {f.filesize ? <span className="badge size">{fmtSize(f.filesize)}</span> : null}
                    {f.acodec && f.acodec !== 'none' && type === 'video' ? <span className="badge">+ audio</span> : null}
                  </span>
                </span>
                <span className="format-id">id: {f.format_id}</span>
              </button>
            ))}
            {formats.length === 0 && <p style={{ color: 'var(--muted)' }}>No separate {type} formats listed — Best Quality will be used.</p>}
          </>
        )}

        {type === 'command' && (
          <>
            <div className="field"><label>Template</label>
              <select value="" onChange={(e) => { const t = templates.find((x: any) => x.id === e.target.value); if (t) setCommand(t.command); }}>
                <option value="">Choose a template…</option>
                {templates.map((t: any) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select></div>
            <div className="field"><label>yt-dlp command</label>
              <textarea rows={3} value={command} onChange={(e) => setCommand(e.target.value)}
                style={{ fontFamily: 'ui-monospace, monospace', fontSize: 14.5 }} /></div>
            <p style={{ color: 'var(--muted)', fontSize: 13.5 }}>
              The link is added automatically. Flags that run programs or read server files
              (--exec, --batch-file…) are blocked on the web version.
            </p>
          </>
        )}

        <div className="field" style={{ marginTop: 16 }}><label>Save dir</label>
          <input value={isTauri()
            ? (settings.downloadFolder || 'Downloads\\Video Downloader (default)')
            : 'Browser downloads folder'} readOnly /></div>
        {freeSpace && <div className="free-space">{freeSpace}</div>}

        <div className="section-label">Adjust {type}</div>
        <div className="adjust-chips">
          <button className={'adjust-chip' + (embedSubs ? ' on' : '')} onClick={() => setEmbedSubs(!embedSubs)}>
            {embedSubs && <Icon n="check" />}Embed Subtitles</button>
          <button className={'adjust-chip' + (embedChapters ? ' on' : '')} onClick={() => setEmbedChapters(!embedChapters)}>
            {embedChapters && <Icon n="check" />}Add Chapters</button>
          <button className={'adjust-chip' + (embedThumb ? ' on' : '')} onClick={() => setEmbedThumb(!embedThumb)}>
            {embedThumb && <Icon n="check" />}Embed Thumbnail</button>
          <button className={'adjust-chip' + (embedMetadata ? ' on' : '')} onClick={() => setEmbedMetadata(!embedMetadata)}>
            {embedMetadata && <Icon n="check" />}Embed Metadata</button>
          <button className={'adjust-chip' + (sponsor ? ' on' : '')}
            onClick={() => setSponsor(sponsor === '' ? 'remove' : sponsor === 'remove' ? 'mark' : '')}>
            <Icon n="attach_money" />SponsorBlock{sponsor ? ': ' + sponsor : ''}</button>
          <button className={'adjust-chip' + (split ? ' on' : '')} onClick={() => setSplit(!split)}>
            {split && <Icon n="check" />}Split By Chapters</button>
          <button className={'adjust-chip' + (cut ? ' on' : '')} onClick={() => setCut(!cut)}>
            <Icon n="content_cut" />Cut</button>
        </div>
        {cut && (
          <div className="field-row" style={{ marginTop: 12 }}>
            <div className="field"><label>Cut from (e.g. 00:30)</label>
              <input value={cutStart} onChange={(e) => setCutStart(e.target.value)} placeholder="00:00" /></div>
            <div className="field"><label>Cut to (e.g. 02:15)</label>
              <input value={cutEnd} onChange={(e) => setCutEnd(e.target.value)} placeholder="end" /></div>
          </div>
        )}
        {info.chapters?.length > 0 && (
          <div>
            <div className="section-label">Chapters</div>
            {info.chapters.map((c: any, i: number) => (
              <div key={i} style={{ display: 'flex', gap: 14, padding: '7px 4px', color: 'var(--muted)' }}>
                <span>{fmtDur(c.start_time)}</span><span style={{ color: 'var(--text)' }}>{c.title}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ---------- Playlist sheet ---------- */
function PlaylistSheet({ info, settings, onClose, onDownloadAll, openEntry }: any) {
  const [selected, setSelected] = useState<Set<number>>(new Set(info.entries.map((_: any, i: number) => i)));
  const [type, setType] = useState(settings.defaultType || 'video');
  const [quality, setQuality] = useState('best');
  const toggle = (i: number) => {
    const s = new Set(selected); s.has(i) ? s.delete(i) : s.add(i); setSelected(s);
  };
  const download = () => {
    const items = info.entries.filter((_: any, i: number) => selected.has(i)).map((e: any) => ({
      url: e.url, title: e.title, author: e.uploader, thumbnail: e.thumbnail, duration: e.duration,
      type,
      container: type === 'audio' ? settings.audioContainer : settings.videoContainer,
      formatId: type === 'video' && quality !== 'best'
        ? 'bestvideo[height<=' + quality + ']+bestaudio/best[height<=' + quality + ']/best' : undefined,
      formatLabel: type === 'audio' ? 'Best audio' : quality === 'best' ? 'Best quality' : quality + 'p',
      embedMetadata: settings.embedMetadata,
    }));
    onDownloadAll(items);
  };
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-handle" />
        <div className="sheet-head">
          <div style={{ flex: 1 }}>
            <h2>Download</h2>
            <div className="sub">Adjust Download · {selected.size}/{info.entries.length} selected</div>
          </div>
          <button className="filled-btn" disabled={!selected.size} onClick={download}>
            <Icon n="download" />Download
          </button>
        </div>
        <div className="chips" style={{ marginTop: 14 }}>
          <button className="chip" onClick={() => setSelected(new Set(info.entries.map((_: any, i: number) => i)))}>Select all</button>
          <button className="chip" onClick={() => setSelected(new Set())}>Select none</button>
          <span className="chip-divider" />
          {[['audio', 'music_note', 'Audio'], ['video', 'videocam', 'Video']].map(([k, ic, label]) => (
            <button key={k} className={'chip' + (type === k ? ' active' : '')} onClick={() => setType(k)}>
              <Icon n={ic} />{label}</button>
          ))}
          {type === 'video' && ['best', '1080', '720', '480', '360'].map((q) => (
            <button key={q} className={'chip' + (quality === q ? ' active' : '')} onClick={() => setQuality(q)}>
              {q === 'best' ? 'Best' : q + 'p'}</button>
          ))}
        </div>
        {info.entries.map((e: any, i: number) => (
          <div key={i} className="entry" onClick={() => toggle(i)}>
            <span className={'checkbox' + (selected.has(i) ? ' on' : '')}>
              {selected.has(i) && <Icon n="check" style={{ fontSize: 17 }} />}</span>
            <span className="entry-thumb">
              {e.thumbnail && <img src={e.thumbnail} alt="" loading="lazy" />}
              {e.duration ? <span className="entry-dur">{fmtDur(e.duration)}</span> : null}
            </span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span className="entry-title">{e.title}</span>
              <span className="badges"><span className="badge">
                {type === 'audio' ? 'Best audio' : quality === 'best' ? 'Best quality' : quality + 'p'}</span></span>
            </span>
            <button className="icon-btn" aria-label="Adjust this item"
              onClick={(ev) => { ev.stopPropagation(); openEntry(e); }}>
              <Icon n={type === 'audio' ? 'music_note' : 'videocam'} /></button>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------- Downloads (history) ---------- */
function DownloadsTab({ history, setHistory, enqueue, openEntry, showSnack, goQueue }: any) {
  const [filter, setFilter] = useState('');
  const [sortAsc, setSortAsc] = useState(false);
  const [search, setSearch] = useState('');
  const [showSearch, setShowSearch] = useState(false);
  const [menu, setMenu] = useState(false);
  const [actionItem, setActionItem] = useState<any>(null);
  let items = history.filter((h: any) =>
    (!filter || h.type === filter) &&
    (!search || (h.title + ' ' + (h.author || '')).toLowerCase().includes(search.toLowerCase())));
  items = [...items].sort((a, b) => sortAsc ? a.date - b.date : b.date - a.date);
  return (
    <div>
      <div className="topbar">
        <h1>Downloads</h1>
        <button className="icon-btn" onClick={() => setShowSearch(!showSearch)} aria-label="Search history"><Icon n="search" /></button>
        <button className="icon-btn" onClick={goQueue} aria-label="Queue"><Icon n="downloading" /></button>
        <div className="rel">
          <button className="icon-btn" onClick={() => setMenu(!menu)} aria-label="Menu"><Icon n="more_vert" /></button>
          {menu && (
            <div className="menu-pop" onClick={() => setMenu(false)}>
              <button onClick={() => { if (confirm('Clear all download history?')) setHistory([]); }}>
                <Icon n="delete_sweep" />Clear history</button>
              <button onClick={() => {
                const blob = new Blob([JSON.stringify(history, null, 2)], { type: 'application/json' });
                const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
                a.download = 'download-history.json'; a.click();
              }}><Icon n="file_download" />Export history</button>
            </div>
          )}
        </div>
      </div>
      {showSearch && (
        <div className="search-pill" style={{ marginTop: 4 }}>
          <Icon n="search" />
          <input autoFocus value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search from history" />
          {search && <button className="icon-btn" onClick={() => setSearch('')}><Icon n="close" /></button>}
        </div>
      )}
      <div className="chips">
        <button className="chip" onClick={() => setSortAsc(!sortAsc)}>
          <Icon n={sortAsc ? 'arrow_upward' : 'arrow_downward'} />Sorting</button>
        <span className="chip-divider" />
        {[['audio', 'Audio'], ['video', 'Video'], ['command', 'Command']].map(([k, label]) => (
          <button key={k} className={'chip' + (filter === k ? ' active' : '')}
            onClick={() => setFilter(filter === k ? '' : k)}>{label}</button>
        ))}
      </div>
      {items.length === 0 && (
        <div className="empty"><Icon n="history" /><p>History is empty</p></div>
      )}
      {items.map((h: any) => (
        <div key={h.id} className="media-card" style={{ aspectRatio: '16/7.4' }} onClick={() => setActionItem(h)}>
          {h.thumbnail && <img className="thumb" src={h.thumbnail} alt="" loading="lazy" />}
          <div className="scrim" />
          <div className="card-title">{h.title}</div>
          <div className="card-duration" style={{ fontSize: 14.5, fontWeight: 600 }}>
            {h.author}{h.duration ? ' · ' + fmtDur(h.duration) : ''}{h.formatLabel ? ' · ' + h.formatLabel : ''}
          </div>
          <div className="card-date">{fmtDate(h.date)}</div>
          <div className="card-actions" style={{ bottom: 'auto', top: '38%' }}>
            <span className="square-btn" style={{ width: 60, height: 60 }}>
              <Icon n={h.type === 'audio' ? 'music_note' : h.type === 'command' ? 'terminal' : 'smart_display'} />
            </span>
          </div>
        </div>
      ))}
      {actionItem && (
        <div className="sheet-backdrop" onClick={() => setActionItem(null)}>
          <div className="sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <h2 style={{ fontWeight: 500, fontSize: 20, margin: '4px 0 14px' }}>{actionItem.title}</h2>
            <button className="list-row" onClick={() => { enqueue(actionItem.opts || actionItem); setActionItem(null); showSnack('Download queued again'); }}>
              <Icon n="download" /><span className="row-main"><span className="row-title">Download again</span></span></button>
            <button className="list-row" onClick={() => { setActionItem(null); openEntry(actionItem); }}>
              <Icon n="tune" /><span className="row-main"><span className="row-title">Adjust download</span></span></button>
            <a className="list-row" href={actionItem.url} target="_blank" rel="noreferrer" style={{ textDecoration: 'none', color: 'inherit' }}>
              <Icon n="play_arrow" /><span className="row-main"><span className="row-title">Open original</span></span></a>
            <button className="list-row" onClick={() => { navigator.clipboard.writeText(actionItem.url); showSnack('Link copied'); }}>
              <Icon n="content_copy" /><span className="row-main"><span className="row-title">Copy link</span></span></button>
            <button className="list-row" onClick={() => { setHistory(history.filter((x: any) => x.id !== actionItem.id)); setActionItem(null); }}>
              <Icon n="delete" /><span className="row-main"><span className="row-title">Delete from history</span></span></button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ---------- Queue ---------- */
function QueueTab({ queue, queueAction, setQueue }: any) {
  const [filter, setFilter] = useState('queue');
  const items = queue.filter((q: any) =>
    filter === 'queue' ? ['queued', 'running', 'paused', 'failed'].includes(q.status)
    : filter === 'saved' ? q.status === 'saved'
    : q.status === 'scheduled');
  return (
    <div>
      <div className="topbar"><h1>Queue</h1>
        {queue.length > 0 && (
          <button className="icon-btn" aria-label="Clear finished"
            onClick={() => setQueue(queue.filter((q: any) => q.status === 'running'))}>
            <Icon n="delete_sweep" /></button>
        )}
      </div>
      <div className="chips">
        {[['queue', 'Queue'], ['saved', 'Saved'], ['scheduled', 'Scheduled']].map(([k, label]) => (
          <button key={k} className={'chip' + (filter === k ? ' active' : '')} onClick={() => setFilter(k)}>{label}</button>
        ))}
      </div>
      {items.length === 0 && <div className="empty"><Icon n="downloading" /><p>Nothing here yet</p></div>}
      {items.map((q: any) => (
        <div key={q.id} className="queue-card">
          <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
            {q.thumbnail && <img src={q.thumbnail} alt="" style={{ width: 92, aspectRatio: '16/9', objectFit: 'cover', borderRadius: 10 }} />}
            <div style={{ flex: 1, minWidth: 0 }}>
              <div className="entry-title">{q.title}</div>
              <div style={{ color: 'var(--muted)', fontSize: 13.5, marginTop: 3 }}>
                {q.type}{q.formatLabel ? ' · ' + q.formatLabel : ''}
                {q.status === 'scheduled' && q.scheduledAt ? ' · ' + fmtDate(q.scheduledAt) : ''}
                {q.status === 'failed' && q.error ? ' · ' + q.error : ''}
              </div>
            </div>
            <Icon n={q.type === 'audio' ? 'music_note' : q.type === 'command' ? 'terminal' : 'videocam'}
              style={{ color: 'var(--muted)', fontSize: 26 }} />
          </div>
          {q.status === 'running' && (
            <>
              <div className={'progress' + (q.progress ? '' : ' indeterminate')}>
                <div style={{ width: q.progress ? q.progress + '%' : undefined }} /></div>
              <div style={{ color: 'var(--muted)', fontSize: 13.5 }}>
                {q.progress || q.received
                  ? (q.progress ? q.progress + '%' : '')
                    + (q.received ? ' · ' + fmtSize(q.received) : '')
                    + (q.speed ? ' · ' + fmtSpeed(q.speed) : '')
                    + (q.eta ? ' · ' + fmtEta(q.eta) : '')
                  : 'Processing…'}
              </div>
            </>
          )}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 4, marginTop: 6 }}>
            {q.status === 'running' && <button className="text-btn" onClick={() => queueAction(q, 'pause')}>Pause</button>}
            {q.status === 'paused' && <button className="text-btn" onClick={() => queueAction(q, 'resume')}>Resume</button>}
            {q.status === 'failed' && <button className="text-btn" onClick={() => queueAction(q, 'retry')}>Retry</button>}
            {(q.status === 'saved' || q.status === 'scheduled') &&
              <button className="text-btn" onClick={() => queueAction(q, 'start')}>Download now</button>}
            {q.status === 'queued' && <span style={{ color: 'var(--muted)', padding: '8px 12px' }}>Waiting…</span>}
            <button className="text-btn" style={{ color: 'var(--error)' }} onClick={() => queueAction(q, 'cancel')}>
              {q.status === 'running' ? 'Cancel' : 'Remove'}</button>
          </div>
        </div>
      ))}
    </div>
  );
}

/* ---------- More / Settings / extras ---------- */
function Row({ icon, title, sub, onClick, right }: any) {
  return (
    <button className="list-row" onClick={onClick}>
      <Icon n={icon} />
      <span className="row-main">
        <span className="row-title">{title}</span>
        {sub && <span className="row-sub" style={{ display: 'block' }}>{sub}</span>}
      </span>
      {right}
    </button>
  );
}
function Switch({ on, onClick }: any) {
  return <span className={'switch' + (on ? ' on' : '')} onClick={(e) => { e.stopPropagation(); onClick(); }} />;
}

function MoreTab(props: any) {
  const { view, setView, settings, setSettings, showSnack } = props;
  const set = (patch: any) => setSettings({ ...settings, ...patch });
  const back = (title: string, to = 'main') => (
    <div className="topbar">
      <button className="icon-btn" onClick={() => setView(to)} aria-label="Back"><Icon n="arrow_back" /></button>
      <h1 style={{ fontSize: 26 }}>{title}</h1>
    </div>
  );

  if (view === 'settings') return (
    <SettingsView {...props} back={back} set={set} />
  );
  if (view === 'terminal') return <TerminalView {...props} back={back} />;
  if (view === 'templates') return <TemplatesView {...props} back={back} set={set} />;
  if (view === 'observe') return <ObserveView {...props} back={back} />;
  if (view === 'logs') return (
    <div>{back('Download logs')}
      {props.logs.length === 0 && <div className="empty"><Icon n="description" /><p>No logs yet</p></div>}
      {props.logs.map((l: any) => (
        <div key={l.id} style={{ padding: '10px 6px', borderBottom: '1px solid var(--outline2)' }}>
          <div style={{ fontSize: 15 }}>{l.msg}</div>
          <div style={{ color: 'var(--muted)', fontSize: 13 }}>{fmtDate(l.time)}</div>
        </div>
      ))}
      {props.logs.length > 0 && <button className="text-btn" onClick={() => props.setLogs([])}>Clear logs</button>}
    </div>
  );
  if (view === 'cookies') return (
    <div>{back('Cookies')}
      <p style={{ color: 'var(--muted)', lineHeight: 1.55 }}>
        Paste a <b>cookies.txt</b> (Netscape format) exported from your browser to download
        private or premium content you have access to. Cookies are stored only in this
        browser and sent to the server only with your download requests.
      </p>
      <p style={{ color: 'var(--muted)', lineHeight: 1.55 }}>
        <b style={{ color: 'var(--text)' }}>Vimeo giving a 403 error?</b> Vimeo blocks
        anonymous downloads from server IPs. Log in to vimeo.com (a free account works),
        export cookies.txt with a browser extension such as “Get cookies.txt LOCALLY”,
        paste it below, and try the link again.
      </p>
      <div className="field"><label>Cookies</label>
        <textarea rows={8} value={settings.cookies} placeholder="# Netscape HTTP Cookie File…"
          onChange={(e) => set({ cookies: e.target.value })}
          style={{ fontFamily: 'ui-monospace, monospace', fontSize: 12.5 }} /></div>
      {settings.cookies.trim() && (() => {
        const lines = settings.cookies.split('\n').filter((l: string) => l.includes('\t'));
        const vimeo = lines.filter((l: string) => /vimeo\.com/.test(l));
        const dotted = vimeo.filter((l: string) => l.trimStart().startsWith('.vimeo.com') || l.includes('#HttpOnly_.vimeo.com'));
        return (
          <p style={{ color: 'var(--muted)', lineHeight: 1.55 }}>
            Detected {lines.length} cookies, {vimeo.length} for Vimeo
            {vimeo.length > 0 && dotted.length === 0
              ? ' (host-only scope — the server will widen it to .vimeo.com automatically)'
              : ''}.
            {vimeo.length === 0 ? ' No Vimeo cookies found — export while logged in on vimeo.com.' : ''}
          </p>
        );
      })()}
      <button className="text-btn" onClick={() => { set({ cookies: '' }); showSnack('Cookies cleared'); }}>Clear cookies</button>
    </div>
  );
  if (view === 'about') return (
    <div>{back('About')}
      <div style={{ textAlign: 'center', padding: '18px 0' }}>
        <img src="/icon.svg" alt="" width={96} height={96} style={{ borderRadius: 24 }} />
        <h2 style={{ fontWeight: 500 }}>Video Downloader</h2>
        <p style={{ color: 'var(--muted)' }}>Web version · 1.0.0</p>
      </div>
      <p style={{ lineHeight: 1.6, color: 'var(--muted)' }}>
        A web version inspired by <a href="https://github.com/deniscerri/ytdlnis" target="_blank" rel="noreferrer">YTDLnis</a> by
        Denis Çerri, powered by <a href="https://github.com/yt-dlp/yt-dlp" target="_blank" rel="noreferrer">yt-dlp</a>.
        Download audio, video or run custom yt-dlp commands on 1000+ websites.
        Licensed under GNU GPL v3.0. Per the original project's terms, this derivative
        does not use the YTDLnis name.
      </p>
      <Row icon="code" title="Source code" sub="github.com/muhammadmahdi0/video-downloader-web"
        onClick={() => window.open('https://github.com/muhammadmahdi0/video-downloader-web', '_blank')} />
      <Row icon="favorite" title="Original app" sub="YTDLnis for Android by Denis Çerri"
        onClick={() => window.open('https://github.com/deniscerri/ytdlnis', '_blank')} />
    </div>
  );

  const exportBackup = () => {
    const data = { settings, history: props.history, queue: props.queue, templates: props.templates, observe: props.observe };
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    a.download = 'video-downloader-backup.json'; a.click();
  };
  const importBackup = (file: File) => {
    file.text().then((t) => {
      try {
        const d = JSON.parse(t);
        if (d.settings) setSettings({ ...settings, ...d.settings });
        if (d.history) props.setHistory(d.history);
        if (d.templates) props.setTemplates(d.templates);
        if (d.observe) props.setObserve(d.observe);
        showSnack('Backup restored');
      } catch { showSnack('Invalid backup file'); }
    });
  };

  return (
    <div>
      <div className="topbar"><h1>More</h1></div>
      <Row icon="settings" title="Settings" sub="General, downloading, processing and more" onClick={() => { props.setSettingsView('main'); setView('settings'); }} />
      <Row icon="downloading" title="Download queue" sub="Running, saved and scheduled downloads" onClick={props.goQueue} />
      <Row icon="radar" title="Observe sources" sub="Watch playlists and channels for new uploads" onClick={() => setView('observe')} />
      <Row icon="terminal" title="Terminal" sub="Run yt-dlp commands" onClick={() => setView('terminal')} />
      <Row icon="code" title="Command templates" sub="Saved yt-dlp commands" onClick={() => setView('templates')} />
      <Row icon="cookie" title="Cookies" sub="Log in to download private or premium content" onClick={() => setView('cookies')} />
      <Row icon="description" title="Download logs" onClick={() => setView('logs')} />
      <Row icon="visibility_off" title="Incognito mode" sub="No history or logs are saved"
        onClick={() => set({ incognito: !settings.incognito })}
        right={<Switch on={settings.incognito} onClick={() => set({ incognito: !settings.incognito })} />} />
      <Row icon="backup" title="Backup" sub="Export settings, history and templates" onClick={exportBackup} />
      <label className="list-row" style={{ cursor: 'pointer' }}>
        <Icon n="restore" />
        <span className="row-main"><span className="row-title">Restore</span>
          <span className="row-sub" style={{ display: 'block' }}>Import a backup file</span></span>
        <input type="file" accept="application/json" hidden
          onChange={(e) => e.target.files?.[0] && importBackup(e.target.files[0])} />
      </label>
      <Row icon="info" title="About" onClick={() => setView('about')} />
    </div>
  );
}

function SettingsView({ settings, set, settingsView, setSettingsView, setView, showSnack, setHistory, setLogs, setSearchHistory }: any) {
  const [health, setHealth] = useState<any>(null);
  const head = (title: string) => (
    <div className="topbar">
      <button className="icon-btn" aria-label="Back"
        onClick={() => settingsView === 'main' ? setView('main') : setSettingsView('main')}>
        <Icon n="arrow_back" /></button>
      <h1 style={{ fontSize: 26 }}>{title}</h1>
    </div>
  );
  const selectField = (label: string, value: string, options: string[][], onChange: (v: string) => void) => (
    <div className="field"><label>{label}</label>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select></div>
  );
  const toggleRow = (icon: string, title: string, sub: string, key: string) => (
    <Row icon={icon} title={title} sub={sub} onClick={() => set({ [key]: !settings[key] })}
      right={<Switch on={settings[key]} onClick={() => set({ [key]: !settings[key] })} />} />
  );

  if (settingsView === 'general') return (
    <div>{head('General')}
      {selectField('Theme', settings.theme, [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']], (v) => set({ theme: v }))}
      <div className="section-label">Accent color</div>
      <div className="color-dots">
        {Object.entries(ACCENTS).map(([name, a]: any) => (
          <button key={name} aria-label={name}
            className={'color-dot' + (settings.accent === name ? ' sel' : '')}
            style={{ background: a.dark[2] }} onClick={() => set({ accent: name })}>
            {settings.accent === name && <Icon n="check" />}</button>
        ))}
      </div>
      {toggleRow('visibility_off', 'Incognito mode', 'No history or logs are saved', 'incognito')}
      {toggleRow('bolt', 'Quick download', 'Start downloading right after fetching a link', 'quickDownload')}
      {settings.quickDownload && selectField('Quick download type', settings.quickType,
        [['video', 'Video'], ['audio', 'Audio']], (v) => set({ quickType: v }))}
    </div>
  );
  if (settingsView === 'downloading') return (
    <div>{head('Downloading')}
      {selectField('Default download type', settings.defaultType,
        [['video', 'Video'], ['audio', 'Audio'], ['command', 'Command']], (v) => set({ defaultType: v }))}
      {selectField('Default audio container', settings.audioContainer,
        [['original', 'Original'], ['mp3', 'mp3'], ['m4a', 'm4a'], ['opus', 'opus'], ['ogg', 'ogg'], ['flac', 'flac'], ['wav', 'wav']],
        (v) => set({ audioContainer: v }))}
      {selectField('Default video container', settings.videoContainer,
        [['original', 'Original'], ['mp4', 'mp4'], ['mkv', 'mkv'], ['webm', 'webm']],
        (v) => set({ videoContainer: v }))}
      <div className="field"><label>Concurrent downloads</label>
        <input type="number" min={1} max={5} value={settings.concurrent}
          onChange={(e) => set({ concurrent: Math.min(5, Math.max(1, Number(e.target.value) || 1)) })} /></div>
      <div className="field"><label>Filename template</label>
        <input value={settings.filenameTemplate} onChange={(e) => set({ filenameTemplate: e.target.value })} /></div>
      <p style={{ color: 'var(--muted)', fontSize: 14 }}>
        Preview: {settings.filenameTemplate.replace('%(title)s', 'Video title').replace('%(uploader)s', 'Author')}.mp4
        <br />Supports %(title)s and %(uploader)s.
      </p>
      <div className="field"><label>Default command</label>
        <textarea rows={2} value={settings.defaultCommand} onChange={(e) => set({ defaultCommand: e.target.value })}
          style={{ fontFamily: 'ui-monospace, monospace', fontSize: 13.5 }} /></div>
    </div>
  );
  if (settingsView === 'processing') return (
    <div>{head('Processing')}
      {toggleRow('subtitles', 'Embed subtitles', 'Embed subtitles into the file by default', 'embedSubtitles')}
      <div className="field"><label>Subtitle language</label>
        <input value={settings.subtitleLang} onChange={(e) => set({ subtitleLang: e.target.value })} placeholder="en" /></div>
      {toggleRow('menu_book', 'Add chapters', 'Embed chapter markers', 'embedChapters')}
      {toggleRow('sell', 'Embed metadata', 'Title, artist, album and more', 'embedMetadata')}
      {toggleRow('image', 'Embed thumbnail', 'Embed the thumbnail as cover art', 'embedThumbnail')}
      {selectField('SponsorBlock', settings.sponsorBlock,
        [['', 'Off'], ['remove', 'Remove segments'], ['mark', 'Mark as chapters']],
        (v) => set({ sponsorBlock: v }))}
    </div>
  );
  if (settingsView === 'folder') return (
    <div>{head('Folder')}
      {isTauri() ? (
        <>
          <div className="field"><label>Download folder</label>
            <input value={settings.downloadFolder || 'Downloads\\Video Downloader (default)'} readOnly /></div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', margin: '4px 0 14px' }}>
            <button className="filled-btn" onClick={async () => {
              const picked = await pickDownloadFolder().catch(() => null);
              if (picked) { set({ downloadFolder: picked }); showSnack('Download folder changed'); }
            }}><Icon n="folder_open" />Choose folder</button>
            {settings.downloadFolder && (
              <button className="filled-btn" onClick={() => { set({ downloadFolder: '' }); showSnack('Back to default folder'); }}>
                <Icon n="restart_alt" />Use default</button>
            )}
            <button className="filled-btn" onClick={() =>
              tauriInvoke('open_folder', { path: settings.downloadFolder || '' }).catch(() => showSnack('Could not open folder'))}>
              <Icon n="open_in_new" />Open folder</button>
          </div>
          <p style={{ color: 'var(--muted)', lineHeight: 1.55 }}>
            Downloads will be saved directly in the folder you choose. The choice is
            remembered for next time.
          </p>
        </>
      ) : (
        <>
          <div className="field"><label>Save dir</label><input value="Browser downloads folder" readOnly /></div>
          <p style={{ color: 'var(--muted)', lineHeight: 1.55 }}>
            On the web, files are saved by your browser. To choose a folder for every
            download, enable “Ask where to save each file” in your browser settings.
            In the desktop app you can pick any folder here.
          </p>
        </>
      )}
      {toggleRow('image', 'Save thumbnail', 'Also save the thumbnail image next to the download', 'saveThumbnail')}
    </div>
  );
  if (settingsView === 'updating') return (
    <div>{head('Updating')}
      <Row icon="update" title="yt-dlp version" sub={health ? (health.ytdlp || 'unknown') : 'Tap to check'}
        onClick={() => fetchHealth().then(setHealth).catch(() => showSnack('Check failed'))} />
      <Row icon="construction" title="FFmpeg" sub={health ? (health.ffmpeg ? 'Available (merging, converting, cutting)' : 'Not available') : 'Tap yt-dlp version to check'} />
      <Row icon="info" title="App version" sub="1.0.0 (web)" />
      <p style={{ color: 'var(--muted)', lineHeight: 1.55 }}>
        yt-dlp is fetched fresh from its official releases, so extractors stay up to date automatically.
      </p>
    </div>
  );
  if (settingsView === 'advanced') return (
    <div>{head('Advanced')}
      <div className="field"><label>Custom yt-dlp arguments</label>
        <textarea rows={2} value={settings.customArgs} placeholder="e.g. --no-mtime --restrict-filenames"
          onChange={(e) => set({ customArgs: e.target.value })}
          style={{ fontFamily: 'ui-monospace, monospace', fontSize: 13.5 }} /></div>
      <p style={{ color: 'var(--muted)', fontSize: 14 }}>Added to every audio/video download. Unsafe flags are blocked server-side.</p>
      <Row icon="delete_sweep" title="Clear app data" sub="History, logs and search history"
        onClick={() => { if (confirm('Clear history, logs and search history?')) { setHistory([]); setLogs([]); setSearchHistory([]); showSnack('App data cleared'); } }} />
    </div>
  );
  return (
    <div>{head('Settings')}
      <Row icon="tune" title="General" sub="Theme, accent color, incognito" onClick={() => setSettingsView('general')} />
      <Row icon="download" title="Downloading" sub="Formats, containers, filename template" onClick={() => setSettingsView('downloading')} />
      <Row icon="movie_filter" title="Processing" sub="Subtitles, chapters, SponsorBlock" onClick={() => setSettingsView('processing')} />
      <Row icon="folder" title="Folder" sub="Where files are saved" onClick={() => setSettingsView('folder')} />
      <Row icon="update" title="Updating" sub="yt-dlp and app versions" onClick={() => setSettingsView('updating')} />
      <Row icon="construction" title="Advanced" sub="Custom arguments, clear data" onClick={() => setSettingsView('advanced')} />
    </div>
  );
}

function TerminalView({ back, enqueue, showSnack }: any) {
  const [lines, setLines] = useState<string[]>([
    'Video Downloader terminal — yt-dlp is ready.',
    'Type "help" for commands.',
  ]);
  const [cmd, setCmd] = useState('');
  const boxRef = useRef<any>(null);
  useEffect(() => { boxRef.current?.scrollTo(0, 999999); }, [lines]);
  const print = (s: string) => setLines((l) => [...l, s]);
  const run = async () => {
    const c = cmd.trim(); if (!c) return;
    setCmd(''); print('$ ' + c);
    if (c === 'clear') { setLines([]); return; }
    if (c === 'help') {
      print('yt-dlp <url> [args]   download with custom arguments');
      print('yt-dlp --version       show yt-dlp version');
      print('download <url>         download best video');
      print('clear                  clear the terminal');
      return;
    }
    if (/^yt-dlp\s+--version$/.test(c) || c === '--version') {
      try { const h: any = await fetchHealth(); print('yt-dlp ' + (h.ytdlp || 'unknown')); }
      catch { print('Could not reach the server'); }
      return;
    }
    const urlMatch = c.match(/https?:\/\/\S+/);
    if (urlMatch && (/^yt-dlp\b/.test(c) || /^download\b/.test(c))) {
      const args = c.replace(/^yt-dlp\b/, '').replace(/^download\b/, '').replace(urlMatch[0], '').trim();
      enqueue({
        url: urlMatch[0], title: urlMatch[0], type: 'command',
        command: args || '-f "bestvideo+bestaudio/best"', formatLabel: 'Command',
      });
      print('Queued download: ' + urlMatch[0]);
      showSnack('Download queued');
      return;
    }
    print('Unknown command. Type "help".');
  };
  return (
    <div>{back('Terminal')}
      <div className="terminal" ref={boxRef}>{lines.join('\n')}</div>
      <form className="terminal-input" onSubmit={(e) => { e.preventDefault(); run(); }}>
        <span>$</span>
        <input value={cmd} onChange={(e) => setCmd(e.target.value)}
          placeholder='yt-dlp -x --audio-format mp3 <url>' autoCapitalize="off" autoCorrect="off" />
        <button className="filled-btn" style={{ padding: '12px 20px' }}>Run</button>
      </form>
    </div>
  );
}

function TemplatesView({ back, templates, setTemplates, set, showSnack }: any) {
  const [name, setName] = useState('');
  const [command, setCommand] = useState('');
  const [editId, setEditId] = useState('');
  return (
    <div>{back('Command templates')}
      {templates.map((t: any) => (
        <div key={t.id} className="queue-card">
          <div style={{ fontWeight: 500, fontSize: 16.5 }}>{t.name}</div>
          <div style={{ fontFamily: 'ui-monospace, monospace', fontSize: 13, color: 'var(--muted)', margin: '5px 0', wordBreak: 'break-all' }}>{t.command}</div>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button className="text-btn" onClick={() => { set({ defaultCommand: t.command }); showSnack('Set as default command'); }}>Use</button>
            <button className="text-btn" onClick={() => { setEditId(t.id); setName(t.name); setCommand(t.command); }}>Edit</button>
            <button className="text-btn" style={{ color: 'var(--error)' }}
              onClick={() => setTemplates(templates.filter((x: any) => x.id !== t.id))}>Delete</button>
          </div>
        </div>
      ))}
      <div className="section-label">{editId ? 'Edit template' : 'New template'}</div>
      <div className="field"><label>Name</label><input value={name} onChange={(e) => setName(e.target.value)} /></div>
      <div className="field"><label>Command</label>
        <textarea rows={2} value={command} onChange={(e) => setCommand(e.target.value)}
          style={{ fontFamily: 'ui-monospace, monospace', fontSize: 13.5 }} /></div>
      <button className="filled-btn" disabled={!name.trim() || !command.trim()} onClick={() => {
        if (editId) setTemplates(templates.map((t: any) => t.id === editId ? { ...t, name, command } : t));
        else setTemplates([...templates, { id: uid(), name, command }]);
        setName(''); setCommand(''); setEditId('');
      }}><Icon n="save" />{editId ? 'Save template' : 'Add template'}</button>
    </div>
  );
}

function ObserveView({ back, observe, setObserve, fetchInfo, enqueue, showSnack, settings }: any) {
  const [url, setUrl] = useState('');
  const [type, setType] = useState('video');
  const [checking, setChecking] = useState('');
  const check = async (src: any) => {
    setChecking(src.id);
    try {
      const info = await fetchInfo(src.url);
      const entries = info.isPlaylist ? info.entries : [info];
      const fresh = entries.filter((e: any) => !src.seen.includes(e.url || e.webpage_url));
      fresh.slice(0, 20).forEach((e: any) => enqueue({
        url: e.url || e.webpage_url, title: e.title, author: e.uploader,
        thumbnail: e.thumbnail, duration: e.duration, type: src.type,
        container: src.type === 'audio' ? settings.audioContainer : settings.videoContainer,
        formatLabel: 'Observed',
      }));
      setObserve(observe.map((o: any) => o.id === src.id ? {
        ...o, name: info.title || o.name, lastChecked: Date.now(),
        runs: (o.runs || 0) + 1, processed: (o.processed || 0) + fresh.length,
        seen: [...o.seen, ...entries.map((e: any) => e.url || e.webpage_url)].slice(-500),
      } : o));
      showSnack(fresh.length ? fresh.length + ' new item(s) queued' : 'No new uploads');
    } catch (e: any) { showSnack(e.message); }
    finally { setChecking(''); }
  };
  return (
    <div>{back('Observe sources')}
      <p style={{ color: 'var(--muted)', lineHeight: 1.55 }}>
        Watch a playlist or channel and download new uploads. Checking happens when
        you tap “Check now” (a web page cannot run in the background like the Android app).
      </p>
      <div className="field"><label>Playlist / channel URL</label>
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://www.youtube.com/@channel/videos" /></div>
      <div className="chips">
        {[['video', 'videocam', 'Video'], ['audio', 'music_note', 'Audio']].map(([k, ic, label]) => (
          <button key={k} className={'chip' + (type === k ? ' active' : '')} onClick={() => setType(k)}>
            <Icon n={ic} />{label}</button>
        ))}
      </div>
      <button className="filled-btn" disabled={!url.trim()} onClick={() => {
        setObserve([...observe, { id: uid(), url: url.trim(), name: url.trim(), type, seen: [], runs: 0, processed: 0, lastChecked: null }]);
        setUrl('');
      }}><Icon n="add" />Add source</button>
      <div style={{ height: 18 }} />
      {observe.length === 0 && <div className="empty"><Icon n="radar" /><p>No observed sources</p></div>}
      {observe.map((o: any) => (
        <div key={o.id} className="queue-card">
          <div style={{ fontWeight: 500, fontSize: 16.5, wordBreak: 'break-all' }}>{o.name}</div>
          <div className="badges">
            <span className="badge">{o.type}</span>
            <span className="badge">{o.runs || 0} runs</span>
            <span className="badge">{o.processed || 0} processed</span>
            {o.lastChecked && <span className="badge">{fmtDate(o.lastChecked)}</span>}
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <button className="text-btn" disabled={checking === o.id} onClick={() => check(o)}>
              {checking === o.id ? 'Checking…' : 'Check now'}</button>
            <button className="text-btn" style={{ color: 'var(--error)' }}
              onClick={() => setObserve(observe.filter((x: any) => x.id !== o.id))}>Delete</button>
          </div>
        </div>
      ))}
    </div>
  );
}
