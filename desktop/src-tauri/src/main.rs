#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Emitter, Manager, State};

#[cfg(unix)]
use std::os::unix::process::CommandExt;

#[derive(Default)]
struct AppState {
    children: Mutex<HashMap<String, u32>>,
}

/// On Windows, child console programs (yt-dlp, ffmpeg, taskkill) would pop up
/// a command-prompt window; CREATE_NO_WINDOW keeps them fully hidden.
fn hide_console(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

/* ---------- paths ---------- */
fn bin_path(app: &AppHandle, name: &str) -> PathBuf {
    let file = if cfg!(windows) {
        format!("{}.exe", name)
    } else {
        name.to_string()
    };
    if let Ok(res) = app.path().resource_dir() {
        let p = res.join("bin").join(&file);
        if p.exists() {
            return p;
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            let p = dir.join("bin").join(&file);
            if p.exists() {
                return p;
            }
        }
    }
    // dev fallback: src-tauri/bin next to the project
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("bin")
        .join(&file);
    if dev.exists() {
        return dev;
    }
    PathBuf::from(file)
}
fn ytdlp(app: &AppHandle) -> PathBuf {
    bin_path(app, "yt-dlp")
}
fn ffmpeg(app: &AppHandle) -> Option<PathBuf> {
    let p = bin_path(app, "ffmpeg");
    if p.exists() {
        Some(p)
    } else {
        None
    }
}

/* ---------- url helpers ---------- */
fn is_url(s: &str) -> bool {
    let t = s.trim();
    (t.starts_with("http://") || t.starts_with("https://")) && !t.contains(char::is_whitespace)
}
fn host_of(url: &str) -> String {
    let rest = url.split("://").nth(1).unwrap_or("");
    rest.split('/')
        .next()
        .unwrap_or("")
        .split(':')
        .next()
        .unwrap_or("")
        .to_lowercase()
}
fn validate_url(raw: &str) -> Result<String, String> {
    let url = raw.trim();
    if !is_url(url) {
        return Err("Only http/https links are supported".into());
    }
    let host = host_of(url);
    let blocked = host == "localhost"
        || host.ends_with(".local")
        || host.starts_with("127.")
        || host.starts_with("10.")
        || host.starts_with("192.168.")
        || host.starts_with("169.254.")
        || host == "0.0.0.0"
        || host == "::1";
    if blocked {
        return Err("This address is not allowed".into());
    }
    Ok(url.to_string())
}
fn is_vimeo(url: &str) -> bool {
    let h = host_of(url);
    h == "vimeo.com" || h.ends_with(".vimeo.com")
}
fn vimeo_alternate(raw: &str) -> Option<String> {
    let host = host_of(raw);
    let path = raw.split("://").nth(1)?.splitn(2, '/').nth(1).unwrap_or("");
    let (path_only, query) = match path.split_once('?') {
        Some((p, q)) => (p, q),
        None => (path, ""),
    };
    let parts: Vec<&str> = path_only.trim_matches('/').split('/').collect();
    if host == "vimeo.com" || host == "www.vimeo.com" {
        if !parts.is_empty() && parts[0].chars().all(|c| c.is_ascii_digit()) && !parts[0].is_empty()
        {
            let hash = parts.get(1).filter(|h| !h.is_empty());
            return Some(match hash {
                Some(h) => format!("https://player.vimeo.com/video/{}?h={}", parts[0], h),
                None => format!("https://player.vimeo.com/video/{}", parts[0]),
            });
        }
    }
    if host == "player.vimeo.com" && parts.len() >= 2 && parts[0] == "video" {
        let hash = query
            .split('&')
            .find_map(|kv| kv.strip_prefix("h="))
            .filter(|h| !h.is_empty());
        return Some(match hash {
            Some(h) => format!("https://vimeo.com/{}/{}", parts[1], h),
            None => format!("https://vimeo.com/{}", parts[1]),
        });
    }
    None
}
fn friendly_error(msg: &str, url: &str, had_cookies: bool) -> String {
    if is_vimeo(url) && msg.contains("404") {
        return "Vimeo returned 404 for this video even though it exists — it is most likely embed-only (it only plays on the course/website that embeds it). Paste the URL of the page where the video plays into the “Embedding page URL” field under the search box, then try again.".into();
    }
    if is_vimeo(url) && had_cookies && (msg.contains("403") || msg.contains("logged-in")) {
        return format!(
            "Vimeo still refused the request even with cookies ({}). The cookies may not be a logged-in Vimeo session or may have expired.",
            &msg.chars().take(140).collect::<String>()
        );
    }
    if is_vimeo(url)
        && (msg.contains("403") || msg.contains("logged-in") || msg.contains("impersonate"))
    {
        return "Vimeo is blocking this connection, so it refuses anonymous downloads. Try the “Embedding page URL” field, or paste logged-in cookies.txt in More → Cookies.".into();
    }
    if msg.contains("sign in to confirm") || msg.contains("not a bot") {
        return "The site is asking to prove it is not a bot. Paste logged-in cookies.txt in More → Cookies and try again.".into();
    }
    msg.to_string()
}
fn clean_error(stderr: &str) -> String {
    let err_line = stderr
        .lines()
        .filter(|l| l.contains("ERROR"))
        .last()
        .unwrap_or_else(|| stderr.lines().last().unwrap_or("yt-dlp failed"));
    err_line
        .trim()
        .trim_start_matches("ERROR:")
        .trim()
        .chars()
        .take(400)
        .collect()
}

/* ---------- cookies ---------- */
fn normalize_cookies(input: &str) -> String {
    let text = input.trim();
    let mut lines: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut push = |lines: &mut Vec<String>,
                    seen: &mut HashSet<String>,
                    domain: &str,
                    sub: &str,
                    path: &str,
                    secure: &str,
                    expiry: &str,
                    name: &str,
                    value: &str| {
        let key = format!("{}|{}", domain, name);
        if seen.insert(key) {
            lines.push([domain, sub, path, secure, expiry, name, value].join("\t"));
        }
    };
    let mut add = |lines: &mut Vec<String>,
                   seen: &mut HashSet<String>,
                   domain: &str,
                   sub: &str,
                   path: &str,
                   secure: &str,
                   expiry: &str,
                   name: &str,
                   value: &str| {
        push(lines, seen, domain, sub, path, secure, expiry, name, value);
        let bare = domain.trim_start_matches('.');
        if [
            "vimeo.com",
            "youtube.com",
            "google.com",
            "facebook.com",
            "instagram.com",
            "tiktok.com",
        ]
        .contains(&bare)
            && !domain.starts_with('.')
        {
            push(
                lines,
                seen,
                &format!(".{}", bare),
                "TRUE",
                path,
                secure,
                expiry,
                name,
                value,
            );
        }
    };
    if text.starts_with('[') {
        if let Ok(arr) = serde_json::from_str::<Vec<Value>>(text) {
            for c in &arr {
                let (Some(name), Some(domain)) = (c["name"].as_str(), c["domain"].as_str()) else {
                    continue;
                };
                add(
                    &mut lines,
                    &mut seen,
                    domain,
                    if domain.starts_with('.') {
                        "TRUE"
                    } else {
                        "FALSE"
                    },
                    c["path"].as_str().unwrap_or("/"),
                    if c["secure"].as_bool().unwrap_or(false) {
                        "TRUE"
                    } else {
                        "FALSE"
                    },
                    &format!("{}", c["expirationDate"].as_f64().unwrap_or(0.0) as i64),
                    name,
                    c["value"].as_str().unwrap_or(""),
                );
            }
            if !lines.is_empty() {
                return format!("# Netscape HTTP Cookie File\n{}\n", lines.join("\n"));
            }
        }
    }
    for raw in text.lines() {
        let line = raw.trim();
        if line.is_empty() || (line.starts_with('#') && !line.starts_with("#HttpOnly_")) {
            continue;
        }
        let clean = line.strip_prefix("#HttpOnly_").unwrap_or(line);
        let parts: Vec<&str> = clean.split('\t').collect();
        if parts.len() >= 7 {
            add(
                &mut lines,
                &mut seen,
                parts[0],
                parts[1],
                parts[2],
                parts[3],
                parts[4],
                parts[5],
                &parts[6..].join("\t"),
            );
        }
    }
    if lines.is_empty() {
        input.to_string()
    } else {
        format!("# Netscape HTTP Cookie File\n{}\n", lines.join("\n"))
    }
}
fn cookies_file(cookies: &Option<String>) -> Option<PathBuf> {
    let cookies = cookies.as_ref().filter(|c| !c.trim().is_empty())?;
    let dir = std::env::temp_dir().join(format!("vdw-cookies-{}", unique_suffix()));
    std::fs::create_dir_all(&dir).ok()?;
    let file = dir.join("cookies.txt");
    std::fs::write(&file, normalize_cookies(cookies)).ok()?;
    Some(file)
}
fn unique_suffix() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{}-{}", std::process::id(), nanos)
}
fn proxy_args() -> Vec<String> {
    match std::env::var("YTDLP_PROXY") {
        Ok(p) if !p.is_empty() => vec!["--proxy".into(), p],
        _ => vec![],
    }
}

