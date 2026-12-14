// Writes data/camera-locations.json, for the states whose sources don't publish
// coordinates with their cameras. Run it again when cameras are added:
//
//   node scripts/build-camera-locations.js
//
// Montana and Wyoming weather stations have published positions, matched by
// name. The rest are worked out from what the source says about each camera,
// and checked against OpenStreetMap's roads:
//   - a mile marker or exit number, between the exits either side of it
//   - a place (geocoded with Google) that's within a few miles of the route
//   - a cross street, where it meets the highway (Rhode Island)
// A camera that none of these settles is left without a location rather than
// guessed at. `--check` compares these methods against the station positions.
const Fs = require('fs');
const Path = require('path');
const Axios = require('axios');
const keys = require('../keys.js');

const OUT = Path.join(__dirname, '..', 'data', 'camera-locations.json');
const ARCGIS = 'https://services';
const LAYERS = {
  montana: { url: `${ARCGIS}1.arcgis.com/dKlvxNSUvl36IGMp/arcgis/rest/services/EXISTING_RWIS_LOCATIONS/FeatureServer/0`, name: 'SITE_NAME' },
  wyoming: { url: `${ARCGIS}2.arcgis.com/WI04Bd6haCzitbuQ/arcgis/rest/services/RWIS/FeatureServer/0`, name: 'SiteName' },
};
const BOUNDS = {
  montana: [44.3, 49.1, -116.1, -104.0],
  wyoming: [40.9, 45.1, -111.1, -104.0],
  rhodeisland: [41.1, 42.1, -71.95, -71.1],
};
const STATE_CODES = { montana: 'MT', wyoming: 'WY', rhodeisland: 'RI' };

const inState = (state, [lat, lng]) => {
  const [south, north, west, east] = BOUNDS[state];
  return lat >= south && lat <= north && lng >= west && lng <= east;
};

// "Aberdeen Hill I-90" and "Aberdeen Hill" are the same place
const normalize = name => String(name).toLowerCase()
  .replace(/\b(i|us|mt|wy)[- ]?\d+\b/g, '')
  .replace(/[^a-z]/g, '');

async function stations(state) {
  const layer = LAYERS[state];
  if (!layer) return new Map();
  const { data } = await Axios.get(`${layer.url}/query`, {
    params: { where: '1=1', outFields: layer.name, outSR: 4326, f: 'json' },
  });
  return new Map(data.features.map(f => [normalize(f.attributes[layer.name]), [f.geometry.y, f.geometry.x]]));
}

const miles = ([lat1, lng1], [lat2, lng2]) =>
  Math.hypot((lat1 - lat2) * 69.05, (lng1 - lng2) * 69.17 * Math.cos(lat1 * Math.PI / 180));

// "I-90", "US 20/26" and "WYO 789" as OpenStreetMap writes them
function routeRef(text) {
  const match = /\b(I|US|MT|WY|WYO|S|P)[- ]?(\d+)/i.exec(text || '');
  if (!match) return null;
  const type = { WYO: 'WY', S: 'MT', P: 'MT' }[match[1].toUpperCase()] || match[1].toUpperCase();
  return `${type} ${match[2]}`;
}

