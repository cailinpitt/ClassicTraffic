'use strict';
// The 50 states, shared by every page (window.States) and by tv-queue.js under node.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.States = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const STATES = ['Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware',
    'Florida', 'Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa', 'Kansas', 'Kentucky', 'Louisiana', 'Maine',
    'Maryland', 'Massachusetts', 'Michigan', 'Minnesota', 'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada',
    'New Hampshire', 'New Jersey', 'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma',
    'Oregon', 'Pennsylvania', 'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah', 'Vermont',
    'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming'];
  // Postal codes, in the same order as STATES
  const CODES = 'AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'.split(' ');
  const keyOf = name => name.toLowerCase().replace(/ /g, '');
  const NAME_BY_KEY = new Map(STATES.map(name => [keyOf(name), name]));
  const CODE_BY_KEY = new Map(STATES.map((name, i) => [keyOf(name), CODES[i]]));
  const stateName = key => NAME_BY_KEY.get(key) || key.charAt(0).toUpperCase() + key.slice(1);

  return { STATES, CODES, keyOf, NAME_BY_KEY, CODE_BY_KEY, stateName };
});