/* ---------- running yt-dlp ---------- */
fn run_capture(app: &AppHandle, args: &[String]) -> Result<String, String> {
    let mut cmd = Command::new(ytdlp(app));
    cmd.args(args);
    hide_console(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("Could not run yt-dlp: {}", e))?;
    if out.status.success() {
        Ok(String::from_utf8_lossy(&out.stdout).to_string())
    } else {
        Err(clean_error(&String::from_utf8_lossy(&out.stderr)))
    }
}

fn normalize_format(f: &Value) -> Value {
    json!({
        "format_id": f["format_id"].as_str().unwrap_or(""),
        "ext": f["ext"].as_str().unwrap_or(""),
        "resolution": f["resolution"].as_str().unwrap_or(""),
        "width": f["width"], "height": f["height"], "fps": f["fps"],
        "vcodec": f["vcodec"].as_str().unwrap_or("none"),
        "acodec": f["acodec"].as_str().unwrap_or("none"),
        "filesize": if f["filesize"].is_null() { f["filesize_approx"].clone() } else { f["filesize"].clone() },
        "tbr": f["tbr"], "abr": f["abr"],
        "format_note": f["format_note"].as_str().unwrap_or(""),
        "language": f["language"],
    })
}
fn normalize_entry(e: &Value) -> Value {
    let thumb = if !e["thumbnail"].is_null() {
        e["thumbnail"].clone()
    } else if let Some(arr) = e["thumbnails"].as_array() {
        arr.last().map(|t| t["url"].clone()).unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    json!({
        "id": e["id"].as_str().unwrap_or(""),
        "title": e["title"].as_str().unwrap_or("Untitled"),
        "url": e["webpage_url"].as_str().or_else(|| e["url"].as_str()).unwrap_or(""),
        "uploader": e["uploader"].as_str().or_else(|| e["channel"].as_str()).unwrap_or(""),
        "duration": e["duration"],
        "thumbnail": thumb,
        "view_count": e["view_count"],
        "upload_date": e["upload_date"],
    })
}

fn fetch_info_blocking(
    app: &AppHandle,
    input: &str,
    cookies: &Option<String>,
    referer: &Option<String>,
) -> Result<Value, String> {
    let query = input.trim();
    let target = if is_url(query) {
        validate_url(query)?
    } else {
        format!("ytsearch15:{}", query)
    };
    let mut base: Vec<String> = vec![
        "-J".into(),
        "--flat-playlist".into(),
        "--no-warnings".into(),
        "--socket-timeout".into(),
        "20".into(),
    ];
    base.extend(proxy_args());
    if let Some(cf) = cookies_file(cookies) {
        base.push("--cookies".into());
        base.push(cf.to_string_lossy().to_string());
    }
    if let Some(r) = referer.as_ref().filter(|r| !r.trim().is_empty()) {
        base.push("--referer".into());
        base.push(validate_url(r)?);
    } else if is_vimeo(&target) {
        base.push("--referer".into());
        base.push("https://vimeo.com/".into());
    }
    if let Some(ff) = ffmpeg(app) {
        base.push("--ffmpeg-location".into());
        base.push(ff.to_string_lossy().to_string());
    }
    let attempts: Vec<String> = match if is_url(query) {
        vimeo_alternate(&target)
    } else {
        None
    } {
        Some(alt) if alt.contains("player.vimeo.com") => vec![alt, target.clone()],
        Some(alt) => vec![target.clone(), alt],
        None => vec![target.clone()],
    };
    let mut stdout = String::new();
    let mut last_err = String::new();
    for attempt in &attempts {
        let mut args = base.clone();
        args.push("--".into());
        args.push(attempt.clone());
        match run_capture(app, &args) {
            Ok(out) => {
                stdout = out;
                last_err.clear();
                break;
            }
            Err(e) => last_err = e,
        }
    }
    if !last_err.is_empty() {
        return Err(friendly_error(&last_err, &target, cookies.is_some()));
    }
    let data: Value =
        serde_json::from_str(&stdout).map_err(|e| format!("Bad yt-dlp output: {}", e))?;
    let entries = data["entries"].as_array().cloned().unwrap_or_default();
    if !entries.is_empty() {
        let norm: Vec<Value> = entries
            .iter()
            .filter(|e| !e.is_null())
            .map(normalize_entry)
            .collect();
        return Ok(json!({
            "isPlaylist": true,
            "isSearch": !is_url(query),
            "id": data["id"].as_str().unwrap_or(""),
            "title": data["title"].as_str().unwrap_or(if is_url(query) { "Playlist" } else { "Search results" }),
            "uploader": data["uploader"].as_str().or_else(|| data["channel"].as_str()).unwrap_or(""),
            "thumbnail": norm.first().map(|e| e["thumbnail"].clone()).unwrap_or(Value::Null),
            "webpage_url": data["webpage_url"].as_str().unwrap_or(query),
            "extractor": data["extractor_key"].as_str().or_else(|| data["extractor"].as_str()).unwrap_or(""),
            "entries": norm,
            "formats": [],
            "duration": null,
            "subtitles": [],
            "chapters": [],
            "referer": referer,
        }));
    }
    let formats: Vec<Value> = data["formats"]
        .as_array()
        .map(|a| a.iter().map(normalize_format).collect())
        .unwrap_or_default();
    let sub_keys = |v: &Value| -> Vec<String> {
        v.as_object()
            .map(|o| o.keys().cloned().collect())
            .unwrap_or_default()
    };
    let chapters: Vec<Value> = data["chapters"]
        .as_array()
        .map(|a| {
            a.iter()
                .map(|c| json!({"title": c["title"], "start_time": c["start_time"], "end_time": c["end_time"]}))
                .collect()
        })
        .unwrap_or_default();
    Ok(json!({
        "isPlaylist": false,
        "isSearch": false,
        "id": data["id"].as_str().unwrap_or(""),
        "title": data["title"].as_str().unwrap_or("Untitled"),
        "uploader": data["uploader"].as_str().or_else(|| data["channel"].as_str()).unwrap_or(""),
        "duration": data["duration"],
        "thumbnail": data["thumbnail"],
        "webpage_url": data["webpage_url"].as_str().unwrap_or(query),
        "extractor": data["extractor_key"].as_str().or_else(|| data["extractor"].as_str()).unwrap_or(""),
        "view_count": data["view_count"],
        "upload_date": data["upload_date"],
        "description": data["description"].as_str().unwrap_or("").chars().take(2000).collect::<String>(),
        "formats": formats,
        "subtitles": sub_keys(&data["subtitles"]),
        "automatic_captions": sub_keys(&data["automatic_captions"]).into_iter().take(30).collect::<Vec<_>>(),
        "chapters": chapters,
        "entries": [],
        "referer": referer,
    }))
}

#[tauri::command]
async fn fetch_info(
    app: AppHandle,
    input: String,
    cookies: Option<String>,
    referer: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        fetch_info_blocking(&app, &input, &cookies, &referer)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn health(app: AppHandle) -> Value {
    let version = run_capture(&app, &["--version".to_string()])
        .map(|v| v.trim().to_string())
        .ok();
    json!({ "ok": true, "ytdlp": version, "ffmpeg": ffmpeg(&app).is_some() })
}

/* ---------- download ---------- */
#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct DownloadOpts {
    url: String,
    #[serde(rename = "type")]
    kind: String,
    format_id: Option<String>,
    container: Option<String>,
    title: Option<String>,
    author: Option<String>,
    filename_template: Option<String>,
    embed_subtitles: bool,
    subtitle_lang: Option<String>,
    embed_chapters: bool,
    embed_metadata: bool,
    embed_thumbnail: bool,
    sponsor_block: Option<String>,
    split_by_chapters: bool,
    cut_start: Option<String>,
    cut_end: Option<String>,
    command: Option<String>,
    cookies: Option<String>,
    custom_args: Option<String>,
    referer: Option<String>,
    download_folder: Option<String>,
}

const BLOCKED_FLAGS: &[&str] = &[
    "--exec",
    "--exec-before-download",
    "--config-location",
    "--config-locations",
    "--batch-file",
    "--cookies-from-browser",
    "--netrc",
    "--netrc-location",
    "--plugin-dirs",
    "--ffmpeg-location",
    "--downloader",
    "--external-downloader",
    "--print-to-file",
    "--load-info-json",
    "--write-info-json",
    "--cache-dir",
    "--proxy",
    "--source-address",
    "--xff",
    "--impersonate",
];

fn parse_command_args(command: &str) -> Result<Vec<String>, String> {
    let mut tokens: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    for ch in command.chars() {
        match quote {
            Some(q) => {
                if ch == q {
                    quote = None;
                } else {
                    cur.push(ch);
                }
            }
            None => {
                if ch == '"' || ch == '\'' {
                    quote = Some(ch);
                } else if ch.is_whitespace() {
                    if !cur.is_empty() {
                        tokens.push(std::mem::take(&mut cur));
                    }
                } else {
                    cur.push(ch);
                }
            }
        }
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    let mut args: Vec<String> = Vec::new();
    let mut i = 0;
    while i < tokens.len() {
        let t = &tokens[i];
        i += 1;
        if t == "yt-dlp" || t == "youtube-dl" || is_url(t) {
            continue;
        }
        let flag = t.split('=').next().unwrap_or("");
        if BLOCKED_FLAGS.contains(&flag) {
            return Err(format!("Flag not allowed: {}", flag));
        }
        if ["-o", "--output", "-P", "--paths", "--cookies"].contains(&flag) {
            i += 1; // skip its value; output/cookies are managed by the app
            continue;
        }
        args.push(t.clone());
    }
    Ok(args)
}

fn sanitize_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if "\\/:*?\"<>|".contains(c) { '_' } else { c })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed: String = collapsed.chars().take(150).collect();
    if trimmed.is_empty() {
        "download".into()
    } else {
        trimmed
    }
}
fn output_name(opts: &DownloadOpts, ext: &str) -> String {
    let mut name = opts
        .filename_template
        .clone()
        .unwrap_or_else(|| "%(title)s".into());
    name = name
        .replace("%(title)s", opts.title.as_deref().unwrap_or("download"))
        .replace("%(uploader)s", opts.author.as_deref().unwrap_or(""))
        .replace("%(ext)s", ext);
    // drop any remaining %(...)x placeholders
    let mut out = String::new();
    let mut rest = name.as_str();
    while let Some(start) = rest.find("%(") {
        out.push_str(&rest[..start]);
        match rest[start..].find(')') {
            Some(end) => {
                let after = &rest[start + end + 1..];
                rest = if after.len() > 1 { &after[1..] } else { "" };
            }
            None => {
                rest = "";
                break;
            }
        }
    }
    out.push_str(rest);
    let base = match out.rfind('.') {
        Some(i) if out.len() - i <= 6 => &out[..i],
        _ => &out[..],
    };
    format!("{}.{}", sanitize_name(base), ext)
}

