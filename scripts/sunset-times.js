#!/usr/bin/env node
// For each state with picked sunset cameras, prints
// "<state> <start epoch seconds> <sunset epoch seconds>" for today.

const Path = require('path');
const Fs = require('fs');
const _ = require('lodash');
const { sunTime } = require('./sun-times.js');
const { IMAGE_START } = require('../sunMode.js');
const { STATE_NAMES } = require('../postText.js');
const picks = require('../data/sun-cameras.json');

// For states whose picked cameras carry no coordinates
const STATE_CENTERS = {
  Hawaii: [21.4, -157.9], Iowa: [42.0, -93.2], Kansas: [38.9, -96.0], Massachusetts: [42.3, -71.6],
  Montana: [46.9, -110.4], Nebraska: [41.2, -98.0], 'Rhode Island': [41.7, -71.5], Texas: [30.6, -97.4],
  Wyoming: [42.9, -107.3],
};

// Noon UTC-6, so the calculation lands on today's date in every US timezone
const today = new Date();
today.setHours(12, 0, 0, 0);

for (const [state, name] of Object.entries(STATE_NAMES)) {
  if (!picks[name]?.length || !Fs.existsSync(Path.join(__dirname, '..', 'states', `${state}.js`))) continue;
  // One capture time per state, from the middle of its picked cameras
  const located = picks[name].filter(c => c.lat && c.lng);
  const [lat, lng] = located.length
    ? [_.meanBy(located, 'lat'), _.meanBy(located, 'lng')]
    : STATE_CENTERS[name] || [];
  const set = lat && sunTime(today, lat, lng, false);
  if (!set) {
    console.error(`No sunset time for ${state}`);
    continue;
  }
  const sunset = Math.round(set.getTime() / 1000);
  console.log(`${state} ${sunset + IMAGE_START * 60} ${sunset}`);
}
