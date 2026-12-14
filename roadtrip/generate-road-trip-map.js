'use strict';

// Renders the image attached to a road trip's intro post: a shaded-relief map
// zoomed to the highway, with its route, endpoints and a guide-sign header.
//
// All text is drawn as vector outlines from map-assets/overpass-glyphs.json, so
// the output does not depend on any font installed on the machine.
//
// Data in map-assets/ and elsewhere:
//   overpass-glyphs.json  Overpass typeface outlines, SIL OFL 1.1 (see OFL.txt)
//   basemap.json          Natural Earth 1:50m countries and lakes (public domain)
//   hillshade.jpeg        Natural Earth 1:10m shaded relief (public domain),
//                         plate carree crop covering HILLSHADE_BOUNDS
//   places.json           [lon, lat] of the endpoints named in highways.json
//   shields/              MUTCD route signs, public domain (see SOURCES.txt)
//   states-10m.json       us-atlas (US Census Bureau boundaries)
//   highway-routes/       OpenStreetMap, ODbL: credited on the image

const Fs = require('fs');
const Path = require('path');
const { geoConicEqualArea, geoPath } = require('d3-geo');
const topojson = require('topojson-client');
const us = require('us-atlas/states-10m.json');
const sharp = require('sharp');

const highways = require('./highways.json');
const basemap = require('./map-assets/basemap.json');
const places = require('./map-assets/places.json');
const fonts = require('./map-assets/overpass-glyphs.json');

const HIGHWAY_ROUTES_DIR = Path.join(__dirname, '..', 'highway-routes');
const SHIELD_DIR = Path.join(__dirname, 'map-assets', 'shields');
const HILLSHADE_PATH = Path.join(__dirname, 'map-assets', 'hillshade.jpeg');
const HILLSHADE_BOUNDS = { west: -136, east: -56, north: 58, south: 12 };
const HILLSHADE_FLAT = 206; // pixel value of level ground

const STATE_INFO = {
  alabama: ['01', 'AL'], alaska: ['02', 'AK'], arizona: ['04', 'AZ'], arkansas: ['05', 'AR'],
  california: ['06', 'CA'], colorado: ['08', 'CO'], connecticut: ['09', 'CT'], delaware: ['10', 'DE'],
  florida: ['12', 'FL'], georgia: ['13', 'GA'], hawaii: ['15', 'HI'], idaho: ['16', 'ID'],
  illinois: ['17', 'IL'], indiana: ['18', 'IN'], iowa: ['19', 'IA'], kansas: ['20', 'KS'],
  kentucky: ['21', 'KY'], louisiana: ['22', 'LA'], maine: ['23', 'ME'], maryland: ['24', 'MD'],
  massachusetts: ['25', 'MA'], michigan: ['26', 'MI'], minnesota: ['27', 'MN'], mississippi: ['28', 'MS'],
  missouri: ['29', 'MO'], montana: ['30', 'MT'], nebraska: ['31', 'NE'], nevada: ['32', 'NV'],
  newhampshire: ['33', 'NH'], newjersey: ['34', 'NJ'], newmexico: ['35', 'NM'], newyork: ['36', 'NY'],
  northcarolina: ['37', 'NC'], northdakota: ['38', 'ND'], ohio: ['39', 'OH'], oklahoma: ['40', 'OK'],
  oregon: ['41', 'OR'], pennsylvania: ['42', 'PA'], rhodeisland: ['44', 'RI'], southcarolina: ['45', 'SC'],
  southdakota: ['46', 'SD'], tennessee: ['47', 'TN'], texas: ['48', 'TX'], utah: ['49', 'UT'],
  vermont: ['50', 'VT'], virginia: ['51', 'VA'], washington: ['53', 'WA'], westvirginia: ['54', 'WV'],
  wisconsin: ['55', 'WI'], wyoming: ['56', 'WY'],
};

