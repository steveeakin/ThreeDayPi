const http = require('http');
const https = require('https');
const { exec, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

// --- PLATFORM & PATH CONFIGURATION ---
const IS_MAC = process.platform === 'darwin';
const PORT = IS_MAC ? 8000 : 80;
const HTTPS_PORT = IS_MAC  ? 8443 : 443;
const CERT_FILE = path.join(__dirname, 'certs', 'cert.pem');
const KEY_FILE = path.join(__dirname, 'certs', 'key.pem');
const HAS_SSL = fs.existsSync(CERT_FILE) && fs.existsSync(KEY_FILE);

const KIWIX_PORT = 8080;

const DATA_DIR = (!IS_MAC && fs.existsSync('/mnt/ssd')) ? '/mnt/ssd' : __dirname;
const PUBLIC_DIR = path.join(__dirname, 'public');
const MEDIA_DIR = path.join(DATA_DIR, 'media');
const MAPS_DIR = path.join(DATA_DIR, 'maps');
const ZIM_DIR = path.join(DATA_DIR, 'zim');
const STATE_FILE = path.join(__dirname, 'state.json');
const WEATHER_FILE = path.join(__dirname, 'weather.json');
const TIDES_FILE = path.join(__dirname, 'tides.json');

const CONFIG_FILE = path.join(__dirname, 'config.json');
let userCfg = {};
if (fs.existsSync(CONFIG_FILE)) {
  try {
    userCfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  } catch (err) {
    console.warn('Warning: Invalid JSON in config.json, using defaults:', err.message);
  }
}

// Network, Location & NOAA Tide Station Settings
const ROUTER_IP = userCfg.routerIp || '192.168.1.1';
const HOME_WIFI_CON = userCfg.homeWifiConnection || 'preconfigured';
const HOTSPOT_CON = userCfg.hotspotConnection || 'ThreeDayHotspot';
const LAT = userCfg.latitude ?? 40.7128;
const LON = userCfg.longitude ?? -74.0060;
const NOAA_STATION = userCfg.noaaStationId || '8518750';
const NOAA_STATION_NAME = userCfg.noaaStationName || 'The Battery, NY';

[
  path.join(MEDIA_DIR, 'music'),
  path.join(MEDIA_DIR, 'videos'),
  path.join(MEDIA_DIR, 'videos', 'tv'),
  MAPS_DIR,
  ZIM_DIR,
  PUBLIC_DIR
].forEach(d => fs.mkdirSync(d, { recursive: true }));

// --- STATE MANAGEMENT ---
let state = {
  isOffline: false,
  outageStart: null,
  consecutiveFailures: 0,
  powerSaveActive: false,
  hotspotActive: false,
  manualHotspot: false
};

if (fs.existsSync(STATE_FILE)) {
  try { state = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch {}
}

let activeRadio = { freq: null, mode: null, rtlProc: null, ffProc: null };
let kiwixProc = null;
let loadedZims = [];

function saveState() {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function runCmd(cmd) {
  return new Promise((resolve) => {
    exec(cmd, (err, stdout, stderr) => resolve({ err, stdout, stderr }));
  });
}

// --- KIWIX MULTI-ZIM LAUNCHER ---
function getZimFiles() {
  if (!fs.existsSync(ZIM_DIR)) return [];
  return fs.readdirSync(ZIM_DIR)
    .filter(f => !f.startsWith('.') && f.toLowerCase().endsWith('.zim'))
    .sort();
}

function startKiwix() {
  if (kiwixProc) {
    try { kiwixProc.kill('SIGKILL'); } catch {}
    kiwixProc = null;
  }
  loadedZims = getZimFiles();
  if (loadedZims.length === 0) {
    console.log('No .zim files found in', ZIM_DIR);
    return;
  }

  const localKiwix = path.join(__dirname, 'kiwix-serve');
  const kiwixBin = (!IS_MAC) ? 'kiwix-serve' : (fs.existsSync(localKiwix) ? localKiwix : 'kiwix-serve');
  const fullPaths = loadedZims.map(f => path.join(ZIM_DIR, f));

  kiwixProc = spawn(kiwixBin, [`--port=${KIWIX_PORT}`, ...fullPaths], { stdio: 'ignore' });
  kiwixProc.on('error', (err) => {
    console.log('kiwix-serve failed to launch:', err.message);
    kiwixProc = null;
  });
  console.log(`Kiwix serving ${loadedZims.length} .zim files on port ${KIWIX_PORT}`);
}

function stopRadio() {
  if (activeRadio.rtlProc) { try { activeRadio.rtlProc.kill('SIGKILL'); } catch {} }
  if (activeRadio.ffProc) { try { activeRadio.ffProc.kill('SIGKILL'); } catch {} }
  activeRadio = { freq: null, mode: null, rtlProc: null, ffProc: null };
}

// --- WEATHER CACHER (Every 30 mins when online) ---
function updateWeather() {
  if (state.isOffline) return;
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${LAT}&longitude=${LON}&current_weather=true&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&temperature_unit=fahrenheit&timezone=auto`;
  https.get(url, (res) => {
    let data = '';
    res.on('data', chunk => data += chunk);
    res.on('end', () => {
      try {
        const parsed = JSON.parse(data);
        parsed.cachedAt = new Date().toISOString();
        fs.writeFileSync(WEATHER_FILE, JSON.stringify(parsed, null, 2));
      } catch {}
    });
  }).on('error', () => {});
}

// --- NOAA TIDE CACHER (7-day offline predictions, refreshed every 6 hours) ---
function fmtNoaaDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    https.get(url, (res) => {
      let data = '';
      res.on('data', c => data += c);
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

async function updateTides() {
  if (state.isOffline) return;
  const now = new Date();
  const start = new Date(now.getTime() - 12 * 3600 * 1000);
  const end = new Date(now.getTime() + 7 * 24 * 3600 * 1000);

  const query = new URLSearchParams({
    product: 'predictions',
    application: 'ThreeDayPi',
    begin_date: fmtNoaaDate(start),
    end_date: fmtNoaaDate(end),
    datum: 'MLLW',
    station: NOAA_STATION,
    time_zone: 'lst_ldt',
    units: 'english',
    interval: 'hilo',
    format: 'json'
  }).toString();

  const host = ['api', 'tidesandcurrents', 'noaa', 'gov'].join('.');
  const url = 'https://' + host + '/api/prod/datagetter?' + query;

  try {
    const hiLo = await fetchJson(url);
    if (Array.isArray(hiLo.predictions) && hiLo.predictions.length > 0) {
      fs.writeFileSync(TIDES_FILE, JSON.stringify({
        station: NOAA_STATION,
        stationName: NOAA_STATION_NAME,
        cachedAt: new Date().toISOString(),
        hiLo: hiLo.predictions
      }, null, 2));
      console.log('Cached ' + hiLo.predictions.length + ' NOAA tide events');
    }
  } catch (err) {
    console.log('NOAA tide fetch failed:', err.message);
  }
}

async function enableEmergencyMode(isManual = false) {
  state.isOffline = true;
  state.outageStart = state.outageStart || Date.now();
  state.manualHotspot = isManual;

  if (!IS_MAC) {
    if (!state.powerSaveActive) {
      // Blank HDMI via both legacy vcgencmd and modern KMS framebuffer
      await runCmd('vcgencmd display_power 0');
      await runCmd('sudo sh -c "echo 1 > /sys/class/graphics/fb0/blank"');
      // Lock CPU to lowest frequency (600 MHz on Pi 3B+) to extend battery runtime
      await runCmd('sudo sh -c "echo powersave | tee /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor"');
      state.powerSaveActive = true;
    }
    if (!state.hotspotActive) {
      await runCmd(`sudo nmcli con down "${HOME_WIFI_CON}"`);
      await runCmd(`sudo nmcli con up ${HOTSPOT_CON}`);
      state.hotspotActive = true;
    }
  }
  saveState();
}

async function disableEmergencyMode() {
  if (!IS_MAC) {
    if (state.hotspotActive) {
      await runCmd(`sudo nmcli con down ${HOTSPOT_CON}`);
      await runCmd(`sudo nmcli con up "${HOME_WIFI_CON}"`);
    }
    if (state.powerSaveActive) {
      await runCmd('vcgencmd display_power 1');
      await runCmd('sudo sh -c "echo 0 > /sys/class/graphics/fb0/blank"');
      await runCmd('sudo sh -c "echo ondemand | tee /sys/devices/system/cpu/cpu*/cpufreq/scaling_governor"');
    }
  }
  state = {
    isOffline: false,
    outageStart: null,
    consecutiveFailures: 0,
    powerSaveActive: false,
    hotspotActive: false,
    manualHotspot: false
  };
  saveState();
}

// --- ROUTER WATCHDOG ---
async function checkNetwork() {
  if (state.manualHotspot) return;

  const pingCmd = IS_MAC ? `ping -c 1 -t 2 ${ROUTER_IP}` : `ping -c 1 -W 2 ${ROUTER_IP}`;
  const { err } = await runCmd(pingCmd);

  if (!err) {
    if (state.isOffline || state.hotspotActive || state.powerSaveActive) {
      if (!IS_MAC) {
        if (state.hotspotActive) {
          await runCmd(`sudo nmcli con down ${HOTSPOT_CON}`);
          await runCmd(`sudo nmcli con up "${HOME_WIFI_CON}"`);
        }
        if (state.powerSaveActive) await runCmd('vcgencmd display_power 1');
      }
      state = { isOffline: false, outageStart: null, consecutiveFailures: 0, powerSaveActive: false, hotspotActive: false };
      saveState();
    } else {
      state.consecutiveFailures = 0;
    }
    return;
  }

  state.consecutiveFailures += 1;
  const offlineSeconds = state.consecutiveFailures * 15;

  if (!state.isOffline && offlineSeconds >= 30) {
    state.isOffline = true;
    state.outageStart = Date.now();
    saveState();
  }
  if (!IS_MAC && offlineSeconds >= 120 && !state.powerSaveActive) {
    await runCmd('vcgencmd display_power 0');
    state.powerSaveActive = true;
    saveState();
  }
  if (!IS_MAC && offlineSeconds >= 300 && !state.hotspotActive) {
    await runCmd(`sudo nmcli con down "${HOME_WIFI_CON}"`);
    await runCmd(`sudo nmcli con up ${HOTSPOT_CON}`);
    state.hotspotActive = true;
    saveState();
  }
}

// --- MEDIA ORGANIZER (MOVIES, TV SHOWS & MUSIC ALBUMS) ---
const AUDIO_EXTS = new Set(['.mp3', '.m4a', '.ogg', '.wav', '.flac', '.aac']);
const VIDEO_EXTS = new Set(['.mp4', '.webm', '.mkv', '.mov', '.m4v']);
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const COVER_NAMES = ['cover', 'folder', 'poster', 'album', 'front', 'artwork', 'thumb', 'show'];

function findFolderArtwork(dirPath, relFolder) {
  if (!fs.existsSync(dirPath)) return null;
  const files = fs.readdirSync(dirPath).filter(f => !f.startsWith('.'));
  const images = files.filter(f => IMAGE_EXTS.has(path.extname(f).toLowerCase()));
  if (images.length === 0) return null;

  for (const name of COVER_NAMES) {
    const match = images.find(img => path.parse(img).name.toLowerCase() === name);
    if (match) return relFolder ? `${relFolder}/${match}` : match;
  }
  return relFolder ? `${relFolder}/${images[0]}` : images[0];
}

function isTvFolder(relPath) {
  if (!relPath) return false;
  const parts = relPath.split('/').map(p => p.toLowerCase());
  return parts.includes('tv') || parts.includes('tv shows') || parts.includes('shows');
}

function buildMediaCatalog(type) {
  const rootDir = path.join(MEDIA_DIR, type);
  const validExts = type === 'music' ? AUDIO_EXTS : VIDEO_EXTS;
  const groups = [];
  if (!fs.existsSync(rootDir)) return groups;

  // 1. Root-level loose files
  const rootEntries = fs.readdirSync(rootDir, { withFileTypes: true }).filter(e => !e.name.startsWith('.'));
  const rootImages = rootEntries
    .filter(e => e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase()))
    .map(e => e.name);

  const looseItems = [];
  for (const entry of rootEntries) {
    if (!entry.isFile()) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!validExts.has(ext)) continue;
    const baseName = path.parse(entry.name).name.toLowerCase();
    const sidecarArt = rootImages.find(img => path.parse(img).name.toLowerCase() === baseName) || null;
    looseItems.push({
      title: path.parse(entry.name).name,
      file: entry.name,
      art: sidecarArt
    });
  }
  if (looseItems.length > 0) {
    looseItems.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
    groups.push({
      folder: type === 'music' ? 'Singles & Loose Tracks' : 'Movies & Videos',
      isTv: false,
      art: null,
      items: looseItems
    });
  }

  // 2. Subfolders (Albums, Movies, or TV Shows)
  function walkSubfolders(currentDir, relPrefix, inheritedArt) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true }).filter(e => !e.name.startsWith('.'));
    const ownArt = findFolderArtwork(currentDir, relPrefix);
    const effectiveArt = ownArt || inheritedArt || null;
    const folderImages = entries
      .filter(e => e.isFile() && IMAGE_EXTS.has(path.extname(e.name).toLowerCase()))
      .map(e => e.name);

    const items = [];
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walkSubfolders(fullPath, relPath, effectiveArt);
      } else if (entry.isFile() && validExts.has(path.extname(entry.name).toLowerCase())) {
        const baseName = path.parse(entry.name).name.toLowerCase();
        const sidecar = folderImages.find(img => path.parse(img).name.toLowerCase() === baseName);
        items.push({
          title: path.parse(entry.name).name,
          file: relPath,
          art: sidecar ? `${relPrefix}/${sidecar}` : effectiveArt
        });
      }
    }

    if (items.length > 0) {
      items.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }));
      const tvFlag = type === 'videos' && isTvFolder(relPrefix);
      const displayFolder = tvFlag
        ? relPrefix.replace(/^tv\//i, '').replace(/\//g, ' - ')
        : relPrefix;

      groups.push({
        folder: displayFolder,
        isTv: tvFlag,
        art: effectiveArt,
        items
      });
    }
  }

  for (const entry of rootEntries) {
    if (entry.isDirectory()) {
      walkSubfolders(path.join(rootDir, entry.name), entry.name, null);
    }
  }

  return groups;
}

// --- FILE & RANGE STREAMING HELPER ---
const MIME = {
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.pmtiles': 'application/octet-stream',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.flac': 'audio/flac',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.mov': 'video/quicktime'
};

function serveFileWithRange(req, res, filePath) {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    return res.end('File not found');
  }
  const stat = fs.statSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME[ext] || 'application/octet-stream';
  const range = req.headers.range;

  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : stat.size - 1;
    res.writeHead(206, {
      'Content-Range': `bytes ${start}-${end}/${stat.size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': (end - start) + 1,
      'Content-Type': contentType
    });
    fs.createReadStream(filePath, { start, end }).pipe(res);
  } else {
    res.writeHead(200, {
      'Content-Length': stat.size,
      'Accept-Ranges': 'bytes',
      'Content-Type': contentType
    });
    fs.createReadStream(filePath).pipe(res);
  }
}

// --- HTTP SERVER ---
async function handleRequest(req, res) {
  const urlObj = new URL(req.url, `http://${req.headers.host}`);

  if (urlObj.pathname === '/api/status') {
    let weather = null;
    let tides = null;
    if (fs.existsSync(WEATHER_FILE)) {
      try { weather = JSON.parse(fs.readFileSync(WEATHER_FILE, 'utf8')); } catch {}
    }
    if (fs.existsSync(TIDES_FILE)) {
      try { tides = JSON.parse(fs.readFileSync(TIDES_FILE, 'utf8')); } catch {}
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({
      platform: IS_MAC ? 'macOS Test Mode' : 'Raspberry Pi',
      dataDir: DATA_DIR,
      hasMap: fs.existsSync(path.join(MAPS_DIR, 'usa.pmtiles')),
      zims: loadedZims,
      state,
      weather,
      tides,
      media: {
        videos: buildMediaCatalog('videos'),
        music: buildMediaCatalog('music')
      },
      radio: { freq: activeRadio.freq, mode: activeRadio.mode }
    }));
  }

  if (urlObj.pathname === '/api/rescan-zims') {
    startKiwix();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify({ zims: loadedZims }));
  }

  if (urlObj.pathname === '/api/simulate-outage') {
    if (state.isOffline) {
      state = { isOffline: false, outageStart: null, consecutiveFailures: 0, powerSaveActive: false, hotspotActive: false };
    } else {
      state.isOffline = true;
      state.outageStart = Date.now();
    }
    saveState();
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(state));
  }

  if (urlObj.pathname === '/api/toggle-hotspot') {
    if (state.hotspotActive || state.manualHotspot) {
      await disableEmergencyMode();
    } else {
      await enableEmergencyMode(true);
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    return res.end(JSON.stringify(state));
  }

  if (urlObj.pathname === '/radio/stream') {
    stopRadio();
    const freq = (urlObj.searchParams.get('freq') || '162.55M').replace(/[^0-9.kMG]/g, '');
    const mode = ['fm', 'wbfm', 'am', 'usb', 'lsb'].includes(urlObj.searchParams.get('mode'))
      ? urlObj.searchParams.get('mode') : 'fm';
    const direct = urlObj.searchParams.get('direct') === '1';

    const sampleRate = mode === 'wbfm' ? '170k' : '24k';
    const rtlArgs = ['-f', freq, '-M', mode, '-s', sampleRate, '-r', '24k', '-g', '35'];
    if (direct) rtlArgs.push('-E', 'direct');
    rtlArgs.push('-');

    const rtl = spawn('rtl_fm', rtlArgs);
    const ff = spawn('ffmpeg', ['-f', 's16le', '-ar', '24000', '-ac', '1', '-i', 'pipe:0', '-f', 'mp3', '-b:a', '64k', 'pipe:1']);

    rtl.on('error', () => { stopRadio(); if (!res.headersSent) { res.writeHead(500); res.end('rtl_fm error'); } });
    rtl.on('exit', (code) => {
      if (code !== 0 && !res.headersSent) { res.writeHead(503); res.end('No RTL-SDR device connected'); }
      stopRadio();
    });
    ff.on('error', () => stopRadio());

    rtl.stdout.pipe(ff.stdin);
    activeRadio = { freq, mode, rtlProc: rtl, ffProc: ff };

    ff.stdout.once('data', (firstChunk) => {
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Cache-Control': 'no-cache, no-store',
        'Connection': 'keep-alive'
      });
      res.write(firstChunk);
      ff.stdout.pipe(res);
    });

    req.on('close', () => stopRadio());
    return;
  }

  if (urlObj.pathname === '/radio/stop') {
    stopRadio();
    res.writeHead(200);
    return res.end('Stopped');
  }

  if (urlObj.pathname.startsWith('/public/')) {
    const safe = path.normalize(urlObj.pathname.replace('/public/', '')).replace(/^(\.\.[\/\\])+/, '');
    return serveFileWithRange(req, res, path.join(PUBLIC_DIR, safe));
  }

  if (urlObj.pathname === '/maps/usa.pmtiles') {
    return serveFileWithRange(req, res, path.join(MAPS_DIR, 'usa.pmtiles'));
  }

  if (urlObj.pathname.startsWith('/media/')) {
    const safe = decodeURIComponent(urlObj.pathname.replace('/media/', '')).replace(/^(\.\.[\/\\])+/, '');
    return serveFileWithRange(req, res, path.join(MEDIA_DIR, safe));
  }

  // Unified Dashboard UI (Pure ASCII + Explicit UTF-8)
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Three-Day Pi Emergency Hub</title>
  <link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%23121212'/%3E%3Cpath d='M32 6L10 15v16c0 14.5 9.4 27.8 22 32 12.6-4.2 22-17.5 22-32V15L32 6z' fill='%231e1e1e' stroke='%2300e5ff' stroke-width='3'/%3E%3Cpath d='M35 16L21 35h11l-3 14 14-19H32l3-14z' fill='%23ff9100'/%3E%3C/svg%3E">
  <link rel="stylesheet" href="/public/maplibre-gl.css">
  <script src="/public/pmtiles.js"></script>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; background: #121212; color: #eee; max-width: 1080px; margin: 0 auto; padding: 16px; }
    .header-bar { display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; margin-bottom: 14px; gap: 8px; }
    .badge { background: #263238; color: #80cbc4; padding: 5px 12px; border-radius: 12px; font-size: 0.85em; }
    .grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px; }
    @media (max-width: 760px) { .grid { grid-template-columns: 1fr; } }
    .full-row { grid-column: 1 / -1; }
    .card { background: #1e1e1e; border-radius: 10px; padding: 16px; border-left: 5px solid #4caf50; }
    .offline { border-left-color: #ff5252; }
    .sdr { border-left-color: #00e5ff; }
    .weather { border-left-color: #ffd54f; }
    .tides { border-left-color: #29b6f6; }
    .libs { border-left-color: #66bb6a; }
    .media { border-left-color: #b388ff; }
    .map-card { border-left-color: #ff9100; }
    h1, h2, h3 { margin-top: 0; }
    .btn { display: inline-block; background: #2979ff; color: #fff; padding: 9px 13px; border-radius: 6px; text-decoration: none; font-weight: bold; border: none; cursor: pointer; margin: 4px 4px 4px 0; font-size: 0.88em; }
    .btn-stop { background: #d32f2f; }
    .btn-sim { background: #455a64; }
    .btn-zim { background: #2e7d32; }
    input, select { background: #2c2c2c; color: #fff; border: 1px solid #444; padding: 8px; border-radius: 6px; }
    audio, video { width: 100%; margin-top: 10px; border-radius: 6px; background: #000; }
    #map { width: 100%; height: 460px; border-radius: 8px; background: #0d1117; }
    table { width: 100%; border-collapse: collapse; font-size: 0.88em; margin-top: 8px; }
    td, th { padding: 5px 6px; border-bottom: 1px solid #2c2c2c; text-align: left; }
    svg.tide-svg { width: 100%; height: 115px; background: #161b22; border-radius: 6px; margin-top: 8px; }

    /* Organized Media Gallery Styles */
    .media-toolbar { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; margin: 12px 0; }
    .media-search { flex: 1; min-width: 220px; }
    .now-playing { color: #b388ff; font-weight: bold; font-size: 0.92em; }
    .media-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-top: 10px; }
    @media (max-width: 760px) { .media-cols { grid-template-columns: 1fr; } }
    .media-scroll { max-height: 460px; overflow-y: auto; padding-right: 4px; }
    .sub-heading { font-size: 0.88em; color: #ccc; margin: 12px 0 8px 0; padding-bottom: 4px; border-bottom: 1px solid #2c2c2c; text-transform: uppercase; letter-spacing: 0.04em; }

    .poster-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 12px; margin-bottom: 16px; }
    .poster-card { background: #252525; border-radius: 8px; overflow: hidden; cursor: pointer; transition: transform 0.12s; border: 1px solid #333; }
    .poster-card:hover { transform: translateY(-2px); border-color: #b388ff; }
    .poster-img { width: 100%; aspect-ratio: 2 / 3; object-fit: cover; display: block; background: #181818; }
    .poster-fallback { width: 100%; aspect-ratio: 2 / 3; display: flex; align-items: center; justify-content: center; background: linear-gradient(135deg, #283593, #1a237e); color: #c5cae9; font-weight: bold; font-size: 0.8em; text-align: center; padding: 8px; box-sizing: border-box; }
    .poster-title { padding: 7px; font-size: 0.82em; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

    .album-card { background: #252525; border-radius: 8px; padding: 10px; margin-bottom: 12px; border: 1px solid #333; }
    .album-header { display: flex; gap: 12px; align-items: center; margin-bottom: 8px; }
    .album-art { width: 58px; height: 58px; border-radius: 6px; object-fit: cover; flex-shrink: 0; background: #181818; }
    .album-fallback { width: 58px; height: 58px; border-radius: 6px; display: flex; align-items: center; justify-content: center; background: linear-gradient(135deg, #4a148c, #311b92); color: #e1bee7; font-weight: bold; font-size: 0.72em; text-align: center; flex-shrink: 0; padding: 4px; box-sizing: border-box; }
    .tv-fallback { background: linear-gradient(135deg, #006064, #004d40); color: #b2ebf2; }
    .track-list { list-style: none; padding: 0; margin: 0; }
    .track-item { padding: 5px 8px; border-radius: 4px; cursor: pointer; font-size: 0.86em; color: #90caf9; display: flex; justify-content: space-between; }
    .track-item:hover { background: #333; }
    .track-item.active { background: #311b92; color: #fff; font-weight: bold; }
  </style>
</head>
<body>
  <div class="header-bar">
    <h1 style="margin:0;">Three-Day Pi Emergency Hub</h1>
    <span id="sys-badge" class="badge">Loading...</span>
  </div>

  <div class="grid">
    <!-- CELL 1: Power & Food Safety -->
    <div id="power-card" class="card">
      <h2>Power &amp; Food Safety</h2>
      <div id="power-status" style="font-size:1.2em;font-weight:bold;">Checking...</div>
      <p id="outage-duration"></p>
      <p><strong>Fridge (4h safe):</strong> <span id="fridge-timer">Powered</span></p>
      <p><strong>Freezer (48h safe):</strong> <span id="freezer-timer">Powered</span></p>
      <button class="btn" id="hotspot-btn" onclick="toggleHotspot()">Enable Hotspot / Travel Mode</button>
      <button class="btn btn-sim" onclick="toggleSim()">Toggle Simulated Outage</button>
    </div>

    <!-- CELL 2: Nooelec RTL-SDR Radio -->
    <div class="card sdr">
      <h2>Nooelec NESDR SMArt v5 Radio</h2>
      <div>
        <button class="btn" onclick="tune('162.55M','fm',0)">NOAA WX 1 (162.55)</button>
        <button class="btn" onclick="tune('162.40M','fm',0)">NOAA WX 2 (162.40)</button>
        <button class="btn" onclick="tune('121.50M','am',0)">Air Guard (121.5)</button>
        <button class="btn" onclick="tune('101.10M','wbfm',0)">WCBS FM (101.1)</button>
        <button class="btn" onclick="tune('7.200M','lsb',1)">40m Ham (7.200 HF)</button>
      </div>
      <div style="margin-top:10px;">
        <input id="freq" value="162.55M" size="9">
        <select id="mode">
          <option value="fm">NFM</option>
          <option value="wbfm">WBFM</option>
          <option value="am">AM</option>
          <option value="usb">USB</option>
          <option value="lsb">LSB</option>
        </select>
        <label><input type="checkbox" id="direct"> HF Direct</label>
        <button class="btn" onclick="tuneCustom()">Tune</button>
        <button class="btn btn-stop" onclick="stopSdr()">Stop</button>
      </div>
      <div id="sdr-status" style="margin-top:8px;font-size:0.9em;color:#aaa;">SDR Idle</div>
      <audio id="sdr-player" controls></audio>
    </div>

    <!-- CELL 3: Weather Forecast -->
    <div class="card weather">
      <h2>Local Weather Forecast</h2>
      <div id="weather-box">Fetching weather...</div>
    </div>

    <!-- CELL 4: Local Tides -->
    <div class="card tides">
      <h2>Local Tides (${NOAA_STATION_NAME})</h2>
      <div id="tide-summary">Loading NOAA tide predictions...</div>
      <svg id="tide-chart" class="tide-svg" viewBox="0 0 360 115" preserveAspectRatio="none"></svg>
      <table id="tide-table"></table>
    </div>

    <!-- CELLS 5 & 6: Offline Knowledge Libraries -->
    <div class="card libs full-row">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
        <h2 style="margin:0;">Offline Knowledge Libraries</h2>
        <div>
          <a class="btn" id="kiwix-home" href="#" target="_blank">Open Full Kiwix Portal (:8080)</a>
          <button class="btn btn-sim" onclick="rescanZims()">Rescan .ZIMs</button>
        </div>
      </div>
      <div id="zim-buttons" style="margin-top:10px;">Scanning zim/ folder...</div>
    </div>

    <!-- CELLS 7 & 8: Organized Local Media Server -->
    <div class="card media full-row">
      <h2>Local Media Server</h2>
      <video id="media-player" controls></video>
      <div class="media-toolbar">
        <input id="media-filter" class="media-search" placeholder="Filter movies, TV shows, albums, or tracks..." oninput="filterMedia()">
        <span id="now-playing" class="now-playing">Select a movie, episode, or track below</span>
      </div>
      <div class="media-cols">
        <div>
          <h3>Movies &amp; TV Shows</h3>
          <div id="video-gallery" class="media-scroll"></div>
        </div>
        <div>
          <h3>Music &amp; Albums</h3>
          <div id="music-gallery" class="media-scroll"></div>
        </div>
      </div>
    </div>

    <!-- CELLS 9 & 10: Offline USA Emergency Map -->
    <div class="card map-card full-row">
      <h2>Offline USA Emergency Map</h2>
      <div style="margin-bottom:8px;">
        <button class="btn" onclick="window.map.flyTo({center:[${LON},${LAT}],zoom:12})">Center Home</button>
        <button class="btn" onclick="window.map.flyTo({center:[-98.5,39.8],zoom:3.5})">Full USA</button>
        <span style="margin-left:10px;font-size:0.85em;">
          <b style="color:#ff5252;">&#9679; Medical/Hospital</b> &nbsp;
          <b style="color:#448aff;">&#9679; Police/Fire</b> &nbsp;
          <b style="color:#69f0ae;">&#9679; Grocery/Fuel/Water</b>
        </span>
      </div>
      <div id="map"></div>
    </div>
  </div>

  <script type="module">
    import * as maplibregl from '/public/maplibre-gl.mjs';

    maplibregl.setWorkerUrl('/public/maplibre-gl-worker.mjs');

    const kiwixBase = 'http://' + window.location.hostname + ':${KIWIX_PORT}';
    document.getElementById('kiwix-home').href = kiwixBase;

    let cachedMedia = { videos: [], music: [] };
    let playbackQueue = { type: null, items: [], index: -1 };

    window.tune = function(f, m, d) {
      document.getElementById('freq').value = f;
      document.getElementById('mode').value = m;
      document.getElementById('direct').checked = !!d;
      const p = document.getElementById('sdr-player');
      p.src = '/radio/stream?freq=' + encodeURIComponent(f) + '&mode=' + m + '&direct=' + (d ? 1 : 0) + '&t=' + Date.now();
      p.play().catch(() => {
        document.getElementById('sdr-status').textContent = 'No RTL-SDR device connected or stream unavailable';
      });
      document.getElementById('sdr-status').textContent = 'Tuning ' + f + ' (' + m.toUpperCase() + ')...';
    };

    window.tuneCustom = function() {
      window.tune(document.getElementById('freq').value, document.getElementById('mode').value, document.getElementById('direct').checked);
    };

    window.stopSdr = async function() {
      const p = document.getElementById('sdr-player');
      p.pause(); p.removeAttribute('src');
      await fetch('/radio/stop');
      document.getElementById('sdr-status').textContent = 'SDR Stopped';
    };

    function encodeMediaUrl(type, relFile) {
      return '/media/' + type + '/' + relFile.split('/').map(encodeURIComponent).join('/');
    }

    window.playMedia = function(type, item, queueList = null, queueIdx = -1) {
      const vp = document.getElementById('media-player');
      vp.src = encodeMediaUrl(type, item.file);
      vp.poster = item.art ? encodeMediaUrl(type, item.art) : '';
      vp.play();
      document.getElementById('now-playing').textContent = 'Playing: ' + item.title;
      if (queueList && queueIdx >= 0) {
        playbackQueue = { type, items: queueList, index: queueIdx };
      } else {
        playbackQueue = { type: null, items: [], index: -1 };
      }
      renderMediaGalleries();
    };

    // Auto-advance to next track or next TV episode
    document.getElementById('media-player').addEventListener('ended', () => {
      if (playbackQueue.items.length > 0 && playbackQueue.index + 1 < playbackQueue.items.length) {
        const nextIdx = playbackQueue.index + 1;
        window.playMedia(playbackQueue.type, playbackQueue.items[nextIdx], playbackQueue.items, nextIdx);
      }
    });

    window.filterMedia = function() {
      renderMediaGalleries();
    };

    window.toggleSim = async function() {
      await fetch('/api/simulate-outage');
      refresh();
    };

    window.rescanZims = async function() {
      await fetch('/api/rescan-zims');
      refresh();
    };

    function formatMs(ms) {
      if (ms <= 0) return 'EXPIRED';
      return Math.floor(ms / 3600000) + 'h ' + Math.floor((ms % 3600000) / 60000) + 'm left';
    }

    function formatZimLabel(filename) {
      const low = filename.toLowerCase();
      if (low.includes('medicine') || low.includes('wikimed')) return 'WikiMed Medical';
      if (low.includes('wikipedia')) return 'Wikipedia';
      if (low.includes('ifixit')) return 'iFixit Repair';
      if (low.includes('knot')) return 'Knots Guide';
      return filename.replace(/\.zim$/i, '');
    }

    function renderZims(zims) {
      const box = document.getElementById('zim-buttons');
      box.innerHTML = '';
      if (!zims || zims.length === 0) {
        box.textContent = 'No .zim files detected in zim/ folder yet.';
        return;
      }
      zims.forEach(file => {
        const bookSlug = file.replace(/\.zim$/i, '');
        const a = document.createElement('a');
        a.className = 'btn btn-zim';
        a.href = kiwixBase + '/' + encodeURIComponent(bookSlug) + '/';
        a.target = '_blank';
        a.textContent = formatZimLabel(file);
        a.title = file;
        box.appendChild(a);
      });
    }

    function renderCompactSeriesCard(container, mediaType, group, items, activeSrc, isTvCard) {
      const card = document.createElement('div');
      card.className = 'album-card';

      const header = document.createElement('div');
      header.className = 'album-header';

      if (group.art) {
        const img = document.createElement('img');
        img.className = 'album-art';
        img.src = encodeMediaUrl(mediaType, group.art);
        header.appendChild(img);
      } else {
        const fb = document.createElement('div');
        fb.className = isTvCard ? 'album-fallback tv-fallback' : 'album-fallback';
        fb.textContent = isTvCard ? 'TV' : 'ALBUM';
        header.appendChild(fb);
      }

      const meta = document.createElement('div');
      const unitLabel = isTvCard ? 'episode(s)' : 'track(s)';
      meta.innerHTML = '<strong>' + group.folder + '</strong><br><small style="color:#aaa;">' + items.length + ' ' + unitLabel + '</small>';
      header.appendChild(meta);
      card.appendChild(header);

      const ul = document.createElement('ul');
      ul.className = 'track-list';
      items.forEach((item, idx) => {
        const li = document.createElement('li');
        li.className = 'track-item' + (activeSrc.endsWith(encodeMediaUrl(mediaType, item.file)) ? ' active' : '');
        li.textContent = item.title;
        li.onclick = () => window.playMedia(mediaType, item, items, idx);
        ul.appendChild(li);
      });
      card.appendChild(ul);
      container.appendChild(card);
    }

        function renderMediaGalleries() {
      const q = document.getElementById('media-filter').value.trim().toLowerCase();
      const activeSrc = document.getElementById('media-player').getAttribute('src') || '';

      // 1. Render Videos (Flowing Poster Grid for Movies + Album-Style Episode Cards for TV)
      const vBox = document.getElementById('video-gallery');
      vBox.innerHTML = '';
      let videoCount = 0;
      let sharedMovieGrid = null;

      cachedMedia.videos.forEach(group => {
        const filtered = group.items.filter(item =>
          !q || item.title.toLowerCase().includes(q) || group.folder.toLowerCase().includes(q)
        );
        if (filtered.length === 0) return;
        videoCount += filtered.length;

        const parts = group.folder.toLowerCase().split('/');
        const isTv = parts.some(p =>
          p === 'tv' || p.startsWith('season') || p.startsWith('series') || /^s\d+$/i.test(p)
        ) || (group.folder !== 'Movies & Videos' && group.items.length > 1);

        if (isTv) {
          sharedMovieGrid = null;
          const showCard = document.createElement('div');
          showCard.className = 'album-card';

          const header = document.createElement('div');
          header.className = 'album-header';

          if (group.art) {
            const img = document.createElement('img');
            img.className = 'album-art';
            img.src = encodeMediaUrl('videos', group.art);
            header.appendChild(img);
          } else {
            const fb = document.createElement('div');
            fb.className = 'album-fallback';
            fb.textContent = 'TV';
            header.appendChild(fb);
          }

          const cleanTitle = group.folder.split('/').filter(p => p.toLowerCase() !== 'tv').join(' / ');
          const meta = document.createElement('div');
          meta.innerHTML = '<strong>' + cleanTitle + '</strong><br><small style="color:#aaa;">' + filtered.length + ' episode(s)</small>';
          header.appendChild(meta);
          showCard.appendChild(header);

          const ul = document.createElement('ul');
          ul.className = 'track-list';
          filtered.forEach((item, idx) => {
            const li = document.createElement('li');
            li.className = 'track-item' + (activeSrc.endsWith(encodeMediaUrl('videos', item.file)) ? ' active' : '');
            li.textContent = item.title;
            li.onclick = () => window.playMedia('videos', item, filtered, idx);
            ul.appendChild(li);
          });
          showCard.appendChild(ul);
          vBox.appendChild(showCard);
        } else {
          if (!sharedMovieGrid) {
            sharedMovieGrid = document.createElement('div');
            sharedMovieGrid.className = 'poster-grid';
            vBox.appendChild(sharedMovieGrid);
          }

          filtered.forEach(item => {
            const card = document.createElement('div');
            card.className = 'poster-card';
            card.onclick = () => window.playMedia('videos', item);

            if (item.art) {
              const img = document.createElement('img');
              img.className = 'poster-img';
              img.src = encodeMediaUrl('videos', item.art);
              img.alt = item.title;
              card.appendChild(img);
            } else {
              const fb = document.createElement('div');
              fb.className = 'poster-fallback';
              fb.textContent = item.title;
              card.appendChild(fb);
            }

            const title = document.createElement('div');
            title.className = 'poster-title';
            title.textContent = item.title;
            title.title = item.title;
            card.appendChild(title);
            sharedMovieGrid.appendChild(card);
          });
        }
      });
      if (videoCount === 0) vBox.innerHTML = '<div style="color:#888;">No matching videos in media/videos</div>';

      // 2. Render Music (Album Art Cards + Tracklists)
      const mBox = document.getElementById('music-gallery');
      mBox.innerHTML = '';
      let musicCount = 0;

      cachedMedia.music.forEach(group => {
        const filtered = group.items.filter(item =>
          !q || item.title.toLowerCase().includes(q) || group.folder.toLowerCase().includes(q)
        );
        if (filtered.length === 0) return;
        musicCount += filtered.length;

        const albumCard = document.createElement('div');
        albumCard.className = 'album-card';

        const header = document.createElement('div');
        header.className = 'album-header';

        if (group.art) {
          const img = document.createElement('img');
          img.className = 'album-art';
          img.src = encodeMediaUrl('music', group.art);
          header.appendChild(img);
        } else {
          const fb = document.createElement('div');
          fb.className = 'album-fallback';
          fb.textContent = 'ALBUM';
          header.appendChild(fb);
        }

        const meta = document.createElement('div');
        meta.innerHTML = '<strong>' + group.folder + '</strong><br><small style="color:#aaa;">' + filtered.length + ' track(s)</small>';
        header.appendChild(meta);
        albumCard.appendChild(header);

        const ul = document.createElement('ul');
        ul.className = 'track-list';
        filtered.forEach((item, idx) => {
          const li = document.createElement('li');
          li.className = 'track-item' + (activeSrc.endsWith(encodeMediaUrl('music', item.file)) ? ' active' : '');
          li.textContent = item.title;
          li.onclick = () => window.playMedia('music', item, filtered, idx);
          ul.appendChild(li);
        });
        albumCard.appendChild(ul);
        mBox.appendChild(albumCard);
      });
      if (musicCount === 0) mBox.innerHTML = '<div style="color:#888;">No matching music in media/music</div>';
    }

    function renderTides(tides) {
      const sumEl = document.getElementById('tide-summary');
      const tableEl = document.getElementById('tide-table');
      const svgEl = document.getElementById('tide-chart');

      if (!tides || !Array.isArray(tides.hiLo) || tides.hiLo.length === 0) {
        sumEl.textContent = 'Tide predictions will cache once online.';
        return;
      }

      const now = Date.now();
      const parseTs = (s) => {
        const [datePart, timePart] = s.split(' ');
        const [y, m, d] = datePart.split('-').map(Number);
        const [hr, min] = timePart.split(':').map(Number);
        return new Date(y, m - 1, d, hr, min).getTime();
      };

      const allPts = tides.hiLo.map(p => ({ ts: parseTs(p.t), v: parseFloat(p.v), type: p.type }));
      const upcoming = allPts.filter(p => p.ts >= now - 3600000).slice(0, 4);
      const next = upcoming.find(p => p.ts >= now) || upcoming;

      if (next) {
        const label = next.type === 'H' ? 'High Tide' : 'Low Tide';
        const timeStr = new Date(next.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        sumEl.innerHTML = '<strong>Next: ' + label + '</strong> at ' + timeStr + ' (' + next.v.toFixed(1) + ' ft)';
      }

      tableEl.innerHTML = '<tr><th>Event</th><th>Time</th><th>Height</th></tr>' +
        upcoming.map(p => {
          const d = new Date(p.ts);
          const day = d.toLocaleDateString([], { weekday: 'short' });
          const tm = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
          return '<tr><td>' + (p.type === 'H' ? 'High' : 'Low') + '</td><td>' + day + ' ' + tm + '</td><td>' + p.v.toFixed(1) + ' ft</td></tr>';
        }).join('');

      // Smooth cosine interpolation between High/Low points over a 36-hour window
      const winStart = now - 6 * 3600000;
      const winEnd = now + 30 * 3600000;
      const curvePts = [];
      for (let i = 0; i < allPts.length - 1; i++) {
        const p1 = allPts[i];
        const p2 = allPts[i + 1];
        if (p2.ts < winStart || p1.ts > winEnd) continue;
        const steps = 16;
        for (let s = 0; s <= steps; s++) {
          const f = s / steps;
          const ts = p1.ts + (p2.ts - p1.ts) * f;
          const mu = (1 - Math.cos(f * Math.PI)) / 2;
          const v = p1.v * (1 - mu) + p2.v * mu;
          if (ts >= winStart && ts <= winEnd) curvePts.push({ ts, v });
        }
      }

      if (curvePts.length > 2) {
        const minV = Math.min(...curvePts.map(p => p.v));
        const maxV = Math.max(...curvePts.map(p => p.v));
        const spanV = Math.max(0.5, maxV - minV);
        const toX = (ts) => ((ts - winStart) / (winEnd - winStart)) * 360;
        const toY = (v) => 100 - ((v - minV) / spanV) * 80;

        const poly = curvePts.map(p => toX(p.ts).toFixed(1) + ',' + toY(p.v).toFixed(1)).join(' ');
        const nowX = toX(now).toFixed(1);
        svgEl.innerHTML =
          '<polyline fill="none" stroke="#29b6f6" stroke-width="2.5" points="' + poly + '" />' +
          '<line x1="' + nowX + '" y1="5" x2="' + nowX + '" y2="110" stroke="#ff5252" stroke-width="1.5" stroke-dasharray="3,3" />' +
          '<text x="' + (parseFloat(nowX) + 4) + '" y="16" fill="#ff8a80" font-size="10">NOW</text>';
      }
    }

    window.toggleHotspot = async function() {
      const btn = document.getElementById('hotspot-btn');
      btn.disabled = true;
      btn.textContent = 'Switching Wi-Fi...';
      await fetch('/api/toggle-hotspot');
      btn.disabled = false;
      refresh();
    };

    async function refresh() {
      const res = await fetch('/api/status');
      const data = await res.json();
      document.getElementById('sys-badge').textContent =
        data.platform + ' | ' + data.zims.length + ' .ZIMs' + (data.hasMap ? ' | USA Map Ready' : ' | No usa.pmtiles');

      const pCard = document.getElementById('power-card');
      if (data.state.isOffline && data.state.outageStart) {
        pCard.className = 'card offline';
        const elapsed = Date.now() - data.state.outageStart;
        document.getElementById('power-status').textContent = 'GRID POWER OFFLINE';
        document.getElementById('outage-duration').textContent = 'Started: ' + new Date(data.state.outageStart).toLocaleTimeString();
        document.getElementById('fridge-timer').textContent = formatMs((4 * 3600000) - elapsed);
        document.getElementById('freezer-timer').textContent = formatMs((48 * 3600000) - elapsed);
      } else {
        pCard.className = 'card';
        document.getElementById('power-status').textContent = 'Grid Power Normal';
        document.getElementById('outage-duration').textContent = '';
        document.getElementById('fridge-timer').textContent = 'Powered (Safe)';
        document.getElementById('freezer-timer').textContent = 'Powered (Safe)';
      }

      if (data.weather && data.weather.current_weather) {
        const w = data.weather.current_weather;
        const hi = data.weather.daily ? data.weather.daily.temperature_2m_max[0] : '--';
        const lo = data.weather.daily ? data.weather.daily.temperature_2m_min[0] : '--';
        const pop = data.weather.daily?.precipitation_probability_max ? data.weather.daily.precipitation_probability_max[0] : '--';
        document.getElementById('weather-box').innerHTML =
          '<div style="font-size:1.5em;font-weight:bold;">' + w.temperature + '&deg;F</div>' +
          '<div>Wind: ' + w.windspeed + ' mph</div>' +
          '<div>Today High / Low: <strong>' + hi + '&deg;F</strong> / ' + lo + '&deg;F</div>' +
          '<div>Precip Chance: ' + pop + '%</div>' +
          '<small style="color:#aaa;">Cached: ' + new Date(data.weather.cachedAt).toLocaleString() + '</small>';
      }

    const hsBtn = document.getElementById('hotspot-btn');
      if (hsBtn) {
        hsBtn.textContent = (data.state.hotspotActive || data.state.manualHotspot)
          ? 'Disable Hotspot (Return to Home Wi-Fi)'
          : 'Enable Hotspot / Travel Mode';
      }

      renderTides(data.tides);
      renderZims(data.zims);
      cachedMedia = data.media;
      renderMediaGalleries();
    }

    // Initialize Offline MapLibre GL + PMTiles
    const protocol = new pmtiles.Protocol();
    maplibregl.addProtocol('pmtiles', protocol.tile);

    window.map = new maplibregl.Map({
      container: 'map',
      center: [${LON}, ${LAT}],
      zoom: 12,
      style: {
        version: 8,
        sources: {
          usa: { type: 'vector', url: 'pmtiles://' + window.location.origin + '/maps/usa.pmtiles', maxzoom: 14 },
          usa_pois: { type: 'vector', url: 'pmtiles://' + window.location.origin + '/maps/usa.pmtiles', minzoom: 12, maxzoom: 14 }
        },
        layers: [
          { id: 'bg', type: 'background', paint: { 'background-color': '#12161f' } },
          { id: 'water', type: 'fill', source: 'usa', 'source-layer': 'water', paint: { 'fill-color': '#1a365d' } },
          { id: 'roads', type: 'line', source: 'usa', 'source-layer': 'roads', paint: { 'line-color': '#4a5568', 'line-width': 1.2 } },
          { id: 'buildings', type: 'fill', source: 'usa', 'source-layer': 'buildings', minzoom: 13, paint: { 'fill-color': '#2d3748', 'fill-opacity': 0.7 } },
          {
            id: 'emergency-medical', type: 'circle', source: 'usa_pois', 'source-layer': 'pois',
            minzoom: 0,
            filter: ['in', ['get', 'kind'], ['literal', ['hospital', 'clinic', 'pharmacy', 'doctors', 'dentist']]],
            paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 3.5, 12, 7], 'circle-color': '#ff5252', 'circle-stroke-width': 1.5, 'circle-stroke-color': '#ffffff' }
          },
          {
            id: 'emergency-safety', type: 'circle', source: 'usa_pois', 'source-layer': 'pois',
            minzoom: 0,
            filter: ['in', ['get', 'kind'], ['literal', ['police', 'fire_station', 'ambulance_station', 'townhall']]],
            paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 3.5, 12, 7], 'circle-color': '#448aff', 'circle-stroke-width': 1.5, 'circle-stroke-color': '#ffffff' }
          },
          {
            id: 'emergency-supplies', type: 'circle', source: 'usa_pois', 'source-layer': 'pois',
            minzoom: 0,
            filter: ['in', ['get', 'kind'], ['literal', ['fuel', 'charging_station', 'supermarket', 'grocery', 'convenience', 'greengrocer', 'drinking_water']]],
            paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 3, 3, 12, 6], 'circle-color': '#69f0ae', 'circle-stroke-width': 1, 'circle-stroke-color': '#121212' }
          }
        ]
      }
    });

    window.map.on('load', () => {
      if (window.map.getSource('usa_pois')) {
        window.map.setSourceTileLodParams(1, 1, 'usa_pois');
      }
    });

    window.map.addControl(new maplibregl.NavigationControl());

    const poiLayers = ['emergency-medical', 'emergency-safety', 'emergency-supplies'];
    window.map.on('click', poiLayers, (e) => {
      const feat = e.features && e.features[0];
      if (!feat) return;
      const props = feat.properties || {};
      const name = props.name || 'Unnamed Location';
      const kind = (props.kind || '').replace(/_/g, ' ').toUpperCase();
      new maplibregl.Popup({ closeButton: true, maxWidth: '240px' })
        .setLngLat(e.lngLat)
        .setHTML('<div style="color:#111;font-size:13px;line-height:1.4;"><strong>' + name + '</strong><br><span style="color:#555;font-size:11px;">' + kind + '</span></div>')
        .addTo(window.map);
    });

    poiLayers.forEach(id => {
      window.map.on('mouseenter', id, () => window.map.getCanvas().style.cursor = 'pointer');
      window.map.on('mouseleave', id, () => window.map.getCanvas().style.cursor = '');
    });

    window.map.addControl(new maplibregl.NavigationControl());

    refresh();
    setInterval(refresh, 15000);
  </script>
</body>
</html>`);
}

startKiwix();
setInterval(checkNetwork, 15000);
setInterval(updateWeather, 30 * 60 * 1000);
setInterval(updateTides, 6 * 3600 * 1000);
updateWeather();
updateTides();

if (HAS_SSL) {
  const sslOpts = {
    key: fs.readFileSync(KEY_FILE),
    cert: fs.readFileSync(CERT_FILE)
  };
  https.createServer(sslOpts, handleRequest).listen(HTTPS_PORT, '0.0.0.0', () => {
    console.log(`HTTPS Hub running on https://localhost:${HTTPS_PORT}`);
  });

  // Plain HTTP server on port 80/8000: serves rootCA.pem for one-tap phone install, redirects everything else to HTTPS
  http.createServer((req, res) => {
    const pathname = new URL(req.url, `http://${req.headers.host || 'localhost'}`).pathname;
    if (pathname === '/public/rootCA.pem' || pathname === '/rootCA.pem') {
      const caPath = path.join(PUBLIC_DIR, 'rootCA.pem');
      if (fs.existsSync(caPath)) {
        res.writeHead(200, {
          'Content-Type': 'application/x-pem-file',
          'Content-Disposition': 'inline; filename="rootCA.pem"',
          'Content-Length': fs.statSync(caPath).size
        });
        return fs.createReadStream(caPath).pipe(res);
      }
    }
    const host = (req.headers.host || 'localhost').split(':')[0];
    const portSuffix = HTTPS_PORT === 443 ? '' : `:${HTTPS_PORT}`;
    res.writeHead(301, { Location: `https://${host}${portSuffix}${req.url}` });
    res.end();
  }).listen(PORT, '0.0.0.0');
} else {
  http.createServer(handleRequest).listen(PORT, '0.0.0.0', () => {
    console.log(`HTTP Hub running on http://localhost:${PORT}`);
  });
}
