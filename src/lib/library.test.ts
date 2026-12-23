import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { APIContext } from "astro";
import { afterAll, expect, test, vi } from "vitest";

const dir = await mkdtemp(join(tmpdir(), "lectern-library-"));
afterAll(() => rm(dir, { recursive: true }));
const root = join(dir, "repos");
const notes = join(dir, "notes");
vi.doMock("./config", () => ({ roots: [root], notesDir: notes }));
const { docUrl, library, unique } = await import("./library");
const { documentHtml } = await import("./document");
const { GET } = await import("../pages/raw/[...path]");
const { search } = await import("./search");

const owner = "---\naudience: owner\n---\n";
const app = join(root, "app");
const branch = join(dir, "branch");
const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgSign=false", ...args], { cwd: app });

test("concurrent scans keep repository order, local docs, notes and worktree draft status", async () => {
  await mkdir(join(app, "docs/local"), { recursive: true });
  await mkdir(notes, { recursive: true });
  git("init", "-q", "-b", "main");
  await writeFile(join(app, "plan.md"), owner + "# Original");
  await writeFile(join(app, "other.md"), "# Unlisted");
  git("add", ".");
  git("commit", "-qm", "Base");
  git("worktree", "add", "-q", "-b", "feature/topic", branch);
  await writeFile(join(app, "plan.md"), owner + "# Current");
  git("commit", "-qam", "Advance main");
  await writeFile(join(app, "docs/local/local.md"), owner + "# Local");
  await writeFile(join(notes, "note.html"), '<meta name="doc-audience" content="owner"><h1>Note</h1>');

  const [first, second] = await Promise.all([library(true), library(true)]);
  expect(first).toBe(second);
  expect(first.docs.map(docUrl)).toEqual(["/app/~local/local.md", "/app/main/plan.md", "/app/feature/topic/plan.md", "/~notes/note.html"]);
  expect(first.docs.every((doc) => doc.merged)).toBe(true);
  expect(unique(first.docs).map((doc) => doc.title)).toEqual(["Local", "Current", "Note"]);
  expect(search(first.docs, "Unlisted")).toEqual([]);

  await writeFile(join(branch, "plan.md"), owner + "# Revised");
  const next = await library(true);
  expect(search(next.docs, "Revised")[0].doc).toMatchObject({ merged: false, worktree: { key: "feature/topic" } });
});

test.each([
  ["a.md", owner + "# Visible", "# Unlisted"],
  ["b.html", '<meta name="doc-audience" content="owner"><h1>Visible</h1>', "<h1>Unlisted</h1>"],
])("a cached listing cannot expose %s after the audience changes", async (name, before, after) => {
  await mkdir(notes, { recursive: true });
  const file = join(notes, name);
  const raw = () => GET({ url: new URL(`http://127.0.0.1/raw/~notes/${name}`) } as APIContext);
  await writeFile(file, before);
  await library(true);
  expect((await raw()).status).toBe(200);
  await writeFile(file, after);
  expect(await documentHtml(file)).toBeUndefined();
  expect((await raw()).status).toBe(404);
  expect(search((await library(true)).docs, "Unlisted")).toEqual([]);
});
