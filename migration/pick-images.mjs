// Match the missing pictures with your own photos in the browser.
//
//   npm run pick -- "/path/to/a/folder/of/photos"
//
// Shows each missing picture's caption with the photos taken that day. Picking
// one copies it to migration/manual/ under the right name. Your folder is only
// read, never changed. Stop with Ctrl+C at any time; picks are kept.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import {
  findManual,
  listPictures,
  MANIFEST,
  MANUAL,
  readJson,
  readManual,
  safeName,
} from './lib.mjs';

const PORT = 4555;
const PICKS = path.join(MANUAL, '.picks.json');

const folder = process.argv[2]?.replace(/^~(?=$|[/\\])/, os.homedir());
if (!folder || !fs.existsSync(folder)) {
  console.error(
    folder
      ? `There is no folder ${folder}`
      : 'Usage: npm run pick -- "/path/to/a/folder/of/photos"',
  );
  process.exit(1);
}

/** Finds a day such as 2014-07-31 in a file name like 2014-07-31 09.25.47. */
function dateInName(name) {
  const match =
    /(?<!\d)(20\d\d)[-_.]?([01]\d)[-_.]?([0-3]\d)(?:\D{0,3}([0-2]\d)[-_.:]?([0-5]\d)[-_.:]?([0-5]\d))?(?!\d)/.exec(
      name,
    );
  if (!match) return undefined;
  const [, year, month, day, h, m, s] = match;
  return `${year}-${month}-${day}${h ? ` ${h}:${m}:${s}` : ''}`;
}

/** The camera's own date, read from the start of the file. */
async function dateInPhoto(file) {
  try {
    const {exif} = await sharp(file).metadata();
    const dates = exif
      ?.toString('latin1')
      .match(/20\d\d:[01]\d:[0-3]\d [0-2]\d:[0-5]\d:[0-5]\d/g);
    // The earliest one: editing a photo adds a later date.
    return dates?.sort()[0].replace(':', '-').replace(':', '-');
  } catch {
    return undefined;
  }
}

console.log('Reading your photos...');
const files = fs
  .readdirSync(folder, {recursive: true, withFileTypes: true})
  .filter((e) => e.isFile() && /\.(jpe?g|png|webp|gif|tiff?)$/i.test(e.name))
  .map((e) => path.join(e.parentPath, e.name))
  .filter((file) => !path.basename(file).startsWith('.'));
const photos = [];
const queue = [...files];
await Promise.all(
  Array.from({length: 8}, async () => {
    for (let file = queue.pop(); file; file = queue.pop()) {
      const name = path.basename(file);
      const date = dateInName(name) ?? (await dateInPhoto(file));
      photos.push({file, name, date: date ?? ''});
    }
  }),
);
photos.sort((a, b) =>
  `${a.date || '9'}|${a.name}`.localeCompare(`${b.date || '9'}|${b.name}`),
);

const manifest = readJson(MANIFEST, {});
const jobs = [...listPictures().values()].filter(
  ({key, dir}) =>
    !manifest[key] || !fs.existsSync(path.join(dir, manifest[key])),
);
const uses = new Map();
for (const {name} of jobs) uses.set(name, (uses.get(name) ?? 0) + 1);

const picks = readJson(PICKS, {});
const savePicks = () =>
  fs.writeFileSync(PICKS, `${JSON.stringify(picks, null, 2)}\n`);

/** What the page needs to know, worked out afresh for every load. */
function state() {
  const manual = readManual();
  return {
    slots: jobs.map((job, id) => {
      const own = findManual(manual, job);
      const pick = own && picks[job.key]?.file === own ? picks[job.key] : null;
      return {
        id,
        post: job.stem,
        title: job.title,
        caption: job.caption,
        name: job.name,
        // A few names hold the day the picture was taken; else use the post's.
        day: (dateInName(job.name) ?? job.stem).slice(0, 10),
        file: own ?? null,
        locked: Boolean(own && !pick),
        from: pick?.from ?? null,
      };
    }),
    photos: photos.map(({name, date}, id) => ({id, name, date})),
  };
}

function assign(slot, photo) {
  const job = jobs[slot];
  const manual = findManual(readManual(), job);
  const old = picks[job.key];
  if (manual && old?.file !== manual) {
    throw new Error('This one already has a picture that you added yourself.');
  }
  fs.mkdirSync(MANUAL, {recursive: true});
  if (manual) fs.rmSync(path.join(MANUAL, manual));
  delete picks[job.key];
  if (photo !== null) {
    const {file, name} = photos[photo];
    const prefix = uses.get(job.name) > 1 ? `${job.stem}-` : '';
    const base = safeName(prefix + job.name).replace(/\.\w{3,4}$/, '');
    const target = `${base}${path.extname(file).toLowerCase()}`;
    fs.copyFileSync(file, path.join(MANUAL, target));
    picks[job.key] = {file: target, from: name};
  }
  savePicks();
}

const page = fs.readFileSync(new URL('./pick-images.html', import.meta.url));

const server = http.createServer(async (req, res) => {
  const send = (status, type, body) => {
    res.writeHead(status, {'content-type': type, 'cache-control': 'no-store'});
    res.end(body);
  };
  const json = (status, body) =>
    send(status, 'application/json', JSON.stringify(body));
  try {
    // Only this page, on this computer, may use the server.
    if (!/^(localhost|127\.0\.0\.1):\d+$/.test(req.headers.host ?? '')) {
      return json(403, {error: 'Open this page through localhost.'});
    }
    const url = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && url.pathname === '/assign') {
      if (req.headers['content-type'] !== 'application/json') {
        return json(415, {error: 'Expected JSON.'});
      }
      let body = '';
      for await (const chunk of req) body += chunk;
      const {slot, photo} = JSON.parse(body);
      if (!jobs[slot] || (photo !== null && !photos[photo])) {
        return json(400, {error: 'No such picture.'});
      }
      assign(slot, photo);
      return json(200, state());
    }
    if (url.pathname === '/state') return json(200, state());
    if (url.pathname === '/photo') {
      const photo = photos[Number(url.searchParams.get('id'))];
      if (!photo) return json(404, {error: 'No such photo.'});
      const size = url.searchParams.has('large') ? 1600 : 360;
      const bytes = await sharp(photo.file)
        .rotate()
        .resize(size, size, {fit: 'inside', withoutEnlargement: true})
        .jpeg({quality: 78})
        .toBuffer();
      res.writeHead(200, {
        'content-type': 'image/jpeg',
        'cache-control': 'private, max-age=3600',
      });
      return res.end(bytes);
    }
    if (url.pathname === '/') return send(200, 'text/html', page);
    return json(404, {error: 'Not found.'});
  } catch (error) {
    return json(500, {error: error.message});
  }
});

server.on('error', (error) => {
  console.error(
    error.code === 'EADDRINUSE'
      ? 'The picker is already running. Stop the other one first.'
      : error.message,
  );
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  const undated = photos.filter(({date}) => !date).length;
  console.log(
    `${photos.length} photos${undated ? ` (${undated} with no date)` : ''}, ` +
      `${jobs.length} pictures to match.\n\n` +
      `Open http://localhost:${PORT} in your browser. Ctrl+C stops it.`,
  );
});
