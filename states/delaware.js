const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');


class DelawareBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'delaware',
      videoOnly: true,
      timezone: 'America/New_York',
      tzAbbrev: 'ET',
    });
  }

  async fetchCameras() {
    console.log('Fetching cameras from DelDOT...');

    try {
      const response = await Axios.get('https://tmc.deldot.gov/json/videocamera.json', {
        headers: {
          'Accept': 'application/json',
          'Origin': 'https://deldot.gov',
          'Referer': 'https://deldot.gov/',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        },
      });

      const data = response.data;
      console.log(`Total cameras: ${data.cameraCount}`);

      const cameras = data.videoCameras
        .filter(cam => cam.enabled && cam.status === 'Active')
        .map(cam => ({
          id: cam.id,
          name: cam.title,
          url: cam.urls.m3u8s,
          latitude: cam.lat || 0,
          longitude: cam.lon || 0,
        }));

      console.log(`${cameras.length} active cameras`);
      return cameras;
    } catch (error) {
      console.error('Error fetching Delaware cameras:', error.message);
      return [];
    }
  }
}

const bot = new DelawareBot();
if (require.main === module) bot.start();
module.exports = DelawareBot;