const SIZE = 1200;
const SIGN = { x: 32, y: 32, w: SIZE - 64, h: 236 };
// Where the route is fitted; the margin leaves room for endpoint labels.
const FIT = [[96, SIGN.y + SIGN.h + 72], [SIZE - 96, SIZE - 112]];
// Where labels may go.
const FRAME = { x0: 16, y0: SIGN.y + SIGN.h + 14, x1: SIZE - 16, y1: SIZE - 40 };
const MAX_BYTES = 950000; // Bluesky rejects images over ~1,000,000 bytes

const COLORS = {
  waterTop: '#0b2036',
  waterBottom: '#123553',
  neighbor: '#24333f',
  state: '#3a4d5a',
  highlight: '#2f7a72',
  border: '#7f98a6',
  highlightBorder: '#bfe8dc',
  route: '#ffc02e',
  routeCore: '#fff3c4',
  ink: '#08131f',
  sign: '#046a43',
};

const round = n => Math.round(n * 10) / 10;
const rectsOverlap = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

// ---- Text -----------------------------------------------------------------

function glyphRun(str, weight) {
  const font = fonts[weight];
  const chars = [...str].map(c =>
    font.glyphs[c] ? c : c.normalize('NFD').replace(/[̀-ͯ]/g, ''));
  return chars.join('').split('').filter(c => font.glyphs[c]);
}

function textWidth(str, size, weight = 'bold', tracking = 0) {
  const font = fonts[weight];
  const run = glyphRun(str, weight);
  let units = 0;
  run.forEach((c, i) => {
    units += font.glyphs[c][0] + (font.kern[c + run[i + 1]] || 0);
  });
  return units * size / font.unitsPerEm + tracking * Math.max(0, run.length - 1);
}

// SVG for a line of text whose baseline is at y.
function text(str, x, y, size, {
  weight = 'bold', anchor = 'start', fill = '#fff', tracking = 0, opacity = 1, halo = 0, haloColor = COLORS.ink,
} = {}) {
  const font = fonts[weight];
  const scale = size / font.unitsPerEm;
  const width = textWidth(str, size, weight, tracking);
  const left = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
  const run = glyphRun(str, weight);

  let pen = 0;
  const glyphs = run.map((c, i) => {
    const [advance, d] = font.glyphs[c];
    const at = pen;
    pen += advance + (font.kern[c + run[i + 1]] || 0) + tracking / scale;
    return d ? `<path transform="translate(${Math.round(at)},0)" d="${d}"/>` : '';
  }).join('');

  const layer = attrs => `<g transform="translate(${round(left)},${round(y)}) scale(${scale})" ${attrs}>${glyphs}</g>`;
  const outline = halo
    ? layer(`fill="${haloColor}" stroke="${haloColor}" stroke-width="${Math.round(halo * 2 / scale)}" stroke-linejoin="round"`)
    : '';
  return `<g opacity="${opacity}">${outline}${layer(`fill="${fill}"`)}</g>`;
}

// ---- Route shields ----------------------------------------------------------

// The official MUTCD sign artwork (see map-assets/shields/SOURCES.txt). Highways
// added later without their own file get the blank sign of the right width, with
// the number set in Overpass.
function shield(highway, x, y, height) {
  const [system, number] = highway.split('-');
  let file = Path.join(SHIELD_DIR, `${highway}.svg`);
  const blank = !Fs.existsSync(file);
  if (blank) file = Path.join(SHIELD_DIR, `blank-${system}${number.length > 2 ? '-wide' : ''}.svg`);

  const artwork = Fs.readFileSync(file);
  const root = artwork.toString().match(/<svg\b[^>]*>/)[0];
  const dimension = name => parseFloat(root.match(new RegExp(`\\s${name}="([\\d.]+)`))[1]);
  const width = height * dimension('width') / dimension('height');

  let svg = `<image x="${x}" y="${y}" width="${width}" height="${height}" href="data:image/svg+xml;base64,${artwork.toString('base64')}"/>`;
  if (blank) {
    const interstate = system === 'I';
    const full = height * (interstate ? 0.54 : 0.68);
    const room = width * (interstate ? 0.64 : 0.74); // the interstate shield tapers
    const fontSize = Math.min(full, full * room / textWidth(number, full, 'extrabold'));
    const baseline = y + height * (interstate ? 0.6 : 0.5) + fontSize * 0.35;
    svg += text(number, x + width / 2, baseline, fontSize, {
      weight: 'extrabold', anchor: 'middle', fill: interstate ? '#fff' : '#000',
    });
  }
  return { svg, width };
}

