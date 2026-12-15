const TrafficBot = require('../TrafficBot.js');
const Axios = require('axios');
const Fs = require('fs-extra');
const _ = require('lodash');

const numImagesPerVideoOptions = [150, 300, 450, 600, 750, 900];

const LEXINGTON_PAGE = 'https://trafficvid.lexingtonky.gov/';
const LEXINGTON_HEADERS = { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36' };

// The city's page lists its cameras in a script, as objects with quoted fields.
// Stream URLs carry a token that lasts about 15 minutes.
function parseLexingtonCameras(html) {
  return html.split('"camera":').slice(1).map(block => {
    const field = key => new RegExp(`"${key}":\\s*'((?:\\\\.|[^'\\\\])*)'`).exec(block)?.[1].replace(/\\(.)/g, '$1');
    const camera = /^\s*'([^']+)'/.exec(block)?.[1];
    const url = field('hls');
    if (!camera || !url || field('override') !== 'Off') return null;
    return {
      id: camera.toLowerCase(),
      name: field('description') || camera,
      url,
      statusUrl: field('status'),
      hasVideo: true,
      latitude: parseFloat(field('lat')) || 0,
      longitude: parseFloat(field('lng')) || 0,
    };
  }).filter(Boolean);
}

class KentuckyBot extends TrafficBot {
  constructor() {
    super({
      accountName: 'kentucky',
      timezone: 'America/New_York',
      tzAbbrev: 'ET',
      framerate: 10,
      delayBetweenImageFetches: 6000,
      threadProbability: 0.25,
    });
  }

  getImageUrl() { return `${this.chosenCamera.url}?t=${Date.now()}`; }
  getImageHeaders() { return { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36' }; }

  getNumImages() {
    return _.sample(numImagesPerVideoOptions);
  }

  getCaptureFlags() { return '-rw_timeout 15000000'; }

  async fetchLexingtonCameras() {
    try {
      const response = await Axios.get(LEXINGTON_PAGE, { headers: LEXINGTON_HEADERS, timeout: 30000, responseType: 'text' });
      const cameras = parseLexingtonCameras(response.data);
      console.log(`Found ${cameras.length} Lexington cameras`);
      return cameras;
    } catch (error) {
      console.error('Error fetching Lexington cameras:', error.message);
      return [];
    }
  }

  // A camera that's down reports "error" and streams nothing
  async isCameraAvailable(camera) {
    if (!camera.statusUrl) return true;
    const { data } = await Axios.get(camera.statusUrl, { timeout: 10000, responseType: 'text' });
    if (String(data).trim() === 'normal') return true;
    console.log(`Stream unavailable for ${camera.name}, trying next...`);
    return false;
  }

  // Signed afresh, since a sunset run may have waited since the list was fetched
  async getVideoUrl() {
    const fresh = (await this.fetchLexingtonCameras()).find(c => c.id === this.chosenCamera.id);
    return (fresh || this.chosenCamera).url;
  }

  async fetchCameras() {
    const lexington = await this.fetchLexingtonCameras();
    console.log('Fetching cameras from KYTC...');

    try {
      const response = await Axios.get('https://services2.arcgis.com/CcI36Pduqd0OR4W9/arcgis/rest/services/trafficCamerasCur_Prd/FeatureServer/0/query', {
        params: {
          where: "snapshot LIKE '%milestone%'",
          outFields: 'OBJECTID,description,snapshot,latitude,longitude',
          f: 'json',
          resultRecordCount: 1000,
        },
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36',
        },
      });

      const cameras = (response.data.features || [])
        .filter(f => f.attributes.snapshot && f.attributes.description)
        .map(f => {
          const a = f.attributes;
          return {
            id: String(a.OBJECTID),
            name: a.description,
            url: a.snapshot.replace(/^http:/, 'https:'),
            latitude: a.latitude || 0,
            longitude: a.longitude || 0,
          };
        });

      console.log(`Found ${cameras.length} KYTC cameras`);
      return [...cameras, ...lexington];
    } catch (error) {
      console.error('Error fetching KYTC cameras:', error.message);
      return lexington;
    }
  }

}

const bot = new KentuckyBot();
if (require.main === module) bot.start();
module.exports = KentuckyBot;
