const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const Fs = require('fs-extra');
const _ = require('lodash');

const GEOJSON_URL = 'https://layers.idrivearkansas.com/cameras.geojson';
const STILL_BASE = 'https://layers.idrivearkansas.com/cameras/';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36';

// ARDOT batch-uploads a fresh still for every camera on the network about
// every 21 minutes (all cameras' S3 objects get new Last-Modified timestamps
// within a ~20s window; measured period ~21:00-21:10). Poll just *longer* than
// the period so each fetch is guaranteed to land in a newer batch than the
// last — an interval shorter than the period would occasionally see a duplicate.
const STILL_REFRESH_MS = 22 * 60 * 1000;
// A still not updated within this window means the camera isn't part of the
// batch job (a handful are stale by months), so it's skipped at pick time.
const STILL_STALE_MS = 2 * 60 * 60 * 1000;

const PNG_SIG = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

const numImagesPerVideoOptions = [10, 12, 14];

class ArkansasBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'arkansas',
      timezone: 'America/Chicago',
      tzAbbrev: 'CT',
      framerate: 5,
      delayBetweenImageFetches: STILL_REFRESH_MS,
    });
  }

  getNumImages() {
    return _.sample(numImagesPerVideoOptions);
  }

  getTimeout() {
    return (Math.max(...numImagesPerVideoOptions) - 1) * STILL_REFRESH_MS / 1000 + 600;
  }

  getImageUrl() { return `${this.chosenCamera.url}?t=${Date.now()}`; }
  getImageHeaders() { return { 'User-Agent': UA }; }

  /**
   * The stills are PNGs served at a .jpg URL. ffmpeg picks the decoder from
   * the file extension — the server's ffmpeg 6.1 refuses PNG bytes in a .jpg —
   * so re-encode each download to a real JPEG before it is hashed and
   * timelapsed. A real JPEG (or a truncated download, which isValidJpeg
   * flags) passes through unchanged.
   * @param {import('stream').Readable} stream - response body
   * @param {string} path - destination file
   */
  async saveImageStream(stream, path) {
    await super.saveImageStream(stream, path);
    const head = Buffer.alloc(8); // readSync fills this and returns the byte count
    let isPng = false;
    try {
      const fd = Fs.openSync(path, 'r');
      Fs.readSync(fd, head, 0, 8, 0);
      Fs.closeSync(fd);
      isPng = PNG_SIG.every((byte, i) => head[i] === byte);
    } catch {
      return; // unreadable file: the isValidJpeg check will flag it
    }
    if (!isPng) return;
    const tmp = `${path}.png`;
    Fs.moveSync(path, tmp);
    const { error, stderr } = await TrafficBot.runGuarded(60, 'ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y', '-i', tmp, '-q:v', '2', path,
    ]);
    Fs.removeSync(tmp);
    if (error) {
      throw new Error(`ffmpeg still conversion failed (exit ${error.code ?? error.signal}): ${(stderr || '').trim().split('\n').slice(-3).join(' ')}`);
    }
  }

  // Stills are re-encoded to real JPEGs in saveImageStream; accepting the PNG
  // signature too keeps a conversion hiccup from reading as "corrupt".
  isValidJpeg(filePath) {
    try {
      const buf = Fs.readFileSync(filePath);
      if (buf.length < 100) return false;
      if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[buf.length - 2] === 0xFF && buf[buf.length - 1] === 0xD9) {
        return true;
      }
      return PNG_SIG.every((byte, i) => buf[i] === byte);
    } catch {
      return false;
    }
  }

  async isCameraAvailable(camera) {
    if (camera.hasVideo) return true;
    // Skip cameras whose stills aren't being refreshed by the batch job.
    try {
      const response = await Axios.head(camera.url, { headers: { 'User-Agent': UA }, timeout: 20000 });
      const modified = response.headers['last-modified'];
      return !!modified && Date.now() - new Date(modified).getTime() < STILL_STALE_MS;
    } catch {
      return false;
    }
  }

  async getVideoUrl() { return this.chosenCamera.url; }

  getCaptureFlags() { return ['-rw_timeout', '15000000', '-headers', 'Referer: https://www.idrivearkansas.com/\\r\\n']; }

  async fetchCameras() {
    console.log('Fetching cameras from iDriveArkansas...');

    try {
      const response = await Axios.get(GEOJSON_URL, {
        headers: {
          'Accept': 'application/json',
          'Origin': 'https://www.idrivearkansas.com',
          'Referer': 'https://www.idrivearkansas.com/',
          'User-Agent': UA,
        },
      });

      const features = response.data.features || [];

      const cameras = features
        .filter(f => f.properties && f.properties.status === 'online')
        .map(f => {
          const p = f.properties;
          const coords = f.geometry?.coordinates || [0, 0];
          // Most streams (cdn.idrivearkansas.com) need a stream session minted
          // with an AWS WAF bot-control token, which isn't usable from a bot,
          // so only the cameras on skyvdn.com (West Memphis / I-40 / I-55,
          // ~35) offer video. Every camera has a public still that ARDOT
          // refreshes in a network-wide batch about every 21 minutes.
          const hasVideo = /skyvdn\.com\//.test(p.hls_stream_protected || '');
          return {
            id: p.id,
            name: p.name || p.description,
            url: hasVideo ? p.hls_stream_protected : `${STILL_BASE}${p.id}.jpg`,
            hasVideo,
            latitude: coords[1],
            longitude: coords[0],
          };
        });

      const videoCount = cameras.filter(c => c.hasVideo).length;
      const imageCount = cameras.length - videoCount;
      console.log(`Found ${cameras.length} active cameras (${videoCount} video, ${imageCount} image-only)`);
      return cameras;
    } catch (error) {
      console.error('Error fetching Arkansas cameras:', error.message);
      return [];
    }
  }
}

const bot = new ArkansasBot();
if (require.main === module) bot.start();
module.exports = ArkansasBot;