// ---- Geometry ---------------------------------------------------------------

// Projected rings of a GeoJSON object, as arrays of [x, y].
function projectedRings(projection, object) {
  const rings = [];
  let ring;
  geoPath(projection, {
    moveTo: (x, y) => { ring = [[x, y]]; rings.push(ring); },
    lineTo: (x, y) => { ring.push([x, y]); },
    closePath: () => {},
    arc: () => {},
  })(object);
  return rings;
}

function insideRings([x, y], rings) {
  let inside = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i];
      const [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

function distanceToRect([x, y], r) {
  return Math.hypot(Math.max(r.x0 - x, 0, x - r.x1), Math.max(r.y0 - y, 0, y - r.y1));
}

// Points spaced a few pixels apart along the projected route, for collision tests.
function samplePoints(lines, spacing = 8) {
  const points = [];
  for (const line of lines) {
    for (let i = 0; i < line.length; i++) {
      const [x, y] = line[i];
      points.push([x, y]);
      if (i === 0) continue;
      const [px, py] = line[i - 1];
      const steps = Math.floor(Math.hypot(x - px, y - py) / spacing);
      for (let s = 1; s < steps; s++) points.push([px + (x - px) * s / steps, py + (y - py) * s / steps]);
    }
  }
  const seen = new Set();
  return points.filter(([x, y]) => {
    const key = `${Math.round(x / 4)},${Math.round(y / 4)}`;
    return !seen.has(key) && seen.add(key);
  });
}

// Fixes two artefacts in the fetched geometry. The fetch script joins gaps with
// straight lines, some of which cut across road that is already there and draw as
// spurs or triangles: keep a long straight edge only if the route would be broken
// without it. Sections tagged under another number (I-35E/W) are left as holes:
// close those with a straight line.
function repairRoute(lines) {
  const LONG_KM = 5;
  const MAX_HOLE_KM = 200;
  const CELL = 0.02; // degrees; points this close count as connected
  const parent = new Map();
  const find = key => {
    while (parent.get(key) !== key) {
      parent.set(key, parent.get(parent.get(key)));
      key = parent.get(key);
    }
    return key;
  };
  const join = (a, b) => parent.set(find(a), find(b));
  const node = ([lon, lat]) => {
    const i = Math.round(lon / CELL);
    const j = Math.round(lat / CELL);
    const key = `${i},${j}`;
    if (!parent.has(key)) {
      parent.set(key, key);
      for (let di = -1; di <= 1; di++) {
        for (let dj = -1; dj <= 1; dj++) {
          const near = `${i + di},${j + dj}`;
          if (parent.has(near)) join(key, near);
        }
      }
    }
    return key;
  };
  const length = (a, b) => 111 * Math.hypot((b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180), b[1] - a[1]);

  const long = [];
  const kept = new Set();
  for (const line of lines) {
    line.forEach((point, i) => {
      const key = node(point);
      if (i === 0) return;
      const km = length(line[i - 1], point);
      if (km > LONG_KM) long.push({ km, from: line[i - 1], to: point });
      else join(node(line[i - 1]), key);
    });
  }
  // Shortest first, so the tightest bridge across each gap wins.
  for (const jump of long.sort((a, b) => a.km - b.km)) {
    const a = node(jump.from);
    const b = node(jump.to);
    if (find(a) === find(b)) continue;
    join(a, b);
    kept.add(jump.to);
  }

  const result = [];
  for (const line of lines) {
    let current = [line[0]];
    for (let i = 1; i < line.length; i++) {
      if (length(line[i - 1], line[i]) > LONG_KM && !kept.has(line[i])) {
        result.push(current);
        current = [];
      }
      current.push(line[i]);
    }
    result.push(current);
  }
  const pieces = result.filter(line => line.length > 1);

  const ends = pieces.flatMap(line => [line[0], line[line.length - 1]]);
  const holes = [];
  for (let i = 0; i < ends.length; i++) {
    for (let j = i + 1; j < ends.length; j++) {
      const km = length(ends[i], ends[j]);
      if (km <= MAX_HOLE_KM) holes.push({ km, from: ends[i], to: ends[j] });
    }
  }
  for (const hole of holes.sort((a, b) => a.km - b.km)) {
    const a = node(hole.from);
    const b = node(hole.to);
    if (find(a) === find(b)) continue;
    join(a, b);
    pieces.push([hole.from, hole.to]);
  }
  return pieces;
}

function loadRoute(routesDir, highway) {
  try {
    const feature = JSON.parse(Fs.readFileSync(Path.join(routesDir, `${highway}.json`), 'utf8'));
    const coordinates = repairRoute(feature.geometry.coordinates);
    return coordinates.length ? { type: 'Feature', geometry: { type: 'MultiLineString', coordinates } } : null;
  } catch {
    return null;
  }
}

// ---- Terrain ----------------------------------------------------------------

// Lightens and darkens the land layer (raw RGBA) using the shaded relief.
async function applyHillshade(land, projection) {
  const { data: shade, info } = await sharp(HILLSHADE_PATH)
    .extractChannel(0)
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { west, east, north, south } = HILLSHADE_BOUNDS;

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = (y * SIZE + x) * 4;
      if (!land[i + 3]) continue;
      const [lon, lat] = projection.invert([x + 0.5, y + 0.5]);
      const u = (lon - west) / (east - west) * info.width - 0.5;
      const v = (north - lat) / (north - south) * info.height - 0.5;
      if (!(u >= 0 && v >= 0 && u < info.width - 1 && v < info.height - 1)) continue;

      const u0 = Math.floor(u);
      const v0 = Math.floor(v);
      const fu = u - u0;
      const fv = v - v0;
      const p = v0 * info.width + u0;
      const value = (shade[p] * (1 - fu) + shade[p + 1] * fu) * (1 - fv)
        + (shade[p + info.width] * (1 - fu) + shade[p + info.width + 1] * fu) * fv;

      const delta = (value - HILLSHADE_FLAT) * 0.75;
      for (let c = 0; c < 3; c++) land[i + c] = Math.max(0, Math.min(255, land[i + c] + delta));
    }
  }
}