fn build_download_args(
    app: &AppHandle,
    opts: &DownloadOpts,
    out_template: &str,
    no_rewrite: bool,
) -> Result<Vec<String>, String> {
    let mut args: Vec<String> = vec![
        "--no-warnings".into(), "--no-playlist".into(), "--socket-timeout".into(),
        "20".into(), "--retries".into(), "3".into(),
        "--concurrent-fragments".into(), "8".into(),
        "--newline".into(),
        "--progress-template".into(),
        "VDW|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s".into(),
    ];
    args.extend(proxy_args());
    if let Some(ff) = ffmpeg(app) {
        args.push("--ffmpeg-location".into());
        args.push(ff.to_string_lossy().to_string());
    }
    if let Some(cf) = cookies_file(&opts.cookies) {
        args.push("--cookies".into());
        args.push(cf.to_string_lossy().to_string());
    }
    if let Some(r) = opts.referer.as_ref().filter(|r| !r.trim().is_empty()) {
        args.push("--referer".into());
        args.push(validate_url(r)?);
    } else if is_vimeo(&opts.url) {
        args.push("--referer".into());
        args.push("https://vimeo.com/".into());
    }
    let container = opts.container.as_deref().unwrap_or("original");
    match opts.kind.as_str() {
        "command" => {
            args.extend(parse_command_args(opts.command.as_deref().unwrap_or(""))?);
        }
        "audio" => {
            args.push("-f".into());
            args.push(
                opts.format_id
                    .clone()
                    .unwrap_or_else(|| "bestaudio/best".into()),
            );
            if container != "original" {
                args.extend([
                    "-x".into(),
                    "--audio-format".into(),
                    container.into(),
                    "--audio-quality".into(),
                    "0".into(),
                ]);
            }
        }
        _ => {
            let audio_sel = if container == "mp4" {
                "bestaudio[ext=m4a]/bestaudio"
            } else {
                "bestaudio"
            };
            args.push("-f".into());
            match &opts.format_id {
                Some(fid) if fid.contains('+') || fid == "best" || fid == "worst" => {
                    args.push(fid.clone())
                }
                Some(fid) => args.push(format!("{}+({})/{}/best", fid, audio_sel, fid)),
                None => {
                    if container == "mp4" {
                        args.push("bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/bestvideo+bestaudio/best".into());
                    } else {
                        args.push("bestvideo+bestaudio/best".into());
                    }
                }
            }
            if container != "original" {
                args.push("--merge-output-format".into());
                args.push(container.into());
            }
        }
    }
    if opts.embed_subtitles {
        args.push("--embed-subs".into());
        args.push("--sub-langs".into());
        args.push(format!(
            "{}.*",
            opts.subtitle_lang.as_deref().unwrap_or("en")
        ));
    }
    if opts.embed_chapters {
        args.push("--embed-chapters".into());
    }
    if opts.embed_metadata {
        args.push("--embed-metadata".into());
    }
    if opts.embed_thumbnail {
        args.push("--embed-thumbnail".into());
    }
    match opts.sponsor_block.as_deref() {
        Some("remove") => args.extend(["--sponsorblock-remove".into(), "all".into()]),
        Some("mark") => args.extend(["--sponsorblock-mark".into(), "all".into()]),
        _ => {}
    }
    if opts.split_by_chapters {
        args.push("--split-chapters".into());
    }
    let cut_start = opts.cut_start.as_deref().unwrap_or("");
    let cut_end = opts.cut_end.as_deref().unwrap_or("");
    if !cut_start.is_empty() || !cut_end.is_empty() {
        args.push("--download-sections".into());
        args.push(format!(
            "*{}-{}",
            if cut_start.is_empty() { "0" } else { cut_start },
            if cut_end.is_empty() { "inf" } else { cut_end }
        ));
        args.push("--force-keyframes-at-cuts".into());
    }
    if opts.kind != "command" {
        if let Some(custom) = opts.custom_args.as_ref().filter(|c| !c.trim().is_empty()) {
            args.extend(parse_command_args(custom)?);
        }
    }
    args.push("-o".into());
    args.push(out_template.to_string());
    let mut final_url = validate_url(&opts.url)?;
    if !no_rewrite {
        if let Some(alt) = vimeo_alternate(&final_url) {
            if alt.contains("player.vimeo.com") {
                final_url = alt;
            }
        }
    }
    args.push("--".into());
    args.push(final_url);
    Ok(args)
}

