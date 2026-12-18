// Our own record of every post, so the website doesn't have to work it out from
// Bluesky. Bots append to cron/posts/YYYY-MM-DD.jsonl (UTC days);
// scripts/export-web-data.js turns those into the files published to R2.
// Video and thumbnails are still served by Bluesky.

const Fs = require('fs');
const Path = require('path');

const RECORDS_DIR = Path.join(__dirname, 'cron', 'posts');

function buildRecord({ uri, cid, state, camera, name, text, blob, startTime, endTime, sunEvent, tags, weatherStart, weatherEnd, now = new Date() }) {
  const [, , did, , rkey] = uri.split('/');
  // An upload reply holds the video's id as {$link}, the job status as a CID
  const video = blob?.ref?.$link || String(blob?.ref);
  const media = `https://video.bsky.app/watch/${encodeURIComponent(did)}/${video}`;
  const located = !!(camera.latitude && camera.longitude);
  return {
    uri,
    cid,
    url: `https://bsky.app/profile/${did}/post/${rkey}`,
    state,
    cameraId: String(camera.id),
    name,
    text,
    lat: located ? camera.latitude : null,
    lng: located ? camera.longitude : null,
    thumb: `${media}/thumbnail.jpg`,
    playlist: `${media}/playlist.m3u8`,
    postedAt: now.toISOString(),
    startTime: startTime?.toISOString() ?? null,
    endTime: endTime?.toISOString() ?? null,
    sunEvent: sunEvent || null,
    tags: tags || [],
    weatherStart: weatherStart || null,
    weatherEnd: weatherEnd || null,
  };
}

/**
 * One record per road trip run, under the pseudo-state 'roadtrip' (the stats code
 * already expects that key and leaves it out of per-state and per-camera counts, so
 * cameraId is null; the thread's state posts are recorded as ordinary clips under
 * their own states). `blob` is the stitched video when there is one, otherwise the
 * intro's map image and the record has no playlist.
 */
function buildRoadTripRecord({ uri, cid, kind, blob, highway, mode, holiday, text, states, cameras, threadUris, startTime, endTime, now = new Date() }) {
  const [, , did, , rkey] = uri.split('/');
  const id = blob?.ref?.$link || (blob?.ref ? String(blob.ref) : null);
  const media = kind === 'stitched' && id ? `https://video.bsky.app/watch/${encodeURIComponent(did)}/${id}` : null;
  const tags = ['roadtrip', mode, highway, ...(holiday ? ['holiday', holiday.key || holiday.name].filter(Boolean) : [])];
  return {
    uri,
    cid,
    url: `https://bsky.app/profile/${did}/post/${rkey}`,
    state: 'roadtrip',
    cameraId: null,
    name: `${highway} road trip`,
    text,
    lat: null,
    lng: null,
    thumb: media ? `${media}/thumbnail.jpg` : id ? `https://cdn.bsky.app/img/feed_thumbnail/plain/${did}/${id}@jpeg` : null,
    playlist: media ? `${media}/playlist.m3u8` : null,
    postedAt: now.toISOString(),
    startTime: startTime?.toISOString() ?? null,
    endTime: endTime?.toISOString() ?? null,
    sunEvent: null,
    tags,
    weatherStart: null,
    weatherEnd: null,
    kind,
    highway,
    mode,
    holiday: holiday?.key || holiday?.name || null,
    states: states || [],
    cameras: cameras || [],
    threadUris: threadUris || [],
  };
}

// One short line per append, so bots posting at the same moment don't collide
function saveRecord(record, dir = RECORDS_DIR) {
  Fs.mkdirSync(dir, { recursive: true });
  Fs.appendFileSync(Path.join(dir, `${record.postedAt.slice(0, 10)}.jsonl`), `${JSON.stringify(record)}\n`);
}

/** A UTC day's records; a line cut short by a crash is skipped. */
function readDay(day, dir = RECORDS_DIR) {
  const file = Path.join(dir, `${day}.jsonl`);
  if (!Fs.existsSync(file)) return [];
  return Fs.readFileSync(file, 'utf8').split('\n').flatMap(line => {
    try {
      return line ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });
}

module.exports = { buildRecord, buildRoadTripRecord, saveRecord, readDay, RECORDS_DIR };
