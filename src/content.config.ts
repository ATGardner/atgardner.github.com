import {defineCollection} from 'astro:content';
import {glob} from 'astro/loaders';
import {z} from 'astro/zod';

const permalink = z.string().regex(/^\/.+\.html$/);

const posts = defineCollection({
  loader: glob({pattern: '*/index.{md,mdx}', base: './src/content/posts'}),
  schema: ({image}) =>
    z.looseObject({
      title: z.string(),
      // Kept as text: its first 10 characters are the post's day, in the
      // timezone it was written in. A Date object would lose that.
      date: z.iso.datetime({offset: true}),
      permalink,
      author: z.string().optional(),
      tags: z.array(z.coerce.string()).default([]),
      thumbnail: z.union([z.url(), image()]).optional(),
      start: z.number().optional(),
      end: z.number().optional(),
    }),
});

const pages = defineCollection({
  loader: glob({pattern: '*/index.{md,mdx}', base: './src/content/pages'}),
  schema: z.object({
    title: z.string(),
    permalink,
    rtl: z.boolean().default(false),
  }),
});

export const collections = {posts, pages};
