// The library: the documents marked for the owner (see parseDocument) among the .md and .html files git
// lists in each checkout and worktree, read live (unmerged branches included), plus docs that are never
// committed: each main checkout's docs/local folder and the notes folder for docs about no repo. Lectern
// lists, searches and serves only these; an unmarked document is not found.
//
// URLs: /<repo>/<branch>/<path> for committed docs, /<repo>/~local/<path> for local docs and
// /~notes/<path> for notes. Git forbids "~" in branch names, so neither collides with a branch.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, join, posix, relative, sep } from "node:path";
import { promisify } from "node:util";
import { notesDir, roots } from "./config";
import { type Decision, parseDocument } from "./document";

export interface Worktree {
  dir: string;
  key: string;
  label: string;
  url: string;
  main?: boolean;
  local?: boolean;
  within?: string;
}
export interface Repo {
  name: string;
  dir: string;
  notes?: boolean;
  worktrees: Worktree[];
  local: Worktree;
  // For a docs-only repo, the repo its docs' bare code citations (`src/a.ts:42`) point into, named by
  // a `code: <repo>` line in a .lectern file at its root.
  code?: string;
}
export interface Doc {
  repo: string;
  worktree: Worktree;
  path: string;
  place: string;
  title: string;
  summary: string;
  text: string;
  date: string;
  kind: string;
  mtime: number;
  merged: boolean;
  blob?: string;
  local?: boolean;
  decisions: Decision[];
}
export interface Library {
  at: number;
  repos: Map<string, Repo>;
  docs: Doc[];
}

const run = promisify(execFile);
// The main checkout's folder of uncommitted docs, listed on its own rather than as committed docs.
export const localRoot = "docs/local";
// The kind a document gets when it doesn't declare one, from the first of these folders on its path.
const folders: Record<string, string> = { plans: "plan", research: "research", specs: "spec" };

const hidden = (path: string) => /(^|\/)\./.test(path);
const isDocPath = (path: string) => /\.(md|html)$/.test(path) && !hidden(path) && !path.startsWith(`${localRoot}/`);
const folderKind = (path: string) => {
  const folder = path.split("/").slice(0, -1).find((name) => Object.hasOwn(folders, name));
  return folder ? folders[folder] : "note";
};

const git = async (dir: string, ...args: string[]) => (await run("git", ["-C", dir, ...args], { maxBuffer: 1 << 26 })).stdout;
export const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");
export const docUrl = (doc: Doc) => `${doc.worktree.url}/${encodePath(doc.path)}`;

// Each clone's `git worktree list` finds its worktrees wherever they live, so only the clones
// need to sit under a root. The first repo with a given directory name wins. Each repo also gets its
// main checkout's docs/local folder, and the notes folder, when it exists, becomes the "notes" entry.
async function findRepos() {
  const dirs: string[] = [];
  for (const root of roots) {
    for (const entry of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (entry.isDirectory()) dirs.push(join(root, entry.name));
    }
  }
  const outputs = await Promise.all(
    dirs.map((dir) => access(join(dir, ".git")).then(() => git(dir, "worktree", "list", "--porcelain", "-z"), () => "")),
  );
  const repos = new Map<string, Repo>();
  for (const output of outputs) {
    const records = output.split("\0\0").filter(Boolean).map((record) =>
      Object.fromEntries(record.split("\0").map((field) => [field.split(" ", 1)[0], field.slice(field.indexOf(" ") + 1)])),
    );
    const main = records[0]?.worktree;
    const name = main && basename(main).replace(/\.git$/, "");
    if (!name || repos.has(name)) continue;
    const worktrees = records
      .filter((record) => !("bare" in record) && !("prunable" in record))
      .map((record) => {
        const key = record.branch?.replace("refs/heads/", "") ?? `@${basename(record.worktree)}`;
        return { dir: record.worktree, main: record.worktree === main, key, label: key, url: `/${encodePath(name)}/${encodePath(key)}` };
      });
    const local = { dir: join(main, localRoot), within: main, local: true, key: "~local", label: "local", url: `/${encodePath(name)}/~local` };
    const code = /^code:\s*(\S+)/m.exec(await readFile(join(main, ".lectern"), "utf8").catch(() => ""))?.[1];
    repos.set(name, { name, dir: main, worktrees, local, code });
  }
  if (await stat(notesDir).then((info) => info.isDirectory(), () => false)) {
    const folder = { dir: notesDir, main: true, local: true, key: "~notes", label: "notes", url: "/~notes" };
    repos.set("~notes", { name: "notes", dir: notesDir, notes: true, worktrees: [folder], local: folder });
  }
  return repos;
}

