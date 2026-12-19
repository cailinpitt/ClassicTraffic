// Shared plumbing for the meta account's standalone (never reply) posts:
// weather-notable.js and year-ago.js. One state file records every such post, so the
// gap and daily limits hold across both features.
//
// State file: array of {kind, key, uri, at}. `key` is the idempotency key (a clip
// uri, or "state/camera/date"); `at` is when it was posted.

const Fs = require('fs');
const Path = require('path');

const DAY_MS = 24 * 60 * 60 * 1000;
const SITE = 'https://classictraffic.fyi';
const MIN_GAP_MINUTES = 90;
const MAX_PER_RUN = 1;
const MAX_PER_DAY_TOTAL = 3;
const DEFAULT_STATE_FILE = Path.join(__dirname, '..', 'cron', 'meta-standalone.json');

function readState(file = DEFAULT_STATE_FILE) {
  try {
    const v = JSON.parse(Fs.readFileSync(file, 'utf8'));
    return Array.isArray(v) ? v : [];
  } catch { return []; }
}

function writeState(history, file = DEFAULT_STATE_FILE) {
  Fs.mkdirSync(Path.dirname(file), { recursive: true });
  Fs.writeFileSync(file, JSON.stringify(history, null, 1));
}

/**
 * How many posts of `kind` may go out now. 0 means stop; `reason` says why.
 * Applies: min gap since ANY standalone post, per-kind and total daily caps, per-run cap.
 */
function allowance(history, kind, { now, maxPerDayKind, maxPerRun = MAX_PER_RUN, minGapMinutes = MIN_GAP_MINUTES, maxPerDayTotal = MAX_PER_DAY_TOTAL }) {
  const lastAt = Math.max(0, ...history.map(h => Date.parse(h.at) || 0));
  const sinceLast = now - lastAt;
  if (sinceLast < minGapMinutes * 60000) return { room: 0, reason: `last standalone post was ${Math.round(sinceLast / 60000)} minutes ago; waiting ${minGapMinutes}` };
  const today = history.filter(h => now - Date.parse(h.at) < DAY_MS);
  const kindToday = today.filter(h => h.kind === kind).length;
  if (kindToday >= maxPerDayKind) return { room: 0, reason: `already posted ${kindToday} ${kind} in the last 24 hours (max ${maxPerDayKind})` };
  if (today.length >= maxPerDayTotal) return { room: 0, reason: `already posted ${today.length} standalone posts in the last 24 hours (max ${maxPerDayTotal})` };
  return { room: Math.min(maxPerRun, maxPerDayKind - kindToday, maxPerDayTotal - today.length), reason: null };
}

const rkeyOf = uri => String(uri).split('/').pop();
const dayOf = iso => String(iso).slice(0, 10);

/** Shareable link to a clip's card on the website. */
function clipUrl(record) {
  return `${SITE}/?clip=${encodeURIComponent(rkeyOf(record.uri))}&day=${dayOf(record.postedAt)}`;
}

function cameraPageUrl(record) {
  return `${SITE}/#${record.state}/camera/${encodeURIComponent(record.cameraId)}`;
}

const graphemes = s => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(s)].length;

/** Logs in as the meta account. */
async function loginMeta() {
  const { AtpAgent } = require('@atproto/api');
  const keys = require('../keys.js');
  const meta = keys.accounts.meta;
  if (!meta) throw new Error("Account 'meta' not found in keys.accounts");
  const agent = new AtpAgent({ service: keys.service });
  await agent.login({ identifier: meta.identifier, password: meta.password });
  return agent;
}

/** Quote embed for a clip's own Bluesky post, or null if the record has no cid. */
function quoteOf(record) {
  return record?.uri && record?.cid ? { uri: record.uri, cid: record.cid } : null;
}

/**
 * Posts text standalone (no reply). Quotes the clip's Bluesky post; without a quote,
 * falls back to a link card with the clip's thumbnail.
 */
async function postStandalone(agent, { text, quote, card }) {
  const { RichText } = require('@atproto/api');
  const rt = new RichText({ text });
  await rt.detectFacets(agent);
  const post = { text: rt.text, facets: rt.facets, langs: ['en'], createdAt: new Date().toISOString() };
  if (quote) {
    post.embed = { $type: 'app.bsky.embed.record', record: quote };
  } else if (card) {
    const external = { uri: card.uri, title: card.title, description: card.description || '' };
    try {
      const res = await fetch(card.thumb);
      if (res.ok) {
        const up = await agent.uploadBlob(new Uint8Array(await res.arrayBuffer()), { encoding: 'image/jpeg' });
        external.thumb = up.data.blob;
      }
    } catch (err) {
      console.error(`Could not attach thumbnail: ${err.message}`);
    }
    post.embed = { $type: 'app.bsky.embed.external', external };
  }
  return agent.post(post);
}

module.exports = { DAY_MS, SITE, MIN_GAP_MINUTES, MAX_PER_RUN, MAX_PER_DAY_TOTAL, DEFAULT_STATE_FILE, readState, writeState, allowance, clipUrl, cameraPageUrl, rkeyOf, dayOf, graphemes, loginMeta, quoteOf, postStandalone };
