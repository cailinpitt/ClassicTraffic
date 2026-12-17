// Works out which camera an old post record came from. Records made before
// 2026-12-14 have cameraId null, but each has the camera's tidied name and often
// its coordinates, so they can be matched against the cameras each state lists.

const { cleanName } = require('./postText.js');

// About 50 m; views from one pole share a spot, so coordinates narrow names down
const NEAR_DEGREES = 0.0005;
// Same name but this far apart is a different camera that happens to share it
const FAR_DEGREES = 0.02;

const coordKey = (lat, lng) => `${Number(lat).toFixed(4)},${Number(lng).toFixed(4)}`;
const located = (lat, lng) => !!(lat && lng);

/**
 * @param {{[state: string]: {id: string|number, name: string, lat?: number, lng?: number}[]}} catalog
 *   what each state lists today
 * @param {object[]} [known] records that already have a cameraId (cameras the
 *   state may no longer list)
 */
function buildIndex(catalog, known = []) {
  const index = {};
  const add = (state, name, id, lat, lng) => {
    if (!name) return;
    const state_ = (index[state] ||= { byName: new Map(), byCoord: new Map() });
    const camera = { id: String(id), lat: located(lat, lng) ? lat : null, lng: located(lat, lng) ? lng : null };
    for (const key of new Set([name, cleanName(state, name)])) {
      const list = state_.byName.get(key) || [];
      if (!list.some(c => c.id === camera.id)) list.push(camera);
      state_.byName.set(key, list);
    }
    if (camera.lat !== null) {
      const key = coordKey(lat, lng);
      const list = state_.byCoord.get(key) || [];
      if (!list.some(c => c.id === camera.id)) list.push(camera);
      state_.byCoord.set(key, list);
    }
  };
  for (const [state, cameras] of Object.entries(catalog)) {
    for (const c of cameras) add(state, c.name, c.id, c.lat ?? c.latitude, c.lng ?? c.longitude);
  }
  for (const r of known) {
    if (r.cameraId !== null && r.cameraId !== undefined) add(r.state, r.name, r.cameraId, r.lat, r.lng);
  }
  return index;
}

const apart = (a, b) => Math.max(Math.abs(a.lat - b.lat), Math.abs(a.lng - b.lng));

/** The camera id for a record, or null when the name and place don't point to exactly one camera. */
function matchRecord(record, index) {
  const state = index[record.state];
  if (!state) return null;
  const here = located(record.lat, record.lng) ? { lat: record.lat, lng: record.lng } : null;

  let candidates = state.byName.get(record.name) || [];
  // A long name cut short with an ellipsis: every camera whose name starts the same way
  if (!candidates.length && /…$/.test(record.name || '')) {
    const prefix = record.name.replace(/…$/, '').trim();
    if (prefix.length >= 10) {
      const byId = new Map();
      for (const [name, list] of state.byName) {
        if (name.startsWith(prefix)) for (const c of list) byId.set(c.id, c);
      }
      candidates = [...byId.values()];
    }
  }
  // A name shared by several cameras: where the post was made decides
  if (candidates.length > 1 && here) {
    candidates = candidates.filter(c => c.lat !== null && apart(c, here) <= NEAR_DEGREES);
  }
  if (candidates.length === 1) {
    const [camera] = candidates;
    // Same name, but a long way off: a different camera that shares the name
    if (here && camera.lat !== null && apart(camera, here) > FAR_DEGREES) return null;
    return camera.id;
  }
  if (candidates.length > 1) return null;

  // No name matches (renamed since): the exact spot, if only one camera is there
  if (here) {
    const spot = state.byCoord.get(coordKey(here.lat, here.lng)) || [];
    if (spot.length === 1) return spot[0].id;
  }
  return null;
}

/** Fills cameraId in `records` that lack one; returns {matched, total}. Mutates. */
function fillCameraIds(records, index) {
  let matched = 0;
  let total = 0;
  for (const r of records) {
    if (r.cameraId !== null && r.cameraId !== undefined) continue;
    total++;
    const id = matchRecord(r, index);
    if (id !== null) {
      r.cameraId = id;
      matched++;
    }
  }
  return { matched, total };
}

module.exports = { buildIndex, matchRecord, fillCameraIds };
