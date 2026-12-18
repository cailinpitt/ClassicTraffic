// Per-state camera catalog. 511-platform sites hand out one random page of ~10-100
// cameras per request, so a single fetch never shows the whole state. Bots merge every
// page they see into cron/camera-catalog/<state>.json (keyed by camera id, with
// lastSeen) and choose from the accumulated catalog. Entries not seen for
// MAX_AGE_DAYS are dropped, so cameras the state removes age out.

const Fs = require('fs');
const Path = require('path');

const CATALOG_DIR = Path.join(__dirname, 'cron', 'camera-catalog');
const MAX_AGE_MS = 30 * 864e5;

const file = (state, dir) => Path.join(dir, `${state}.json`);

/** Saved catalog: {id: {camera, lastSeen}}. Missing or corrupt files are an empty catalog. */
function loadCatalog(state, dir = CATALOG_DIR) {
  try {
    const parsed = JSON.parse(Fs.readFileSync(file(state, dir), 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Existing catalog plus the cameras just fetched; entries older than maxAgeMs are dropped. */
function mergeCatalog(existing, cameras, now = Date.now(), maxAgeMs = MAX_AGE_MS) {
  const merged = {};
  for (const [id, entry] of Object.entries(existing || {})) {
    if (entry && entry.camera && now - entry.lastSeen <= maxAgeMs) merged[id] = entry;
  }
  for (const camera of cameras) {
    if (camera == null || camera.id == null) continue;
    merged[String(camera.id)] = { camera, lastSeen: now };
  }
  return merged;
}

function saveCatalog(state, catalog, dir = CATALOG_DIR) {
  Fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file(state, dir)}.${process.pid}.tmp`;
  Fs.writeFileSync(tmp, JSON.stringify(catalog));
  Fs.renameSync(tmp, file(state, dir));
}

/**
 * Merge freshly fetched cameras into the state's saved catalog and return every
 * camera now in it. Never throws: a catalog that can't be read or written leaves
 * the bot with just the cameras it fetched.
 */
function accumulate(state, fetched, { dir = CATALOG_DIR, now = Date.now() } = {}) {
  if (!fetched.length) return fetched;
  try {
    const merged = mergeCatalog(loadCatalog(state, dir), fetched, now);
    saveCatalog(state, merged, dir);
    return Object.values(merged).map(e => e.camera);
  } catch (err) {
    console.log(`Camera catalog unavailable: ${err.message}`);
    return fetched;
  }
}

/** Cameras of every saved catalog, as {state: [camera]} (for scripts/backfill-camera-ids.js). */
function loadAllCatalogs(dir = CATALOG_DIR) {
  const out = {};
  let names = [];
  try { names = Fs.readdirSync(dir).filter(f => f.endsWith('.json')); } catch { return out; }
  for (const f of names) {
    const state = f.slice(0, -5);
    out[state] = Object.values(loadCatalog(state, dir)).map(e => e.camera);
  }
  return out;
}

module.exports = { accumulate, loadCatalog, mergeCatalog, saveCatalog, loadAllCatalogs, CATALOG_DIR, MAX_AGE_MS };
