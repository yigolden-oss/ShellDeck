import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(here, '..', 'public');
const svg = await readFile(path.join(publicDir, 'favicon.svg'));

const theme = '#10141b';

const jobs = [
  { name: 'pwa-192.png', size: 192, paddingRatio: 0, background: null },
  { name: 'pwa-512.png', size: 512, paddingRatio: 0, background: null },
  { name: 'pwa-maskable-512.png', size: 512, paddingRatio: 0.1, background: theme },
  { name: 'apple-touch-icon.png', size: 180, paddingRatio: 0.08, background: theme },
];

for (const job of jobs) {
  const inner = Math.round(job.size * (1 - 2 * job.paddingRatio));
  const padding = Math.round((job.size - inner) / 2);
  const rendered = await sharp(svg, { density: 512 }).resize(inner, inner).png().toBuffer();
  const image = job.background
    ? sharp({
        create: { width: job.size, height: job.size, channels: 4, background: job.background },
      }).composite([{ input: rendered, left: padding, top: padding }])
    : sharp(rendered).resize(job.size, job.size);
  await writeFile(path.join(publicDir, job.name), await image.png().toBuffer(), { mode: 0o644 });
  console.log(`wrote ${job.name}`);
}
