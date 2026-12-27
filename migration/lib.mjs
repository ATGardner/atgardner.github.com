// Shared by the converter and the image script.
import fs from 'node:fs';
import path from 'node:path';
import {parse} from 'yaml';

export const MANIFEST = 'migration/image-manifest.json';
export const MANUAL = 'migration/manual';

/** General posts that keep the (UTC) address Jekyll gave them. */
export const KEEP_UTC = new Set([
  '2013-11-13-hiking-in-desert',
  '2014-01-06-tickets-to-usa',
  '2014-03-07-seam-sealing-my-tent',
  '2014-12-08-my-post-hike-gear-review-big-three-1',
]);

export const readJson = (file, fallback) =>
  fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;

/** Every Markdown source file, with its front matter and body. */
export function readSources() {
  const read = (dir, kind) =>
    fs
      .readdirSync(dir)
      .filter((name) => name.endsWith('.markdown'))
      .sort()
      .map((name) => {
        const text = fs.readFileSync(path.join(dir, name), 'utf8');
        const [, head, body] = text
          .replace(/\r\n/g, '\n')
          .replaceAll('\0', '')
          .match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
        const stem = name.replace(/\.markdown$/, '');
        // A few thumbnails have stray CSS on a second line.
        const data = parse(
          head.replace(/^thumbnail: '(\S+)\n[^'\n]*'$/m, 'thumbnail: $1'),
        );
        return {
          kind,
          stem,
          data,
          body,
          dir: `src/content/${kind}/${stem}`,
        };
      });
  return [...read('_posts', 'posts'), ...read('pages', 'pages')];
}

export const isRemoteImage = (url) =>
  /^https?:\/\/[^/]*(bp\.blogspot|googleusercontent)\.com\//.test(url);

const SIZE = /\/(?:[swh]\d+(?:-[a-z0-9-]+)?)(?=\/[^/]+$)/;

/** The same picture at any size, on any of the host's servers, has one id. */
export const imageId = (url) => new URL(url).pathname.replace(SIZE, '');

/** The file name a person would recognise. Some addresses are encoded twice,
 *  and Blogger writes spaces as plus signs. */
export function pictureName(url) {
  const name = path.posix.basename(imageId(url));
  return decodeURIComponent(decodeURIComponent(name)).replaceAll('+', ' ');
}

/** The address of a picture at a given size: s0 asks for the original. */
export function atSize(url, size) {
  const clean = url.replace(/^http:/, 'https:').replace(SIZE, '');
  return clean.replace(/\/([^/]+)$/, `/${size}/$1`);
}

const ENTITIES = {quot: '"', apos: "'", lt: '<', gt: '>', amp: '&'};
const decode = (text) =>
  text.replace(/&(quot|apos|lt|gt|amp);/g, (_, name) => ENTITIES[name]);

/** Attributes of a Liquid include; values may be wrapped over two lines. */
export function attributes(text) {
  const attrs = {};
  for (const [, key, dq, sq] of text.matchAll(
    /(\w+)=(?:"([^"]*)"|'([^']*)')/g,
  )) {
    attrs[key] = decode((dq ?? sq).replace(/\s*\n\s*/g, ' ').trim());
  }
  return attrs;
}

export const INCLUDE = /\{%\s*include\s+(\w+)\.html\s([\s\S]*?)%\}/g;

/** Every Blogger or Google picture the posts use, by key. */
export function listPictures() {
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
  return jobs;
}

// Windows does not allow some of the characters phones put in file names.
export const safeName = (name) => name.replace(/[<>:"/\\|?*%]/g, '-');
const bare = (name) =>
  safeName(name)
    .replaceAll('+', ' ')
    .toLowerCase()
    .replace(/\.\w{3,4}$/, '');

/** Your own copies, by name without the file type. */
export function readManual() {
  const names = fs.existsSync(MANUAL) ? fs.readdirSync(MANUAL) : [];
  return new Map(names.map((name) => [bare(name), name]));
}

export const findManual = (manual, {name, stem}) =>
  manual.get(bare(`${stem}-${name}`)) ?? manual.get(bare(name));
