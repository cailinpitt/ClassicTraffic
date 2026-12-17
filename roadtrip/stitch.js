'use strict';

// "End to end" road trips: one short sped-up segment per state, concatenated
// into a single video. The builders here are pure so they can be unit tested.

const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { execFile } = require('child_process');

const WIDTH = 1280;
const HEIGHT = 720;
const FPS = 30;
const DEFAULT_SEGMENT_SECONDS = 8; // aim for 6-10s
const MIN_SEGMENT_SECONDS = 3;
const MAX_TOTAL_SECONDS = 170; // Bluesky allows 3 minutes; leave headroom
const MAX_BYTES = 95 * 1024 * 1024; // Bluesky allows 100MB

const FONT_CANDIDATES = [
  '/System/Library/Fonts/Supplemental/Arial Bold.ttf',
  '/System/Library/Fonts/Supplemental/Arial.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
  '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf',
  '/usr/share/fonts/TTF/DejaVuSans.ttf',
  '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
];

/** Seconds per state: DEFAULT_SEGMENT_SECONDS, shortened so the whole video stays under the cap. */
function planSegmentSeconds(count, { target = DEFAULT_SEGMENT_SECONDS, maxTotal = MAX_TOTAL_SECONDS } = {}) {
  if (count <= 0) return 0;
  return Math.max(MIN_SEGMENT_SECONDS, Math.min(target, Math.floor(maxTotal / count)));
}

/** Escape text for ffmpeg's drawtext (text= value inside a single-quoted filter option). */
function escapeDrawtext(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/'/g, '\u2019').replace(/:/g, '\\:').replace(/%/g, '\\%');
}

/**
 * Filter chain for one segment. Speeds the source up to fit `segmentSeconds`
 * (never slows a short source down), normalises size/fps, optionally captions.
 * @returns {{filter: string, outSeconds: number}}
 */
function buildSegmentFilter({ sourceSeconds, segmentSeconds, caption = null, fontFile = null }) {
  const outSeconds = sourceSeconds > 0 ? Math.min(segmentSeconds, sourceSeconds) : segmentSeconds;
  const factor = sourceSeconds > 0 ? outSeconds / sourceSeconds : 1;
  const parts = [
    `setpts=${factor.toFixed(5)}*(PTS-STARTPTS)`,
    `fps=${FPS}`,
    `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease`,
    `pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2:black`,
    'setsar=1',
  ];
  if (caption && fontFile) {
    parts.push(
      `drawtext=fontfile='${fontFile.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/:/g, '\\:')}'` +
      `:text='${escapeDrawtext(caption)}':fontcolor=white:fontsize=44:borderw=3:bordercolor=black@0.8:x=(w-text_w)/2:y=h-th-40`,
    );
  }
  return { filter: parts.join(','), outSeconds };
}

/** ffmpeg args that normalise one clip into a segment with identical codec parameters. */
function buildSegmentArgs({ input, output, sourceSeconds, segmentSeconds, caption, fontFile }) {
  const { filter, outSeconds } = buildSegmentFilter({ sourceSeconds, segmentSeconds, caption, fontFile });
  return [
    '-hide_banner', '-nostats', '-y', '-i', input,
    '-vf', filter, '-t', outSeconds.toFixed(3),
    '-an', '-c:v', 'libx264', '-preset', 'fast', '-crf', '26', '-maxrate', '3M', '-bufsize', '6M',
    '-pix_fmt', 'yuv420p', '-r', String(FPS), '-video_track_timescale', '90000', output,
  ];
}

/** Body of an ffmpeg concat-demuxer list file. */
function buildConcatList(paths) {
  return paths.map(p => `file '${String(p).replace(/'/g, "'\\''")}'`).join('\n') + '\n';
}

/** ffmpeg args that join identically-encoded segments without re-encoding. */
function buildConcatArgs(listFile, output) {
  return ['-hide_banner', '-nostats', '-y', '-f', 'concat', '-safe', '0', '-i', listFile,
    '-c', 'copy', '-movflags', '+faststart', output];
}

const run = (cmd, args, timeout = 300000) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout, maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) {
      error.stderr = stderr;
      return reject(new Error(`${cmd} failed: ${String(stderr || error.message).trim().split('\n').slice(-4).join(' | ')}`));
    }
    resolve({ stdout, stderr });
  });
});

async function probeSeconds(file) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], 30000);
  const n = parseFloat(stdout);
  return Number.isFinite(n) ? n : 0;
}

/** A usable caption font path when ffmpeg has drawtext, else null (captions are then skipped). */
async function findCaptionFont() {
  try {
    const { stdout } = await run('ffmpeg', ['-hide_banner', '-filters'], 15000);
    if (!/\bdrawtext\b/.test(stdout)) return null;
  } catch {
    return null;
  }
  return FONT_CANDIDATES.find(f => Fs.existsSync(f)) || null;
}

/**
 * Concatenate clips, in order, into one video.
 * @param {{path: string, name: string}[]} clips
 * @param {string} outPath
 * @returns {Promise<{seconds: number, bytes: number, segmentSeconds: number, captioned: boolean}>}
 */
async function stitchClips(clips, outPath, { fontFile } = {}) {
  if (clips.length < 2) throw new Error('Need at least 2 clips to stitch');
  const segmentSeconds = planSegmentSeconds(clips.length);
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'roadtrip-stitch-'));
  try {
    const segments = [];
    let total = 0;
    for (let i = 0; i < clips.length; i++) {
      const sourceSeconds = await probeSeconds(clips[i].path);
      const output = Path.join(dir, `seg-${i}.mp4`);
      const args = buildSegmentArgs({ input: clips[i].path, output, sourceSeconds, segmentSeconds, caption: clips[i].name, fontFile });
      await run('ffmpeg', args);
      segments.push(output);
      total += Math.min(segmentSeconds, sourceSeconds || segmentSeconds);
    }
    const listFile = Path.join(dir, 'list.txt');
    Fs.writeFileSync(listFile, buildConcatList(segments));
    await run('ffmpeg', buildConcatArgs(listFile, outPath));
    const bytes = Fs.statSync(outPath).size;
    if (bytes > MAX_BYTES) throw new Error(`Stitched video is ${(bytes / 1048576).toFixed(1)} MB, over Bluesky's limit`);
    return { seconds: total, bytes, segmentSeconds, captioned: Boolean(fontFile) };
  } finally {
    Fs.rmSync(dir, { recursive: true, force: true });
  }
}

const graphemes = text => [...new Intl.Segmenter('en').segment(text)].length;

/** Post text for the stitched video: states in highway order, kept under 300 graphemes. */
function buildStitchedText({ highway, names, coast = false }) {
  const head = coast ? `${highway}, coast to coast in one video 🎞️` : `${highway} end to end in one video 🎞️`;
  const full = `${head}\n\n${names.map((n, i) => `${i + 1}. ${n}`).join('\n')}`;
  if (graphemes(full) <= 300) return full;
  const inline = `${head}\n\n${names.join(' → ')}`;
  if (graphemes(inline) <= 300) return inline;
  return `${head}\n\n${names[0]} → … → ${names[names.length - 1]} (${names.length} states)`;
}

module.exports = {
  planSegmentSeconds, escapeDrawtext, buildSegmentFilter, buildSegmentArgs, buildConcatList, buildConcatArgs,
  buildStitchedText, findCaptionFont, stitchClips, WIDTH, HEIGHT, FPS, MAX_TOTAL_SECONDS,
};
