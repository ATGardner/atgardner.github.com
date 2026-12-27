// Checks that every internal link and picture in dist/ exists.
// Run after npm run build: npm run links
import fs from 'node:fs';
import path from 'node:path';

const files = fs
  .readdirSync('dist', {recursive: true})
  .map((name) => `/${name.split(path.sep).join('/')}`);
const exists = new Set(files);
const broken = new Set();
let count = 0;
for (const file of files.filter((name) => name.endsWith('.html'))) {
  const html = fs.readFileSync(`dist${file}`, 'utf8');
  for (const [, url] of html.matchAll(/ (?:href|src)="(\/(?!\/)[^"]*)"/g)) {
    count += 1;
    const target = decodeURI(url.replace(/[?#].*$/, ''));
    if (!exists.has(target.endsWith('/') ? `${target}index.html` : target)) {
      broken.add(`${file} links to missing ${url}`);
    }
  }
}
console.log(`${count} internal links checked, ${broken.size} broken.`);
for (const line of broken) console.log(line);
process.exitCode = broken.size ? 1 : 0;
