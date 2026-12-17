// Throwback replies: when a state bot posts from a camera it has posted before
// in clearly different conditions (60+ days earlier, 25F+ colder or warmer, a
// different sky, or sunrise/sunset vs not), @classictraffic.fyi replies with a
// quote of the old post and a link to the camera's page on the website.
//
//   node meta/camera-history.js --dry-run         # print what would be sent
//   --post <uri|url>     reply to this one post (ignores age and limits)
//   --posts-dir <dir>    read records from here instead of cron/posts
//   --state-file <file>  limits file (default cron/camera-history.json)
//
// Limits: 3 replies a run, 6 a day, a camera once per 30 days, an old post once.

const Fs = require('fs');
const Path = require('path');
const { readDay, RECORDS_DIR } = require('../records.js');
const { chooseThrowbacks, bestThrowback, buildText, cameraUrl, DAY_MS } = require('./cameraHistory.js');

const argv = require('minimist')(process.argv.slice(2), { string: ['post', 'posts-dir', 'state-file'] });
const dryRun = !!argv['dry-run'];
// Bluesky's spam detection labeled the account after six replies in 35 seconds, so: one reply per run,
// and never two within MIN_GAP_MINUTES of each other, however the runs are started.
const MAX_PER_RUN = 1;
const MIN_GAP_MINUTES = 90;
const MAX_PER_DAY = 6;
const CAMERA_COOLDOWN_DAYS = 30;
const STATE_FILE = argv['state-file'] || Path.join(__dirname, '..', 'cron', 'camera-history.json');
const POSTS_DIR = argv['posts-dir'] || RECORDS_DIR;

const readState = () => {
  try { return JSON.parse(Fs.readFileSync(STATE_FILE, 'utf8')); } catch { return []; }
};

/** All record days on disk, newest first, for looking back through history. */
function allRecords() {
  if (!Fs.existsSync(POSTS_DIR)) return [];
  return Fs.readdirSync(POSTS_DIR).filter(f => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort().reverse()
    .flatMap(f => readDay(f.slice(0, 10), POSTS_DIR));
}

function buildReply(post, old) {
  const url = cameraUrl(post);
  const text = `${buildText(old)}\n${url}`;
  const start = text.indexOf(url);
  const enc = new TextEncoder();
  const byteStart = enc.encode(text.slice(0, start)).length;
  return {
    text,
    facets: [{ index: { byteStart, byteEnd: byteStart + enc.encode(url).length }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: url }] }],
    embed: { $type: 'app.bsky.embed.record', record: { uri: old.uri, cid: old.cid } },
    reply: { root: { uri: post.uri, cid: post.cid }, parent: { uri: post.uri, cid: post.cid } },
    langs: ['en'],
  };
}

/** True if the meta account already replied under this post. */
async function alreadyReplied(agent, post) {
  const { data } = await agent.getPostThread({ uri: post.uri, depth: 1, parentHeight: 0 });
  return (data.thread.replies || []).some(r => r.post?.author?.did === agent.session.did);
}

async function main() {
  const now = Date.now();
  const records = allRecords();
  const history = readState();
  const today = history.filter(h => now - Date.parse(h.at) < DAY_MS);

  let picks;
  if (argv.post) {
    const rkey = String(argv.post).split('/').pop();
    const post = records.find(r => r.uri.endsWith(`/${rkey}`));
    if (!post) throw new Error(`No record found for ${argv.post}`);
    const found = bestThrowback(post, records, { used: new Set(history.map(h => h.oldUri)) });
    if (!found) { console.log(`No contrasting older post for ${post.name} (${post.state})`); return; }
    picks = [{ post, old: found.old, score: found.score }];
  } else {
    const sinceLast = now - Math.max(0, ...history.map(h => Date.parse(h.at)));
    if (sinceLast < MIN_GAP_MINUTES * 60000) { console.log(`Last reply was ${Math.round(sinceLast / 60000)} minutes ago; waiting ${MIN_GAP_MINUTES}`); return; }
    const room = Math.min(MAX_PER_RUN, MAX_PER_DAY - today.length);
    if (room <= 0) { console.log(`Already sent ${today.length} in the last day`); return; }
    const cameraLast = new Map();
    for (const h of history) cameraLast.set(`${h.state}/${h.cameraId}`, Math.max(cameraLast.get(`${h.state}/${h.cameraId}`) ?? 0, Date.parse(h.at)));
    const recent = [0, 1].flatMap(n => readDay(new Date(now - n * DAY_MS).toISOString().slice(0, 10), POSTS_DIR));
    picks = chooseThrowbacks(recent, records, {
      now, room, replied: new Set(history.map(h => h.newUri)),
      usedOld: new Set(history.map(h => h.oldUri)), cameraLast, cameraCooldownDays: CAMERA_COOLDOWN_DAYS,
    });
  }

  if (picks.length === 0) { console.log('No throwbacks to send'); return; }

  let agent;
  if (!dryRun) {
    const { AtpAgent } = require('@atproto/api');
    const keys = require('../keys.js');
    const meta = keys.accounts.meta;
    if (!meta) throw new Error("Account 'meta' not found in keys.accounts");
    agent = new AtpAgent({ service: keys.service });
    await agent.login({ identifier: meta.identifier, password: meta.password });
  }

  for (const { post, old, score } of picks) {
    const reply = buildReply(post, old);
    console.log(`[${post.state}] ${post.name} (contrast ${Math.round(score)})\n  new: ${post.url}\n  old: ${old.url}\n  ${reply.text.replace('\n', '\n  ')}`);
    if (dryRun) { console.log('  [dry run] not sent'); continue; }
    if (await alreadyReplied(agent, post)) {
      console.log('  Skipping: meta account already replied');
      history.push({ newUri: post.uri, oldUri: null, state: post.state, cameraId: post.cameraId, at: new Date(0).toISOString(), skipped: true });
      continue;
    }
    await agent.post(reply);
    history.push({ newUri: post.uri, oldUri: old.uri, state: post.state, cameraId: post.cameraId, at: new Date().toISOString() });
    Fs.mkdirSync(Path.dirname(STATE_FILE), { recursive: true });
    Fs.writeFileSync(STATE_FILE, JSON.stringify(history, null, 1));
    console.log(`Replied ${post.state}`);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
