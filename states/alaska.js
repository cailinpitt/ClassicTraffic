const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const Fs = require('fs-extra');
const _ = require('lodash');

const numImagesPerVideoOptions = [15, 30, 45, 60, 75, 90];
const CAMERAS_PER_PAGE = 100;

class AlaskaBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'alaska',
      timezone: 'America/Anchorage',
      tzAbbrev: 'AKT',
      framerate: 10,
      delayBetweenImageFetches: 60000,
    });
  }

  getImageHeaders() { return { Referer: 'https://511.alaska.gov/cctv' }; }

  getNumImages() {
    return _.sample(numImagesPerVideoOptions);
  }

  async getSession() { return this.get511DotSession('https://511.alaska.gov/cctv'); }

  async fetchCameras() {
    console.log('Fetching cameras from Alaska DOT...');

    try {
      const session = await this.getSession();

      const apiHeaders = {
        '__requestverificationtoken': session.token,
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Cookie': session.cookies,
        'X-Requested-With': 'XMLHttpRequest',
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
      };

      const makeQuery = (start, length) => ({
        columns: [
          { data: null, name: '' },
          { name: 'sortOrder', s: true },
          { name: 'roadway', s: true },
          { data: 3, name: '' },
        ],
        order: [
          { column: 1, dir: 'asc' },
          { column: 2, dir: 'asc' },
        ],
        start,
        length,
        search: { value: '' },
      });

      const makeUrl = (query) =>
        `https://511.alaska.gov/List/GetData/Cameras?query=${encodeURIComponent(JSON.stringify(query))}&lang=en-US`;

      // Fetch the whole list (the API caps pages at 100) so that when a camera
      // turns out frozen, run() can retry from all of Alaska rather than one
      // page of neighbouring highway cameras, which tend to be frozen together.
      const records = [];
      let totalCameras = Infinity;
      while (records.length < totalCameras) {
        const response = await Axios.get(makeUrl(makeQuery(records.length, CAMERAS_PER_PAGE)), { headers: apiHeaders });
        totalCameras = response.data.recordsTotal;
        if (!response.data.data.length) break;
        records.push(...response.data.data);
      }
      console.log(`Fetched ${records.length}/${totalCameras} cameras`);

      const cameras = records
        .filter(cam => {
          const img = cam.images && cam.images[0];
          return img && img.imageUrl && !img.disabled && !img.blocked;
        })
        .map(cam => {
          const img = cam.images[0];
          const coordMatch = cam.latLng?.geography?.wellKnownText?.match(
            /POINT \(([^ ]+) ([^ ]+)\)/
          );
          const longitude = coordMatch ? parseFloat(coordMatch[1]) : 0;
          const latitude = coordMatch ? parseFloat(coordMatch[2]) : 0;

          return {
            id: cam.id,
            name: cam.location || cam.roadway,
            url: `https://511.alaska.gov${img.imageUrl}`,
            latitude,
            longitude,
          };
        });

      console.log(`${cameras.length} cameras with images`);
      return cameras;
    } catch (error) {
      console.error('Error fetching Alaska cameras:', error.message);
      return [];
    }
  }
}

const bot = new AlaskaBot();
if (require.main === module) bot.start();
module.exports = AlaskaBot;