// ---- Labels -----------------------------------------------------------------

// Places a city name beside its marker, avoiding the route and other boxes.
function cityLabel(name, [x, y], routePoints, taken) {
  const fontSize = 42;
  const w = textWidth(name, fontSize) + 36;
  const h = 62;
  const candidates = [];
  for (const gap of [22, 46, 76]) {
    candidates.push(
      [x + gap, y - h / 2], [x - gap - w, y - h / 2],
      [x - w / 2, y + gap], [x - w / 2, y - gap - h],
      [x + gap * 0.6, y + gap * 0.6], [x - gap * 0.6 - w, y + gap * 0.6],
      [x + gap * 0.6, y - gap * 0.6 - h], [x - gap * 0.6 - w, y - gap * 0.6 - h],
    );
  }

  let best;
  candidates.forEach(([cx, cy], order) => {
    const left = Math.max(FRAME.x0, Math.min(FRAME.x1 - w, cx));
    const top = Math.max(FRAME.y0, Math.min(FRAME.y1 - h, cy));
    const box = { x0: left, y0: top, x1: left + w, y1: top + h };
    const covered = routePoints.filter(p => distanceToRect(p, box) < 8).length;
    const collisions = taken.filter(other => rectsOverlap(box, other)).length;
    const distance = distanceToRect([x, y], box);
    const score = covered * 12 + collisions * 1000 + distance + order * 0.1;
    if (!best || score < best.score) best = { box, score };
  });

  const { box } = best;
  taken.push(box);
  return `<rect x="${round(box.x0)}" y="${round(box.y0)}" width="${round(w)}" height="${h}" rx="14" fill="#fff" filter="url(#lift)"/>
    ${text(name, box.x0 + w / 2, box.y0 + 46, fontSize, { anchor: 'middle', fill: COLORS.ink })}`;
}

