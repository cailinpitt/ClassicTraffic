'use strict';
// Color contrast of the site's palette: 4.5:1 for text, 3:1 for UI parts, in light and dark.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'web', 'public');

const parseHex = hex => {
  let h = hex.replace('#', '');
  if (h.length === 3) h = [...h].map(c => c + c).join('');
  return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16));
};
const toHex = rgb => '#' + rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
const channel = v => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const luminance = hex => { const [r, g, b] = parseHex(hex).map(channel); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** WCAG contrast ratio between two #rrggbb colors */
function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
/** `fg` at the given opacity over `bg` */
const blend = (fg, bg, alpha) => toHex(parseHex(fg).map((v, i) => v * alpha + parseHex(bg)[i] * (1 - alpha)));

/** The :root custom properties in style.css; dark mode's override light's */
function palette(dark) {
  const css = fs.readFileSync(path.join(PUBLIC, 'style.css'), 'utf8');
  const blocks = [...css.matchAll(/:root\s*{([^}]*)}/g)].map(m => m[1]);
  const vars = {};
  for (const block of dark ? blocks : blocks.slice(0, 1)) {
    for (const [, name, value] of block.matchAll(/(--[\w-]+):\s*(#[0-9a-fA-F]{3,8})\b\s*;/g)) vars[name] = value;
  }
  return vars;
}

test('contrastRatio matches known values', () => {
  assert.equal(contrastRatio('#000000', '#ffffff').toFixed(2), '21.00');
  assert.equal(contrastRatio('#777777', '#ffffff').toFixed(2), '4.48');
  assert.equal(contrastRatio('#ffffff', '#ffffff'), 1);
});

test('blend mixes by opacity', () => {
  assert.equal(blend('#000000', '#ffffff', 0.5), '#808080');
});

// Pairs that don't change with the theme: signs, the message board, the monitor card
const FIXED = [
  ['white on green sign', '#ffffff', '#00684a', 4.5],
  ['white on blue sign', '#ffffff', '#1d4f91', 4.5],
  ['white on brown sign', '#ffffff', '#6b4426', 4.5],
  ['yellow on green sign (TV weather)', '#ffcc1f', '#00684a', 4.5],
  ['amber on message board', '#ffb000', '#0b0b0b', 4.5],
  ['amber links on monitor card', '#ffb000', '#1f2023', 4.5],
  ['monitor card text', '#ece6d6', '#1f2023', 4.5],
  ['monitor card meta', '#bdb8a9', '#1f2023', 4.5],
  ['postcard caption', '#26231c', '#fffdf6', 4.5],
  ['postcard small text', '#6a6355', '#fffdf6', 4.5],
  ['map tooltip', '#26231c', '#ffffff', 4.5],
  ['white on dimmed photo label', '#ffffff', blend('#000000', '#ffffff', 0xaa / 255), 4.5],
  ['search result small text', blend('#111111', '#ffffff', 0.7), '#ffffff', 4.5],
  ['search result small text, highlighted', blend('#111111', '#ffd23f', 0.7), '#ffd23f', 4.5],
  ['search input text', '#111111', '#ffffff', 4.5],
  ['focus ring on monitor card', '#ffb000', '#1f2023', 3],
  ['focus ring on TV', '#ffb000', '#000000', 3],
  ['focus ring on green top bar', '#ffcc1f', '#00684a', 3],
];

for (const [label, fg, bg, min] of FIXED) {
  test(`fixed: ${label}`, () => {
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= min, `${label}: ${fg} on ${bg} is ${ratio.toFixed(2)}:1, needs ${min}:1`);
  });
}

// Pairs of [label, foreground var, background var, minimum]
const THEMED = [
  ['text on page', '--fg', '--bg', 4.5],
  ['text on paper', '--fg', '--paper', 4.5],
  ['muted text on page', '--muted', '--bg', 4.5],
  ['muted text on paper', '--muted', '--paper', 4.5],
  ['text on tint', '--fg', '--tint-0', 4.5],
  ['links on page', '--link', '--bg', 4.5],
  ['links on paper', '--link', '--paper', 4.5],
  ['accent text on paper', '--accent', '--paper', 4.5],
  ['accent text on page', '--accent', '--bg', 4.5],
  ['button edge on page', '--edge', '--bg', 3],
  ['button edge on paper', '--edge', '--paper', 3],
  ['focus ring on page', '--focus', '--bg', 3],
  ['focus ring on paper', '--focus', '--paper', 3],
  ['text on accent (trouble headline)', '--on-accent', '--accent', 4.5],
];

for (const dark of [false, true]) {
  const vars = palette(dark);
  const val = v => (v.startsWith('#') ? v : vars[v]);
  for (const [label, fg, bg, min] of THEMED) {
    test(`${dark ? 'dark' : 'light'}: ${label}`, () => {
      assert.ok(val(fg) && val(bg), `${fg} / ${bg} must be defined in style.css`);
      const ratio = contrastRatio(val(fg), val(bg));
      assert.ok(ratio >= min, `${label}: ${val(fg)} on ${val(bg)} is ${ratio.toFixed(2)}:1, needs ${min}:1`);
    });
  }
}

module.exports = { contrastRatio, blend };
