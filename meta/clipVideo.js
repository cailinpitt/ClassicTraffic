// Shared plumbing for meta posts made from clips already on Bluesky: download their
// HLS playlists, stitch them (roadtrip/stitch.js) and post the result as a video.

const Fs = require('fs');
const Path = require('path');
const { execFile } = require('child_process');
const { stitchClips, findCaptionFont, WIDTH, HEIGHT } = require('../roadtrip/stitch.js');

const DOWNLOAD_CONCURRENCY = 4;

const run = (cmd, args, timeout) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) return reject(new Error(`${cmd} failed: ${String(stderr || error.message).trim().split('\n').slice(-3).join(' | ')}`));
    resolve(stdout);
  });
});

const MIN_CLIP_SECONDS = 5;

async function seconds(file) {
  const n = parseFloat(await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], 30000));
  return Number.isFinite(n) ? n : 0;
}

// Short image timelapses (a dozen frames) are looped so each gets a few seconds on screen
async function download(record, file) {
  const raw = `${file}.raw.mp4`;
  await run('ffmpeg', ['-hide_banner', '-nostats', '-v', 'error', '-y', '-i', record.playlist, '-map', '0:v:0', '-c', 'copy', '-an', raw], 120000);
  if (!Fs.existsSync(raw) || Fs.statSync(raw).size < 10 * 1024) throw new Error('empty download');
  const length = await seconds(raw);
  if (length > 0 && length < MIN_CLIP_SECONDS) {
    const loops = Math.ceil(MIN_CLIP_SECONDS / length) - 1;
    await run('ffmpeg', ['-hide_banner', '-nostats', '-v', 'error', '-y', '-stream_loop', String(loops), '-i', raw, '-c', 'copy', file], 60000);
    Fs.rmSync(raw, { force: true });
  } else {
    Fs.renameSync(raw, file);
  }
}

/** Downloads each record's clip into dir; returns paths in the same order, null where it failed. */
async function downloadClips(records, dir) {
  const results = new Array(records.length).fill(null);
  let next = 0;
  await Promise.all(Array.from({ length: DOWNLOAD_CONCURRENCY }, async () => {
    while (next < records.length) {
      const i = next++;
      const file = Path.join(dir, `clip-${i}.mp4`);
      try {
        await download(records[i], file);
        results[i] = file;
      } catch (err) {
        console.log(`[${records[i].state}] skipped: ${err.message}`);
      }
    }
  }));
  return results;
}

/** Stitches {path, caption} clips into outPath. */
async function stitch(clips, outPath, opts = {}) {
  const fontFile = await findCaptionFont();
  return stitchClips(clips.map(c => ({ path: c.path, name: c.caption })), outPath, { fontFile, ...opts });
}

/** Posts a video from the meta account; returns the post's {uri, cid}. */
async function postVideo({ file, text, alt }) {
  const { loginMeta } = require('./standalone.js');
  const TrafficBot = require('../TrafficBot.js');
  const { RichText } = require('@atproto/api');
  const agent = await loginMeta();
  const uploader = Object.create(TrafficBot.prototype);
  uploader.agent = agent;
  const blob = await uploader.uploadVideoBlob(file);
  const rt = new RichText({ text });
  await rt.detectFacets(agent);
  return agent.post({
    text: rt.text,
    facets: rt.facets,
    langs: ['en'],
    createdAt: new Date().toISOString(),
    embed: { $type: 'app.bsky.embed.video', video: blob, aspectRatio: { width: WIDTH, height: HEIGHT }, alt },
  });
}

function readJson(file, fallback) {
  try { return JSON.parse(Fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJson(file, data) {
  Fs.mkdirSync(Path.dirname(file), { recursive: true });
  Fs.writeFileSync(file, JSON.stringify(data, null, 1));
}

module.exports = { downloadClips, stitch, postVideo, readJson, writeJson };
