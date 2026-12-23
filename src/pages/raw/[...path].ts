// A document on its own, without Lectern's bar: an HTML document as a page, a Markdown one as its source.
import { readFile } from "node:fs/promises";
import type { APIRoute } from "astro";
import { documentHtml, forOwner } from "../../lib/document";
import { fileFor } from "../../lib/library";

export const GET: APIRoute = async ({ url }) => {
  const found = await fileFor(decodeURIComponent(url.pathname).slice(4));
  if (!found) return new Response("Not found", { status: 404 });
  if (found.directory) return new Response(null, { status: 308, headers: { location: `${url.pathname}/` } });
  if (found.file.endsWith(".md")) {
    const source = await readFile(found.file, "utf8");
    if (!forOwner(source, found.file)) return new Response("Not found", { status: 404 });
    return new Response(source, { headers: { "content-type": "text/plain; charset=utf-8" } });
  }
  const rendered = await documentHtml(found.file);
  if (!rendered) return new Response("Not found", { status: 404 });
  return new Response(rendered.html, { headers: { "content-type": "text/html; charset=utf-8" } });
};
