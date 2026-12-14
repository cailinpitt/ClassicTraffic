const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');

const durationOptions = [60, 90, 120, 180, 480, 960];

class VirginiaBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'virginia',
      videoOnly: true,
      timezone: 'America/New_York',
      tzAbbrev: 'ET',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });
  }

  getDurationOptions() {
    return durationOptions;
  }

  async fetchCameras() {
    console.log('Fetching cameras from VDOT...');

    try {
      const response = await Axios.get('https://511.vdot.virginia.gov/services/511/map/layers/map/cams', {
        headers: {
          'Referer': 'https://511.vdot.virginia.gov/',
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
            latitude: parseFloat(coords[1]),
            longitude: parseFloat(coords[0]),
          };
        });

      console.log(`Found ${cameras.length} active cameras`);
      return cameras;
    } catch (error) {
      console.error('Error fetching Virginia cameras:', error.message);
      return [];
    }
  }
}

const bot = new VirginiaBot();
if (require.main === module) bot.start();
module.exports = VirginiaBot;