/** What each source says about its cameras beyond the name: key -> {route, mile} */
async function details(state) {
  const found = new Map();
  if (state === 'montana') {
    const { data } = await Axios.get('https://app.mdt.mt.gov/atms/public/cameras');
    for (const [, route, mile, site] of data.matchAll(/<div class="small">\s*([^<]*?)\s*MP\s*([\d.]+)\s*<\/div>[\s\S]*?RWIS\/[^"]*?-(\d+)-\d+-\d+-\d+-\d+-\d+-\d+-\d+\.jpg/g)) {
      found.set(site, { route: routeRef(route), mile: Number(mile) });
    }
  }
  if (state === 'rhodeisland') {
    // Image files are named like "95_33.6_S_CAM - Rt 10.jpg": route and mile
    for (const page of ['metro', 'eastbay', 'ncounty', 'bstonenorth', 'scounty', 'westbay']) {
      const { data } = await Axios.get(`https://www.dot.ri.gov/travel/cameras_${page}.php`);
      for (const [, route, mile, name] of data.matchAll(/camimages\/(\d+)_([\d.]+)_[^"]*"[^>]*>\s*<\/a>([^<]+)/g)) {
        found.set(name.replace(/&amp;/g, '&').trim(), { route: Number(route) });
      }
    }
  }
  return found;
}

// The public server is often busy, and the answer doesn't change between runs
async function overpass(state, query) {
  const cache = Path.join(require('os').tmpdir(), `classictraffic-roads-${state}.json`);
  if (Fs.existsSync(cache)) return JSON.parse(Fs.readFileSync(cache, 'utf8'));
  for (let attempt = 1; ; attempt++) {
    try {
      const { data } = await Axios.post('https://overpass-api.de/api/interpreter', query, {
        headers: { 'User-Agent': 'ClassicTraffic/1.0', 'Content-Type': 'text/plain' },
        timeout: 320000,
      });
      Fs.writeFileSync(cache, JSON.stringify(data));
      return data;
    } catch (error) {
      if (attempt === 5) throw error;
      await new Promise(resolve => setTimeout(resolve, attempt * 20000));
    }
  }
}

/** A state's roads and numbered exits from OpenStreetMap */
async function roads(state) {
  const ways = state === 'rhodeisland' ? 'way["highway"~"^(motorway|trunk|primary|secondary|tertiary|residential|unclassified)(_link)?$"](area.a);'
    : 'way["highway"~"^(motorway|trunk|primary|secondary|tertiary)$"](area.a);';
  const query = `[out:json][timeout:300];area["ISO3166-2"="US-${STATE_CODES[state]}"]->.a;`
    + `(${ways}node["highway"="motorway_junction"](area.a););out body geom;`;
  const data = await overpass(state, query);
  const lines = data.elements.filter(e => e.type === 'way' && e.geometry)
    .map(e => ({ refs: (e.tags.ref || '').split(';').map(r => r.trim()), name: e.tags.name || '', points: e.geometry.map(p => [p.lat, p.lon]) }));
  // An exit belongs to whichever numbered road passes through its node
  const exits = data.elements.filter(e => e.type === 'node' && /^\d+/.test(e.tags?.ref || ''))
    .map(e => ({ number: parseInt(e.tags.ref, 10), label: e.tags.ref, point: [e.lat, e.lon] }));
  for (const exit of exits) {
    exit.refs = lines.filter(l => l.points.some(p => miles(p, exit.point) < 0.02)).flatMap(l => l.refs);
  }
  return { lines, exits };
}

// The point on a route at a mile marker, between the exits either side of it
function atMile({ exits }, ref, mile) {
  const near = exits.filter(e => e.refs.includes(ref) && Math.abs(e.number - mile) <= 12);
  const below = near.filter(e => e.number <= mile).sort((a, b) => b.number - a.number)[0];
  const above = near.filter(e => e.number >= mile).sort((a, b) => a.number - b.number)[0];
  if (below && above) {
    const along = above.number === below.number ? 0 : (mile - below.number) / (above.number - below.number);
    return below.point.map((n, i) => n + (above.point[i] - n) * along);
  }
  const only = below || above;
  return only && Math.abs(only.number - mile) <= 2 ? only.point : null;
}

// The nearest point of a route to somewhere, if the route comes close to it
function onRoute({ lines }, ref, point, within = 8) {
  let best = null;
  for (const line of lines) {
    if (!line.refs.includes(ref)) continue;
    for (const p of line.points) {
      const distance = miles(p, point);
      if (distance <= within && (!best || distance < best.distance)) best = { distance, point: p };
    }
  }
  return best?.point || null;
}

const streetKey = name => name.toLowerCase().replace(/\b(street|st|avenue|ave|road|rd|boulevard|blvd|drive|highway|hwy)\b\.?/g, '').replace(/[^a-z0-9]/g, '');

// Where a street passes over or under one of the given highways
function crossing({ lines }, street, refs) {
  const key = streetKey(street);
  if (!key) return null;
  const highway = lines.filter(l => l.refs.some(r => refs.includes(r))).flatMap(l => l.points);
  let best = null;
  for (const line of lines) {
    if (streetKey(line.name) !== key) continue;
    // Look between the street's own points too: a bridge may only have two
    line.points.slice(1).forEach((end, i) => {
      for (let t = 0; t <= 1; t += 0.1) {
        const p = line.points[i].map((n, axis) => n + (end[axis] - n) * t);
        for (const q of highway) {
          if (Math.abs(p[0] - q[0]) > 0.003 || Math.abs(p[1] - q[1]) > 0.004) continue;
          const distance = miles(p, q);
          if (distance < 0.12 && (!best || distance < best.distance)) best = { distance, point: q };
        }
      }
    });
  }
  return best?.point || null;
}

async function geocodePlace(state, place) {
  const { data } = await Axios.get('https://maps.googleapis.com/maps/api/geocode/json', {
    params: { address: `${place}, ${STATE_CODES[state]}`, components: `administrative_area:${STATE_CODES[state]}|country:US`, key: keys.googleKey },
  });
  if (data.status === 'ZERO_RESULTS') return null;
  if (data.status !== 'OK') throw new Error(`Geocoding failed: ${data.status} ${data.error_message || ''}`);
  const [result] = data.results;
  // A whole road, county or state says nothing about where on it the camera is
  if (result.types.some(t => ['route', 'administrative_area_level_1', 'administrative_area_level_2', 'country'].includes(t))) return null;
  const point = [result.geometry.location.lat, result.geometry.location.lng];
  return inState(state, point) ? point : null;
}

async function locate(state, map, camera, detail, used = {}) {
  if (state === 'rhodeisland') {
    const number = detail?.route;
    const refs = number ? [`I ${number}`, `RI ${number}`, `US ${number}`]
      : ['I 95', 'I 195', 'I 295', 'RI 4', 'RI 10', 'RI 146', 'US 6'];
    const exit = /\bExit (\d+[A-Z]?)\b/.exec(camera.name)?.[1];
    if (exit) {
      const match = map.exits.find(e => e.label === exit && e.refs.some(r => refs.includes(r)));
      if (match) return match.point;
    }
    const street = camera.name.replace(/\s*\(.*\)/, '').replace(/^(Memorial|Promenade) at /, '').replace(/\s+\d+$/, '');
    return crossing(map, street, refs);
  }

  // "I 80 Evanston (I80)" is Evanston, on I-80
  const ref = detail?.route || routeRef(/\(([^)/]+)/.exec(camera.name)?.[1]) || routeRef(camera.name);
  const marker = detail?.mile ?? Number(/Mile Marker (\d+)/i.exec(camera.name)?.[1]);
  if (ref && marker) {
    const point = atMile(map, ref, marker);
    if (point) { used.method = 'mile'; return point; }
  }
  if (!ref) return null;
  const place = camera.name.replace(/\s*\(.*\)$/, '').replace(/^(I|US|WYO)[ -]?[\d/]+\s+(at\s+)?/i, '');
  if (/mile marker/i.test(place)) return null;
  const found = await geocodePlace(state, place);
  used.method = 'place';
  const point = found && onRoute(map, ref, found);
  if (point) used.moved = miles(point, found);
  return point;
}

const median = list => list.sort((a, b) => a - b)[Math.floor(list.length / 2)];

async function run() {
  const check = process.argv.includes('--check');
  const saved = {};
  for (const state of Object.keys(BOUNDS)) {
    const Bot = require(`../states/${state}.js`);
    const bot = new Bot();
    bot.wantAllCameras = true;
    const cameras = await bot.fetchCameras();
    const known = await stations(state);
    const detail = await details(state);
    const map = await roads(state);
    const locations = {};
    const errors = [];
    const missing = [];
    let fromStations = 0;

    for (const camera of cameras) {
      // The same keys the bots look up: Montana's site number, else id or name
      const key = state === 'montana' ? camera.id.split('-').at(-2)
        : state === 'rhodeisland' ? camera.name : camera.id;
      if (locations[key]) continue;
      const station = known.get(normalize(camera.name.replace(/\s*\(.*\)$/, '')));
      const hasStation = station && inState(state, station);
      if (hasStation && !check) {
        locations[key] = station;
        fromStations++;
        continue;
      }
      // Estimates there were too often tens of miles out (see --check)
      if (state === 'montana' && !check) {
        missing.push(camera.name);
        continue;
      }
      const used = {};
      const point = await locate(state, map, camera, detail.get(key), used);
      if (hasStation) {
        if (point) errors.push(miles(point, station));
        if (point && check && miles(point, station) > 2) console.log(`  off ${miles(point, station).toFixed(1)} mi: ${camera.name} [${used.method}${used.moved === undefined ? '' : `, ${used.moved.toFixed(1)} mi from place`}]`);
        locations[key] = station;
      } else if (point) locations[key] = point;
      else missing.push(camera.name);
    }

    // Rhode Island is keyed by name, and two cameras can share one
    if (state === 'rhodeisland') {
      for (const { name } of cameras) if (cameras.filter(c => c.name === name).length > 1) delete locations[name];
    }

    saved[state] = Object.fromEntries(Object.entries(locations).sort()
      .map(([key, point]) => [key, point.map(n => Math.round(n * 1e5) / 1e5)]));
    console.log(`${state}: ${Object.keys(saved[state]).length} located (${fromStations} from stations), ${missing.length} cameras not`);
    if (missing.length) console.log(`  not located: ${[...new Set(missing)].join('; ')}`);
    if (check && errors.length) {
      console.log(`  check: ${errors.length} compared, median ${median(errors).toFixed(1)} mi off, ${errors.filter(e => e > 5).length} more than 5 mi`);
    }
  }
  if (!check) Fs.writeFileSync(OUT, `${JSON.stringify(saved, null, 1)}\n`);
}

run().catch(error => {
  // Axios errors carry the request URL, which holds the API key
  console.error(error.message);
  process.exitCode = 1;
});
