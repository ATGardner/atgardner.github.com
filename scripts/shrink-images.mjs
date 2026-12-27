// Makes new photos small enough for the repo: at most 2000 pixels on the long
// side, turned the right way up, without metadata such as the GPS position.
// Run before committing a post: npm run images
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const LIMIT = 2000;
const files = fs
  .readdirSync('src/content', {recursive: true})
  .filter((name) => /\.(jpe?g|png|webp)$/i.test(name))
  .map((name) => path.join('src/content', name));

let changed = 0;
for (const file of files) {
  const before = fs.readFileSync(file);
  const {width, height, exif, format} = await sharp(before).metadata();
  if (Math.max(width, height) <= LIMIT && !exif) continue;
  const image = sharp(before)
    .rotate()
    .resize(LIMIT, LIMIT, {fit: 'inside', withoutEnlargement: true});
  const after = await (
    format === 'jpeg' ? image.jpeg({quality: 82, mozjpeg: true}) : image
  ).toBuffer();
  fs.writeFileSync(file, after);
  changed += 1;
  const kb = (bytes) => `${Math.round(bytes.length / 1024)} KB`;
  console.log(`${file}: ${kb(before)} to ${kb(after)}`);
}
console.log(`${changed} of ${files.length} pictures changed.`);
