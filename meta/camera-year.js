// One camera, one year: once a week, from the meta account, one video of a single
// camera through 12 months in a row (a midday clip per month), choosing the camera
// whose year looked most different. Each camera is used once (cron/camera-year.json).
//
//   node meta/camera-year.js --dry-run     build the video, print the post; posts nothing
//   --posts-dir <dir>   read records from here instead of cron/posts
//   --now <iso>         pretend it is this time
//   --keep <file>       also copy the stitched video here
//   --months <n>        months in a row to require (default 12; fewer only for testing)

const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { readDay, RECORDS_DIR } = require('../records.js');
const V = require('./clipVideo.js');
const Y = require('./cameraYear.js');
const { stateZones } = require('./sunsetRelay.js');
const { cameraPageUrl } = require('./standalone.js');

const argv = require('minimist')(process.argv.slice(2), { string: ['posts-dir', 'now', 'keep', 'months'] });
const dryRun = !!argv['dry-run'];
const POSTS_DIR = argv['posts-dir'] || RECORDS_DIR;
const STATE_FILE = Path.join(__dirname, '..', 'cron', 'camera-year.json');
const KEEP = ['uri', 'state', 'cameraId', 'name', 'playlist', 'postedAt', 'startTime', 'sunEvent', 'weatherStart'];

function allRecords(now) {
  const oldest = new Date(now - 400 * 864e5).toISOString().slice(0, 10);
  if (!Fs.existsSync(POSTS_DIR)) return [];
  return Fs.readdirSync(POSTS_DIR).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) >= oldest).sort()
    .flatMap(f => readDay(f.slice(0, 10), POSTS_DIR).map(r => Object.fromEntries(KEEP.map(k => [k, r[k]]))));
}

async function main() {
  const now = argv.now ? Date.parse(argv.now) : Date.now();
  const history = V.readJson(STATE_FILE, []);
  const pick = Y.chooseCamera(allRecords(now), stateZones(), { now, used: new Set(history.map(h => h.camera)), months: Number(argv.months) || Y.MONTHS });
  if (!pick) { console.log(`No unused camera has a midday clip in each of ${Number(argv.months) || Y.MONTHS} months in a row yet`); return; }
  if (!dryRun && pick.months.length < Y.MONTHS) { console.log('--months is for dry runs only'); return; }

  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'camera-year-'));
  try {
    const files = await V.downloadClips(pick.months.map(m => m.clip), dir);
    if (files.some(f => !f)) { console.log(`Could not download every month for ${pick.key}`); return; }

    const post = Y.buildYear(pick, cameraPageUrl(pick));
    const out = Path.join(dir, 'year.mp4');
    const info = await V.stitch(pick.months.map((m, i) => ({ path: files[i], caption: post.captions[i] })), out);
    console.log(`${pick.key} (variety ${Math.round(pick.score)}): ${Math.round(info.seconds)}s, ${(info.bytes / 1048576).toFixed(1)} MB (${Y.graphemes(post.text)} graphemes)\n${post.text}`);
    if (argv.keep) Fs.copyFileSync(out, argv.keep);
    if (dryRun) { console.log('[dry run] not posted'); return; }

    const res = await V.postVideo({ file: out, text: post.text, alt: post.alt });
    history.push({ camera: pick.key, uri: res.uri, at: new Date().toISOString() });
    V.writeJson(STATE_FILE, history);
    console.log(`Posted ${res.uri}`);
  } finally {
    Fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(err => { console.error(err); process.exit(1); });
