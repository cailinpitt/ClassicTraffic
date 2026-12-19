const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');


class MissouriBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'missouri',
      videoOnly: true,
      // Several MoDOT stream hosts go down for long stretches and fail fast
      maxStreamAttempts: 6,
      timezone: 'America/Chicago',
      tzAbbrev: 'CT',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });
  }

  // MoDOT's tisvc CameraStream URLs (~40% of cameras) return 403 unless the
  // request carries the Traveler map's Referer/Origin, as the browser sends.
  // The other hosts ignore the headers.
  getCaptureFlags() {
    return ['-rw_timeout', '15000000', '-headers', 'Referer: https://traveler.modot.org/map/\\r\\nOrigin: https://traveler.modot.org\\r\\n'];
  }

  // tisvc CameraStream URLs answer with a 303 to a tokenized Wowza playlist.
  // ffmpeg's own redirect handling gets a 403 there, so resolve the redirect
  // first and hand ffmpeg the final playlist URL. Other hosts pass through.
  async getVideoUrl() {
    const url = this.chosenCamera.url;
    if (!url.includes('traveler.modot.org/tisvc/')) return url;
    try {
      const res = await Axios.get(url, {
        headers: { 'Referer': 'https://traveler.modot.org/map/', 'Origin': 'https://traveler.modot.org' },
        maxRedirects: 0,
        timeout: 15000,
        validateStatus: s => s >= 300 && s < 400,
      });
      if (res.headers.location) return new URL(res.headers.location, url).toString();
    } catch (err) {
      console.log(`Could not resolve MoDOT stream redirect: ${err.message}`);
    }
    return url;
  }

  async fetchCameras() {
    console.log('Fetching cameras from MoDOT...');

    try {
      const response = await Axios.get('https://traveler.modot.org/timconfig/feed/desktop/StreamingCams2.json', {
        headers: {
          'Referer': 'https://traveler.modot.org/map/',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        },
      });

      const cameras = response.data
        .filter(cam => cam.html)
        .map(cam => {
          const idMatch = cam.html.match(/MODOT_CAM_(\d+)/);
          return {
            id: idMatch ? idMatch[1] : cam.location,
            name: cam.location,
            url: cam.html,
            latitude: cam.y || 0,
            longitude: cam.x || 0,
          };
        });

      console.log(`Found ${cameras.length} cameras with HLS streams`);
      return cameras;
    } catch (error) {
      console.error('Error fetching Missouri cameras:', error.message);
      return [];
    }
  }
}

const bot = new MissouriBot();
if (require.main === module) bot.start();
module.exports = MissouriBot;
