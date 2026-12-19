const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');


class OklahomaBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'oklahoma',
      videoOnly: true,
      timezone: 'America/Chicago',
      tzAbbrev: 'CT',
      framerate: 10,
      delayBetweenImageFetches: 6000,
    });
  }

  getCaptureFlags() { return ['-rw_timeout', '15000000', '-headers', 'Referer: https://oktraffic.org/\r\n']; }

  async getVideoUrl() {
    // Stream keys rotate frequently, so re-fetch the latest key immediately before recording
    const response = await Axios.get(`https://oktraffic.org/api/MapCameras/${this.chosenCamera.id}`, {
      params: { filter: JSON.stringify({ include: 'streamDictionary' }) },
      headers: {
        'Accept': 'application/json',
        'Referer': 'https://oktraffic.org/',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
      },
    });
    const streamSrc = response.data?.streamDictionary?.streamSrc;
    if (!streamSrc) throw new Error(`No streamSrc for camera ${this.chosenCamera.id}`);
    console.log(`Refreshed stream URL for ${this.chosenCamera.name}`);
    return streamSrc;
  }

  async fetchCameras() {
    console.log('Fetching cameras from oktraffic.org...');

    try {
      const response = await Axios.get('https://oktraffic.org/api/CameraPoles', {
        headers: {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'Referer': 'https://oktraffic.org/',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
          'filter': JSON.stringify({
            include: [
              {
                relation: 'mapCameras',
                scope: {
                  include: 'streamDictionary',
                  where: {
                    status: { neq: 'Out Of Service' },
                    type: 'Web',
                    blockAtis: { neq: '1' },
                  },
                },
              },
            ],
          }),
        },
      });

      const poles = response.data || [];
      const cameras = [];

      for (const pole of poles) {
        for (const cam of pole.mapCameras || []) {
          const sd = cam.streamDictionary;
          if (!sd || !sd.streamSrc) continue;

          cameras.push({
            id: cam.id,
            name: cam.location || sd.streamName || pole.name,
            url: sd.streamSrc,
            latitude: parseFloat(cam.latitude) || 0,
            longitude: parseFloat(cam.longitude) || 0,
          });
        }
      }

      console.log(`Found ${cameras.length} active cameras`);
      return cameras;
    } catch (error) {
      console.error('Error fetching Oklahoma cameras:', error.message);
      return [];
    }
  }
}

const bot = new OklahomaBot();
if (require.main === module) bot.start();
module.exports = OklahomaBot;
