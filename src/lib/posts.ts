import {getCollection, type CollectionEntry} from 'astro:content';
import type {ImageMetadata} from 'astro';
import {marked} from 'marked';
import {SITE} from '../site';

export type Post = CollectionEntry<'posts'>;

/** All posts, newest first. */
export async function getPosts(): Promise<Post[]> {
  const posts = await getCollection('posts');
  return posts.sort(
    (a, b) => Date.parse(b.data.date) - Date.parse(a.data.date),
  );
}

const pictures = import.meta.glob<{default: ImageMetadata}>(
  '../content/posts/*/*.{jpg,jpeg,png,webp,gif}',
  {eager: true},
);

/** The first picture in a post's text, shown as its thumbnail in lists. */
export function firstPicture(post: Post): ImageMetadata | undefined {
  const body = post.body ?? '';
  // <Figure src={name} /> or ![Alt text](./file.jpg), whichever comes first.
  const use = /<Figure\s[^>]*?src=\{(\w+)\}|!\[[^\]]*\]\(\.\/([^)\s]+)/.exec(
    body,
  );
  if (!use) return undefined;
  const [, name, direct] = use;
  const file =
    direct ??
    new RegExp(`^import ${name} from ['"]\\./(.+)['"]`, 'm').exec(body)?.[1];
  return pictures[`../content/posts/${post.id}/${file}`]?.default;
}

/** "May 17, 2016": the day as written in the post, whatever the timezone. */
export function formatDay(date: string): string {
  return new Date(date.slice(0, 10)).toLocaleDateString('en-US', {
    dateStyle: 'medium',
    timeZone: 'UTC',
  });
}

export function slugify(tag: string): string {
  return tag
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[\u0300-\u036f'’"“”]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');
}

export const tagUrl = (tag: string) => `/tags/${slugify(tag)}/`;

/** Tags grouped by slug, so "Orux" and "orux" share one page. */
export function groupByTag(posts: Post[]) {
  const tags = new Map<string, {name: string; posts: Post[]}>();
  for (const post of posts) {
    for (const name of post.data.tags) {
      const slug = slugify(name);
      const tag = tags.get(slug) ?? {name, posts: []};
      if (!tag.posts.includes(post)) tag.posts.push(post);
      tags.set(slug, tag);
    }
  }
  return tags;
}

/** The first text paragraph of a post, as HTML. */
export function excerptHtml(post: Post): string {
  const body = post.body ?? '';
  const first = body
    .split(/\r?\n\s*\r?\n/)
    .map((block) => block.trim())
    .find((block) => block && !/^(import |<|\[[^\]]+\]:)/.test(block));
  const links = body.match(/^\[[^\]]+\]:.*$/gm) ?? [];
  return marked.parse(`${first ?? ''}\n\n${links.join('\n')}`, {
    async: false,
  });
}

export function excerptText(post: Post): string {
  const text = excerptHtml(post)
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > 160 ? `${text.slice(0, 157)}...` : text;
}

export const pageCount = (posts: Post[]) =>
  Math.ceil(posts.length / SITE.postsPerPage);

export const pageUrl = (n: number) => (n === 1 ? '/' : `/page${n}/`);
