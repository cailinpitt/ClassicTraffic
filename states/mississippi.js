const TrafficBot = require('../TrafficBot.js');
const { matchPicks } = require('../sunMode.js');
const Axios = require('axios');
const _ = require('lodash');
const { exec } = require('child_process');

const durationOptions = [60, 90, 120, 180, 480, 960];

class MississippiBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'mississippi',
      videoOnly: true,
      timezone: 'America/Chicago',
      tzAbbrev: 'CT',
      framerate: 5,
      delayBetweenImageFetches: 6000,
    });
  }

  getDurationOptions() {
    return durationOptions;
  }

  async fetchCameras() {
    console.log('Fetching cameras from MDOT...');

    try {
      const response = await Axios.post('https://www.mdottraffic.com/default.aspx/LoadCameraData', '{}', {
        headers: {
          'Content-Type': 'application/json; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
          'Referer': 'https://www.mdottraffic.com/',
        },
      });

      const sites = response.data.d || [];
      const cameras = sites.map(site => {
        const siteId = site.markerid.replace('camsite_', '');
        return {
          id: siteId,
          name: site.tooltip,
          url: null, // resolved later from site page
          latitude: site.lat,
          longitude: site.lon,
        };
      });

      console.log(`Found ${cameras.length} camera sites`);
      return cameras;
    } catch (error) {
      console.error('Error fetching Mississippi cameras:', error.message);
      return [];
    }
  }

  /** Sunrise/sunset picks are streams: find each one at the site it sits on. */
  async fetchSunPool(picks, fetchSites = () => this.fetchCameras()) {
    const sites = await fetchSites();
    this.sunStreams = new Map();
    const matches = [];
    for (const pick of picks) {
      const site = _.minBy(sites, s => Math.hypot(s.latitude - pick.lat, s.longitude - pick.lng));
      if (!site || Math.hypot(site.latitude - pick.lat, site.longitude - pick.lng) > 0.01) continue;
      const streams = await this.getStreamsForSite(site.id);
      const [match] = matchPicks(this.accountName, streams.map(s => ({ name: s.title, stream: s })), [{ ...pick, lat: 0 }]);
      if (!match) continue;
      const { stream } = match.camera;
      this.sunStreams.set(site.id, [stream]);
      matches.push({ camera: { ...site, name: stream.title, url: stream.hlsUrl }, pick: pick.name });
    }
    return matches;
  }

  async getStreamsForSite(siteId) {
    if (this.sunStreams?.has(siteId)) return this.sunStreams.get(siteId);
    const response = await Axios.get(`https://www.mdottraffic.com/mapbubbles/camerasite.aspx?site=${siteId}`, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        'Referer': 'https://www.mdottraffic.com/',
      },
    });

    const html = response.data;
    const streams = [];

    // Extract from switchImage calls: switchImage('thumbnail_url', 'stream_id', 'title', 'desc', ...)
    const switchRegex = /switchImage\('(https:\/\/[^']+)',\s*'([^']+)',\s*'([^']+)',\s*'([^']*)'/g;
    let match;
    while ((match = switchRegex.exec(html)) !== null) {
      const [, thumbUrl, streamId, title] = match;
      const hostMatch = thumbUrl.match(/https:\/\/([^/]+)/);
      if (hostMatch) {
        streams.push({
          streamId,
          title,
          host: hostMatch[1],
          hlsUrl: `https://${hostMatch[1]}/rtplive/${streamId}.stream/playlist.m3u8`,
        });
      }
    }

    // If no switchImage calls, try the initial javaimgsrc
    if (streams.length === 0) {
      const initMatch = html.match(/javaimgsrc\s*=\s*"(https:\/\/([^/]+)\/thumbnail\?[^"]*streamname=([^&]+)[^"]*)"/);
      if (initMatch) {
        const [, , host, streamname] = initMatch;
        const streamId = streamname.replace('.stream', '');
        const titleMatch = html.match(/<p id="siteTitle"[^>]*>([^<]+)<\/p>/);
        streams.push({
          streamId,
          title: titleMatch ? titleMatch[1].trim() : `Site ${siteId}`,
          host,
          hlsUrl: `https://${host}/rtplive/${streamname}/playlist.m3u8`,
        });
      }
    }

    return streams;
  }

  async resolveCamera(site) {
    const stream = _.sample(await this.getStreamsForSite(site.id));
    if (!stream) return null;
    console.log(`Site ${site.id}: ${site.name}`);
    return {
      id: stream.streamId,
      name: stream.title,
      url: stream.hlsUrl,
      latitude: site.latitude,
      longitude: site.longitude,
    };
  }

  async findCameraOnHighway(highway, opts) {
    const site = await super.findCameraOnHighway(highway, opts);
    return site && this.resolveCamera(site);
  }
}

const bot = new MississippiBot();
if (require.main === module) bot.start();
module.exports = MississippiBot;