fn kill_tree(pid: u32) {
    #[cfg(windows)]
    {
        let mut cmd = Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
        hide_console(&mut cmd);
        let _ = cmd.output();
    }
    #[cfg(unix)]
    {
        let _ = Command::new("kill")
            .args(["-TERM", &format!("-{}", pid)])
            .output();
    }
}

fn download_blocking(
    app: &AppHandle,
    state: &AppState,
    id: &str,
    opts: &DownloadOpts,
) -> Result<Value, String> {
    let dir = std::env::temp_dir().join(format!("vdw-dl-{}", unique_suffix()));
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let result = download_attempt(app, state, id, opts, &dir, false).or_else(|first_err| {
        if first_err == "cancelled" {
            return Err(first_err);
        }
        // Vimeo: retry with the other URL form
        match vimeo_alternate(&opts.url) {
            Some(alt) => {
                let mut retry = opts.clone();
                if opts.url.contains("player.vimeo.com") {
                    retry.url = alt;
                }
                download_attempt(app, state, id, &retry, &dir, true).map_err(|e| {
                    if e == "cancelled" {
                        e
                    } else {
                        friendly_error(&e, &opts.url, opts.cookies.is_some())
                    }
                })
            }
            None => Err(friendly_error(
                &first_err,
                &opts.url,
                opts.cookies.is_some(),
            )),
        }
    });
    let _ = std::fs::remove_dir_all(&dir);
    result
}

