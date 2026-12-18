#!/usr/bin/env node
// Reports when each bot last successfully posted to Bluesky.
// A bot is stale when it hasn't posted for max(1h, 2.5 x its own typical gap); see botHealth.js.
// Usage: node status.js

const fs = require('fs');
const path = require('path');

const cronDir = path.join(__dirname, '..', 'cron');
const statesDir = path.join(__dirname, '..', 'states');
const SUCCESS = 'Posted video to Bluesky successfully';
const { assessBot, formatDuration, zeroPostDays, ZERO_DAY_WARN, ZERO_DAY_WINDOW } = require('../botHealth.js');
const { readDay } = require('../records.js');

const allStates = fs.readdirSync(statesDir)
  .filter(f => f.endsWith('.js'))
  .map(f => f.replace('.js', ''))
  .sort();

function parseLastPost(state, dir) {
  const pattern = new RegExp(`^${state}-\\d{4}-\\d{2}-\\d{2}\\.log$`);
  const files = fs.readdirSync(dir).filter(f => pattern.test(f)).sort();
  if (files.length === 0) return { lastPost: null, lastRun: null, status: 'no log', postTimes: [] };

  const content = files.map(f => fs.readFileSync(path.join(dir, f), 'utf8')).join('');

  // Each run is delimited by "\n\n=== <date> ===\n" written by run-bot.sh
  const parts = content.split(/\n\n=== (.+?) ===\n/);
  // parts[0]: pre-header content (disabled-flag lines, etc.)
  // Then alternates: [date, body, date, body, ...]

  let lastPost = null;
  let lastRun = null;
  const postTimes = [];

  for (let i = 1; i < parts.length; i += 2) {
    const date = parts[i];
    const body = parts[i + 1] || '';
    lastRun = date;
    if (body.includes(SUCCESS)) {
      lastPost = date;
      postTimes.push(date);
    }
  }

  const status = lastPost ? 'ok' : lastRun ? 'never posted' : 'no runs';
  return { lastPost, lastRun, status, postTimes };
}

function timeSince(dateStr) {
  if (!dateStr) return null;
  const ms = Date.now() - new Date(dateStr).getTime();
  if (isNaN(ms)) return dateStr;
  const mins = Math.floor(ms / 60000);
  const hours = Math.floor(mins / 60);
  const days = Math.floor(hours / 24);
  if (days > 0) return `${days}d ${hours % 24}h ago`;
  if (hours > 0) return `${hours}h ${mins % 60}m ago`;
  return `${mins}m ago`;
}

const now = Date.now();

const results = allStates.map(state => {
  const info = parseLastPost(state, cronDir);
  const health = assessBot(info.postTimes, now);
  const stale = health.status !== 'ok';
  return { state, ...info, stale, health };
});

// Sort: stale first (by last-post time ascending), then healthy (by last-post descending)
results.sort((a, b) => {
  if (a.stale !== b.stale) return a.stale ? -1 : 1;
  const aT = a.lastPost ? new Date(a.lastPost).getTime() : 0;
  const bT = b.lastPost ? new Date(b.lastPost).getTime() : 0;
  return a.stale ? aT - bT : bT - aT; // stale: oldest first; healthy: newest first
});

const colW = Math.max(...results.map(r => r.state.length)) + 2;

console.log(`\nBot post status — ${new Date().toLocaleString()}`);
console.log(`Stale: no successful post for max(1h, 2.5 x the bot's typical gap between posts)\n`);
console.log('   ' + 'State'.padEnd(colW) + 'Last posted'.padEnd(38) + 'Since'.padEnd(16) + 'Typical gap / stale after');
console.log('   ' + '─'.repeat(colW + 82));

for (const { state, lastPost, lastRun, status, stale, health } of results) {
  const flag = stale ? '[!]' : '   ';

  let dateCol, sinceCol;
  if (lastPost) {
    dateCol = lastPost;
    sinceCol = timeSince(lastPost) ?? '';
  } else if (status === 'no log') {
    dateCol = '(no log file)';
    sinceCol = '';
  } else if (status === 'never posted') {
    dateCol = `(last run: ${lastRun ?? 'unknown'})`;
    sinceCol = 'never posted';
  } else {
    dateCol = '(no runs recorded)';
    sinceCol = '';
  }

  const gapCol = health.typicalGapMs == null ? `n/a / ${formatDuration(health.staleAfterMs)}` : `${formatDuration(health.typicalGapMs)} / ${formatDuration(health.staleAfterMs)}`;
  console.log(`${flag} ${state.padEnd(colW)}${dateCol.padEnd(38)}${sinceCol.padEnd(16)}${gapCol}`);
}

const staleCount = results.filter(r => r.stale).length;
console.log(`\n${staleCount} bot(s) stale, ${results.length - staleCount} healthy\n`);

// Logs rotate within days, so zero-post days come from the post records instead
const recordTimes = {};
for (let i = 0; i <= ZERO_DAY_WINDOW; i++) {
  for (const r of readDay(new Date(now - i * 864e5).toISOString().slice(0, 10))) {
    if (r.state && r.postedAt) (recordTimes[r.state] ||= []).push(r.postedAt);
  }
}
const gappy = allStates
  .filter(state => recordTimes[state])
  .map(state => ({ state, days: zeroPostDays(recordTimes[state], now) }))
  .filter(g => g.days.length >= ZERO_DAY_WARN);
if (gappy.length) {
  console.log(`Warning: days with no posts in the last ${ZERO_DAY_WINDOW} (UTC):`);
  for (const { state, days } of gappy) console.log(`[!] ${state.padEnd(colW)}${days.length} day(s): ${days.join(' ')}`);
  console.log('');
}
