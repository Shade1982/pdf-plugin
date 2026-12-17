// Generates the extension icons from an inline SVG. Run with `npm run icons`.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = resolve(root, 'public/icons');
mkdirSync(outDir, { recursive: true });
mkdirSync(resolve(root, 'store'), { recursive: true });

const svg = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#d93025"/>
      <stop offset="1" stop-color="#a50e0e"/>
    </linearGradient>
  </defs>
  <rect x="8" y="8" width="112" height="112" rx="24" fill="url(#g)"/>
  <path d="M38 26h34l20 20v56a6 6 0 0 1-6 6H38a6 6 0 0 1-6-6V32a6 6 0 0 1 6-6z" fill="#fff"/>
  <path d="M72 26v20h20z" fill="#f3c2bd"/>
  <rect x="44" y="60" width="40" height="6" rx="3" fill="#d93025"/>
  <rect x="44" y="74" width="40" height="6" rx="3" fill="#d93025"/>
  <rect x="44" y="88" width="26" height="6" rx="3" fill="#d93025"/>
</svg>`;

for (const size of [16, 32, 48, 128, 300]) {
  const png = await sharp(Buffer.from(svg)).resize(size, size).png().toBuffer();
  // 300px is the store logo and is not shipped in the extension itself.
  const dest = size === 300 ? resolve(root, 'store/store-logo-300.png') : resolve(outDir, `icon${size}.png`);
  writeFileSync(dest, png);
  console.log(dest);
}
