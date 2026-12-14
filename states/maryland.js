const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');


class MarylandBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'maryland',
      videoOnly: true,
      timezone: 'America/New_York',
      tzAbbrev: 'ET',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });
  }

  async fetchCameras() {
    console.log('Fetching cameras from Maryland CHART...');

    try {
      const response = await Axios.get(
        'https://chartexp1.sha.maryland.gov/CHARTExportClientService/getCameraMapDataJSON.do',
        {
          headers: {
            'Accept': 'application/json',
            'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
            'Referer': 'https://chart.maryland.gov/',
          },
        }
      );

      const allCameras = response.data.data || [];
      console.log(`Total cameras from API: ${allCameras.length}`);

      const cameras = allCameras
        .filter(cam => cam.cctvIp && cam.id && cam.commMode === 'ONLINE' && cam.opStatus === 'OK')
        .map(cam => ({
          id: cam.id,
          name: cam.description || cam.name,
          url: `https://${cam.cctvIp}/rtplive/${cam.id}/playlist.m3u8`,
          latitude: cam.lat || 0,
          longitude: cam.lon || 0,
        }));

      console.log(`${cameras.length} online cameras with HLS streams`);
      return cameras;
    } catch (error) {
      console.error('Error fetching Maryland cameras:', error.message);
      return [];
    }
  }
}

const bot = new MarylandBot();
if (require.main === module) bot.start();
module.exports = MarylandBot;
