const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');


class TennesseeBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'tennessee',
      videoOnly: true,
      timezone: 'America/Chicago',
      tzAbbrev: 'CT',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });
  }

  async fetchCameras() {
    console.log('Fetching cameras from TDOT...');

    try {
      const response = await Axios.get('https://www.tdot.tn.gov/opendata/api/public/RoadwayCameras', {
        headers: {
          'ApiKey': '8d3b7a82635d476795c09b2c41facc60',
          'Accept': 'application/json',
          'Referer': 'https://smartway.tn.gov/',
          'Origin': 'https://smartway.tn.gov',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        },
      });

      const cameras = response.data
        .filter(cam => cam.active === 'true' && cam.httpsVideoUrl)
        .map(cam => ({
          id: cam.id,
          name: cam.title || cam.description,
          url: cam.httpsVideoUrl,
          latitude: cam.lat || 0,
          longitude: cam.lng || 0,
        }));

      console.log(`Found ${cameras.length} active cameras`);
      return cameras;
    } catch (error) {
      console.error('Error fetching Tennessee cameras:', error.message);
      return [];
    }
  }
}

const bot = new TennesseeBot();
if (require.main === module) bot.start();
module.exports = TennesseeBot;
