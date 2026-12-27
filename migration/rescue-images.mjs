// Saves every picture the blog loads from Blogger or Google Photos next to its
// post, then rewrites the posts to use the local files.
//
//   npm run images
//
// Safe to stop and re-run: pictures already saved are skipped. For the ones in
// migration/missing.html, put your own copy in migration/manual/ under the file
// name shown there (any picture type), and run it again.
//
//   npm run images -- --no-archive     skip the slow Wayback Machine search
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
  pictureName,
  readJson,
  readSources,
} from './lib.mjs';

const MANUAL = 'migration/manual';
const MISSING = 'migration/missing.csv';
const CHECKLIST = 'migration/missing.html';
const useArchive = !process.argv.includes('--no-archive');
const WORKERS = 4;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const manifest = readJson(MANIFEST, {});
const jobs = new Map();
for (const {stem, dir, data, body} of readSources()) {
  const uses = [...body.matchAll(INCLUDE)]
    .filter(([, name]) => name === 'image')
    .map(([, , rest]) => attributes(rest));
  if (data.thumbnail) uses.push({src: data.thumbnail});
  for (const {src: url, caption} of uses.filter(({src}) =>
    isRemoteImage(src),
  )) {
    const key = `${stem}|${imageId(url)}`;
    const name = pictureName(url);
    const job = jobs.get(key) ?? {
      key,
      stem,
      dir,
      name,
      title: data.title,
      caption: '',
      urls: [],
    };
    job.caption ||= caption?.replace(/<[^>]+>/g, '') ?? '';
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

const bare = (name) => name.toLowerCase().replace(/\.\w{3,4}$/, '');
const manual = new Map(
  fs.existsSync(MANUAL)
    ? fs
        .readdirSync(MANUAL)
        .map((name) => [bare(name.replaceAll('+', ' ')), name])
    : [],
);

/** Returns {bytes, pixels}, or {why} when there is no picture. */
async function get(url, tries = 3) {
  let why;
  try {
    const res = await fetch(url, {signal: AbortSignal.timeout(60_000)});
    const type = res.headers.get('content-type') ?? 'no type';
    if (res.ok && type.startsWith('image/')) {
      const bytes = Buffer.from(await res.arrayBuffer());
      const {width, height} = await sharp(bytes).metadata();
      return {bytes, pixels: width * height};
    }
    why = res.ok ? `sent ${type.split(';')[0]}` : `error ${res.status}`;
    if (res.status !== 429 && res.status < 500) return {why};
  } catch (error) {
    why = error.cause?.code ?? error.name;
  }
  if (tries <= 1) return {why};
  await pause(5000);
  return get(url, tries - 1);
}

// The archive is asked for every size of a picture at once, one request at a
// time. If it stops answering, the search is called off instead of reporting
// pictures as absent.
let archiveFailures = 0;
let queue = Promise.resolve();
const archiveDown = () => archiveFailures >= 5;

async function searchArchive(url) {
  if (!useArchive) return {why: 'not searched'};
  if (archiveDown()) return {why: 'archive did not answer'};
  const {host} = new URL(url);
  const folder = imageId(url).replace(/[^/]+$/, '');
  const query = new URL('https://web.archive.org/cdx/search/cdx');
  query.search = new URLSearchParams([
    ['url', `${host}${folder}`],
    ['matchType', 'prefix'],
    ['output', 'json'],
    ['fl', 'timestamp,original,length'],
    ['filter', 'statuscode:200'],
    ['filter', 'mimetype:image/.*'],
    ['limit', '50'],
  ]);
  let rows;
  let why;
  for (let tries = 0; tries < 3 && !rows; tries += 1) {
    await pause(tries ? 20_000 * tries : 1000);
    try {
      const res = await fetch(query, {signal: AbortSignal.timeout(90_000)});
      if (!res.ok) throw new Error(`error ${res.status}`);
      const text = await res.text();
      rows = text.trim() ? JSON.parse(text).slice(1) : [];
    } catch (error) {
      why = error.message;
    }
  }
  if (!rows) {
    archiveFailures += 1;
    return {why: `archive did not answer (${why})`};
  }
  archiveFailures = 0;
  rows.sort((a, b) => Number(b[2]) - Number(a[2]));
  for (const [timestamp, original] of rows.slice(0, 3)) {
    const image = await get(
      `https://web.archive.org/web/${timestamp}id_/${original}`,
    );
    if (image.bytes) return image;
  }
  return {why: rows.length ? 'archived copy is broken' : 'not archived'};
}

function wayback(url) {
  const result = queue.then(() => searchArchive(url));
  queue = result;
  return result;
}

async function find(job) {
  const own =
    manual.get(bare(job.name)) ?? manual.get(bare(`${job.stem}-${job.name}`));
  if (own) {
    const bytes = fs.readFileSync(path.join(MANUAL, own));
    return {bytes, from: 'manual'};
  }
  const [first] = job.urls;
  const sizes = [atSize(first, 's0'), atSize(first, 's1600'), ...job.urls];
  let live;
  for (const url of new Set(sizes)) {
    live = await get(url);
    if (live.bytes) return {...live, from: 'live'};
  }
  const archived = await wayback(first);
  if (archived.bytes) return {...archived, from: 'wayback'};
  job.why = `${live.why}; ${archived.why}`;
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
      job.why = error.message;
      missing.push(job);
      console.error(`${job.name}: ${error.message}`);
    }
    done += 1;
    if (done % 25 === 0) console.log(`  ${done} of ${todo.length}`);
  }
}
await Promise.all(Array.from({length: WORKERS}, worker));