// Puts a state's abbreviation in the roomiest visible spot. Narrow states such as
// Florida with the road down the middle get progressively tighter fits, and as a
// last resort a label just off their edge.
const LABEL_FITS = [
  { fontSize: 34, room: 20, clear: 8 },
  { fontSize: 30, room: 12, clear: 7 },
  { fontSize: 28, room: 0, clear: 5 },
  { fontSize: 28, outside: 46, clear: 5 },
];

function stateLabel(abbr, rings, routePoints, taken) {
  const xs = rings.flat().map(p => p[0]);
  const ys = rings.flat().map(p => p[1]);
  if (!xs.length) return '';
  const edges = samplePoints(rings, 10);
  const edgeDistance = (x, y) => edges.reduce((min, [ex, ey]) => Math.min(min, Math.hypot(ex - x, ey - y)), Infinity);

  for (const { fontSize, room, clear, outside = 0 } of LABEL_FITS) {
    const half = { w: textWidth(abbr, fontSize, 'extrabold', 2) / 2, h: fontSize * 0.38 };
    const x0 = Math.max(FRAME.x0, Math.min(...xs) - outside);
    const x1 = Math.min(FRAME.x1, Math.max(...xs) + outside);
    const y0 = Math.max(FRAME.y0, Math.min(...ys) - outside);
    const y1 = Math.min(FRAME.y1, Math.max(...ys) + outside);
    const centre = [(x0 + x1) / 2, (y0 + y1) / 2];

    let best;
    for (let y = y0 + half.h; y <= y1 - half.h; y += 6) {
      for (let x = x0 + half.w; x <= x1 - half.w; x += 6) {
        const inside = insideRings([x, y], rings);
        if (!inside && !outside) continue;
        const box = { x0: x - half.w - 3, y0: y - half.h - 3, x1: x + half.w + 3, y1: y + half.h + 3 };
        if (taken.some(other => rectsOverlap(box, other))) continue;
        if (routePoints.some(p => distanceToRect(p, box) < clear)) continue;
        const depth = edgeDistance(x, y);
        let score;
        if (outside) {
          if (!inside && depth > outside) continue;
          score = inside ? 100 + depth : -depth;
        } else {
          if (depth <= room) continue;
          score = Math.min(depth, 80) - Math.hypot(x - centre[0], y - centre[1]) * 0.15;
        }
        if (!best || score > best.score) best = { x, y, box, score };
      }
    }
    if (!best) continue;

    taken.push(best.box);
    return text(abbr, best.x, best.y + half.h, fontSize, {
      weight: 'extrabold', anchor: 'middle', tracking: 2, opacity: 0.9, halo: 3, haloColor: '#123c3a',
    });
  }
  return '';
}

// ---- Locator inset ------------------------------------------------------------