fn download_attempt(
    app: &AppHandle,
    state: &AppState,
    id: &str,
    opts: &DownloadOpts,
    dir: &Path,
    no_rewrite: bool,
) -> Result<Value, String> {
    let template = if opts.split_by_chapters {
        dir.join("%(chapter_number)03d - %(chapter_title)s.%(ext)s")
    } else {
        dir.join("file.%(ext)s")
    };
    let args = build_download_args(app, opts, &template.to_string_lossy(), no_rewrite)?;
    let mut cmd = Command::new(ytdlp(app));
    cmd.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);
    #[cfg(unix)]
    cmd.process_group(0);
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Could not run yt-dlp: {}", e))?;
    let pid = child.id();
    state.children.lock().unwrap().insert(id.to_string(), pid);

    let stderr_buf = Arc::new(Mutex::new(String::new()));
    if let Some(mut err) = child.stderr.take() {
        let buf = Arc::clone(&stderr_buf);
        std::thread::spawn(move || {
            let mut s = String::new();
            let _ = err.read_to_string(&mut s);
            *buf.lock().unwrap() = s;
        });
    }
    if let Some(out) = child.stdout.take() {
        for line in BufReader::new(out).lines() {
            let Ok(line) = line else { break };
            if let Some(rest) = line.strip_prefix("VDW|") {
                let parts: Vec<&str> = rest.split('|').collect();
                let downloaded: f64 = parts.first().and_then(|v| v.parse().ok()).unwrap_or(0.0);
                let total: f64 = parts
                    .get(1)
                    .and_then(|v| v.parse().ok())
                    .filter(|v: &f64| *v > 0.0)
                    .or_else(|| parts.get(2).and_then(|v| v.parse().ok()))
                    .unwrap_or(0.0);
                let percent = if total > 0.0 {
                    (downloaded / total * 100.0).round() as i64
                } else {
                    0
                };
                let speed: f64 = parts.get(3).and_then(|v| v.parse().ok()).unwrap_or(0.0);
                let eta: f64 = parts.get(4).and_then(|v| v.parse().ok()).unwrap_or(0.0);
                let _ = app.emit(
                    "download-progress",
                    json!({
                        "id": id,
                        "percent": percent,
                        "received": downloaded as i64,
                        "speed": speed as i64,
                        "eta": eta as i64,
                    }),
                );
            }
        }
    }
    let status = child.wait().map_err(|e| e.to_string())?;
    let was_cancelled = !state.children.lock().unwrap().contains_key(id);
    state.children.lock().unwrap().remove(id);
    if !status.success() {
        if was_cancelled {
            return Err("cancelled".into());
        }
        // give the stderr thread a moment to finish
        std::thread::sleep(std::time::Duration::from_millis(150));
        return Err(clean_error(&stderr_buf.lock().unwrap()));
    }

    // collect produced files and move them to ~/Downloads/Video Downloader
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .map_err(|e| e.to_string())?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| !p.to_string_lossy().ends_with(".part"))
        .collect();
    files.sort();
    if files.is_empty() {
        return Err("Download produced no file".into());
    }
    let dest_dir = match opts
        .download_folder
        .as_ref()
        .map(|f| f.trim())
        .filter(|f| !f.is_empty())
    {
        Some(folder) => PathBuf::from(folder),
        None => app
            .path()
            .download_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join("Video Downloader"),
    };
    std::fs::create_dir_all(&dest_dir).map_err(|e| e.to_string())?;
    let mut saved: Vec<PathBuf> = Vec::new();
    for (idx, file) in files.iter().enumerate() {
        let ext = file
            .extension()
            .map(|e| e.to_string_lossy().to_string())
            .unwrap_or_else(|| "bin".into());
        let desired = if files.len() == 1 {
            output_name(opts, &ext)
        } else {
            // split-by-chapters: keep chapter file names
            file.file_name()
                .map(|n| sanitize_name(&n.to_string_lossy()))
                .unwrap_or_else(|| format!("chapter-{}.{}", idx + 1, ext))
        };
        let mut target = dest_dir.join(&desired);
        if target.exists() {
            let stem = Path::new(&desired)
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_else(|| "download".into());
            let mut i = 1;
            while target.exists() {
                target = dest_dir.join(format!("{} ({}).{}", stem, i, ext));
                i += 1;
            }
        }
        if std::fs::rename(file, &target).is_err() {
            std::fs::copy(file, &target).map_err(|e| e.to_string())?;
        }
        saved.push(target);
    }
    let first = &saved[0];
    Ok(json!({
        "filename": first.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default(),
        "path": if saved.len() == 1 {
            first.to_string_lossy().to_string()
        } else {
            format!("{} ({} files)", dest_dir.to_string_lossy(), saved.len())
        },
    }))
}

