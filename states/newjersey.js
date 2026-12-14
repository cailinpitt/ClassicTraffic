const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const { exec } = require('child_process');

class NewJerseyBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'newjersey',
      videoOnly: true,
      timezone: 'America/New_York',
      tzAbbrev: 'ET',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });

  }

  // 511nj.org now signs every API call with a per-browser key proof and gates
  // sessions behind Cloudflare Turnstile, so it's not usable from a bot. The
  // NJ Turnpike Authority publishes its Turnpike and Garden State Parkway
  // cameras on a public page instead: the camera list is embedded in the page
  // as JSON, and each camera's HLS stream is served from wink.njta.com's public
  // path with no token.
  getCaptureFlags() { return '-rw_timeout 15000000'; }

  async fetchCameras() {
    console.log('Fetching cameras from NJ Turnpike Authority...');

    try {
      const response = await Axios.get('https://www.njta.gov/travel-resources/camera-list/', {
        headers: {
          'Accept': 'text/html',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        },
        timeout: 20000,
        responseType: 'text',
      });

      const cameras = this.parseCameraList(response.data).map(cam => ({
        id: cam.id,
        name: cam.relative_text || `Camera ${cam.id}`,
        url: cam.video_url,
        latitude: parseFloat(cam.lat) || 0,
        longitude: parseFloat(cam.lng) || 0,
      }));

      console.log(`Found ${cameras.length} NJTA cameras with HLS streams`);
      return cameras;
    } catch (error) {
      console.error('Error fetching New Jersey cameras:', error.message);
      return [];
    }
  }

  // The page carries several HTML-escaped JSON arrays of map markers; collect
  // every {type: "camera"} entry with a video_url, de-duplicated by stream.
  parseCameraList(html) {
    const text = html
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;/g, "'")
      .replace(/&amp;/g, '&');
    const byUrl = new Map();
    const arrayRegex = /\[\{"id":\d+[\s\S]*?\}\]/g;
    let match;
    while ((match = arrayRegex.exec(text)) !== null) {
      let arr;
      try {
        arr = JSON.parse(match[0]);
      } catch {
        continue;
      }
      for (const cam of arr) {
        if (cam && cam.type === 'camera' && typeof cam.video_url === 'string' && cam.video_url.includes('.m3u8')) {
          byUrl.set(cam.video_url, cam);
        }
      }
    }
    return [...byUrl.values()];
  }
}

const bot = new NewJerseyBot();
if (require.main === module) bot.start();
module.exports = NewJerseyBot;