if (Object.keys(manifest).length) saveManifest();
missing.sort((a, b) => a.key.localeCompare(b.key));
const host = ({urls}) =>
  urls[0].includes('googleusercontent') ? 'Google Photos' : 'Blogger';
const cell = (text) => `"${text.replaceAll('"', '""')}"`;
fs.writeFileSync(
  MISSING,
  `${[
    'post,caption,host,why,address,file name to use',
    ...missing.map((job) =>
      [job.stem, job.caption, host(job), job.why, job.urls[0], job.name]
        .map(cell)
        .join(','),
    ),
  ].join('\n')}\n`,
);

const html = (text) =>
  String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('"', '&quot;');
const sections = Object.entries(Object.groupBy(missing, ({stem}) => stem));
fs.writeFileSync(
  CHECKLIST,
  `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="referrer" content="no-referrer">
<meta name="viewport" content="width=device-width">
<title>Missing pictures</title>
<style>
  body { font: 16px/1.5 system-ui; max-width: 900px; margin: 2rem auto; padding: 0 1rem; }
  li { display: flex; gap: 1rem; margin: 0 0 1rem; }
  ul { padding: 0; }
  img { width: 200px; height: 150px; object-fit: contain; background: #ddd; flex: none; }
  code { user-select: all; background: #eee; padding: 0 .3em; }
</style>
<h1>${missing.length} missing pictures</h1>
<p>If a picture shows here, your browser can still open it: click it, then save
it to <b>migration/manual</b> under the name shown. If the box is empty, find
your own copy by date and caption.</p>
${sections
  .map(
    ([
      stem,
      jobs,
    ]) => `<h2>${html(stem.slice(0, 10))}: ${html(jobs[0].title)}</h2>
<ul>
${jobs
  .map(
    (job) =>
      `<li><a href="${html(job.urls[0])}" target="_blank"><img src="${html(job.urls[0])}" alt=""></a>` +
      `<div>${html(job.caption || 'No caption')}<br><code>${html(job.name)}</code><br><small>${html(job.why)}</small></div></li>`,
  )
  .join('\n')}
</ul>`,
  )
  .join('\n')}
</html>
`,
);

console.log(
  `Saved ${counts.live} live, ${counts.wayback} from the Wayback Machine, ` +
    `${counts.manual} of your own. ${missing.length} missing.`,
);
if (small.length) {
  console.log(`Very small, worth a look:\n${small.join('\n')}`);
}
if (missing.length) {
  const reasons = Object.groupBy(missing, (job) => `${host(job)}: ${job.why}`);
  for (const [reason, {length}] of Object.entries(reasons)) {
    console.log(`  ${length} ${reason}`);
  }
  console.log(`Open ${CHECKLIST} in your browser to see them.`);
}

execFileSync(process.execPath, ['migration/convert-posts.mjs'], {
  stdio: 'inherit',
});
