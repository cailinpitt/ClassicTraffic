#!/usr/bin/env node
// Re-capture the trimmed upstream responses test/states.test.js parses.
//
//   node scripts/refresh-state-fixtures.js            # every state
//   node scripts/refresh-state-fixtures.js ohio utah  # just these
//
// Each fixture is the real response with its camera list cut down to a handful
// of entries; the structure is untouched. Run it when an upstream changes shape,
// check `git diff test/fixtures`, then adjust the parser or the test.

const Fs = require('fs');
const Path = require('path');
const Axios = require('axios');

const DIR = Path.join(__dirname, '..', 'test', 'fixtures');
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/144.0.0.0 Safari/537.36';
const N = 6;

const first = (list, n = N) => list.slice(0, n);

const maplarge = (query) => ({
  url: 'https://dtx-e-cdn.maplarge.com/Api/ProcessDirect',
  params: { request: JSON.stringify({ action: 'table/query', query }) },
});

// Keep the first n camera rows that satisfy `keep` from a MapLarge columnar body.
function sliceColumns(body, indexes) {
  const cols = body.data.data;
  for (const key of Object.keys(cols)) {
    if (Array.isArray(cols[key])) cols[key] = indexes.map(i => cols[key][i]);
  }
  return body;
}

const SOURCES = {
  ohio: {
    url: `https://api.ohgo.com/road-markers/multi-markers?before=${new Date(Date.now() + 90 * 864e5).toISOString().slice(0, 10)}`,
    trim: b => ({ ...b, ConstructionMarkers: [], TrafficAlertMarkers: [], CameraMarkers: first(b.CameraMarkers) }),
  },
  minnesota: { url: 'https://mntg.carsprogram.org/cameras_v1/api/cameras', headers: { Origin: 'https://511mn.org' }, trim: b => first(b) },
  colorado: { url: 'https://cotg.carsprogram.org/cameras_v1/api/cameras', headers: { Origin: 'https://www.cotrip.org' }, trim: b => first(b) },
  indiana: { url: 'https://intg.carsprogram.org/cameras_v1/api/cameras', headers: { Origin: 'https://511in.org' }, trim: b => first(b) },
  newyork: {
    url: 'https://nysdottg.carsprogram.org/cameras_v1/api/cameras',
    headers: { Origin: 'https://511ny.org', Referer: 'https://511ny.org/' },
    trim: b => first(b),
  },
  michigan: {
    url: 'https://mdotjboss.state.mi.us/MiDrive/camera/list',
    headers: { Referer: 'https://mdotjboss.state.mi.us/MiDrive/cameras', 'X-Requested-With': 'XMLHttpRequest' },
    trim: b => first(b),
  },
  california: { url: 'https://cwwp2.dot.ca.gov/data/d3/cctv/cctvStatusD03.json', trim: b => ({ ...b, data: first(b.data) }) },
  delaware: {
    url: 'https://tmc.deldot.gov/json/videocamera.json',
    headers: { Referer: 'https://deldot.gov/' },
    trim: b => ({ ...b, videoCameras: first(b.videoCameras) }),
  },
  arkansas: {
    url: 'https://layers.idrivearkansas.com/cameras.geojson',
    headers: { Origin: 'https://www.idrivearkansas.com', Referer: 'https://www.idrivearkansas.com/' },
    // Keep both flavors: the skyvdn.com streams (video) and the rest (still-only)
    trim: b => {
      const online = b.features.filter(f => f.properties?.status === 'online');
      const video = online.filter(f => /skyvdn\.com\//.test(f.properties.hls_stream_protected || ''));
      const still = online.filter(f => !/skyvdn\.com\//.test(f.properties.hls_stream_protected || ''));
      return { ...b, features: [...video.slice(0, 3), ...still.slice(0, 3)] };
    },
  },
  northdakota: {
    url: 'https://travelfiles.dot.nd.gov/geojson/cameras/cameras.json',
    headers: { Referer: 'https://travel.dot.nd.gov/' },
    trim: b => ({ ...b, features: first(b.features) }),
  },
  southcarolina: {
    url: 'https://sc.cdn.iteris-atis.com/geojson/icons/metadata/icons.cameras.geojson',
    headers: { Referer: 'https://www.511sc.org/' },
    trim: b => ({ ...b, features: first(b.features) }),
  },
  tennessee: {
    url: 'https://www.tdot.tn.gov/opendata/api/public/RoadwayCameras',
    headers: { ApiKey: '8d3b7a82635d476795c09b2c41facc60', Referer: 'https://smartway.tn.gov/', Origin: 'https://smartway.tn.gov' },
    trim: b => first(b),
  },
  washington: { url: 'https://data.wsdot.wa.gov/mobile/Cameras.json', trim: b => ({ cameras: { ...b.cameras, items: first(b.cameras.items) } }) },
  oregon: {
    url: 'https://www.tripcheck.com/Scripts/map/data/cctvinventory.js',
    headers: { Referer: 'https://www.tripcheck.com/' },
    trim: b => ({ ...b, features: first(b.features) }),
  },
  newmexico: { url: 'https://servicev5.nmroads.com/RealMapWAR/GetCameraInfo', trim: b => ({ cameraInfo: first(b.cameraInfo) }) },
  maryland: {
    url: 'https://chartexp1.sha.maryland.gov/CHARTExportClientService/getCameraMapDataJSON.do',
    headers: { Referer: 'https://chart.maryland.gov/' },
    trim: b => ({ ...b, data: b.data.filter(c => c.cctvIp && c.commMode === 'ONLINE' && c.opStatus === 'OK').slice(0, N) }),
  },
  virginia: {
    url: 'https://511.vdot.virginia.gov/services/511/map/layers/map/cams',
    headers: { Referer: 'https://511.vdot.virginia.gov/' },
    trim: b => ({ ...b, features: first(b.features) }),
  },
  westvirginia: {
    url: 'https://wv511.org/wsvc/gmap.asmx/buildCamerasJSONjs',
    headers: { Referer: 'https://wv511.org/webmapi.aspx' },
    text: true,
    trim: (js) => {
      const start = js.indexOf('{', js.indexOf('camera_data'));
      let depth = 0;
      let end = start;
      for (; end < js.length; end++) {
        if (js[end] === '{') depth++;
        else if (js[end] === '}' && --depth === 0) break;
      }
      const data = JSON.parse(js.slice(start, end + 1));
      data.cams = data.cams.filter(c => (c.description || '').includes('<!--STREAMING:1-->')).slice(0, N);
      return `var camera_data = ${JSON.stringify(data, null, 1)};\n`;
    },
  },
  montana: {
    url: 'https://app.mdt.mt.gov/atms/public/cameras',
    text: true,
    // Keep the <img> tags the scraper reads, drop the rest of the page.
    trim: html => `<html><body>\n${(html.match(/<img[^>]*src="https:\/\/mdt\.mt\.gov\/other\/WebAppData\/External\/RRS\/RWIS\/[^"]+\.jpg"[^>]*>/g) || []).slice(0, N * 3).join('\n')}\n</body></html>\n`,
  },
  wyoming: {
    url: 'https://www.wyoroad.info/pls/Browse/WRR.Cameras',
    text: true,
    trim: html => `<html><body>\n${(html.match(/<a\s+href="\/web-cam\/cache\?ref=[^"]+"[^>]*?title="View camera at [^"]+"[^>]*>/g) || []).slice(0, N * 3).join('\n')}\n</body></html>\n`,
  },
  texas: {
    // Two requests: the camera table and the id -> XY lookup.
    fetch: async () => {
      const get = async (query) => (await Axios.get('https://dtx-e-cdn.maplarge.com/Api/ProcessDirect', {
        params: { request: JSON.stringify({ action: 'table/query', query }), _: Date.now() },
        headers: { 'User-Agent': UA },
        timeout: 60000,
      })).data;
      const cameras = await get({ table: { name: 'appgeo/cameraPoint' }, select: { type: 'geo.dot' }, where: [], take: 10000, start: 0 });
      const locations = await get({ table: { name: 'appgeo/cameraPoint' }, sqlselect: ['id', 'XY'], where: [], take: 10000, start: 0 });
      const cols = cameras.data.data;
      const keep = [];
      for (let i = 0; i < cols.id.length && keep.length < N; i++) {
        if (cols.active[i] === 1 && cols.problemstream[i] === 0 && cols.httpsurl[i]) keep.push(i);
      }
      const ids = new Set(keep.map(i => String(cols.id[i])));
      const locCols = locations.data.data;
      sliceColumns(locations, locCols.id.map((id, i) => [id, i]).filter(([id]) => ids.has(String(id))).map(([, i]) => i));
      return { cameras: sliceColumns(cameras, keep), locations };
    },
  },
};

async function capture(name, source) {
  let body;
  if (source.fetch) {
    body = await source.fetch();
  } else {
    const { data } = await Axios.get(source.url, {
      headers: { 'User-Agent': UA, ...source.headers },
      timeout: 60000,
      ...(source.text ? { responseType: 'text', transformResponse: [d => d] } : {}),
    });
    body = source.trim(data);
  }
  const file = Path.join(DIR, `${name}-cameras.json`);
  Fs.writeFileSync(file, JSON.stringify(body, null, 1) + '\n');
  console.log(`${name}: ${Fs.statSync(file).size} bytes`);
}

async function main() {
  const wanted = process.argv.slice(2);
  Fs.mkdirSync(DIR, { recursive: true });
  let failed = 0;
  for (const [name, source] of Object.entries(SOURCES)) {
    if (wanted.length && !wanted.includes(name)) continue;
    try {
      await capture(name, source);
    } catch (error) {
      failed++;
      console.error(`${name}: FAILED ${error.message}`);
    }
  }
  process.exit(failed ? 1 : 0);
}

if (require.main === module) main();
module.exports = { SOURCES };
