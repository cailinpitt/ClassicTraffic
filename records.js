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

module.exports = { buildRecord, saveRecord, readDay, RECORDS_DIR };