#[tauri::command]
async fn download(app: AppHandle, id: String, opts: DownloadOpts) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        download_blocking(&app, &state, &id, &opts)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn cancel_download(state: State<'_, AppState>, id: String) {
    if let Some(pid) = state.children.lock().unwrap().remove(&id) {
        kill_tree(pid);
    }
}

#[tauri::command]
fn open_url(url: String) -> Result<(), String> {
    if !url.starts_with("https://github.com/muhammadmahdi0/video-downloader-web/") {
        return Err("URL not allowed".into());
    }
    #[cfg(windows)]
    {
        let mut cmd = Command::new("cmd");
        cmd.args(["/C", "start", "", &url]);
        hide_console(&mut cmd);
        cmd.spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&url)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn open_folder(app: AppHandle, path: String) -> Result<(), String> {
    let dir = if path.trim().is_empty() {
        app.path()
            .download_dir()
            .map_err(|e| e.to_string())?
            .join("Video Downloader")
    } else {
        PathBuf::from(path.trim())
    };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        let mut cmd = Command::new("explorer");
        cmd.arg(&dir);
        hide_console(&mut cmd);
        cmd.spawn().map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "linux")]
    {
        Command::new("xdg-open")
            .arg(&dir)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// In-app update: download the new installer from this repo's GitHub Release,
/// install it silently and relaunch — no browser involved.
fn download_update_file(app: &AppHandle, url: &str, dest: &Path) -> Result<(), String> {
    let mut resp = reqwest::blocking::get(url).map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("Update download failed: HTTP {}", resp.status()));
    }
    let total = resp.content_length().unwrap_or(0);
    let mut file = std::fs::File::create(dest).map_err(|e| e.to_string())?;
    let mut buf = [0u8; 65536];
    let mut received: u64 = 0;
    let mut last_emit = std::time::Instant::now();
    loop {
        let n = resp.read(&mut buf).map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        file.write_all(&buf[..n]).map_err(|e| e.to_string())?;
        received += n as u64;
        if last_emit.elapsed().as_millis() >= 200 {
            last_emit = std::time::Instant::now();
            let percent = if total > 0 {
                (received * 100 / total) as i64
            } else {
                0
            };
            let _ = app.emit(
                "update-progress",
                json!({ "percent": percent, "received": received, "total": total }),
            );
        }
    }
    let _ = app.emit(
        "update-progress",
        json!({ "percent": 100, "received": received, "total": total }),
    );
    Ok(())
}

