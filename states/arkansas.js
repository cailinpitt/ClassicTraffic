const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');


class ArkansasBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'arkansas',
      videoOnly: true,
      timezone: 'America/Chicago',
      tzAbbrev: 'CT',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });
  }

  getCaptureFlags() { return ['-rw_timeout', '15000000', '-headers', 'Referer: https://www.idrivearkansas.com/\\r\\n']; }
  // Most iDriveArkansas streams (cdn.idrivearkansas.com) now need a stream
  // session minted with an AWS WAF bot-control token, which isn't usable from
  // a bot. The cameras whose stream lives on skyvdn.com (West Memphis / I-40 /
  // I-55, ~35) still serve plain public HLS, so use those directly.
  async getVideoUrl() { return this.chosenCamera.url; }

  async fetchCameras() {
    console.log('Fetching cameras from iDriveArkansas...');

    try {
      const response = await Axios.get('https://layers.idrivearkansas.com/cameras.geojson', {
        headers: {
          'Accept': 'application/json',
          'Origin': 'https://www.idrivearkansas.com',
          'Referer': 'https://www.idrivearkansas.com/',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        },
      });

      const features = response.data.features || [];

      const cameras = features
        .filter(f => {
          const p = f.properties;
          return p && p.status === 'online' && /skyvdn\.com\//.test(p.hls_stream_protected || '');
        })
        .map(f => {
          const p = f.properties;
          const coords = f.geometry?.coordinates || [0, 0];
          return {
            id: p.id,
            name: p.name || p.description,
            url: p.hls_stream_protected,
            latitude: coords[1],
            longitude: coords[0],
          };
        });

      console.log(`Found ${cameras.length} active cameras with public streams`);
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
