// Looking at a post's video with a local vision model (Ollama).

const Fs = require('fs');
const Path = require('path');
const { execFile } = require('child_process');
const { promisify } = require('util');
const { buildPrompt, parseVerdict } = require('./interesting.js');

const run = promisify(execFile);
const OLLAMA = process.env.OLLAMA_URL || 'http://localhost:11434';

/** Up to four frames spread through the clip. */
async function grabFrames(record, dir) {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', record.playlist], { timeout: 60000 });
  const duration = parseFloat(stdout) || 10;
  const frames = [];
  for (const [i, at] of [0.1, 0.37, 0.63, 0.85].entries()) {
    const file = Path.join(dir, `${i}.jpg`);
    try {
      await run('ffmpeg', ['-v', 'error', '-y', '-ss', String(duration * at), '-i', record.playlist, '-frames:v', '1', '-vf', 'scale=512:-2', '-q:v', '4', file], { timeout: 60000 });
      frames.push(Fs.readFileSync(file).toString('base64'));
    } catch {
      // A seek near the end of a short clip can give nothing; two frames still tell the story
    }
  }
  if (frames.length < 2) throw new Error('could not read frames from the video');
  return frames;
}

/** @returns {Promise<{score: number, why: string}|null>} */
async function rate(record, frames, model) {
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: 'POST',
    signal: AbortSignal.timeout(10 * 60 * 1000),
    body: JSON.stringify({
      model, stream: false, think: false, format: 'json', keep_alive: '5m',
      options: { temperature: 0, num_predict: 80 },
      messages: [{ role: 'user', content: buildPrompt(record), images: frames }],
    }),
  });
  if (!res.ok) throw new Error(`Ollama returned ${res.status}`);
  return parseVerdict((await res.json()).message?.content);
}

async function unloadModel(model) {
  await fetch(`${OLLAMA}/api/generate`, { method: 'POST', body: JSON.stringify({ model, keep_alive: 0 }), signal: AbortSignal.timeout(30000) }).catch(() => {});
}


const PUBLIC_API = 'https://public.api.bsky.app/xrpc';

/**
 * A post that isn't in our records (older than they go) as a record the rest of
 * the code can use, from Bluesky's public API. Only posts with a video work.
 * @param {string} url - https://bsky.app/profile/<handle>/post/<rkey>
 */
async function fetchPostRecord(url) {
  const [, handle, rkey] = /profile\/([^/]+)\/post\/([^/?#]+)/.exec(url) || [];
  if (!handle) throw new Error(`Not a post address: ${url}`);
  const get = async (method, params) => {
    const res = await fetch(`${PUBLIC_API}/${method}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw new Error(`${method}: ${res.status}`);
    return res.json();
  };
  const { did } = handle.startsWith('did:') ? { did: handle } : await get('com.atproto.identity.resolveHandle', { handle });
  const uri = `at://${did}/app.bsky.feed.post/${rkey}`;
  const post = (await get('app.bsky.feed.getPosts', { uris: uri })).posts[0];
  if (!post?.embed?.playlist) throw new Error(`No video in ${url}`);
  const text = post.record.text || '';
  return {
    uri, cid: post.cid, url, state: handle.split('.')[0], cameraId: rkey, name: text.split('\n')[0],
    text, playlist: post.embed.playlist, postedAt: post.record.createdAt, tags: [],
  };
}

module.exports = { grabFrames, rate, unloadModel, fetchPostRecord };
