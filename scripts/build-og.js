// Draws web/public/og.png, the preview image for links to the site.
//   node scripts/build-og.js
const Path = require('path');
const sharp = require('sharp');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="#f1e7d0"/>
  <rect x="60" y="150" width="1080" height="250" rx="28" fill="#00684a"/>
  <rect x="76" y="166" width="1048" height="218" rx="20" fill="none" stroke="#fff" stroke-width="6"/>
  <text x="600" y="300" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-weight="900" font-size="120" fill="#fff">Classic Traffic</text>
  <text x="600" y="356" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-weight="700" font-size="34" fill="#fff">Postcards from the side of the road</text>
  <rect x="60" y="450" width="1080" height="100" rx="12" fill="#0b0b0b" stroke="#3b3b3b" stroke-width="8"/>
  <text x="600" y="518" text-anchor="middle" font-family="Courier, monospace" font-weight="700" font-size="44" fill="#ffb000">TRAFFIC CAMERAS IN ALL 50 STATES</text>
  <circle cx="600" cy="90" r="34" fill="#c8372d" stroke="#fff" stroke-width="6"/>
</svg>`;

sharp(Buffer.from(svg)).png().toFile(Path.join(__dirname, '..', 'web', 'public', 'og.png'))
  .then(() => console.log('Wrote web/public/og.png'));
