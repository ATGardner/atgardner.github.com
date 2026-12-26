import {getContainerRenderer} from '@astrojs/mdx';
import rss from '@astrojs/rss';
import type {APIContext} from 'astro';
import {experimental_AstroContainer as AstroContainer} from 'astro/container';
import {render} from 'astro:content';
import {loadRenderers} from 'astro:container';
import Figure from '../components/Figure.astro';
import Iframe from '../components/Iframe.astro';
import YouTube from '../components/YouTube.astro';
import {getPosts} from '../lib/posts';
import {SITE} from '../site';

export async function GET(context: APIContext) {
  const site = context.site!;
  const container = await AstroContainer.create({
    renderers: await loadRenderers([getContainerRenderer()]),
  });
  const components = {Figure, Iframe, YouTube};

  const items = [];
  for (const post of (await getPosts()).slice(0, SITE.feedPosts)) {
    const {Content} = await render(post);
    const html = await container.renderToString(Content, {
      props: {components},
    });
    items.push({
      title: post.data.title,
      link: post.data.permalink,
      pubDate: new Date(post.data.date),
      categories: post.data.tags,
      // Feed readers need full addresses. One picture size is enough there.
      content: html
        .replace(/ srcset="[^"]*"/g, '')
        .replace(/ (src|href)="\/(?!\/)/g, ` $1="${site.origin}/`),
    });
  }

  return rss({
    title: SITE.title,
    description: SITE.description,
    site,
    items,
    trailingSlash: false,
  });
}