#[tauri::command]
async fn download_and_install_update(app: AppHandle, url: String) -> Result<(), String> {
    if !url.starts_with("https://github.com/muhammadmahdi0/video-downloader-web/releases/download/")
    {
        return Err("Update URL not allowed".into());
    }
    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let file_name = url.rsplit('/').next().unwrap_or("update").to_string();
        let dest = std::env::temp_dir().join(format!("vdw-update-{}", file_name));
        download_update_file(&app, &url, &dest)?;

        #[cfg(windows)]
        {
            // Helper script: wait for this app to exit, install silently, relaunch.
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let bat = std::env::temp_dir().join("vdw-update-install.bat");
            let script = format!(
                "@echo off\r\ntimeout /t 2 /nobreak >nul\r\n\"{}\" /S\r\nstart \"\" \"{}\"\r\ndel \"%~f0\"\r\n",
                dest.to_string_lossy(),
                exe.to_string_lossy()
            );
            std::fs::write(&bat, script).map_err(|e| e.to_string())?;
            let mut cmd = Command::new("cmd");
            cmd.args(["/C", &bat.to_string_lossy()]);
            {
                use std::os::windows::process::CommandExt;
                // CREATE_NO_WINDOW | DETACHED_PROCESS
                cmd.creation_flags(0x0800_0000 | 0x0000_0008);
            }
            cmd.spawn().map_err(|e| e.to_string())?;
            std::thread::sleep(std::time::Duration::from_millis(400));
            app.exit(0);
        }
        #[cfg(target_os = "macos")]
        {
            // dest is Video.Downloader_aarch64.app.tar.gz
            let extract_dir = std::env::temp_dir().join("vdw-update-extract");
            let _ = std::fs::remove_dir_all(&extract_dir);
            std::fs::create_dir_all(&extract_dir).map_err(|e| e.to_string())?;
            let status = Command::new("tar")
                .args(["-xzf", &dest.to_string_lossy(), "-C", &extract_dir.to_string_lossy()])
                .status()
                .map_err(|e| e.to_string())?;
            if !status.success() {
                return Err("Could not extract the update".into());
            }
            let new_app = extract_dir.join("Video Downloader.app");
            let target = PathBuf::from("/Applications/Video Downloader.app");
            let _ = std::fs::remove_dir_all(&target);
            let status = Command::new("cp")
                .args(["-R", &new_app.to_string_lossy(), "/Applications/"])
                .status()
                .map_err(|e| e.to_string())?;
            if !status.success() {
                return Err("Could not install the update into /Applications".into());
            }
            let _ = Command::new("xattr")
                .args(["-dr", "com.apple.quarantine", &target.to_string_lossy()])
                .status();
            Command::new("open")
                .arg(&target)
                .spawn()
                .map_err(|e| e.to_string())?;
            std::thread::sleep(std::time::Duration::from_millis(400));
            app.exit(0);
        }
        #[cfg(target_os = "linux")]
        {
            // AppImage self-replace when running as an AppImage
            if let Ok(appimage) = std::env::var("APPIMAGE") {
                #[cfg(unix)]
                {
                    use std::os::unix::fs::PermissionsExt;
                    let _ = std::fs::set_permissions(
                        &dest,
                        std::fs::Permissions::from_mode(0o755),
                    );
                }
                std::fs::copy(&dest, &appimage).map_err(|e| e.to_string())?;
                Command::new(&appimage).spawn().map_err(|e| e.to_string())?;
                std::thread::sleep(std::time::Duration::from_millis(400));
                app.exit(0);
            }
            return Err(
                "Automatic install is only available for the AppImage build on Linux".into(),
            );
        }
        #[allow(unreachable_code)]
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            fetch_info,
            download,
            cancel_download,
            open_url,
            open_folder,
            download_and_install_update,
            health
        ])
        .run(tauri::generate_context!())
        .expect("error while running Video Downloader");
}
