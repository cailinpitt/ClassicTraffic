const keys = require('./keys.js');

const Path = require('path');
const Fs = require('fs-extra');
const _ = require('lodash');
const { execFile } = require('child_process');
const { AtpAgent } = require('@atproto/api');
const argv = require('minimist')(process.argv.slice(2));
const crypto = require('crypto');
const { buildPost, cleanName } = require('./postText.js');
const { applySunMode } = require('./sunMode.js');
const { buildRecord, saveRecord } = require('./records.js');
const { pipeline } = require('stream/promises');
const Axios = require('axios');
const catalog = require('./cameraCatalog.js');
const deadCameras = require('./deadCameras.js');
const { faaCameras, faaFrames, faaShare, HEADERS: FAA_HEADERS, MIN_FRAMES: FAA_MIN_FRAMES } = require('./faaCameras.js');

// ffmpeg's -t caps stream time, not wall-clock, so a stalled source blocks
// forever; and execFile's own timeout dies with this process, orphaning the child.
// `timeout` is an independent process, so it fires in either case.
const CREATE_VIDEO_TIMEOUT_S = 900;

const shellQuote = a => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`);

// Runs without a shell: stream URLs come from upstream APIs and scraped pages.
// Resolves with { error, stdout, stderr }; error.cmd is a copy-pasteable command.
function runGuarded(secs, program, args) {
  const argv = ['-k', '10', String(Math.ceil(secs)), program, ...args.map(String)];
  return new Promise(resolve => {
    execFile('timeout', argv, { timeout: secs * 1000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) error.cmd = ['timeout', ...argv].map(shellQuote).join(' ');
      resolve({ error, stdout, stderr });
    });
  });
}

// Image timelapses are downscaled to this width: full-resolution sources blew
// past both the encode timeout and Bluesky's 300MB upload limit.
const MAX_TIMELAPSE_WIDTH = 1280;

// Some runs show an FAA WeatherCam instead of one of the state's own, more often
// where the FAA has more cameras (see faaShare). --faa forces one, and
// --id faa-<site>-<camera> picks one.

// execFile's own error.message is the command plus all of ffmpeg's output, which
// pushes the actual reason past what run telemetry keeps. Lead with the reason.
const ffmpegError = (label, error, stderr) => new Error([
  `ffmpeg ${label} failed (exit ${error.code ?? error.signal})`,
  ...(stderr || '').trim().split('\n').slice(-8),
  `Command: ${error.cmd}`,
].join('\n'));

// Disk-backed cache for reverse-geocode lookups. Traffic cameras sit at fixed
// coordinates, so the routes near a location never change — we only ever need
// to ask Google once per camera. Shared across runs via cron/geocode-cache.json.
const GEOCODE_CACHE_FILE = Path.join(__dirname, 'cron', 'geocode-cache.json');
let _geocodeCache = null;

function loadGeocodeCache() {
  if (_geocodeCache) return _geocodeCache;
  try {
    _geocodeCache = JSON.parse(Fs.readFileSync(GEOCODE_CACHE_FILE, 'utf8'));
  } catch {
    _geocodeCache = {};
  }
  return _geocodeCache;
}

function saveGeocodeCache(cache) {
  Fs.ensureDirSync(Path.dirname(GEOCODE_CACHE_FILE));
  Fs.writeFileSync(GEOCODE_CACHE_FILE, JSON.stringify(cache, null, 2));
}

/**
 * @typedef {Object} Camera
 * @property {string} id - Unique identifier for the camera
 * @property {string} name - Display name for the camera location
 * @property {string} url - URL to fetch the camera image from
 * @property {number} latitude - GPS latitude (0 if unknown)
 * @property {number} longitude - GPS longitude (0 if unknown)
 */

/**
 * @typedef {Object} TrafficBotConfig
 * @property {string} accountName - Key in keys.js accounts object (e.g., 'ohio', 'montana')
 * @property {string} timezone - IANA timezone for post timestamps (e.g., 'America/New_York')
 * @property {string} tzAbbrev - Timezone abbreviation for display (e.g., 'ET', 'MT')
 * @property {number} framerate - Video framerate in fps (e.g., 10)
 * @property {number} delayBetweenImageFetches - Milliseconds between image downloads (e.g., 6000)
 * @property {boolean} [is24HourTimelapse=false] - If true, post text shows "24-Hour Timelapse:"
 */

/**
 * Base class for traffic camera timelapse bots.
 *
 * Handles the common workflow: login, fetch cameras, download images,
 * create video, post to Bluesky, and cleanup.
 *
 * Subclasses must implement:
 * - fetchCameras() - Return array of available cameras
 * - downloadImage(index) - Download a single image
 * - getNumImages() - Return number of images to capture
 *
 * Subclasses may override:
 * - shouldAbort() - Return true to stop after downloads (e.g., frozen camera)
 */
class TrafficBot {
  /**
   * @param {TrafficBotConfig} config - Bot configuration
   */
  constructor(config) {
    /** @type {string} */
    this.accountName = config.accountName;
    /** @type {string} */
    this.timezone = config.timezone;
    /** @type {string} */
    this.tzAbbrev = config.tzAbbrev;
    /** @type {number} */
    this.framerate = config.framerate;
    /** @type {number} */
    this.delayBetweenImageFetches = config.delayBetweenImageFetches;
    /** @type {number} Maximum ms to spend collecting images (default: no cap) */
    this.maxImageCollectionMs = config.maxImageCollectionMs || Infinity;
    /** @type {Set<string>} MD5s of images a source serves for offline cameras */
    this.placeholderImageHashes = new Set(config.placeholderImageHashes || []);
    /** @type {number|null} Epoch ms by which image collection must leave time to post; set by run() */
    this.runDeadline = null;
    /** @type {number} Target output video duration in seconds for dynamic speed calculation */
    this.targetOutputSeconds = config.targetOutputSeconds || 30;
    /** @type {number|null} Speed multiplier applied during encode (e.g. 4 for 4x), set by getSetpts() */
    this.videoSpeedFactor = null;
    /** @type {boolean} */
    this.is24HourTimelapse = config.is24HourTimelapse || false;
    /** @type {number} Probability (0-1) of posting a multi-camera thread instead of single post */
    this.threadProbability = config.threadProbability || 0;
    /** @type {boolean} Cameras without hasVideo are streams rather than stills */
    this.videoOnly = config.videoOnly || false;
    /** @type {boolean} Stills refresh slower than they're polled: poll every image, and don't take repeats as a frozen camera */
    this.repeatsExpected = config.repeatsExpected || false;
    /** @type {boolean} Run shouldAbort() while collecting images */
    this.checkFrozen = !this.repeatsExpected;
    /** @type {number} Cameras to try in turn when streams fail */
    this.maxStreamAttempts = config.maxStreamAttempts || 3;
    /** @type {string} Short ID for this run, prepended to all log output */
    this.runId = process.env.RUN_ID || String(process.pid);

    /** @type {string} */
    this.assetDirectory = `./assets/${this.accountName}-${crypto.randomUUID()}/`;
    /** @type {string} */
    this.pathToVideo = `${this.assetDirectory}camera.mp4`;
    /** @type {Set<string>} */
    this.imageHashes = new Set();
    /** @type {number} */
    this.uniqueImageCount = 0;
    /** @type {number} */
    this.consecutiveDuplicates = 0;
    /** @type {Camera|null} */
    this.chosenCamera = null;
    /** @type {AtpAgent|null} */
    this.agent = null;
    /** @type {Date|null} */
    this.startTime = null;
    /** @type {Date|null} */
    this.endTime = null;
    /** @type {{tempF: number, description: string}|null} */
    this.weatherStart = null;
    /** @type {{tempF: number, description: string}|null} */
    this.weatherEnd = null;
  }

  /**
   * Fetch available cameras from the data source.
   * Must be implemented by subclasses.
   * @abstract
   * @returns {Promise<Camera[]>} Array of available cameras
   */
  async fetchCameras() {
    throw new Error('fetchCameras() must be implemented');
  }

  /**
   * Return the URL to fetch for image downloads.
   * Override to add cache-busting query params.
   * @returns {string}
   */
  getImageUrl() {
    return this.chosenCamera.url;
  }

  /**
   * Return extra HTTP headers to include in image download requests.
   * Override to add Referer, User-Agent, etc.
   * @returns {Object}
   */
  getImageHeaders() {
    return {};
  }

  /**
   * Download a single image from the chosen camera.
   * Uses getImageUrl() and getImageHeaders() hooks — override those instead of this.
   * @param {number} index - Image index (0-based)
   * @returns {Promise<boolean>} True if image was unique, false if duplicate
   */
  async downloadImage(index, retries = 3) {
    const path = this.getImagePath(index);

    for (let attempt = 1; attempt <= retries; attempt++) {
      try {
        const response = await Axios({
          url: this.getImageUrl(),
          method: 'GET',
          responseType: 'stream',
          timeout: 20000,
          headers: this.getImageHeaders(),
        });

        await this.saveImageStream(response.data, path);
        return this.checkAndStoreImage(path, index);
      } catch (error) {
        console.log(`Error downloading image ${index} (attempt ${attempt}/${retries}): ${error.message}`);
        if (Fs.existsSync(path)) Fs.removeSync(path);
        if (attempt === retries) throw error;
        await this.sleep(1000 * Math.pow(2, attempt - 1));
      }
    }
  }

  /**
   * Write a downloading image to disk. A plain pipe() never settles when the
   * connection drops mid-body, so Node ran out of work and exited 0.
   * @param {import('stream').Readable} stream - response body
   * @param {string} path - destination file
   */
  async saveImageStream(stream, path) {
    await pipeline(stream, Fs.createWriteStream(path), { signal: AbortSignal.timeout(30000) });
  }

  /**
   * Return ffmpeg args placed between `ffmpeg -y` and `-t` in the capture command.
   * Override to change protocol flags or add authentication headers.
   * @returns {string[]}
   */
  getCaptureFlags() {
    return ['-rw_timeout', '15000000'];
  }

  /**
   * Return the video stream URL to capture from.
   * Override for bots that need to fetch an authenticated or dynamic URL.
   * @returns {Promise<string>}
   */
  async getVideoUrl() {
    return this.chosenCamera.url;
  }

  /**
   * Return extra ffmpeg args appended to the encode command.
   * Override to add codec-specific flags (e.g. -err_detect ignore_err).
   * @returns {string[]}
   */
  getEncodeFlags() {
    return [];
  }

  /**
   * Return the timeout (ms) for the ffmpeg encode call.
   * Override on slow hardware where encoding takes longer.
   * @param {number} duration - Capture duration in seconds
   * @returns {number}
   */
  getEncodeTimeout(duration) {
    return (duration * 2 + 300) * 1000;
  }

  /**
   * Return duration options (in seconds) for video capture.
   * Override to use a different set of durations.
   * @returns {number[]}
   */
  getDurationOptions() {
    return TrafficBot.DEFAULT_DURATION_OPTIONS;
  }

  /**
   * Whether a camera is recorded as a live stream rather than as stills.
   * Cameras say so with hasVideo; bots whose cameras are all streams set videoOnly.
   * @param {Camera} camera
   * @returns {boolean}
   */
  isVideoCamera(camera) {
    return typeof camera.hasVideo === 'boolean' ? camera.hasVideo : this.videoOnly;
  }

  /**
   * Checked before a camera is chosen, e.g. that its stream answers.
   * @param {Camera} _camera
   * @returns {Promise<boolean>}
   */
  async isCameraAvailable(_camera) {
    return true;
  }

  /**
   * Turn a chosen camera into the one to record, e.g. a site into one of its
   * streams. Return null if it has nothing to record.
   * @param {Camera} camera
   * @returns {Promise<Camera|null>}
   */
  async resolveCamera(camera) {
    return camera;
  }

  /** The first available camera of the pool, in random order. */
  async pickCamera(pool) {
    for (const camera of _.shuffle(pool)) {
      try {
        if (await this.isCameraAvailable(camera)) return camera;
      } catch (err) {
        console.log(`Skipping ${camera.id}: ${err.message}`);
      }
    }
    return null;
  }

  /**
   * Find a camera to replace one that failed, preferring cameras not posted
   * recently. Every candidate looked at is added to `used`.
   * @param {Camera[]} cameras
   * @param {Set<string>} used - ids already tried this run
   * @param {string[]} recentIds
   * @param {boolean} wantVideo
   * @returns {Promise<Camera|null>} the resolved camera
   */
  async pickReplacement(cameras, used, recentIds, wantVideo) {
    const candidates = cameras.filter(c => this.isVideoCamera(c) === wantVideo && !used.has(String(c.id)));
    const fresh = candidates.filter(c => !recentIds.includes(String(c.id)));
    for (const candidate of _.shuffle(fresh.length > 0 ? fresh : candidates)) {
      used.add(String(candidate.id));
      try {
        if (!(await this.isCameraAvailable(candidate))) continue;
        const camera = await this.resolveCamera(candidate);
        if (!camera || this.isVideoCamera(camera) !== wantVideo) continue;
        // Cameras without a stream URL (Illinois' EarthCam and YouTube views)
        // need their own capture and aren't used as stand-ins
        if (wantVideo && !(typeof camera.url === 'string' && camera.url.startsWith('http'))) continue;
        this.saveRecentCameraId(candidate.id);
        return camera;
      } catch (err) {
        console.log(`Skipping ${candidate.id}: ${err.message}`);
      }
    }
    return null;
  }

  /**
   * Capture video from this.chosenCamera, and on a dead or failing stream move
   * on to another camera (up to maxStreamAttempts) instead of failing the run.
   * Skips retries when a specific camera was requested with --id.
   * @param {Camera[]} cameras - pool to pick replacements from
   * @param {number} duration - seconds to record
   * @param {Set<string>} [used] - ids already tried this run
   * @param {string[]} [recentIds]
   * @param {string} [prefix] - log line prefix
   */
  async captureVideoWithRetries(cameras, duration, used = new Set([String(this.chosenCamera.id)]), recentIds = [], prefix = '') {
    const attempts = _.isUndefined(argv.id) ? this.maxStreamAttempts : 1;
    for (let attempt = 1; ; attempt++) {
      try {
        await this.downloadVideoSegment(duration);
        this.noteCamera(this.chosenCamera, null);
        return;
      } catch (e) {
        this.noteCamera(this.chosenCamera, 'stream');
        if (attempt >= attempts) throw e;
        const failed = this.chosenCamera.id;
        const next = await this.pickReplacement(cameras, used, recentIds, true);
        if (!next) throw e;
        console.log(`${prefix}Stream failed for ${failed} (${String(e.message).split('\n')[0].slice(0, 120)}), trying another camera...`);
        this.cleanup();
        this.chosenCamera = next;
        console.log(`${prefix}ID ${next.id}: ${next.name} (video)`);
        this.ensureAssetDir();
        this.startTime = new Date();
      }
    }
  }

  /**
   * Capture a video segment from the chosen camera and encode it as an MP4.
   * Uses getCaptureFlags(), getVideoUrl(), getEncodeFlags(), getEncodeTimeout() hooks.
   * @param {number} duration - Capture duration in seconds
   * @returns {Promise<void>}
   */
  async downloadVideoSegment(duration) {
    this.getSetpts(duration);
    console.log(`Recording ${duration}s of video from ${this.chosenCamera.name} at ${this.videoSpeedFactor}x...`);

    const tempPath = `${this.assetDirectory}raw.ts`;
    const streamUrl = await this.getVideoUrl();
    const capture = await runGuarded(duration + 60, 'ffmpeg', [
      '-hide_banner', '-nostats', '-y', ...this.getCaptureFlags(), '-t', duration,
      '-i', streamUrl, '-map', '0:v:0', '-c', 'copy', tempPath,
    ]);
    // ffmpeg often exits non-zero on partial HLS captures even when output is usable,
    // so we accept any capture above 500KB. Below that, surface the real error.
    if (!(Fs.existsSync(tempPath) && Fs.statSync(tempPath).size > 500 * 1024)) {
      if (capture.error) throw ffmpegError('capture', capture.error, capture.stderr);
      throw new Error(`ffmpeg capture produced no usable output (tempPath missing or <500KB)`);
    }

    const encode = await runGuarded(this.getEncodeTimeout(duration) / 1000, 'ffmpeg', [
      '-hide_banner', '-nostats', '-y', '-i', tempPath,
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '28', '-maxrate', '10M', '-bufsize', '20M', '-pix_fmt', 'yuv420p',
      ...this.getEncodeFlags(), '-vf', `setpts=${this.getSetpts(duration)}*PTS`, '-an', this.pathToVideo,
    ]);
    if (encode.error) throw ffmpegError('encode', encode.error, encode.stderr);

    Fs.removeSync(tempPath);

    const MIN_OUTPUT_BYTES = 10 * 1024;
    if (!Fs.existsSync(this.pathToVideo) || Fs.statSync(this.pathToVideo).size < MIN_OUTPUT_BYTES) {
      throw new Error(`ffmpeg encode produced no usable output (< ${MIN_OUTPUT_BYTES} bytes)`);
    }

    const stats = Fs.statSync(this.pathToVideo);
    console.log(`Video saved: ${(stats.size / 1024 / 1024).toFixed(2)} MB`);
  }

  /**
   * Get the number of images to capture.
   * Must be implemented by subclasses.
   * @abstract
   * @returns {number} Number of images to download
   */
  getNumImages() {
    throw new Error('getNumImages() must be implemented');
  }

  /**
   * Check if the bot should abort after downloading images.
   * Override to implement checks like frozen camera detection.
   * Base class aborts after 3+ consecutive duplicates or only 1 unique image.
   * @returns {boolean} True to abort (skip video creation and posting)
   */
  shouldAbort() {
    if (this.uniqueImageCount === 1 || this.consecutiveDuplicates >= 3) {
      const reason = this.consecutiveDuplicates >= 3
        ? `${this.consecutiveDuplicates} consecutive duplicates`
        : 'only 1 unique image';
      console.error(`Camera ${this.chosenCamera?.id}: ${this.chosenCamera?.name} appears frozen (${reason}). Exiting`);
      return true;
    }
    return false;
  }

  /**
   * Get the maximum number of seconds this bot may run.
   * Used by run-bot.sh to set the process timeout.
   * Override in subclasses with long image intervals.
   * @returns {number} Timeout in seconds
   */
  getTimeout() {
    return 7200;
  }

  /**
   * Entry point. Handles --get-timeout before delegating to run().
   * @returns {Promise<void>}
   */
  async start() {
    if (argv['get-timeout']) {
      console.log(this.getTimeout());
      return;
    }

    // Prepend run ID to every log line so concurrent bot runs can be distinguished
    const tag = `[${this.runId}]`;
    const origLog = console.log.bind(console);
    const origError = console.error.bind(console);
    console.log = (...args) => origLog(tag, ...args);
    console.error = (...args) => origError(tag, ...args);

    // Clean up temp assets if the process is killed (e.g. run-bot.sh timeout, cron SIGTERM)
    let shuttingDown = false;
    const shutdown = (signal) => {
      if (shuttingDown) return;
      shuttingDown = true;
      console.error(`Received ${signal}, cleaning up and exiting`);
      try { this.cleanup(); } catch {}
      process.exit(130);
    };
    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    // Many paths give up without setting an exit code, which telemetry counted
    // as a post. Any run that was meant to post and didn't is a failure.
    this.posted = false;
    if (!argv.list && !argv['dry-run']) {
      process.on('exit', () => {
        if (!this.posted && !process.exitCode) {
          console.error('Run ended without posting');
          process.exitCode = 1;
        }
      });
    }

    // Sources that serve one random page would rarely include the requested camera
    if (argv.id !== undefined) this.wantAllCameras = true;

    if (argv.event === 'sunrise' || argv.event === 'sunset') {
      this.sunEvent = argv.event;
      // With --id the camera is already decided, so only the label applies
      if (argv.id === undefined) applySunMode(this, argv);
    }

    await this.run();
  }

  /**
   * Get the file path for an image by index.
   * @param {number} index - Image index
   * @returns {string} Absolute path to save the image
   */
  getImagePath(index) {
    return Path.resolve(`${this.assetDirectory}camera-${index}.jpg`);
  }

  /**
   * Calculate MD5 hash of a file.
   * @param {string} filePath - Path to the file
   * @returns {string} MD5 hash hex string
   */
  getImageHash(filePath) {
    const fileBuffer = Fs.readFileSync(filePath);
    return crypto.createHash('md5').update(fileBuffer).digest('hex');
  }

  /**
   * Check if a file is a valid, complete JPEG image.
   * Verifies SOI marker (FF D8) at start and EOI marker (FF D9) at end
   * to catch truncated downloads from flaky networks.
   * @param {string} filePath - Path to the image file
   * @returns {boolean} True if the file appears to be a valid JPEG
   */
  isValidJpeg(filePath) {
    try {
      const buf = Fs.readFileSync(filePath);
      if (buf.length < 100) return false;
      if (buf[0] !== 0xFF || buf[1] !== 0xD8) return false;
      if (buf[buf.length - 2] !== 0xFF || buf[buf.length - 1] !== 0xD9) return false;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Check if an image is a duplicate and store it if unique.
   * Automatically deletes duplicate or corrupt images.
   * @param {string} filePath - Path to the downloaded image
   * @param {number} index - Image index (for logging)
   * @returns {boolean} True if image was unique and stored, false if duplicate/invalid
   */
  checkAndStoreImage(filePath, index) {
    if (!this.isValidJpeg(filePath)) {
      console.log(`Skipping corrupt image ${index}`);
      Fs.removeSync(filePath);
      return false;
    }

    const hash = this.getImageHash(filePath);

    if (this.placeholderImageHashes.has(hash)) {
      console.log(`Skipping placeholder image ${index} (camera offline)`);
      Fs.removeSync(filePath);
      return false;
    }

    if (this.imageHashes.has(hash)) {
      Fs.removeSync(filePath);
      return false;
    } else {
      this.imageHashes.add(hash);
      this.uniqueImageCount++;
      return true;
    }
  }

  /**
   * Sleep for the specified duration.
   * @param {number} ms - Milliseconds to sleep
   * @returns {Promise<void>}
   */
  sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  /**
   * Download images with adaptive backoff, duplicate detection, and abort support.
   * Extracted so subclasses with custom run() loops can reuse the same logic.
   * @param {number} numImages - Number of images to collect
   * @param {string} [prefix] - Log line prefix (e.g. "[Camera 1/2] ")
   * @returns {Promise<boolean>} True if aborted early, false if completed normally
   */
  async collectImages(numImages, prefix = '') {
    if (this.chosenCamera?.faa) return this.collectFaaFrames(prefix);
    let currentDelay = this.delayBetweenImageFetches;
    const maxDelay = this.delayBetweenImageFetches * 4;
    const collectionStart = Date.now();
    // Duplicate backoff can stretch intervals up to 4x, which used to push slow
    // image states past run-bot.sh's timeout (getTimeout) so the run was killed
    // with nothing posted. Stop collecting in time to encode and post instead.
    const POST_BUFFER_MS = 15 * 60 * 1000;
    const collectionCapMs = Math.min(
      this.maxImageCollectionMs,
      Math.max(10 * 60 * 1000, this.getTimeout() * 1000 - POST_BUFFER_MS),
      // Earlier attempts on dead cameras (or earlier cameras in a thread) have
      // already used part of the run's time.
      this.runDeadline ? this.runDeadline - POST_BUFFER_MS - collectionStart : Infinity,
    );

    for (let i = 0; i < numImages; i++) {
      const countBefore = this.uniqueImageCount;
      await this.downloadImage(i);
      const wasUnique = this.uniqueImageCount > countBefore;

      // A dead camera serves a placeholder (Alaska: a PNG, Michigan: a
      // "STREAM NOT AVAILABLE" JPEG). Give up on it now rather than polling
      // a frozen image for several minutes.
      if (i === 0 && !wasUnique) {
        console.error(`${prefix}Camera ${this.chosenCamera?.id} returned no usable first image`);
        return true;
      }
      if (wasUnique) {
        if (this.consecutiveDuplicates > 0 && !this.repeatsExpected) {
          console.log(`${prefix}${this.consecutiveDuplicates} duplicate(s) skipped`);
        }
        this.consecutiveDuplicates = 0;
      } else {
        this.consecutiveDuplicates++;
      }

      if (this.checkFrozen && i >= 4 && this.shouldAbort()) {
        // A camera that stalls after producing plenty of frames still makes a
        // timelapse: keep what we have instead of discarding a long capture
        // (Kentucky threw away 77-frame, 24-minute captures this way). Only
        // cameras that are frozen from the start are abandoned.
        const enough = Math.min(30, Math.ceil(numImages / 2));
        if (this.uniqueImageCount >= enough) {
          console.log(`${prefix}Camera stopped updating after ${this.uniqueImageCount} unique images; making the timelapse from those`);
          return false;
        }
        return true;
      }

      if (i < numImages - 1) {
        if (!wasUnique && !this.repeatsExpected) {
          const newDelay = Math.min(Math.round(currentDelay * 1.5), maxDelay);
          if (newDelay !== currentDelay) {
            console.log(`${prefix}Duplicate image, increasing interval to ${newDelay / 1000}s`);
            currentDelay = newDelay;
          }
        } else {
          currentDelay = Math.max(this.delayBetweenImageFetches, Math.round(currentDelay / 1.5));
        }

        if (Date.now() - collectionStart + currentDelay > collectionCapMs) {
          console.log(`${prefix}Max collection time reached after ${i + 1} images, stopping early`);
          return false;
        }

        await this.sleep(currentDelay);
      }
    }
    const totalImages = numImages;
    const duplicates = totalImages - this.uniqueImageCount;
    if (duplicates > 0) {
      console.log(`${prefix}${this.uniqueImageCount}/${totalImages} unique images (${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped)`);
    }
    return false;
  }

  /**
   * Calculate the ffmpeg setpts factor to target a consistent output duration.
   * Speed is clamped to 2-32x; --speed overrides the target-based speed.
   * @param {number} captureDurationS - Raw capture duration in seconds
   * @returns {string} setpts factor string (e.g. "0.250000")
   */
  getSetpts(captureDurationS) {
    const MIN_SPEED = 2;
    const MAX_SPEED = 32;
    const requested = Number(argv.speed) || captureDurationS / this.targetOutputSeconds;
    const speed = Math.max(MIN_SPEED, Math.min(requested, MAX_SPEED));
    this.videoSpeedFactor = Math.round(speed);
    return (1 / speed).toFixed(6);
  }

  /** Very low frame rates play badly, so repeat frames up to 10fps. */
  getOutputRateFlags() {
    return this.sunEvent && this.framerate < 10 ? ['-r', '10'] : [];
  }

  /**
   * Create a video from downloaded images using ffmpeg.
   * Renames images sequentially and generates an MP4.
   * @returns {Promise<void>}
   */
  async createVideo() {
    console.log(`Generating video from ${this.uniqueImageCount} images...`);

    const files = Fs.readdirSync(this.assetDirectory)
      .filter(f => f.startsWith('camera-') && f.endsWith('.jpg'))
      .sort((a, b) => {
        const numA = parseInt(a.match(/camera-(\d+)\.jpg/)[1]);
        const numB = parseInt(b.match(/camera-(\d+)\.jpg/)[1]);
        return numA - numB;
      });

    files.forEach((file, index) => {
      const oldPath = `${this.assetDirectory}${file}`;
      const newPath = `${this.assetDirectory}seq-${index}.jpg`;
      Fs.renameSync(oldPath, newPath);
    });

    const { error, stderr } = await runGuarded(CREATE_VIDEO_TIMEOUT_S, 'ffmpeg', [
      '-hide_banner', '-nostats', '-y', '-framerate', this.framerate, '-i', `${this.assetDirectory}seq-%d.jpg`,
      ...this.getOutputRateFlags(), '-vf', `scale='trunc(min(${MAX_TIMELAPSE_WIDTH},iw)/2)*2':-2`,
      '-c:v', 'libx264', '-preset', 'fast', '-crf', '23', '-pix_fmt', 'yuv420p', this.pathToVideo,
    ]);
    if (error) throw ffmpegError('createVideo', error, stderr);

    const MIN_OUTPUT_BYTES = 10 * 1024;
    if (!Fs.existsSync(this.pathToVideo) || Fs.statSync(this.pathToVideo).size < MIN_OUTPUT_BYTES) {
      throw new Error(`ffmpeg createVideo produced no usable output (< ${MIN_OUTPUT_BYTES} bytes)`);
    }

    const stats = Fs.statSync(this.pathToVideo);
    const fileSizeInMB = stats.size / (1024 * 1024);
    console.log(`Video generated: ${fileSizeInMB.toFixed(2)} MB (${this.uniqueImageCount} images)`);
  }

  /**
   * Get the aspect ratio of the generated video using ffprobe.
   * @returns {Promise<{width: number, height: number}>}
   */
  async getAspectRatio() {
    return new Promise((resolve, reject) => {
      const args = ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', this.pathToVideo];
      execFile('ffprobe', args, (error, stdout) => {
        if (error) return reject(error);
        const [width, height] = stdout.trim().split(',').map(Number);
        resolve({ width, height });
      });
    });
  }


  /**
   * Find a camera on or near a given highway (e.g. "I-75").
   * First tries name-based matching (free), then geocoding fallback.
   * @param {string} highway - e.g. "I-75"
   * @returns {Promise<Camera|null>}
   */
  async fetchAllCameras(_highway) {
    return this.fetchCameras();
  }

  async findCameraOnHighway(highway, opts = {}) {
    const excludeIds = new Set((opts.excludeIds || []).map(String));
    const geocodeSampleSize = opts.geocodeSampleSize ?? 6;

    const cameras = await this.fetchAllCameras(highway);
    if (cameras.length === 0) return null;

    // Build name-matching patterns based on highway type
    let patterns;
    if (/^US-/i.test(highway)) {
      // US numbered routes: "US-1", "US-101", etc.
      const num = highway.replace(/^US-/i, '');
      patterns = [
        new RegExp(`\\bUS-${num}\\b`, 'i'),
        new RegExp(`\\bUS ${num}\\b`, 'i'),
        new RegExp(`\\bUS${num}\\b`, 'i'),
        new RegExp(`\\bUS[- ]?Hwy[- ]?${num}\\b`, 'i'),
        new RegExp(`\\bUS[- ]?Highway[- ]?${num}\\b`, 'i'),
        new RegExp(`\\bUS[- ]?Route[- ]?${num}\\b`, 'i'),
        new RegExp(`\\bRoute ${num}\\b`, 'i'),
        new RegExp(`\\bHwy ${num}\\b`, 'i'),
      ];
    } else {
      // Interstate: "I-75", "I-10", etc.
      const num = highway.replace(/^I-?/i, '');
      patterns = [
        new RegExp(`\\bI-${num}\\b`, 'i'),
        new RegExp(`\\bI ${num}\\b`, 'i'),
        new RegExp(`\\bI${num}\\b`, 'i'),
        new RegExp(`\\bInterstate ${num}\\b`, 'i'),
        new RegExp(`\\bIH-?\\s*0*${num}\\b`, 'i'),  // Texas: "IH 10", "IH0010", "IH-10"
      ];
    }

    // Pass 1: camera name or route field contains the highway
    const byName = cameras.filter(c => patterns.some(p => p.test(c.name) || (c.route && p.test(c.route))));
    const byNameAvailable = byName.filter(c => !excludeIds.has(String(c.id)));
    if (byNameAvailable.length > 0) {
      const skipped = byName.length - byNameAvailable.length;
      const skippedNote = skipped > 0 ? ` (${skipped} recently used, skipped)` : '';
      console.log(`Found ${byNameAvailable.length} cameras matching ${highway} by name${skippedNote}`);
      return _.sample(byNameAvailable);
    }

    // Pass 2: reverse-geocode a sample of cameras and check their nearby routes
    if (!keys.googleKey) {
      console.log(`No name match for ${highway} and no googleKey configured for geocoding fallback`);
      return null;
    }

    const geocodeCandidates = _.sampleSize(
      cameras.filter(c => c.latitude && c.longitude && !excludeIds.has(String(c.id))),
      geocodeSampleSize,
    );
    if (geocodeCandidates.length === 0) {
      console.log(`No name match for ${highway}, no geocoding candidates available`);
      return null;
    }
    console.log(`No name match for ${highway} — geocoding ${geocodeCandidates.length} candidate cameras...`);

    for (const camera of geocodeCandidates) {
      let routes;
      try {
        routes = await this.getNearbyRoutes(camera.latitude, camera.longitude);
      } catch (err) {
        console.log(`Geocoding failed for ${camera.id}: ${err.message}`);
        continue;
      }
      if (routes.some(r => patterns.some(p => p.test(r)))) {
        console.log(`Geocoding match: "${camera.name}" (routes: ${routes.join(', ')})`);
        return camera;
      }
    }

    console.log(`No camera found on ${highway} after geocoding ${geocodeCandidates.length} candidates`);
    return null;
  }

  /**
   * Reverse-geocode a lat/lon to a formatted address string via Google Maps.
   * @param {number} lat
   * @param {number} lon
   * @returns {Promise<string|null>}
   */
  async reverseGeocode(lat, lon) {
    if (!keys.googleKey) throw new Error('googleKey not configured');
    const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lon}&key=${keys.googleKey}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Geocoding API returned ${response.status}`);
    const data = await response.json();
    if (data.status === 'ZERO_RESULTS') return null;
    if (data.status !== 'OK') throw new Error(`Geocoding API: ${data.status}`);
    return data.results?.[0]?.formatted_address || null;
  }

  /**
   * Return distinct route names (short and long) near a lat/lon from Google Maps.
   * Used by findCameraOnHighway's geocoding fallback.
   * @param {number} lat
   * @param {number} lon
   * @returns {Promise<string[]>}
   */
  async getNearbyRoutes(lat, lon) {
    if (!keys.googleKey) throw new Error('googleKey not configured');

    // Serve from the on-disk cache when we've seen this location before. The
    // 5-decimal key (~1m precision) normalizes the fixed camera coordinates.
    const cache = loadGeocodeCache();
    const key = `${Number(lat).toFixed(5)},${Number(lon).toFixed(5)}`;
    if (cache[key]) return cache[key].routes;

    const url = `https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lon}&result_type=route&key=${keys.googleKey}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Geocoding API returned ${response.status}`);
    const data = await response.json();
    if (data.status !== 'OK' && data.status !== 'ZERO_RESULTS') {
      throw new Error(`Geocoding API: ${data.status}`);
    }
    const routes = new Set();
    for (const r of data.results || []) {
      for (const c of r.address_components || []) {
        if (c.types?.includes('route')) {
          if (c.short_name) routes.add(c.short_name);
          if (c.long_name) routes.add(c.long_name);
        }
      }
    }

    // Persist the result (including an empty list for ZERO_RESULTS) so this
    // location is never billed again. Errors above throw before reaching here,
    // so we only ever cache definitive answers.
    const result = [...routes];
    cache[key] = { routes: result, cachedAt: new Date().toISOString() };
    saveGeocodeCache(cache);
    return result;
  }

  /**
   * Map a WMO weather interpretation code to a human-readable description.
   * @param {number} code - WMO weather code
   * @returns {string}
   */
  getWeatherDescription(code) {
    if (code === 0) return 'Clear';
    if (code === 1) return 'Mostly Clear';
    if (code === 2) return 'Partly Cloudy';
    if (code === 3) return 'Overcast';
    if (code === 45 || code === 48) return 'Foggy';
    if (code >= 51 && code <= 55) return 'Drizzle';
    if (code >= 61 && code <= 65) return 'Rain';
    if (code >= 71 && code <= 77) return 'Snow';
    if (code >= 80 && code <= 82) return 'Rain Showers';
    if (code >= 85 && code <= 86) return 'Snow Showers';
    if (code === 95) return 'Thunderstorm';
    if (code >= 96) return 'Severe Thunderstorm';
    return 'Unknown';
  }

  /**
   * Fetch current weather conditions from Open-Meteo (free, no API key required).
   * @param {number} lat
   * @param {number} lon
   * @returns {Promise<{tempF: number, description: string}>}
   */
  async fetchWeather(lat, lon) {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,weather_code&temperature_unit=fahrenheit`;
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Weather API returned ${response.status}`);
    const data = await response.json();
    const { temperature_2m: tempF, weather_code: code } = data.current;
    return { tempF, description: this.getWeatherDescription(code) };
  }

  /**
   * Build accessibility alt text for the video post.
   * @param {string|null} geocodedLocation - e.g. "Columbus, Ohio"
   * @param {{tempF: number, description: string}|null} weather
   * @returns {string}
   */
  buildAltText(weatherStart, weatherEnd) {
    const type = this.chosenCamera?.timelapseTitle ? `${this.chosenCamera.timelapseTitle.toLowerCase()} weather camera view`
      : this.is24HourTimelapse ? '24-hour traffic camera timelapse' : 'Traffic camera footage';
    let text = `${type} of ${cleanName(this.accountName, this.chosenCamera.name)}`;
    if (this.startTime && this.endTime) {
      const formatTime = (date) => date.toLocaleTimeString('en-US', {
        hour: 'numeric', minute: '2-digit', hour12: true, timeZone: this.timezone,
      });
      text += `, recorded ${formatTime(this.startTime)}-${formatTime(this.endTime)} ${this.tzAbbrev}`;
    }
    if (weatherStart) {
      const end = weatherEnd;
      const tempChanged = end && Math.abs(end.tempF - weatherStart.tempF) >= 3;
      const descChanged = end && end.description !== weatherStart.description;
      if (tempChanged || descChanged) {
        text += `. Weather: ${weatherStart.description}→${end.description}, ${Math.round(weatherStart.tempF)}→${Math.round(end.tempF)}F`;
      } else {
        text += `. Weather: ${weatherStart.description}, ${Math.round(weatherStart.tempF)}F`;
      }
    }
    text += '.';
    return text;
  }

  /**
   * Upload an mp4 to Bluesky's video service and wait for processing.
   * @param {string} videoPath
   * @returns {Promise<object>} the processed video blob
   */
  async uploadVideoBlob(videoPath) {
    const videoBuffer = Fs.readFileSync(videoPath);
    const stats = Fs.statSync(videoPath);
    const fileSizeInMB = stats.size / (1024 * 1024);

    console.log(`Uploading video (${fileSizeInMB.toFixed(2)} MB)...`);
    const uploadStart = Date.now();

    const { data: serviceAuth } = await this.agent.com.atproto.server.getServiceAuth({
      aud: `did:web:${this.agent.dispatchUrl.host}`,
      lxm: 'com.atproto.repo.uploadBlob',
      exp: Math.floor(Date.now() / 1000) + 60 * 30,
    });

    const token = serviceAuth.token;

    const uploadUrl = new URL('/xrpc/app.bsky.video.uploadVideo', keys.videoService || 'https://video.bsky.app');
    uploadUrl.searchParams.append('did', this.agent.session.did);
    uploadUrl.searchParams.append('name', 'camera.mp4');

    let jobStatus;
    for (let attempt = 1; attempt <= 3; attempt++) {
      const uploadResponse = await fetch(uploadUrl.toString(), {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'video/mp4',
          'Content-Length': stats.size.toString(),
        },
        body: videoBuffer,
      });
      if (uploadResponse.ok) {
        jobStatus = await uploadResponse.json();
        break;
      }
      const errBody = await uploadResponse.json().catch(() => ({}));
      if (errBody.error === 'already_exists' && errBody.jobId) {
        // After a failed attempt, this means that attempt did reach the server:
        // carry on with its job. On the first attempt, these exact bytes were
        // uploaded by an earlier run, which in practice is a camera serving the
        // same placeholder clip, so don't post it again.
        if (attempt > 1) {
          console.log(`Video already uploaded, reusing job ${errBody.jobId}`);
          jobStatus = errBody;
          break;
        }
        throw new Error(`Video upload rejected: identical to an earlier upload (job ${errBody.jobId}), likely a placeholder clip`);
      }
      if (attempt < 3) {
        console.log(`Upload attempt ${attempt} failed (${uploadResponse.status}), retrying...`);
        await this.sleep(1000 * attempt);
      } else {
        throw new Error(`Video upload failed after 3 attempts: ${JSON.stringify(errBody)}`);
      }
    }

    const uploadElapsed = ((Date.now() - uploadStart) / 1000).toFixed(1);
    console.log(`Upload complete in ${uploadElapsed}s`);

    let blob = jobStatus.blob;
    const videoServiceAgent = new AtpAgent({ service: keys.videoService || 'https://video.bsky.app' });
    let lastLoggedState = null;
    let pollAttempts = 0;
    const MAX_POLL_ATTEMPTS = 150; // 5 minutes at 2s intervals

    while (!blob) {
      if (++pollAttempts > MAX_POLL_ATTEMPTS) {
        throw new Error('Video processing timed out after 5 minutes');
      }
      await this.sleep(2000);

      try {
        const { data: status } = await videoServiceAgent.app.bsky.video.getJobStatus({
          jobId: jobStatus.jobId,
        });

        const state = status.jobStatus.state;
        const progress = status.jobStatus.progress;

        const stateLabel = {
          JOB_STATE_CREATED: 'Queued',
          JOB_STATE_ENCODING: 'Encoding',
          JOB_STATE_SCANNING: 'Scanning',
          JOB_STATE_SCANNED: 'Scanned',
          JOB_STATE_COMPLETED: 'Complete',
          JOB_STATE_FAILED: 'Failed',
        }[state] || state;

        const logLine = progress ? `${stateLabel}: ${progress}%` : stateLabel;
        if (logLine !== lastLoggedState) {
          console.log(logLine);
          lastLoggedState = logLine;
        }

        if (status.jobStatus.blob) {
          blob = status.jobStatus.blob;
        } else if (state === 'JOB_STATE_FAILED') {
          throw new Error(`Video processing failed: ${status.jobStatus.error || 'Unknown error'}`);
        }
      } catch (error) {
        if (error.message && error.message.includes('already_exists')) {
          blob = error.blob || jobStatus.blob;
          break;
        }
        throw error;
      }
    }

    return blob;
  }

  /**
   * Upload the video to Bluesky and create a post.
   * Handles weather overlay, video upload, processing, and post creation with
   * camera name, time range, optional location link, and accessibility alt text.
   * @returns {Promise<void>}
   */
  async postToBluesky(replyRef = null, titleOverride = null) {
    const hasCoordinates = this.chosenCamera.latitude !== 0 && this.chosenCamera.longitude !== 0;

    // Use weather captured during recording; fall back to a fresh fetch for video bots
    // that override run() and don't set weatherStart/weatherEnd.
    if (!this.weatherStart && hasCoordinates) {
      try {
        this.weatherStart = await this.fetchWeather(this.chosenCamera.latitude, this.chosenCamera.longitude);
      } catch (err) {
        console.log('Weather fetch failed:', err.message);
      }
    }

    if (this.weatherStart) {
      const w = this.weatherStart;
      console.log(`Weather: ${Math.round(w.tempF)}°F, ${w.description}`);
    }

    const blob = await this.uploadVideoBlob(this.pathToVideo);

    const aspectRatio = await this.getAspectRatio();

    const formatTime = (date) => {
      return date.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZone: this.timezone
      });
    };

    const timeRange = `${formatTime(this.startTime)} - ${formatTime(this.endTime)} ${this.tzAbbrev}`;
    const speedSuffix = this.videoSpeedFactor ? ` (${this.videoSpeedFactor}x speed)` : '';
    const eventPrefix = this.sunEvent === 'sunrise' ? 'Sunrise: ' : this.sunEvent === 'sunset' ? 'Sunset: ' : '';
    const timeLabel = this.chosenCamera?.timelapseTitle ? `${this.chosenCamera.timelapseTitle}: ${timeRange}`
      : this.is24HourTimelapse ? `24-Hour Timelapse: ${timeRange}${speedSuffix}` : `${eventPrefix}${timeRange}${speedSuffix}`;

    const startHour = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23', timeZone: this.timezone }).format(this.startTime));
    const { text: postText, facets } = buildPost({
      accountName: this.accountName,
      camera: this.chosenCamera,
      title: titleOverride,
      note: argv.note,
      extraTags: argv.tag ? [String(argv.tag)] : [],
      timeLabel,
      sunEvent: this.sunEvent,
      weatherStart: this.weatherStart,
      weatherEnd: this.weatherEnd,
      night: startHour < 7 || startHour >= 18,
    });

    const altText = this.buildAltText(this.weatherStart, this.weatherEnd);

    const postBody = {
      text: postText,
      ...(facets.length > 0 && { facets }),
      ...(replyRef && { reply: replyRef }),
      embed: {
        $type: 'app.bsky.embed.video',
        video: blob,
        aspectRatio: aspectRatio,
        alt: altText,
      },
    };

    let result;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        result = await this.agent.post(postBody);
        break;
      } catch (e) {
        if (attempt === 3) throw e;
        const status = e?.status || 'unknown';
        console.log(`Post attempt ${attempt} failed (${status}), retrying...`);
        await this.sleep(2000 * attempt);
      }
    }

    const rkey = result.uri.split('/').pop();
    const did = result.uri.split('/')[2];
    const postUrl = `https://bsky.app/profile/${did}/post/${rkey}`;
    this.posted = true;
    console.log(`Posted video to Bluesky successfully: ${postUrl}`);

    // The post is up, so a problem recording it mustn't fail the run
    try {
      saveRecord(buildRecord({
        uri: result.uri,
        cid: result.cid,
        state: this.accountName,
        camera: this.chosenCamera,
        name: titleOverride || cleanName(this.accountName, this.chosenCamera.name),
        text: postText,
        blob,
        startTime: this.startTime,
        endTime: this.endTime,
        sunEvent: this.sunEvent,
        tags: argv.tag ? [String(argv.tag)] : [],
        weatherStart: this.weatherStart,
        weatherEnd: this.weatherEnd,
      }));
    } catch (err) {
      console.error(`Could not record the post: ${err.message}`);
    }
    return { uri: result.uri, cid: result.cid };
  }

  /**
   * Load the list of recently posted camera IDs for this state.
   * @returns {string[]}
   */
  getRecentCameraIds() {
    const path = `./cron/${this.accountName}-recent.json`;
    try {
      return JSON.parse(Fs.readFileSync(path, 'utf8'));
    } catch {
      return [];
    }
  }

  /**
   * Prepend a camera ID to the recent list, capped at 48 entries.
   * @param {string|number} id
   */
  saveRecentCameraId(id) {
    const path = `./cron/${this.accountName}-recent.json`;
    const recent = this.getRecentCameraIds();
    const updated = [String(id), ...recent.filter(r => r !== String(id))].slice(0, 48);
    Fs.ensureDirSync('./cron');
    Fs.writeFileSync(path, JSON.stringify(updated));
  }

  /**
   * Create the asset directory and stamp it with this process's PID.
   * The pidfile lets concurrent instances skip our dir in cleanupStaleAssets
   * instead of deleting it because mtime happens to be stale (e.g. long
   * image intervals on Montana can easily exceed the 1-hour threshold).
   */
  ensureAssetDir() {
    Fs.ensureDirSync(this.assetDirectory);
    try {
      Fs.writeFileSync(Path.join(this.assetDirectory, '.pid'), String(process.pid));
    } catch (err) {
      console.error(`Failed to write .pid in ${this.assetDirectory}:`, err.message);
    }
  }

  /**
   * Check whether the given PID is a running process. False on any error
   * (including ESRCH from `process.kill(pid, 0)` when the process is gone).
   */
  isPidAlive(pid) {
    if (!pid) return false;
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Remove stale asset directories from previous runs of this bot.
   * Called at startup to clean up after crashed or killed processes.
   * Skips any dir whose .pid file names a currently running process so
   * a concurrent same-account run (e.g. road-trip + cron) isn't disturbed.
   */
  cleanupStaleAssets() {
    const assetsDir = './assets';
    if (!Fs.existsSync(assetsDir)) return;

    const prefix = this.accountName + '-';
    const staleThreshold = 60 * 60 * 1000; // 1 hour
    const now = Date.now();

    const dirs = Fs.readdirSync(assetsDir)
      .filter(d => d.startsWith(prefix) && Fs.statSync(Path.join(assetsDir, d)).isDirectory());

    for (const dir of dirs) {
      const fullPath = Path.join(assetsDir, dir);
      try {
        const pidPath = Path.join(fullPath, '.pid');
        if (Fs.existsSync(pidPath)) {
          const pid = parseInt(Fs.readFileSync(pidPath, 'utf8'), 10);
          if (this.isPidAlive(pid)) continue;
        }
        const stat = Fs.statSync(fullPath);
        if (now - stat.mtimeMs > staleThreshold) {
          Fs.removeSync(fullPath);
          console.log(`Cleaned up stale assets: ${dir}`);
        }
      } catch (err) {
        console.error(`Failed to clean up ${fullPath}:`, err.message);
      }
    }
  }

  /**
   * Remove the temporary asset directory.
   * Skipped if --persist flag is passed.
   */
  cleanup() {
    if (argv.persist === true) return;

    try {
      if (Fs.existsSync(this.assetDirectory)) {
        Fs.removeSync(this.assetDirectory);
        console.log('Assets cleaned up');
      }
    } catch (err) {
      console.error(`Failed to cleanup ${this.assetDirectory}:`, err.message);
    }
  }

  /**
   * One random page of a 511 "List/GetData" camera list, or every page when
   * wantAllCameras is set (sunrise/sunset posts look for specific cameras).
   */
  async get511Page(makeUrl, makeQuery, start, length, total, headers) {
    // Only part of the state's cameras come back (a random page), so fetchRunCameras
    // builds the pool from the saved catalog of every page seen so far
    this.pagedCameraList = true;
    if (!this.wantAllCameras) return Axios.get(makeUrl(makeQuery(start, length)), { headers });
    const records = [];
    let failed = 0;
    for (let offset = 0; offset < total; offset += 100) {
      // These sites return the odd 500; losing one page beats losing the post
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const { data } = await Axios.get(makeUrl(makeQuery(offset, 100)), { headers, timeout: 30000 });
          records.push(...data.data);
          break;
        } catch (err) {
          if (attempt < 3) await this.sleep(2000 * attempt);
          else if (++failed > 3) throw err;
          else console.log(`Skipping cameras ${offset}-${offset + 99}: ${err.message}`);
        }
      }
    }
    return { data: { data: records, recordsTotal: total } };
  }

  // ─── Stream URL helpers ───────────────────────────────────────────────────

  async get511DotSession(cctvUrl) {
    const hostname = new URL(cctvUrl).hostname;
    console.log(`Fetching session from ${hostname}...`);
    const response = await Axios.get(cctvUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
      },
      maxRedirects: 5,
      timeout: 15000,
    });
    const setCookies = response.headers['set-cookie'] || [];
    const cookieString = setCookies.map(c => c.split(';')[0]).join('; ');
    const tokenMatch = response.data.match(
      /<input[^>]*name="__RequestVerificationToken"[^>]*value="([^"]+)"/
    );
    if (!tokenMatch) throw new Error('Could not find verification token in page');
    return { cookies: cookieString, token: tokenMatch[1] };
  }

  async getEarthCamStreamUrl(fecnetworkId, pageUrl) {
    console.log(`Fetching EarthCam stream URL for fecnetwork ${fecnetworkId}...`);
    const response = await Axios.get(pageUrl, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36' },
      timeout: 15000,
    });
    const match = response.data.match(new RegExp(`"html5_streampath":"(\\\\/fecnetwork\\\\/${fecnetworkId}[^"]+)"`));
    if (!match) throw new Error(`Could not find stream URL for fecnetwork ID ${fecnetworkId}`);
    const path = match[1].replace(/\\\//g, '/');
    return `https://videos-3.earthcam.com${path}`;
  }

  async getEarthCamNetStreamUrl(shareApiClient, shareApiContext) {
    console.log(`Fetching EarthCam.net stream URL for ${shareApiContext}...`);
    const response = await Axios.get(`https://share.earthcam.net/api/${shareApiClient}/${shareApiContext}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        'Referer': 'https://share.earthcam.net/',
      },
      timeout: 15000,
    });
    const stream = response.data?.views?.[0]?.live?.regular?.stream;
    if (!stream) throw new Error(`No stream URL found for EarthCam.net context ${shareApiContext}`);
    return stream;
  }

  async getYouTubeStreamUrl(youtubeId) {
    console.log(`Fetching YouTube stream URL for ${youtubeId}...`);
    return new Promise((resolve, reject) => {
      execFile('yt-dlp', ['-g', '--force-ipv4', '--format', 'best', `https://www.youtube.com/watch?v=${youtubeId}`], { timeout: 30000 }, (error, stdout, stderr) => {
        if (error) return reject(new Error(`yt-dlp failed: ${error.message}\n${stderr}`));
        const url = stdout.trim().split('\n')[0];
        if (!url) return reject(new Error('yt-dlp returned no URL'));
        resolve(url);
      });
    });
  }

  async getWetMetStreamUrl(uid) {
    console.log(`Fetching WetMet stream URL for ${uid}...`);
    const response = await Axios.get(`https://api.wetmet.net/widgets/stream/frame.php?uid=${uid}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36' },
      timeout: 15000,
    });
    const match = response.data.match(/var vurl = '([^']+)'/);
    if (!match) throw new Error(`Could not find stream URL for WetMet uid ${uid}`);
    return match[1];
  }

  async getOzolioStreamUrl(oid) {
    console.log(`Fetching Ozolio stream URL for ${oid}...`);
    const initResp = await Axios.get(`https://relay.ozolio.com/ses.api?cmd=init&oid=${oid}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36' },
      timeout: 15000,
    });
    const sessionId = initResp.data?.session?.id;
    if (!sessionId) throw new Error(`Could not get Ozolio session for ${oid}`);
    const openResp = await Axios.get(`https://relay.ozolio.com/ses.api?cmd=open&oid=${sessionId}&output=1&format=M3U8`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36' },
      timeout: 15000,
    });
    const streamUrl = openResp.data?.output?.source;
    if (!streamUrl) throw new Error(`Could not get Ozolio stream URL for ${oid}`);
    return streamUrl;
  }

  // ─────────────────────────────────────────────────────────────────────────

  /**
   * The cameras this run chooses from: now and then the FAA's in the state,
   * otherwise the state's own.
   * @returns {Promise<Camera[]>}
   */
  async fetchRunCameras() {
    const forced = argv.id !== undefined ? String(argv.id).startsWith('faa-') : !!argv.faa;
    if (forced || (argv.id === undefined && !this.sunEvent)) {
      try {
        const cameras = await faaCameras(this.accountName);
        if (cameras.length > 0 && (forced || Math.random() < faaShare(cameras.length))) {
          console.log(`Using ${cameras.length} FAA WeatherCams`);
          return cameras;
        }
        if (forced) console.log('No FAA WeatherCams ready in this state');
      } catch (err) {
        console.log(`FAA WeatherCams unavailable: ${err.message}`);
      }
    }
    return this.prepareCameras(await this.fetchCameras());
  }

  /**
   * Tidy a fetched camera list and, for paged sources (511 sites), widen it to the
   * state's accumulated catalog.
   */
  prepareCameras(cameras) {
    // A stray space in an upstream URL makes every capture of that camera fail
    for (const c of cameras) if (typeof c?.url === 'string') c.url = c.url.trim();
    return this.pagedCameraList ? catalog.accumulate(this.accountName, cameras) : cameras;
  }

  /** Remember that a camera failed (reason: frozen, offline or stream) or worked. Never throws. */
  noteCamera(camera, failure) {
    if (!camera || camera.faa) return;
    try {
      if (failure) {
        if (deadCameras.recordFailure(this.accountName, camera, failure)) console.log(`Camera ${camera.id} parked as dead (${failure}); skipping it for ${deadCameras.RETRY_MS / 864e5} days`);
      } else {
        deadCameras.recordSuccess(this.accountName, camera);
      }
    } catch (err) {
      console.log(`Dead-camera log unavailable: ${err.message}`);
    }
  }

  /**
   * Build a timelapse from the pictures an FAA camera has already taken.
   * @returns {Promise<boolean>} True if the camera had too little to use
   */
  async collectFaaFrames(prefix = '') {
    const { frames, title } = await faaFrames(this.chosenCamera, Math.random() < 0.5 ? 'day' : '24h');
    this.chosenCamera.timelapseTitle = title;
    if (frames.length < FAA_MIN_FRAMES) {
      console.error(`${prefix}Only ${frames.length} pictures from ${this.chosenCamera.name}`);
      return true;
    }
    console.log(`${prefix}Downloading ${frames.length} FAA pictures for a ${title.toLowerCase()}...`);
    const downloaded = [];
    for (const [i, frame] of frames.entries()) {
      const path = this.getImagePath(i);
      try {
        const response = await Axios({ url: frame.url, method: 'GET', responseType: 'stream', timeout: 20000, headers: FAA_HEADERS });
        await this.saveImageStream(response.data, path);
        if (this.checkAndStoreImage(path, i)) downloaded.push(frame);
      } catch (err) {
        console.log(`${prefix}Error downloading FAA picture ${i}: ${err.message}`);
        if (Fs.existsSync(path)) Fs.removeSync(path);
      }
    }
    if (downloaded.length < FAA_MIN_FRAMES) return true;

    this.startTime = downloaded[0].at;
    this.chosenCamera.endedAt = downloaded[downloaded.length - 1].at;
    this.framerate = Math.min(12, Math.max(5, Math.round(downloaded.length / 12)));
    // Weather at the times of the first and last pictures, not now
    this.weatherStart = await this.fetchWeatherAt(this.chosenCamera, this.startTime).catch(() => null);
    this.weatherEnd = await this.fetchWeatherAt(this.chosenCamera, this.chosenCamera.endedAt).catch(() => null);
    return false;
  }

  /** Weather at a past hour of today or yesterday. */
  async fetchWeatherAt({ latitude, longitude }, when) {
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&hourly=temperature_2m,weather_code&temperature_unit=fahrenheit&past_days=1&forecast_days=1&timezone=UTC`;
    const response = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Weather API returned ${response.status}`);
    const { hourly } = await response.json();
    const hour = new Date(when).toISOString().slice(0, 13);
    const i = hourly.time.findIndex(t => t.startsWith(hour));
    if (i < 0) throw new Error('No weather for that hour');
    return { tempF: hourly.temperature_2m[i], description: this.getWeatherDescription(hourly.weather_code[i]) };
  }

  /**
   * List all available cameras and exit.
   * @returns {Promise<void>}
   */
  async listCameras() {
    const cameras = await this.fetchCameras();
    if (cameras.length === 0) {
      console.error('No cameras available');
      return;
    }

    console.log(`\nAvailable cameras (${cameras.length}):\n`);
    cameras.forEach(cam => {
      const coords = (cam.latitude && cam.longitude)
        ? ` (${cam.latitude}, ${cam.longitude})`
        : '';
      console.log(`  ${cam.id}`);
      console.log(`    ${cam.name}${coords}\n`);
    });
  }

  /**
   * Main entry point. Runs the full bot workflow:
   * 1. Login to Bluesky
   * 2. Fetch and select a camera
   * 3. Download images over time
   * 4. Create timelapse video
   * 5. Post to Bluesky
   * 6. Cleanup temp files
   *
   * Supports flags:
   * - --list: List available cameras and exit
   * - --dry-run: Do everything except post to Bluesky
   * - --persist: Keep the assets folder after completion
   * - --id <id>: Use a specific camera instead of random
   *
   * Handles errors and sets process.exitCode on failure.
   * @returns {Promise<void>}
   */
  async run() {
    if (argv.list) {
      try {
        await this.listCameras();
      } catch (error) {
        console.error(error);
        process.exitCode = 1;
      }
      return;
    }

    this.cleanupStaleAssets();

    const runStart = Date.now();
    // run-bot.sh kills the process at getTimeout(); image collection (including
    // retries on other cameras) must finish in time to encode and post.
    this.runDeadline = runStart + this.getTimeout() * 1000;

    try {
      const account = keys.accounts[this.accountName];
      if (!account) {
        throw new Error(`Account '${this.accountName}' not found in keys.js`);
      }

      this.agent = new AtpAgent({ service: keys.service });
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          await this.agent.login({
            identifier: account.identifier,
            password: account.password,
          });
          break;
        } catch (e) {
          if (attempt === 3) throw e;
          console.log(`Login attempt ${attempt} failed (${e?.error || e?.message || 'unknown'}), retrying...`);
          await this.sleep(2000 * attempt);
        }
      }

      if (!this.agent.session?.did) {
        console.error('Failed to get DID after login');
        process.exitCode = 1;
        return;
      }

      console.log(`Logged in as @${this.agent.session.handle}`);

      let cameras = await this.fetchRunCameras();
      if (_.isUndefined(argv.id)) {
        try {
          cameras = deadCameras.filterDead(this.accountName, cameras);
        } catch (err) {
          console.log(`Dead-camera list unavailable: ${err.message}`);
        }
      }
      if (cameras.length === 0) {
        console.error('No cameras available');
        process.exitCode = 1;
        return;
      }

      const isThread = !argv.id && !argv['dry-run'] && this.threadProbability > 0 && Math.random() < this.threadProbability;
      const threadCount = isThread ? _.sample([2, 3]) : 1;

      if (threadCount > 1) {
        console.log(`[Thread] Starting ${threadCount}-camera thread`);
      }

      const recentIds = this.getRecentCameraIds();
      const usedCameraIds = new Set();
      let threadRoot = null;
      let threadParent = null;
      let anySuccess = false;

      for (let camIdx = 0; camIdx < threadCount; camIdx++) {
        const prefix = threadCount > 1 ? `[Camera ${camIdx + 1}/${threadCount}] ` : '';

        // Reset per-camera state
        this.imageHashes = new Set();
        this.uniqueImageCount = 0;
        this.consecutiveDuplicates = 0;
        this.assetDirectory = `./assets/${this.accountName}-${crypto.randomUUID()}/`;
        this.pathToVideo = `${this.assetDirectory}camera.mp4`;
        this.weatherStart = null;
        this.weatherEnd = null;
        this.startTime = null;
        this.endTime = null;
        this.chosenCamera = null;
        this.videoSpeedFactor = null;

        try {
          let picked;
          if (!_.isUndefined(argv.id)) {
            picked = cameras.find(c => String(c.id) === String(argv.id));
          } else {
            const unused = cameras.filter(c => !usedCameraIds.has(String(c.id)));
            const fresh = unused.filter(c => !recentIds.includes(String(c.id)));
            picked = await this.pickCamera(fresh.length > 0 ? fresh : unused);
          }

          if (!picked) {
            console.error(`${prefix}Could not select a camera`);
            process.exitCode = 1;
            continue;
          }

          usedCameraIds.add(String(picked.id));
          this.saveRecentCameraId(picked.id);
          this.chosenCamera = await this.resolveCamera(picked);
          if (!this.chosenCamera) {
            console.error(`${prefix}Nothing to record at camera ${picked.id}: ${picked.name}`);
            process.exitCode = 1;
            continue;
          }

          const isVideo = this.isVideoCamera(this.chosenCamera);
          console.log(`${prefix}ID ${this.chosenCamera.id}: ${this.chosenCamera.name} (${isVideo ? 'video' : 'image'})`);
          this.ensureAssetDir();

          this.startTime = new Date();

          if (isVideo) {
            const duration = !_.isUndefined(argv.duration)
              ? parseInt(argv.duration, 10)
              : _.sample(this.getDurationOptions());
            await this.captureVideoWithRetries(cameras, duration, usedCameraIds, recentIds, prefix);
          } else {
            const numImages = this.getNumImages();
            // A frozen or offline camera fails the run unless we move on to
            // another one (only when auto-selecting, like the video path).
            // Offline cameras fail on their first image within seconds, so they
            // get a larger budget than frozen ones, which take minutes to spot.
            const autoSelect = _.isUndefined(argv.id);
            const maxImageAttempts = autoSelect ? 8 : 1;
            const maxFrozenAttempts = autoSelect ? 3 : 1;
            const MIN_RETRY_BUDGET_MS = 25 * 60 * 1000;
            let aborted = true;
            let frozenAttempts = 0;

            for (let iAttempt = 1; ; iAttempt++) {
              this.weatherStart = null;
              if (this.chosenCamera.latitude !== 0 && this.chosenCamera.longitude !== 0) {
                try {
                  this.weatherStart = await this.fetchWeather(this.chosenCamera.latitude, this.chosenCamera.longitude);
                  console.log(`${prefix}Weather: ${Math.round(this.weatherStart.tempF)}°F, ${this.weatherStart.description}`);
                } catch (err) {
                  console.log(`${prefix}Weather fetch failed: ${err.message}`);
                }
              }

              console.log(`${prefix}Downloading ${numImages} images every ${this.delayBetweenImageFetches / 1000}s...`);
              aborted = await this.collectImages(numImages, prefix);
              this.noteCamera(this.chosenCamera, !aborted && this.uniqueImageCount >= 2 ? null : this.uniqueImageCount === 0 ? 'offline' : 'frozen');
              if (!aborted && this.uniqueImageCount >= 2) break;
              if (this.uniqueImageCount > 0) frozenAttempts++;
              if (iAttempt >= maxImageAttempts || frozenAttempts >= maxFrozenAttempts) break;

              if (this.runDeadline - Date.now() < MIN_RETRY_BUDGET_MS) break;
              // A sunset replacement started this late would only record the dark
              if (this.sunWindowEnd && this.sunWindowEnd - Date.now() < 10 * 60 * 1000) break;
              const next = await this.pickReplacement(cameras, usedCameraIds, recentIds, false);
              if (!next) break;

              console.log(`${prefix}Only ${this.uniqueImageCount} unique image(s) from ${this.chosenCamera.id}, trying another camera...`);
              this.cleanup();
              this.assetDirectory = `./assets/${this.accountName}-${crypto.randomUUID()}/`;
              this.pathToVideo = `${this.assetDirectory}camera.mp4`;
              this.imageHashes = new Set();
              this.uniqueImageCount = 0;
              this.consecutiveDuplicates = 0;
              this.chosenCamera = next;
              console.log(`${prefix}ID ${next.id}: ${next.name} (image)`);
              this.ensureAssetDir();
              this.startTime = new Date();
            }

            if (this.weatherStart && !this.chosenCamera.faa) {
              try {
                this.weatherEnd = await this.fetchWeather(this.chosenCamera.latitude, this.chosenCamera.longitude);
              } catch (err) {
                // End weather is best-effort; no need to log failure
              }
            }

            if (aborted || this.uniqueImageCount < 2) {
              // stderr, so the run telemetry in Loki says why it failed.
              console.error(`${prefix}Only ${this.uniqueImageCount} unique image(s) captured, skipping`);
              if (threadCount === 1) process.exitCode = 1;
              continue;
            }

            await this.createVideo();
          }

          this.endTime = this.chosenCamera.endedAt || new Date();

          if (argv['dry-run']) {
            console.log(`${prefix}Dry run - skipping post to Bluesky`);
            anySuccess = true;
          } else {
            const replyRef = threadRoot ? { root: threadRoot, parent: threadParent } : null;
            const postResult = await this.postToBluesky(replyRef);
            if (!threadRoot) threadRoot = postResult;
            threadParent = postResult;
            anySuccess = true;
          }
        } catch (error) {
          console.error(`${prefix}Error: ${error.message}`);
          if (error.stack) console.error(error.stack);
        } finally {
          this.cleanup();
        }
      }

      if (!anySuccess) {
        process.exitCode = 1;
      }
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    } finally {
      const elapsedMs = Date.now() - runStart;
      const elapsedMin = Math.floor(elapsedMs / 60000);
      const elapsedSec = Math.round((elapsedMs % 60000) / 1000);
      const elapsedStr = elapsedMin > 0 ? `${elapsedMin}m ${elapsedSec}s` : `${elapsedSec}s`;
      console.log(`Done in ${elapsedStr}`);
    }
  }
}

TrafficBot.DEFAULT_DURATION_OPTIONS = [60, 90, 120, 180, 240, 360, 480, 960];

TrafficBot.runGuarded = runGuarded;
module.exports = TrafficBot;
