// Saves every picture the blog loads from Blogger or Google Photos next to its
// post, then rewrites the posts to use the local files.
//
//   npm run images
//
// Safe to stop and re-run: pictures already saved are skipped. For the ones in
// migration/missing.csv, put your own copy in migration/manual/ under the file
// name in the last column, and run it again.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {
  atSize,
  attributes,
  imageId,
  INCLUDE,
  isRemoteImage,
  MANIFEST,
  readJson,
  readSources,
} from './lib.mjs';

const MANUAL = 'migration/manual';
const MISSING = 'migration/missing.csv';
const WORKERS = 4;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const manifest = readJson(MANIFEST, {});
const jobs = new Map();
for (const {stem, dir, data, body} of readSources()) {
  const urls = [...body.matchAll(INCLUDE)]
    .filter(([, name]) => name === 'image')
    .map(([, , rest]) => attributes(rest).src);
  if (data.thumbnail) urls.push(data.thumbnail);
  for (const url of urls.filter(isRemoteImage)) {
    const key = `${stem}|${imageId(url)}`;
    // Blogger writes the spaces of a camera's file name as plus signs.
    const name = decodeURIComponent(path.basename(imageId(url))).replaceAll(
      '+',
      ' ',
    );
    const job = jobs.get(key) ?? {key, stem, dir, name, urls: []};
    // Prefer https, but keep the address as written: the Wayback Machine may
    // know only that one.
    job.urls.push(url);
    jobs.set(key, job);
  }
}

// Fixed before any download, so names never depend on download order.
const taken = new Map();
for (const job of jobs.values()) {
  const base = job.name
    .replace(/\.\w{3,4}$/, '')
    .replace(/[^\w.-]+/g, '-')
    .toLowerCase();
  const id = `${job.dir}/${base}`;
  const n = (taken.get(id) ?? 0) + 1;
  taken.set(id, n);
  job.base = n === 1 ? base : `${base}-${n}`;
}

const manual = new Map(
  fs.existsSync(MANUAL)
    ? fs
        .readdirSync(MANUAL)
        .map((name) => [name.toLowerCase().replaceAll('+', ' '), name])
    : [],
);

async function get(url, tries = 3) {
  try {
    const res = await fetch(url, {signal: AbortSignal.timeout(60_000)});
    if ((res.status === 429 || res.status >= 500) && tries > 1) {
      await pause(5000);
      return get(url, tries - 1);
    }
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok || !type.startsWith('image/')) return null;
    const bytes = Buffer.from(await res.arrayBuffer());
    const {width, height} = await sharp(bytes).metadata();
    return {bytes, pixels: width * height};
  } catch {
    if (tries <= 1) return null;
    await pause(1000);
    return get(url, tries - 1);
  }
}

// One request at a time, about 4 a second.
let queue = Promise.resolve();
function wayback(url) {
  const lookup = async () => {
    await pause(250);
    try {
      const api = `https://archive.org/wayback/available?url=${encodeURIComponent(url)}`;
      const res = await fetch(api, {signal: AbortSignal.timeout(60_000)});
      const snapshot = (await res.json()).archived_snapshots?.closest;
      if (!snapshot?.available) return null;
      const raw = snapshot.url
        .replace(/^http:/, 'https:')
        .replace(/\/web\/(\d+)\//, '/web/$1id_/');
      return await get(raw);
    } catch {
      return null;
    }
  };
  const result = queue.then(lookup);
  queue = result;
  return result;
}

async function find(job) {
  const own =
    manual.get(job.name.toLowerCase()) ??
    manual.get(`${job.stem}-${job.name}`.toLowerCase());
  if (own) {
    const bytes = fs.readFileSync(path.join(MANUAL, own));
    return {bytes, from: 'manual'};
  }
  const [first] = job.urls;
  const full = [atSize(first, 's0'), atSize(first, 's1600')];
  for (const url of new Set([...full, ...job.urls])) {
    const image = await get(url);
    if (image) return {...image, from: 'live'};
  }
  for (const url of new Set([full[1], ...job.urls, full[0]])) {
    const image = await wayback(url);
    if (image) return {...image, from: 'wayback'};
  }
  return null;
}

async function save(job, bytes) {
  const {format} = await sharp(bytes).metadata();
  const extension = format === 'png' ? 'png' : 'jpg';
  const file = `${job.base}.${extension}`;
  // Dropping metadata also drops the GPS position.
  const image = sharp(bytes)
    .rotate()
    .resize(2000, 2000, {fit: 'inside', withoutEnlargement: true});
  fs.mkdirSync(job.dir, {recursive: true});
  await (
    extension === 'png'
      ? image.png({compressionLevel: 9})
      : image.jpeg({quality: 82, mozjpeg: true})
  ).toFile(path.join(job.dir, file));
  return file;
}

const saveManifest = () =>
  fs.writeFileSync(
    MANIFEST,
    `${JSON.stringify(manifest, Object.keys(manifest).sort(), 2)}\n`,
  );

const todo = [...jobs.values()].filter(({key, dir}) => {
  const file = manifest[key];
  return !file || !fs.existsSync(path.join(dir, file));
});
console.log(`${jobs.size} pictures, ${jobs.size - todo.length} saved already.`);

const counts = {live: 0, wayback: 0, manual: 0};
const missing = [];
const small = [];
let done = 0;
const pending = [...todo];
async function worker() {
  for (let job = pending.shift(); job; job = pending.shift()) {
    try {
      const image = await find(job);
      if (image) {
        manifest[job.key] = await save(job, image.bytes);
        counts[image.from] += 1;
        if (image.bytes.length < 5000 || image.pixels < 300 * 200) {
          small.push(`${job.dir}/${manifest[job.key]}`);
        }
        saveManifest();
      } else {
        missing.push(job);
      }
    } catch (error) {
      missing.push(job);
      console.error(`${job.name}: ${error.message}`);
    }
    done += 1;
    if (done % 25 === 0) console.log(`  ${done} of ${todo.length}`);
  }
}
await Promise.all(Array.from({length: WORKERS}, worker));

if (Object.keys(manifest).length) saveManifest();
const cell = (text) => `"${text.replaceAll('"', '""')}"`;
fs.writeFileSync(
  MISSING,
  `${[
    'post,address,file name to use',
    ...missing.map(({stem, urls, name}) =>
      [stem, urls[0], name].map(cell).join(','),
    ),
  ].join('\n')}\n`,
);

console.log(
  `Saved ${counts.live} live, ${counts.wayback} from the Wayback Machine, ` +
    `${counts.manual} of your own. ${missing.length} missing.`,
);
if (small.length) {
  console.log(`Very small, worth a look:\n${small.join('\n')}`);
}
if (missing.length) console.log(`The missing ones are listed in ${MISSING}.`);

execFileSync(process.execPath, ['migration/convert-posts.mjs'], {
  stdio: 'inherit',
});