// A small map of the lower 48, in whichever corner hides the least.
function locator(states, highlightFips, route, routePoints, projection, taken) {
  const lower48 = {
    type: 'FeatureCollection',
    features: states.features.filter(f => Number(f.id) <= 56 && !['02', '15'].includes(f.id)),
  };

  // Skip it when the main map already shows most of the country.
  // (Project point by point: path output is already clipped to the frame.)
  const all = lower48.features
    .flatMap(f => f.geometry.coordinates.flat(f.geometry.type === 'Polygon' ? 1 : 2))
    .map(c => projection(c));
  const visible = all.filter(([x, y]) => x >= 0 && x <= SIZE && y >= SIGN.y + SIGN.h && y <= SIZE);
  if (visible.length / all.length > 0.6) return '';

  const w = 300;
  const h = 198;
  const margin = 28;
  const corners = [
    [margin, SIZE - h - 48], [SIZE - w - margin, SIZE - h - 48],
    [margin, SIGN.y + SIGN.h + 24], [SIZE - w - margin, SIGN.y + SIGN.h + 24],
  ].map(([x, y]) => ({ x0: x, y0: y, x1: x + w, y1: y + h }));

  const cost = box => routePoints.filter(p => distanceToRect(p, box) < 16).length
    + taken.filter(other => rectsOverlap(box, other)).length * 1000;
  const box = corners.reduce((best, c) => (cost(c) < cost(best) ? c : best));
  if (cost(box) > 0) return '';
  taken.push(box);

  const inset = geoConicEqualArea()
    .parallels([29.5, 45.5])
    .rotate([96, 0])
    .fitExtent([[box.x0 + 14, box.y0 + 14], [box.x1 - 14, box.y1 - 14]], lower48);
  const path = geoPath(inset);
  const land = lower48.features.map(f =>
    `<path d="${path(f)}" fill="${highlightFips.has(f.id) ? COLORS.highlight : '#5b6f7c'}" stroke="#2b3b47" stroke-width="0.8"/>`
  ).join('');
  const line = route
    ? `<path d="${path(route)}" fill="none" stroke="${COLORS.route}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`
    : '';

  return `<rect x="${box.x0}" y="${box.y0}" width="${w}" height="${h}" rx="18" fill="${COLORS.ink}" stroke="#fff" stroke-opacity="0.45" stroke-width="2" filter="url(#lift)"/>
    ${land}${line}`;
}

// ---- Header -------------------------------------------------------------------

function header(highway, stateCount) {
  const config = highways[highway] || {};
  const { x, y, w, h } = SIGN;
  const badge = shield(highway, x + 32, y + (h - 176) / 2, 176);
  const left = x + 32 + badge.width + 32;
  const room = x + w - 36 - left;
  const city = place => place.replace(/,\s*[A-Z]{2}$/, '');
  const fit = (str, size) => Math.min(size, size * room / textWidth(str, size, 'extrabold'));

  const { start, end } = config.endpoints || {};
  const title = start && end ? `${city(start)} → ${city(end)}` : `${highway} Road Trip`;
  const size = fit(title, 82);
  const facts = [
    config.miles && `${config.miles.toLocaleString('en-US')} MILES`,
    stateCount && `${stateCount} STATE${stateCount === 1 ? '' : 'S'}`,
  ].filter(Boolean).join('  ·  ');

  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="30" fill="${COLORS.sign}" filter="url(#lift)"/>
    <rect x="${x + 10}" y="${y + 10}" width="${w - 20}" height="${h - 20}" rx="22" fill="none" stroke="#fff" stroke-width="5"/>
    ${badge.svg}
    ${text('ROAD TRIP', left, y + 65, 34, { weight: 'extrabold', fill: '#ffd45c', tracking: 6 })}
    ${text(title, left, y + 144, size, { weight: 'extrabold' })}
    ${text(facts, left, y + 198, 40, { weight: 'semibold', tracking: 1 })}`;
}

// ---- Rendering ----------------------------------------------------------------

async function encodePng(image) {
  const raw = await image.removeAlpha().raw().toBuffer();
  const source = () => sharp(raw, { raw: { width: SIZE, height: SIZE, channels: 3 } });
  let png;
  for (const [colours, dither] of [[256, 1], [256, 0.6], [128, 0.8], [96, 0.5], [64, 0]]) {
    png = await source().png({ palette: true, colours, dither, effort: 8 }).toBuffer();
    if (png.length <= MAX_BYTES) break;
  }
  return png;
}

const svgDocument = body => Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}">${body}</svg>`);

