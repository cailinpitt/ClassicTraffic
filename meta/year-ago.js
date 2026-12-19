// Same camera, one year ago: from the meta account, a STANDALONE post (never a reply) comparing this week's clip from a camera with that camera's clip from the same
// date last year (+-3 days): temps and sky, a link to the older clip and the camera's page,
// quoting this week's clip. Needs a year of records; before that it says so and exits.
//
//   node meta/year-ago.js --dry-run         # print what would be posted; posts nothing
//   --posts-dir <dir>    read records from here instead of cron/posts
//   --state-file <file>  shared standalone-post state (default cron/meta-standalone.json)
//   --now <iso>          pretend it is this time
//   --any                allow pairs that don't look clearly different
//
// Limits: 1 per run, 1 a day (3 a day across all standalone features), 90+ minutes between any two,
// a camera once per 60 days, a clip once. NOT scheduled by default; see the README.

const Fs = require('fs');
const { readDay, RECORDS_DIR } = require('../records.js');
const S = require('./standalone.js');
const { coverage, chooseYearAgo, buildText, buildCard } = require('./yearAgo.js');

const argv = require('minimist')(process.argv.slice(2), { string: ['posts-dir', 'state-file', 'now'] });
const dryRun = !!argv['dry-run'];
const POSTS_DIR = argv['posts-dir'] || RECORDS_DIR;
const STATE_FILE = argv['state-file'] || S.DEFAULT_STATE_FILE;
const KIND = 'year-ago';
const MAX_PER_DAY = 1;
const CAMERA_COOLDOWN_DAYS = 60;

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
  const cov = coverage(all, now);
  if (!cov.enough) {
    console.log(cov.earliest
      ? `Not enough history: records start ${cov.earliest} (${cov.days} days); a year-ago match is possible from ${cov.firstPossible}`
      : `Not enough history: no records in ${POSTS_DIR}`);
    return;
  }

  const recent = all.filter(r => now - Date.parse(r.postedAt) < 7 * S.DAY_MS);
  const mine = history.filter(h => h.kind === KIND);
  const picks = chooseYearAgo(recent, all, {
    now, room, minContrast: argv.any ? 0 : 1,
    used: new Set(mine.flatMap(h => [h.key, h.oldUri])),
    recentCameras: new Set(mine.filter(h => now - Date.parse(h.at) < CAMERA_COOLDOWN_DAYS * S.DAY_MS).map(h => h.camera)),
  });
  if (!picks.length) { console.log(`No clearly different year-ago pair among ${recent.length} clips this week`); return; }

  const agent = dryRun ? null : await S.loginMeta();
  for (const { post, old, score } of picks) {
    const text = buildText(post, old);
    const quote = S.quoteOf(post);
    const card = quote ? null : buildCard(post);
    console.log(`[${post.state}] ${post.name} (contrast ${Math.round(score)}, ${S.graphemes(text)} graphemes)\n${text}\n  ${quote ? `quote: ${quote.uri}` : `card: ${card.uri}`}`);
    if (dryRun) { console.log('  [dry run] not posted'); continue; }
    const res = await S.postStandalone(agent, { text, quote, card });
    history.push({ kind: KIND, key: post.uri, oldUri: old.uri, camera: `${post.state}/${post.cameraId}`, uri: res.uri, at: new Date().toISOString() });
    S.writeState(history, STATE_FILE);
    console.log(`Posted ${res.uri}`);
  }
}

main().catch(err => { console.error(err); process.exit(1); });
