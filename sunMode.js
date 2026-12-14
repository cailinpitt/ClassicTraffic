// Sunrise and sunset posts: `--event sunset` limits a bot to the cameras picked
// for its state in data/sun-cameras.json, using each one before repeating any.

const Fs = require('fs-extra');
const _ = require('lodash');
const { cleanName, STATE_NAMES } = require('./postText.js');

const PICKS_FILE = `${__dirname}/data/sun-cameras.json`;

// Minutes relative to the sun event
const IMAGE_START = -35; // also when schedule-sunsets.sh starts the bot
const IMAGE_END = 15;
const VIDEO_START = -5;
const VIDEO_SECONDS = 600;
const STUCK_MINUTES = 20;

const norm = s => String(s).replace(/&#x2F;/gi, '/').replace(/&amp;/g, '&').trim().toLowerCase();

// Sources reword names over time ("US-50 @ 16.5" is now "US-50 @ MM 16.5"), so
// compare without the words and punctuation that tend to come and go
const loose = s => norm(s)
  .replace(/\(#\d+\)/g, ' ')
  .replace(/ near [^)/]+(?=\))/g, '')
  .replace(/^mm [\d.]+ /, '')
  .replace(/@|\b(at|of|mm|mile marker|st|rd|dr|ave|blvd|way)\b/g, ' ')
  .replace(/[^a-z0-9.]+/g, ' ')
  .trim();

/** One camera per pick, matched on the name the pick was posted under. */
function matchPicks(accountName, cameras, picks) {
  const clean = name => norm(cleanName(accountName, name));
  // Looser comparisons only count when they point at exactly one camera
  const only = found => (found.length === 1 ? found[0] : undefined);
  return picks.map(pick => {
    const raw = new Set(pick.rawNames.map(norm));
    const rough = new Set([pick.name, ...pick.rawNames].map(loose));
    const camera = cameras.find(c => raw.has(norm(c.name)))
      || cameras.find(c => clean(c.name) === norm(pick.name))
      || only(cameras.filter(c => rough.has(loose(c.name))))
      || (pick.lat && only(cameras.filter(c => Math.hypot(c.latitude - pick.lat, c.longitude - pick.lng) < 0.0003)));
    return camera && { camera, pick: pick.name };
  }).filter(Boolean);
}

/** Picks not yet used; once all have been, start over without repeating the last. */
function unusedMatches(matches, history) {
  const unused = matches.filter(m => !history.includes(m.pick));
  if (unused.length > 0) return { unused, history };
  const last = history.slice(0, 1);
  const rest = matches.filter(m => !last.includes(m.pick));
  return { unused: rest.length > 0 ? rest : matches, history: last };
}

/**
 * Turn a bot into its sunrise/sunset version. Works through the hooks every
 * state already uses, so bots with their own run() need no changes.
 * @param {import('./TrafficBot.js')} bot
 * @param {{event: string, 'sun-at'?: number}} argv - sun-at is the epoch seconds of the event
 */
function applySunMode(bot, argv) {
  const picks = JSON.parse(Fs.readFileSync(PICKS_FILE, 'utf8'))[STATE_NAMES[bot.accountName]];
  if (!picks?.length) throw new Error(`No sun cameras picked for ${bot.accountName}`);

  const historyPath = `./cron/${bot.accountName}-${argv.event}-recent.json`;
  const readHistory = () => {
    try { return JSON.parse(Fs.readFileSync(historyPath, 'utf8')); } catch { return []; }
  };
  const minutesFromEvent = offset => (argv['sun-at'] ? argv['sun-at'] * 1000 + offset * 60000 : null);

  bot.wantAllCameras = true;
  bot.threadProbability = 0;

  const fetchAll = bot.fetchCameras.bind(bot);
  const fetchPool = bot.fetchSunPool ? () => bot.fetchSunPool(picks, fetchAll) : async () => matchPicks(bot.accountName, await fetchAll(), picks);
  // Video-only bots don't set hasVideo and never implement getNumImages
  const isImageBot = bot.getNumImages !== Object.getPrototypeOf(bot.constructor).prototype.getNumImages;
  const isVideo = camera => camera.hasVideo ?? !isImageBot;

  let pickById = new Map();
  bot.fetchCameras = async () => {
    let matches = await fetchPool();
    console.log(`Found ${matches.length} of ${picks.length} ${argv.event} picks`);
    if (matches.length === 0) return [];

    let { unused, history } = unusedMatches(matches, readHistory());
    // A video and a still camera record at different times, so choose which now
    const video = isVideo(_.sample(unused).camera);
    const startAt = video && minutesFromEvent(VIDEO_START);
    if (startAt && startAt > Date.now()) {
      console.log(`Video camera: waiting ${Math.round((startAt - Date.now()) / 60000)} min to record`);
      await bot.sleep(startAt - Date.now());
      // Some stream tokens expire within minutes, so fetch again
      matches = await fetchPool();
      ({ unused, history } = unusedMatches(matches, readHistory()));
    }

    Fs.ensureDirSync('./cron');
    Fs.writeFileSync(historyPath, JSON.stringify(history));
    const pool = unused.filter(m => isVideo(m.camera) === video);
    pickById = new Map(pool.map(m => [String(m.camera.id), m.pick]));
    return pool.map(m => m.camera);
  };

  // Rotation is tracked by pick name, separately from the regular posts
  bot.getRecentCameraIds = () => [];
  bot.saveRecentCameraId = id => {
    const pick = pickById.get(String(id));
    if (!pick) return;
    Fs.writeFileSync(historyPath, JSON.stringify([pick, ...readHistory().filter(p => p !== pick)]));
  };

  // Video cameras: one long recording around the event
  bot.sunDuration = VIDEO_SECONDS;
  bot.getDurationOptions = () => [VIDEO_SECONDS];
  Object.getPrototypeOf(bot.constructor).DEFAULT_DURATION_OPTIONS = [VIDEO_SECONDS];

  // Still cameras: poll often across the window, however slowly the source updates
  if (isImageBot) {
    const windowMs = (argv['sun-at']
      ? Math.max(10, (minutesFromEvent(IMAGE_END) - Date.now()) / 60000)
      : IMAGE_END - IMAGE_START) * 60000;
    // Some bots derive their time limit from the delay changed below
    const timeout = bot.getTimeout();
    bot.getTimeout = () => timeout;
    if (bot.delayBetweenImageFetches > 10000) bot.framerate = 5;
    bot.delayBetweenImageFetches = Math.min(bot.delayBetweenImageFetches, 60000);
    const numImages = Math.floor(windowMs / bot.delayBetweenImageFetches) + 1;
    bot.getNumImages = () => numImages;
    // The window ends at a fixed time, so a replacement camera gets what's left
    bot.sunWindowEnd = Date.now() + windowMs;
    Object.defineProperty(bot, 'maxImageCollectionMs', { get: () => bot.sunWindowEnd - Date.now() });
    // Slow sources give only a handful of frames: show them slowly enough that
    // the clip lasts around six seconds instead of flashing past
    const createVideo = bot.createVideo.bind(bot);
    bot.createVideo = () => {
      bot.framerate = Math.min(bot.framerate, Math.max(1, Math.round(bot.uniqueImageCount / 6)));
      return createVideo();
    };
    // Repeated frames are expected from slow sources. A picture that hasn't
    // changed for this long is stuck, with still time to try another camera
    bot.shouldAbort = () => bot.uniqueImageCount < 2 && Date.now() - bot.startTime >= STUCK_MINUTES * 60000;
  }
}

module.exports = { applySunMode, matchPicks, unusedMatches, IMAGE_START };
