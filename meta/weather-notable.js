// Notable-weather posts: from the meta account, a short STANDALONE post (never a reply,
// since reply bursts got the account labeled spam) about a clip that is a first or a record for its
// camera: first snow of the season, coldest/hottest clip ever from the camera, first rain or
// snow after three weeks. It quotes the clip's post and links its website page.
//
//   node meta/weather-notable.js --dry-run         # print what would be posted; posts nothing
//   --posts-dir <dir>    read records from here instead of cron/posts
//   --state-file <file>  shared standalone-post state (default cron/meta-standalone.json)
//   --now <iso>          pretend it is this time
//
// Limits: 1 per run, 2 a day (3 a day across all standalone features), 90+ minutes between any two,
// a camera once per 14 days, a clip once. NOT scheduled by default; see the README.

const Fs = require('fs');
const Path = require('path');
const { readDay, RECORDS_DIR } = require('../records.js');
const S = require('./standalone.js');
const { chooseNotable, buildText, buildCard } = require('./weatherNotable.js');

const argv = require('minimist')(process.argv.slice(2), { string: ['posts-dir', 'state-file', 'now'] });
const dryRun = !!argv['dry-run'];
const POSTS_DIR = argv['posts-dir'] || RECORDS_DIR;
const STATE_FILE = argv['state-file'] || S.DEFAULT_STATE_FILE;
const KIND = 'weather-notable';
const MAX_PER_DAY = 2;
const CAMERA_COOLDOWN_DAYS = 14;

function allRecords() {
  if (!Fs.existsSync(POSTS_DIR)) return [];
  return Fs.readdirSync(POSTS_DIR).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort()
    .flatMap(f => readDay(f.slice(0, 10), POSTS_DIR));
}

async function main() {
  const now = argv.now ? Date.parse(argv.now) : Date.now();
  const history = S.readState(STATE_FILE);
  const { room, reason } = S.allowance(history, KIND, { now, maxPerDayKind: MAX_PER_DAY });
  if (room <= 0) { console.log(`Not posting: ${reason}`); return; }

  const all = allRecords();
  if (!all.length) { console.log(`No records in ${POSTS_DIR}`); return; }
  const recent = all.filter(r => now - Date.parse(r.postedAt) < 2 * S.DAY_MS);
  const mine = history.filter(h => h.kind === KIND);
  const picks = chooseNotable(recent, all, {
    now, room,
    used: new Set(mine.map(h => h.key)),
    recentCameras: new Set(mine.filter(h => now - Date.parse(h.at) < CAMERA_COOLDOWN_DAYS * S.DAY_MS).map(h => h.camera)),
  });
  if (!picks.length) { console.log(`Nothing notable in ${recent.length} recent clips`); return; }

  const agent = dryRun ? null : await S.loginMeta();
  for (const { post, event } of picks) {
    const text = buildText(post, event);
    const quote = S.quoteOf(post);
    const card = quote ? null : buildCard(post);
    console.log(`[${post.state}] ${post.name}: ${event.kind} (score ${Math.round(event.score)}, ${S.graphemes(text)} graphemes)\n  ${text}\n  ${quote ? `quote: ${quote.uri}` : `card: ${card.uri}`}`);
    if (dryRun) { console.log('  [dry run] not posted'); continue; }
    const res = await S.postStandalone(agent, { text, quote, card });
    history.push({ kind: KIND, key: post.uri, camera: `${post.state}/${post.cameraId}`, uri: res.uri, at: new Date().toISOString() });
    S.writeState(history, STATE_FILE);
    console.log(`Posted ${res.uri}`);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