function cameraMarker([x, y]) {
  return `<circle cx="${round(x)}" cy="${round(y)}" r="15" fill="${COLORS.sign}" stroke="#fff" stroke-width="4" filter="url(#lift)"/>
    <rect x="${round(x - 8)}" y="${round(y - 4.5)}" width="12" height="9" rx="2" fill="#fff"/>
    <path d="M${round(x + 4.5)} ${round(y - 1.5)} L${round(x + 9)} ${round(y - 4.5)} L${round(x + 9)} ${round(y + 4.5)} L${round(x + 4.5)} ${round(y + 1.5)} Z" fill="#fff"/>`;
}

/**
 * @param {string} highway
 * @param {string[]} stateNames
 * @param {{routesDir?: string, cameras?: {latitude: number, longitude: number}[]}} [options]
 *   cameras are marked on the map; ones without coordinates are left off
 */
async function generateRoadTripMap(highway, stateNames, { routesDir = HIGHWAY_ROUTES_DIR, cameras = [] } = {}) {
  const states = topojson.feature(us, us.objects.states);
  const highlightFips = new Set(stateNames.map(s => STATE_INFO[s]?.[0]).filter(Boolean));
  const highlighted = states.features.filter(f => highlightFips.has(f.id));

  const route = loadRoute(routesDir, highway);
  const { start, end } = highways[highway]?.endpoints || {};
  const endpoints = [start, end]
    .filter(name => places[name])
    .map(name => ({ name: name.replace(/,\s*[A-Z]{2}$/, ''), coordinates: places[name] }));

  // Zoom to the trip itself, falling back to its states without route geometry.
  const target = route
    ? { type: 'MultiPoint', coordinates: [...route.geometry.coordinates.flat(), ...endpoints.map(e => e.coordinates)] }
    : { type: 'FeatureCollection', features: highlighted };
  const lons = route
    ? target.coordinates.map(c => c[0])
    : highlighted.length ? stateLongitudes(highlighted) : [-96];
  const centreLon = (lons.reduce((a, b) => Math.min(a, b)) + lons.reduce((a, b) => Math.max(a, b))) / 2;

  const projection = geoConicEqualArea()
    .parallels([29.5, 45.5])
    .rotate([-centreLon, 0])
    .fitExtent(FIT, target);
  projection.clipExtent([[-40, -40], [SIZE + 40, SIZE + 40]]);
  const path = geoPath(projection);

  // Land, shaded by terrain.
  const others = states.features.filter(f => !highlightFips.has(f.id));
  const fill = (features, colour) => features
    .map(f => `<path d="${path(f) || ''}" fill="${colour}"/>`).join('');
  const { data: land } = await sharp(svgDocument(`
    <path d="${path(basemap.neighbors) || ''}" fill="${COLORS.neighbor}"/>
    ${fill(others, COLORS.state)}
    ${fill(highlighted, COLORS.highlight)}`))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  await applyHillshade(land, projection);

  // Route
  const routeD = route ? path(route) || '' : '';
  const routePoints = route ? samplePoints(projectedRings(projection, route)) : [];
  const stroke = (colour, width, extra = '') =>
    `<path d="${routeD}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;
  const routeLayers = routeD ? [
    stroke(COLORS.route, 30, 'opacity="0.75" filter="url(#glow)"'),
    stroke(COLORS.ink, 17),
    stroke(COLORS.route, 10),
    stroke(COLORS.routeCore, 3),
  ].join('') : '';

  // Labels claim space in order of importance.
  const taken = [];
  const markers = endpoints.map(e => ({ ...e, at: projection(e.coordinates) }));
  for (const { at: [x, y] } of markers) taken.push({ x0: x - 20, y0: y - 20, x1: x + 20, y1: y + 20 });
  const dots = markers.map(({ at: [x, y] }) =>
    `<circle cx="${round(x)}" cy="${round(y)}" r="17" fill="#fff" stroke="${COLORS.ink}" stroke-width="5" filter="url(#lift)"/>
     <circle cx="${round(x)}" cy="${round(y)}" r="6" fill="${COLORS.ink}"/>`).join('');
  const cameraPoints = cameras
    .filter(c => c.latitude && c.longitude)
    .map(c => projection([c.longitude, c.latitude]))
    .filter(p => p && p[0] >= 0 && p[0] <= SIZE && p[1] >= FRAME.y0 && p[1] <= SIZE);
  for (const [x, y] of cameraPoints) taken.push({ x0: x - 18, y0: y - 18, x1: x + 18, y1: y + 18 });
  const cameraMarkers = cameraPoints.map(cameraMarker).join('');
  const cities = markers.map(m => cityLabel(m.name, m.at, routePoints, taken)).join('');
  const inset = locator(states, highlightFips, route, routePoints, projection, taken);
  // Smallest states first: they have the fewest places to put a label.
  const abbreviations = highlighted
    .map(feature => ({ feature, area: path.area(feature) }))
    .sort((a, b) => a.area - b.area)
    .map(({ feature }) => {
      const [, abbr] = Object.values(STATE_INFO).find(([fips]) => fips === feature.id);
      return stateLabel(abbr, projectedRings(projection, feature), routePoints, taken);
    }).join('');

  const borders = (features, colour, width, opacity) => features
    .map(f => `<path d="${path(f) || ''}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-opacity="${opacity}" stroke-linejoin="round"/>`)
    .join('');

  const overlay = svgDocument(`
    <defs>
      <filter id="glow" filterUnits="userSpaceOnUse" x="0" y="0" width="${SIZE}" height="${SIZE}">
        <feGaussianBlur stdDeviation="11"/>
      </filter>
      <filter id="lift" filterUnits="userSpaceOnUse" x="0" y="0" width="${SIZE}" height="${SIZE}">
        <feDropShadow dx="0" dy="5" stdDeviation="7" flood-color="#000" flood-opacity="0.55"/>
      </filter>
    </defs>
    ${borders(others, COLORS.border, 1.2, 0.55)}
    ${borders(highlighted, COLORS.highlightBorder, 2, 0.8)}
    <path d="${path(basemap.lakes) || ''}" fill="#10304c" stroke="#5d86a3" stroke-width="1" stroke-opacity="0.6"/>
    ${abbreviations}
    ${routeLayers}
    ${cameraMarkers}
    ${dots}
    ${cities}
    ${inset}
    ${header(highway, stateNames.length)}
    ${text(`${route ? 'Route © OpenStreetMap contributors  ·  ' : ''}Map: Natural Earth, US Census`,
    SIZE - 16, SIZE - 12, 19, { weight: 'semibold', anchor: 'end', opacity: 0.8, halo: 2 })}`);

  const water = svgDocument(`
    <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${COLORS.waterTop}"/>
      <stop offset="1" stop-color="${COLORS.waterBottom}"/>
    </linearGradient>
    <rect width="${SIZE}" height="${SIZE}" fill="url(#water)"/>`);

  const flattened = await sharp(water)
    .composite([
      { input: land, raw: { width: SIZE, height: SIZE, channels: 4 } },
      { input: overlay },
    ])
    .png()
    .toBuffer();

  return encodePng(sharp(flattened));
}

// Longitudes of the state outlines, ignoring the Aleutians' wrap past 180.
function stateLongitudes(features) {
  return features
    .flatMap(f => f.geometry.coordinates.flat(f.geometry.type === 'Polygon' ? 1 : 2))
    .map(c => c[0])
    .filter(lon => lon < 0);
}

module.exports = { generateRoadTripMap };
