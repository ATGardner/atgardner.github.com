// Compares dist/ with what the new site must have. Run after `npm run build`.
import fs from 'node:fs';
import path from 'node:path';
import {readJson} from './lib.mjs';

const files = fs
  .readdirSync('dist', {recursive: true})
  .map((name) => `/${name.split(path.sep).join('/')}`);
const exists = new Set(files);
const has = (url) => exists.has(url.endsWith('/') ? `${url}index.html` : url);

const problems = [];
const permalinks = Object.values(readJson('migration/permalinks.json', {}));
const wanted = permalinks.map((entry) => entry.now ?? entry);
wanted.push('/', '/feed.xml', '/pages/expenses.html', '/pages/gear-list.html');
for (let n = 2; n <= Math.ceil(192 / 5); n += 1) wanted.push(`/page${n}/`);
for (const url of wanted) if (!has(url)) problems.push(`Missing page ${url}`);

let links = 0;
let remote = 0;
for (const file of files.filter((name) => name.endsWith('.html'))) {
  const html = fs.readFileSync(`dist${file}`, 'utf8');
  if (/\{%|\{\{/.test(html)) problems.push(`Leftover Liquid in ${file}`);
  if (/<del>/.test(html)) problems.push(`Struck-out text in ${file}`);
  for (const [, url] of html.matchAll(/ (?:href|src)="([^"]*)"/g)) {
    if (/blogspot\.com\/.*\/[^/]+\.\w+$|googleusercontent/.test(url)) {
      remote += 1;
    }
    if (!/^\/(?!\/)/.test(url)) continue;
    links += 1;
    const target = decodeURI(url.replace(/[?#].*$/, ''));
    if (!has(target)) problems.push(`${file} links to missing ${url}`);
  }
}
console.log(`${wanted.length} addresses and ${links} internal links checked.`);
console.log(`${remote} pictures still load from Blogger or Google.`);
console.log(
  problems.length ? [...new Set(problems)].join('\n') : 'No problems.',
);
process.exitCode = problems.length ? 1 : 0;
