import { transformerMetaHighlight, transformerNotationDiff, transformerNotationHighlight } from "@shikijs/transformers";
import { type BundledLanguage, bundledLanguages, getSingletonHighlighter, type Highlighter } from "shiki/bundle/full";
import { escapeHtml } from "./document";

// One highlighter for the server's life, in GitHub's light and dark colours (the kit's code colours).
// Only start Shiki for a supported code block or a source view. The singleton shares concurrent starts.
let highlighter: Highlighter | undefined;
async function prepare(langs: BundledLanguage[]) {
  highlighter = await getSingletonHighlighter({ themes: ["github-light", "github-dark"], langs });
  return highlighter;
}
const known = (lang: string): lang is BundledLanguage => Object.hasOwn(bundledLanguages, lang);

function* languages(source: string) {
  for (const match of source.matchAll(/^[ \t]*(?:```|~~~)[ \t]*([\w+-]+)|class="language-([\w+-]+)"/gm)) {
    const lang = (match[1] ?? match[2]).toLowerCase();
    if (known(lang)) yield lang;
  }
}

// When the index links to code, start the engine while the reader browses. Leave grammars
// to the documents themselves, and skip the work entirely for prose-only libraries.
export function warmHighlighter(docs: { text: string }[]) {
  if (!highlighter && docs.some(({ text }) => !languages(text).next().done)) {
    prepare([]).catch(console.error);
  }
}

// Loads every language a document's code blocks name, so highlighting during the render stays synchronous.
export async function loadLanguages(source: string) {
  const langs = new Set(languages(source));
  if (langs.size) await prepare([...langs]);
}

// A code block as highlighted HTML, or undefined when its language isn't loaded. The info string after
// the language can carry title="…" and line ranges such as {2,4-5}; `// [!code ++]`, `[!code --]` and
// `[!code highlight]` comments mark lines too. A title given separately replaces the info string's.
export function codeBlock(code: string, lang: string, meta = "", title?: string) {
  lang = lang.toLowerCase();
  if (!known(lang) || !highlighter?.getLoadedLanguages().includes(lang)) return undefined;
  const pre = highlighter.codeToHtml(code.replace(/\n$/, ""), {
    lang,
    themes: { light: "github-light", dark: "github-dark" },
    defaultColor: false,
    meta: { __raw: meta },
    transformers: [transformerMetaHighlight(), transformerNotationDiff(), transformerNotationHighlight()],
  });
  const parsed = /\btitle=(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(meta);
  title ??= parsed ? (parsed[1] ?? parsed[2] ?? parsed[3]) : undefined;
  if (title === undefined) return pre;
  return `<figure class="lectern-code"><figcaption>${escapeHtml(title)}</figcaption>${pre}</figure>`;
}

// A whole file as highlighted HTML, each line linkable as #L<n> (lectern.css numbers them). The language comes from
// the extension, or the file name for files like Dockerfile; anything else shows as plain text.
export async function sourceHtml(code: string, name: string) {
  const ext = /\.([\w+-]+)$/.exec(name)?.[1].toLowerCase() ?? name.toLowerCase();
  const lang = known(ext) ? ext : "text";
  const ready = await prepare(lang === "text" ? [] : [lang]);
  return ready.codeToHtml(code.replace(/\n$/, ""), {
    lang,
    themes: { light: "github-light", dark: "github-dark" },
    defaultColor: false,
    transformers: [{
      line(node, line) {
        node.properties.id = `L${line}`;
      },
    }],
  });
}
