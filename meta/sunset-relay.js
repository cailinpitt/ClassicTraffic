// Sunset relay: once a day, from the meta account, one video of every state's sunset
// clip from the evening before, a few seconds each, in the order the sun went down.
// Built from the clips already posted (their HLS playlists), so nothing new is recorded.
//
//   node meta/sunset-relay.js --dry-run     build the video, print the post; posts nothing
//   --posts-dir <dir>   read records from here instead of cron/posts
//   --now <iso>         pretend it is this time
//   --keep <file>       also copy the stitched video here
//
// Run after Hawaii's sunset (cron: 2:10 Central). Posts once per evening (cron/sunset-relay.json).

const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { readDay, RECORDS_DIR } = require('../records.js');
const V = require('./clipVideo.js');
const R = require('./sunsetRelay.js');

const argv = require('minimist')(process.argv.slice(2), { string: ['posts-dir', 'now', 'keep'] });
const dryRun = !!argv['dry-run'];
const POSTS_DIR = argv['posts-dir'] || RECORDS_DIR;
const STATE_FILE = Path.join(__dirname, '..', 'cron', 'sunset-relay.json');

async function main() {
  const now = argv.now ? Date.parse(argv.now) : Date.now();
  const days = [0, 1].map(n => new Date(now - n * 864e5).toISOString().slice(0, 10));
  const records = days.flatMap(day => readDay(day, POSTS_DIR));
  let picks = R.chooseRelay(records, now);
  if (picks.length < R.MIN_STATES) { console.log(`Only ${picks.length} sunset clips in the last 24 hours; need ${R.MIN_STATES}`); return; }

  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'sunset-relay-'));
  try {
    const files = await V.downloadClips(picks.map(p => p.record), dir);
    picks = picks.map((p, i) => ({ ...p, file: files[i] })).filter(p => p.file);
    if (picks.length < R.MIN_STATES) { console.log(`Only ${picks.length} clips downloaded; need ${R.MIN_STATES}`); return; }

    const relay = R.buildRelay(picks, R.stateZones());
    if (!dryRun && V.readJson(STATE_FILE, {}).day === relay.day) { console.log(`Already posted the relay for ${relay.day}`); return; }

    const out = Path.join(dir, 'relay.mp4');
    const info = await V.stitch(picks.map((p, i) => ({ path: p.file, caption: relay.captions[i] })), out);
    console.log(`${picks.length} states, ${Math.round(info.seconds)}s, ${(info.bytes / 1048576).toFixed(1)} MB${info.captioned ? '' : ', no captions'} (${R.graphemes(relay.text)} graphemes)\n${relay.text}`);
    if (argv.keep) Fs.copyFileSync(out, argv.keep);
    if (dryRun) { console.log('[dry run] not posted'); return; }

    const res = await V.postVideo({ file: out, text: relay.text, alt: relay.alt });
    V.writeJson(STATE_FILE, { day: relay.day, uri: res.uri, at: new Date().toISOString(), states: picks.map(p => p.record.state) });
    console.log(`Posted ${res.uri}`);
  } finally {
    Fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(err => { console.error(err); process.exit(1); });
