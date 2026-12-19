// Storm tracks: once a storm has passed, from the meta account, one video of the
// storm posts the state bots made about it, in the order they were recorded.
//
//   node meta/storm-track.js --dry-run     build the video, print the post; posts nothing
//   --posts-dir <dir>   read records from here instead of cron/posts
//   --now <iso>         pretend it is this time
//   --keep <file>       also copy the stitched video here
//
// One storm per run; cron/storm-track.json remembers which storms were posted.

const Fs = require('fs');
const Os = require('os');
const Path = require('path');
const { readDay, RECORDS_DIR } = require('../records.js');
const V = require('./clipVideo.js');
const T = require('./stormTrack.js');
const { stateZones } = require('./sunsetRelay.js');

const argv = require('minimist')(process.argv.slice(2), { string: ['posts-dir', 'now', 'keep'] });
const dryRun = !!argv['dry-run'];
const POSTS_DIR = argv['posts-dir'] || RECORDS_DIR;
const STATE_FILE = Path.join(__dirname, '..', 'cron', 'storm-track.json');
const LOOKBACK_DAYS = 10;

async function main() {
  const now = argv.now ? Date.parse(argv.now) : Date.now();
  const days = Array.from({ length: LOOKBACK_DAYS }, (_, n) => new Date(now - n * 864e5).toISOString().slice(0, 10));
  const records = days.flatMap(day => readDay(day, POSTS_DIR));
  const history = V.readJson(STATE_FILE, []);
  const storms = T.readyStorms(records, now, new Set(history.map(h => h.key)));
  if (!storms.length) { console.log('No finished multi-state storm to post'); return; }

  const storm = storms[0];
  const dir = Fs.mkdtempSync(Path.join(Os.tmpdir(), 'storm-track-'));
  try {
    const picked = T.pickClips(storm.clips);
    const files = await V.downloadClips(picked, dir);
    const clips = picked.filter((_, i) => files[i]);
    const paths = files.filter(Boolean);
    if (clips.length < T.MIN_CLIPS) { console.log(`Only ${clips.length} clips downloaded for ${storm.key}`); return; }

    const post = T.buildStorm(storm, clips, stateZones());
    const out = Path.join(dir, 'storm.mp4');
    const info = await V.stitch(clips.map((c, i) => ({ path: paths[i], caption: post.captions[i] })), out);
    console.log(`${storm.key}: ${clips.length} clips, ${Math.round(info.seconds)}s, ${(info.bytes / 1048576).toFixed(1)} MB (${T.graphemes(post.text)} graphemes)\n${post.text}`);
    if (argv.keep) Fs.copyFileSync(out, argv.keep);
    if (dryRun) { console.log('[dry run] not posted'); return; }

    const res = await V.postVideo({ file: out, text: post.text, alt: post.alt });
    history.push({ key: storm.key, uri: res.uri, at: new Date().toISOString(), clips: clips.map(c => c.uri) });
    V.writeJson(STATE_FILE, history.slice(-200));
    console.log(`Posted ${res.uri}`);
  } finally {
    Fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(err => { console.error(err); process.exit(1); });
