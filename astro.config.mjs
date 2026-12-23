// @ts-check
import { createRequire } from 'node:module';
import { defineConfig, envField, fontProviders } from 'astro/config';

import node from '@astrojs/node';

const require = createRequire(import.meta.url);

// Keep Fontsource's subset order, including Geist's box-drawing symbols. Astro copies the
// locked files at build time and the browser picks the ranges used on each page.
/**
 * @typedef {{style: 'normal' | 'italic', weight: string, unicodeRange: [string, ...string[]], src: [string]}} Variant
 * @param {string} id
 * @param {string} weight
 */
function localFont(id, weight) {
  const pkg = `@fontsource-variable/${id}`;
  const ranges = Object.entries(require(`${pkg}/unicode.json`));
  const variants = ['normal', 'italic'].flatMap(style => ranges.map(([subset, range]) => ({
    style, weight, unicodeRange: range.split(','),
    src: [`${pkg}/files/${id}-${subset}-wght-${style}.woff2`],
  })));
  return { provider: fontProviders.local(), options: { variants: /** @type {[Variant, ...Variant[]]} */ (variants) } };
}

// https://astro.build/config
export default defineConfig({
  // Docs are read from disk on every request, so every page renders on demand.
  output: 'server',
  adapter: node({
    mode: 'standalone'
  }),
  session: false,
  // Links to other pages prerender while the pointer rests on them, so a click shows a finished page.
  prefetch: { prefetchAll: true, defaultStrategy: 'hover' },
  experimental: { clientPrerender: true },
  fonts: [
    { name: 'Hanken Grotesk', cssVariable: '--font-hanken', ...localFont('hanken-grotesk', '100 900') },
    { name: 'Geist Mono', cssVariable: '--font-geist-mono', ...localFont('geist-mono', '400 600'), fallbacks: ['monospace'] },
  ],
  // Read when the server starts, not baked into the build. Astro reads only "secret" variables at run time,
  // so these folder paths use that access even though they aren't secret.
  env: {
    schema: {
      // Folders holding your clones, separated by ":". Default: ~/workspace.
      LECTERN_ROOTS: envField.string({ context: 'server', access: 'secret', optional: true }),
      // The notes folder. Default: ~/workspace/notes.
      LECTERN_NOTES: envField.string({ context: 'server', access: 'secret', optional: true }),
    },
  },
});
