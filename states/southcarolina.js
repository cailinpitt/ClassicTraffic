const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');


class SouthCarolinaBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'southcarolina',
      videoOnly: true,
      timezone: 'America/New_York',
      tzAbbrev: 'ET',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });
  }

  async fetchCameras() {
    console.log('Fetching cameras from 511SC...');

    try {
      const response = await Axios.get('https://sc.cdn.iteris-atis.com/geojson/icons/metadata/icons.cameras.geojson', {
        headers: {
          'Referer': 'https://www.511sc.org/',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
          'Accept': 'application/json',
        },
      });

      const features = response.data.features || [];

      const cameras = features
        .filter(f => {
          const p = f.properties;
          return p && p.active && !p.problem_stream && p.https_url;
        })
        .map(f => {
          const p = f.properties;
          const coords = f.geometry?.coordinates || [0, 0];
          return {
            id: p.id,
            name: p.description || p.name,
            url: p.https_url,
            latitude: coords[1],
            longitude: coords[0],
          };
        });

      console.log(`Found ${cameras.length} active cameras`);
      return cameras;
    } catch (error) {
      console.error('Error fetching South Carolina cameras:', error.message);
      return [];
    }
  }
}

const bot = new SouthCarolinaBot();
if (require.main === module) bot.start();
module.exports = SouthCarolinaBot;
