const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const _ = require('lodash');
const { addLocations } = require('../cameraLocations.js');


const MAPLARGE_HOST = 'https://dtx-e-cdn.maplarge.com';
const CAMERA_TABLE = 'appgeo/cameraPoint';

// DriveTexas dropped the route/jurisdiction columns and now returns them
// inside a JSON string in `metadata`.
function parseMetadata(raw) {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

class TexasBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'texas',
      videoOnly: true,
      timezone: 'America/Chicago',
      tzAbbrev: 'CT',
    });
  }

  /** @returns {Promise<Map<string, number[]>>} id -> [latitude, longitude] */
  async fetchLocations() {
    const query = { action: 'table/query', query: { table: { name: CAMERA_TABLE }, sqlselect: ['id', 'XY'], where: [], take: 10000, start: 0 } };
    const { data } = await Axios.get(`${MAPLARGE_HOST}/Api/ProcessDirect`, {
      params: { request: JSON.stringify(query) },
      timeout: 30000,
    });
    const { id, XY } = data.data.data;
    return new Map(id.flatMap((cameraId, i) => {
      const point = /^POINT \((-?[\d.]+) (-?[\d.]+)\)$/.exec(XY[i]);
      return point ? [[String(cameraId), [Number(point[2]), Number(point[1])]]] : [];
    }));
  }

  async fetchCameras() {
    console.log('Fetching cameras from DriveTexas...');

    const request = {
      action: 'table/query',
      query: {
        table: { name: CAMERA_TABLE },
        select: { type: 'geo.dot' },
        where: [],
        take: 10000,
        start: 0,
      },
    };

    // The CDN serves a stale cached body for this exact query, and the stream
    // tokens inside it expire 300s after issue — so ask for a fresh one.
    const response = await Axios.get(`${MAPLARGE_HOST}/Api/ProcessDirect`, {
      params: { request: JSON.stringify(request), _: Date.now() },
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
      },
      timeout: 30000,
    });

    const data = response.data;
    if (!data || !data.data || !data.data.data) {
      throw new Error('Unexpected response format from MapLarge API');
    }

    // MapLarge returns columnar data: { field: [val0, val1, ...], ... }
    const cols = data.data.data;
    const missing = ['id', 'active', 'problemstream', 'httpsurl', 'description', 'name']
      .filter((c) => !cols[c]);
    if (missing.length) {
      throw new Error(`MapLarge response missing columns: ${missing.join(', ')}`);
    }
    const count = cols.id.length;

    const cameras = [];
    for (let i = 0; i < count; i++) {
      if (cols.active[i] !== 1 || cols.problemstream[i] !== 0 || !cols.httpsurl[i]) continue;
      const meta = parseMetadata(cols.metadata?.[i]);
      cameras.push({
        id: cols.id[i],
        name: cols.description[i] || cols.name[i],
        description: cols.description[i],
        route: meta.route,
        jurisdiction: meta.jurisdiction,
        url: cols.httpsurl[i],
        latitude: 0,
        longitude: 0,
      });
    }

    console.log(`Total active cameras with video: ${cameras.length}`);
    await addLocations(cameras, () => this.fetchLocations());
    return cameras;
  }
}

const bot = new TexasBot();
if (require.main === module) bot.start();
module.exports = TexasBot;
