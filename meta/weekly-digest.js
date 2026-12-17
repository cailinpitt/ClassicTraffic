// Once a week the meta account posts "This week on the road": a few extremes from
// the last 7 finished days of post records, a link to the stats page, and a
// quote of the week's most-liked clip when Bluesky like counts are available.
//
//   node meta/weekly-digest.js --dry-run             # print the text; needs no keys.js
//   --posts-dir <dir>     read records from here instead of cron/posts
//   --state-file <file>   idempotency file (default cron/weekly-digest.json)
//   --date YYYY-MM-DD     treat this as "today" (the week is the 7 days before it)
//   --force               post even if this ISO week was already posted
//
// Skipped if the ISO week is already in the state file, or the week has < 1000 clips.

const Fs = require('fs');
const Path = require('path');
const { readDay, RECORDS_DIR } = require('../records.js');
const { highlights } = require('../highlights.js');
const { buildDigestText, isoWeek, weekDays } = require('./digestText.js');

const argv = require('minimist')(process.argv.slice(2), { string: ['posts-dir', 'state-file', 'date'] });
const dryRun = !!argv['dry-run'];
const POSTS_DIR = argv['posts-dir'] || RECORDS_DIR;
const STATE_FILE = argv['state-file'] || Path.join(__dirname, '..', 'cron', 'weekly-digest.json');
const MIN_CLIPS = 1000;
const GET_POSTS_BATCH = 25;

const readState = () => {
  try { return JSON.parse(Fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
};

/** {uri: likeCount} for the records, 25 per request. Failures leave gaps rather than stopping the digest. */
async function fetchLikes(agent, records) {
  const likes = {};
  const uris = [...new Set(records.map(r => r.uri).filter(Boolean))];
  for (let i = 0; i < uris.length; i += GET_POSTS_BATCH) {
    try {
      const res = await agent.app.bsky.feed.getPosts({ uris: uris.slice(i, i + GET_POSTS_BATCH) });
      for (const p of res.data.posts) if (p.likeCount) likes[p.uri] = { likes: p.likeCount, cid: p.cid };
    } catch (err) {
      console.error(`Could not fetch likes for a batch: ${err.message}`);
    }
  }
  return likes;
}

async function run() {
  const today = argv.date || new Date().toISOString().slice(0, 10);
  const days = weekDays(today);
  const week = isoWeek(days[days.length - 1]);
  const state = readState();
  if (state[week] && !argv.force) {
    console.log(`Already posted the digest for ${week}`);
    return;
  }

  const records = days.flatMap(day => readDay(day, POSTS_DIR));
  console.log(`${week}: ${records.length} clips from ${days[0]} to ${days[days.length - 1]}`);
  if (records.length < MIN_CLIPS) {
    console.log(`Fewer than ${MIN_CLIPS} clips, not posting`);
    if (!dryRun) return;
  }

  let agent = null;
  let likeInfo = {};
  if (!dryRun) {
    const { AtpAgent } = require('@atproto/api');
    const keys = require('../keys.js');
    const meta = keys.accounts.meta;
    if (!meta) throw new Error("Account 'meta' not found in keys.accounts");
    agent = new AtpAgent({ service: keys.service });
    await agent.login({ identifier: meta.identifier, password: meta.password });
    likeInfo = await fetchLikes(agent, records);
  }

  const likes = Object.fromEntries(Object.entries(likeInfo).map(([uri, v]) => [uri, v.likes]));
  const summary = highlights(records, { likes });
  const text = buildDigestText(summary);
  console.log(`\n${text}\n`);
  if (summary.mostLiked) console.log(`Quoting: ${summary.mostLiked.url} (${summary.mostLiked.likes} likes)`);
  if (dryRun) {
    console.log('[dry run] Not posting');
    return;
  }

  const { RichText } = require('@atproto/api');
  const rt = new RichText({ text });
  await rt.detectFacets(agent);
  const post = { text: rt.text, facets: rt.facets, createdAt: new Date().toISOString() };
  if (summary.mostLiked) {
    const record = records.find(r => r.uri === summary.mostLiked.uri);
    const cid = record?.cid || likeInfo[summary.mostLiked.uri]?.cid;
    if (cid) post.embed = { $type: 'app.bsky.embed.record', record: { uri: summary.mostLiked.uri, cid } };
  }
  const res = await agent.post(post);
  console.log(`Posted digest: ${res.uri}`);
  Fs.mkdirSync(Path.dirname(STATE_FILE), { recursive: true });
  Fs.writeFileSync(STATE_FILE, JSON.stringify({ ...state, [week]: res.uri }, null, 2));
}

run().catch(err => {
  console.error(err);
  process.exit(1);
});