const docBlobs = async (dir: string, commit: string) => {
  const output = await git(dir, "ls-tree", "-r", "-z", commit);
  const entries = output.split("\0").filter(Boolean).map((line) => [line.split("\t")[1], line.split(/[ \t]/)[2]]);
  return new Map(entries.filter(([path]) => isDocPath(path)) as [string, string][]);
};

// The default branch's commit (origin's, else the main checkout's HEAD) and its docs' blob ids.
// Comparing bytes, not just paths, is what marks a merged plan that a branch has since edited as a draft.
async function defaultBranch(dir: string) {
  for (const ref of ["refs/remotes/origin/HEAD", "HEAD"]) {
    const commit = (await git(dir, "rev-parse", "--verify", "-q", `${ref}^{commit}`).catch(() => "")).trim();
    if (commit) return { commit, blobs: await docBlobs(dir, commit) };
  }
  return { commit: undefined, blobs: new Map<string, string>() };
}

// Blob ids where a worktree's branch left the default branch. A file still equal to them came from
// the default branch unchanged, so it isn't the branch's draft even when the default branch has moved on.
async function forkBlobs(dir: string, commit?: string) {
  const base = commit && (await git(dir, "merge-base", "HEAD", commit).catch(() => "")).trim();
  return base ? docBlobs(dir, base) : new Map<string, string>();
}

