// Converts the Jekyll posts and pages to Astro content folders.
// Safe to re-run: it rebuilds each index file and leaves the images alone.
//   npm run convert                    pictures not saved yet keep their old address
//   npm run convert -- --drop-missing  pictures not saved yet are left out
import fs from 'node:fs';
import path from 'node:path';
import {Document} from 'yaml';
import {
  attributes,
  imageId,
  INCLUDE,
  isRemoteImage,
  KEEP_UTC,
  MANIFEST,
  readJson,
  readSources,
} from './lib.mjs';

const dropMissing = process.argv.includes('--drop-missing');
const manifest = readJson(MANIFEST, {});
const sources = readSources();
const problems = [];
const missing = [];
let moved = 0;

for (const source of sources.filter(({kind}) => kind === 'posts')) {
  const {stem, data} = source;
  const day = stem.slice(0, 10);
  const utc = new Date(data.date).toISOString();
  if (KEEP_UTC.has(stem)) data.date = utc;
  if (data.date.slice(0, 10) !== day && !KEEP_UTC.has(stem)) {
    problems.push(`${stem}: date ${data.date} does not match the file name`);
  }
  const url = (date) =>
    `/${date.slice(0, 10).replaceAll('-', '/')}/${stem.slice(11)}.html`;
  source.permalink = url(data.date);
  source.jekyllUrl = url(utc);
  if (source.permalink !== source.jekyllUrl) moved += 1;
}
for (const source of sources.filter(({kind}) => kind === 'pages')) {
  source.permalink = `/pages/${source.stem}.html`;
  source.jekyllUrl = source.permalink;
}
const permalinks = Object.fromEntries(
  sources.map(({stem, permalink}) => [stem, permalink]),
);

function convert(source) {
  const {kind, stem, dir, data} = source;
  const imports = new Map();
  fs.mkdirSync(dir, {recursive: true});

  // Returns the local file name of a picture, or undefined.
  const localImage = (src) => {
    if (src.startsWith('/assets/images/')) {
      const original = decodeURIComponent(src.slice(1));
      const name = path.basename(original).replace(/\s+/g, '-').toLowerCase();
      if (!fs.existsSync(path.join(dir, name))) {
        fs.copyFileSync(original, path.join(dir, name));
      }
      return name;
    }
    if (!isRemoteImage(src)) return undefined;
    const name = manifest[`${stem}|${imageId(src)}`];
    if (!name) missing.push(`${stem}: ${src}`);
    return name;
  };

  const attr = (name, value) =>
    /["{}&\\<>]/.test(value)
      ? ` ${name}={${JSON.stringify(value)}}`
      : ` ${name}="${value}"`;

  const include = (match, name, rest) => {
    const {src, caption, ...other} = attributes(rest);
    if (name === 'youtubePlayer') {
      const params = other.params ? attr('params', other.params) : '';
      return `<YouTube${attr('id', other.id)}${params} />`;
    }
    if (name === 'iframe') return `<Iframe${attr('src', src)} />`;
    if (name !== 'image') {
      problems.push(`${stem}: unknown include ${match}`);
      return match;
    }
    const file = localImage(src);
    let source = attr('src', src.replace(/^http:/, 'https:'));
    if (file) {
      if (!imports.has(file)) imports.set(file, `img${imports.size + 1}`);
      source = ` src={${imports.get(file)}}`;
    } else if (dropMissing) {
      return `{/* Missing picture: ${src} */}`;
    }
    const text = caption?.replace(/<[^>]+>/g, '').trim();
    return `<Figure${source}${text ? attr('caption', text) : ''}${
      other.class ? attr('class', other.class) : ''
    } />`;
  };

  const link = (match, tag, target) => {
    const key = path.basename(target).replace(/\.(markdown|html)$/, '');
    const url = permalinks[key] ?? (tag === 'link' && `/${target}`);
    if (!url) problems.push(`${stem}: no page for ${match}`);
    return url || match;
  };

  // Escape braces in the text first, while Liquid tags can be told apart.
  let body = source.body
    .replace(/\{\{\s*site\.baseurl\s*\}\}/g, '')
    .replace(/\{%\s*(post_url|link)\s+(\S+)\s*%\}/g, link)
    .replace(/^(\[[^\]]+\]: )\((?=\/)/gm, '$1')
    .replace(/<div id="map-\w+"[^>]*><\/div>\n*/g, '')
    .replace(/<br>/g, '<br />')
    .replace(/^(.+)\n\{: \.small\}$/gm, '<p class="small">$1</p>')
    .replace(
      /^\{: \.eng\}\n\n(```[\s\S]*?\n```)$/gm,
      '<div class="eng">\n\n$1\n\n</div>',
    );
  const parts = [];
  let last = 0;
  const escape = (text) =>
    text.replace(/[{}]|<(?!\/?(?:a|br|div|i|p)\b)/g, '\\$&');
  for (const match of body.matchAll(INCLUDE)) {
    parts.push(escape(body.slice(last, match.index)), include(...match));
    last = match.index + match[0].length;
  }
  parts.push(escape(body.slice(last)));
  body = parts.join('');
  // Give each picture that has a line to itself room to be a block.
  body = body
    .replace(/^(<(?:Figure|Iframe|YouTube) .*\/>)[ \t]*$/gm, '\n$1\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  const front = {title: data.title};
  if (kind === 'posts') {
    const {layout, title, tags, thumbnail, date, ...rest} = data;
    front.date = date;
    front.permalink = source.permalink;
    if (tags?.length) front.tags = tags;
    if (thumbnail) {
      const file = localImage(thumbnail);
      if (file) front.thumbnail = `./${file}`;
      else if (!dropMissing)
        front.thumbnail = thumbnail.replace(/^http:/, 'https:');
    }
    Object.assign(front, rest);
  } else {
    front.permalink = source.permalink;
    if (data.layout === 'hebrew-page') front.rtl = true;
  }

  // Dates must stay quoted: a bare YAML date loses its timezone.
  const yaml = new Document(front);
  for (const key of ['date', 'modified_time']) {
    const node = yaml.get(key, true);
    if (node) node.type = 'QUOTE_SINGLE';
  }

  const isMdx = /<(Figure|Iframe|YouTube) |\{\/\*/.test(body);
  if (!isMdx) body = body.replace(/\\([{}<])/g, '$1');
  const lines = [...imports].map(
    ([file, id]) => `import ${id} from './${file}';`,
  );
  const text = [
    `---\n${yaml.toString({lineWidth: 0})}---`,
    ...(lines.length ? [lines.join('\n')] : []),
    `${body}\n`,
  ].join('\n\n');
  fs.rmSync(path.join(dir, isMdx ? 'index.md' : 'index.mdx'), {force: true});
  fs.writeFileSync(path.join(dir, isMdx ? 'index.mdx' : 'index.md'), text);
}

sources.forEach(convert);

const permalinkList = Object.fromEntries(
  sources.map(({stem, permalink, jekyllUrl}) => [
    stem,
    permalink === jekyllUrl ? permalink : {now: permalink, before: jekyllUrl},
  ]),
);
fs.writeFileSync(
  'migration/permalinks.json',
  `${JSON.stringify(permalinkList, null, 2)}\n`,
);

console.log(
  `Converted ${sources.length} files. ${moved} posts moved back one day.`,
);
console.log(
  `${missing.length} picture references are not saved locally yet${
    dropMissing ? ' and were left out' : ''
  }.`,
);
if (problems.length) {
  console.error(`Problems:\n${problems.join('\n')}`);
  process.exitCode = 1;
}
