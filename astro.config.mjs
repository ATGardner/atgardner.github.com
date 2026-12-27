import {defineConfig} from 'astro/config';
import mdx from '@astrojs/mdx';

export default defineConfig({
  site: 'https://atgardner.github.io',
  integrations: [mdx()],
  // Writes 2016/05/17/slug.html, the same shape of URL that Jekyll used.
  build: {format: 'preserve'},
});