// A worktree's files, committed or not, minus what .gitignore drops (.env, build output, node_modules).
// Git lists a symlinked folder as one entry, so symlinks are never followed.
const listedFiles = (dir: string, ...paths: string[]) =>
  git(dir, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--deduplicate", "--", ...paths).then((output) => output.split("\0").filter(Boolean), () => []);
const docFiles = async (dir: string) => (await listedFiles(dir, "*.md", "*.html")).filter(isDocPath);

// A folder of uncommitted docs counts only if its real path exists and, for docs/local, stays
// inside the main checkout.
async function flatRoot(folder: Worktree) {
  const [dir, within] = await Promise.all([realpath(folder.dir), folder.within && realpath(folder.within)]).catch(() => []);
  return dir && (!folder.within || dir.startsWith(within + sep)) ? dir : undefined;
}

// Docs in a folder of uncommitted docs (docs/local or notes), subfolders included: no git status, and
// the kind comes from the document.
async function flatDocs(repo: Repo, folder: Worktree) {
  const root = await flatRoot(folder);
  const entries = root ? await readdir(root, { withFileTypes: true, recursive: true }).catch(() => []) : [];
  const docs: Doc[] = [];
  for (const entry of entries) {
    const path = posix.join(...relative(root!, join(entry.parentPath, entry.name)).split(sep));
    if (!entry.isFile() || hidden(path) || !/\.(md|html)$/.test(entry.name)) continue;
    const file = join(root!, path);
    const [content, info] = await Promise.all([readFile(file, "utf8"), stat(file)]).catch(() => []);
    if (!content || !info) continue;
    const { title, kind, summary, text, decisions, listed } = parseDocument(content, entry.name);
    if (!listed) continue;
    const date = /\d{4}-\d{2}-\d{2}/.exec(entry.name)?.[0] ?? new Date(info.mtimeMs).toISOString().slice(0, 10);
    const place = repo.notes ? `notes/${path}` : `${repo.name} · ${localRoot}/${path}`;
    docs.push({ repo: repo.name, worktree: folder, path, place, title: title || entry.name, summary, text, date, kind: kind?.toLowerCase() || "note", mtime: info.mtimeMs, merged: true, local: true, decisions });
  }
  return docs;
}

async function scan(repos: Map<string, Repo>) {
  const docs: Doc[] = [];
  for (const repo of repos.values()) {
    docs.push(...(await flatDocs(repo, repo.local)));
    if (repo.notes) continue;
    const { commit, blobs: merged } = await defaultBranch(repo.dir);
    const algorithm = [...merged.values()][0]?.length === 64 ? "sha256" : "sha1";
    for (const worktree of repo.worktrees) {
      const inherited = await forkBlobs(worktree.dir, commit);
      for (const path of await docFiles(worktree.dir)) {
        const file = join(worktree.dir, path);
        const [content, info] = await Promise.all([readFile(file), lstat(file)]).catch(() => []);
        if (!content || !info?.isFile()) continue;
        const blob = createHash(algorithm).update(`blob ${content.length}\0`).update(content).digest("hex");
        const { title, kind, summary, text, decisions, listed } = parseDocument(content.toString("utf8"), path);
        if (!listed) continue;
        const date = /\d{4}-\d{2}-\d{2}/.exec(path)?.[0] ?? new Date(info.mtimeMs).toISOString().slice(0, 10);
        const doc = { repo: repo.name, worktree, path, place: `${repo.name} · ${worktree.key} · ${path}`, title: title || basename(path), summary, text, date, decisions, blob };
        const isMerged = merged.get(path) === blob || inherited.get(path) === blob;
        docs.push({ ...doc, kind: kind?.toLowerCase() || folderKind(path), mtime: info.mtimeMs, merged: isMerged });
      }
    }
  }
  return docs;
}

// The last scan, refreshed behind the request so pages answer at once. A request that finds nothing,
// like a link to a document saved a moment ago, scans again before it says so.
let snapshot: Library | undefined;
let pending: Promise<Library> | undefined;
const rescan = () =>
  (pending ??= (async () => {
    const repos = await findRepos();
    snapshot = { at: Date.now(), repos, docs: await scan(repos) };
    return snapshot;
  })().finally(() => (pending = undefined)));
export async function library(fresh = false): Promise<Library> {
  const age = snapshot ? Date.now() - snapshot.at : Infinity;
  if (fresh || age > 30_000 || !snapshot) return rescan();
  if (age > 1000) rescan().catch(console.error);
  return snapshot;
}

// A merged document sits in every checkout, some copies behind the default branch; list it once,
// preferring the main checkout's copy.
export function unique(docs: Doc[]) {
  const merged = new Map<string, Doc>();
  for (const doc of docs.filter((doc) => doc.merged)) {
    const key = `${doc.repo}\0${doc.path}`;
    if (!merged.has(key) || doc.worktree.main) merged.set(key, doc);
  }
  return [...merged.values(), ...docs.filter((doc) => !doc.merged)];
}

// The worktree a "<branch>/<path>" tail names; branch names may contain slashes, so the longest match wins.
const worktreeIn = (repo: Repo, tail: string) =>
  repo.worktrees.toSorted((a, b) => b.key.length - a.key.length).find((candidate) => tail === candidate.key || tail.startsWith(`${candidate.key}/`));

// Pages are /<repo>/<branch>/<path> and raw files /raw/<repo>/<branch>/<path>; branch names may
// contain slashes. A link into a removed worktree matches no worktree and no path, but keeps its tail
// for the caller to find the document in the main checkout. Local docs and notes are a path under
// /<repo>/~local or /~notes, subfolders included.
export function route(pathname: string, repos: Map<string, Repo>) {
  const [, name, ...rest] = pathname.split("/");
  const repo = repos.get(name);
  if (repo?.notes || rest[0] === "~local") {
    const file = (repo?.notes ? rest : rest.slice(1)).join("/");
    const valid = /\.(md|html)$/.test(file) && posix.normalize(file) === file && !hidden(file) && !/[\\\0]/.test(file);
    return { repo, worktree: repo?.local, path: valid ? file : undefined, extra: file !== "", tail: file };
  }
  const tail = rest.join("/");
  const worktree = repo && worktreeIn(repo, tail);
  const path = worktree ? tail.slice(worktree.key.length + 1) : "";
  const valid = path !== "" && posix.normalize(path) === path && !hidden(path) && !/[\\\0]/.test(path);
  return { repo, worktree, path: valid ? path : undefined, extra: tail !== (worktree?.key ?? ""), tail };
}

// Serves only regular files inside a folder of local docs, or files git lists in the worktree (so never
// an ignored file like .env, nor one through an ignored symlink) whose real path stays inside it.
export async function resolveFile(worktree: Worktree, path: string) {
  if (worktree.local) {
    const root = await flatRoot(worktree);
    const file = root && (await realpath(join(root, path)).catch(() => undefined));
    if (!file?.startsWith(root + sep)) return undefined;
    return (await stat(file)).isFile() ? { file, directory: false } : undefined;
  }
  if (hidden(path) || !(await listedFiles(worktree.dir, `:(literal)${path}`)).length) return undefined;
  const [root, file] = await Promise.all([realpath(worktree.dir), realpath(join(worktree.dir, path))]).catch(() => []);
  if (!file?.startsWith(root + sep)) return undefined;
  const info = await stat(file);
  return info.isFile() || info.isDirectory() ? { file, directory: info.isDirectory() } : undefined;
}

// A document's file on disk, or a file beside one, from a Lectern URL such as /events?doc= or /raw/. A
// Markdown or HTML file counts only as a document in the library. Retries with a fresh scan.
export async function fileFor(pathname: string) {
  for (const fresh of [false, true]) {
    const { repos, docs } = await library(fresh);
    const { worktree, path } = route(pathname, repos);
    const file = path?.endsWith("/") ? `${path}index.html` : path;
    const known = file && (!/\.(md|html)$/.test(file) || docs.some((doc) => doc.worktree === worktree && doc.path === file));
    const found = worktree && known && (await resolveFile(worktree, file));
    if (found) return found;
  }
  return undefined;
}

// Every file git tracks in a worktree, for source links. Untracked files (.env and the like) never show.
const tracked = new Map<string, { at: number; files: Promise<Set<string>> }>();
export function trackedFiles(dir: string) {
  const cached = tracked.get(dir);
  if (cached && Date.now() - cached.at < 30_000) return cached.files;
  const files = git(dir, "ls-files", "-z").then((output) => new Set(output.split("\0").filter(Boolean)), () => new Set<string>());
  tracked.set(dir, { at: Date.now(), files });
  return files;
}

// A tracked file from a /source/<repo>/<branch>/<path> URL: read-only, and only a regular file whose
// real path stays inside its worktree.
export async function sourceFile(pathname: string) {
  const [, name, ...rest] = pathname.split("/");
  const repo = (await library()).repos.get(name);
  const tail = rest.join("/");
  const worktree = repo && !repo.notes ? worktreeIn(repo, tail) : undefined;
  const path = worktree && tail.slice(worktree.key.length + 1);
  if (!worktree || !path || !(await trackedFiles(worktree.dir)).has(path)) return undefined;
  const [root, file] = await Promise.all([realpath(worktree.dir), realpath(join(worktree.dir, path))]).catch(() => []);
  if (!file?.startsWith(root + sep) || !(await stat(file)).isFile()) return undefined;
  return { repo: repo!, worktree, path, file };
}
