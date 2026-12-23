# lectern

A reading room for the docs agents write. Lectern serves the Markdown and HTML files git lists in your checkouts, worktrees and unmerged branches included, read live from disk, so a plan opens the moment an agent saves it. A doc that differs from the default branch is marked as a draft.

It also serves two kinds of uncommitted docs: each main checkout's `docs/local/` folder, and a notes folder for docs that belong to no repository.

Lectern reads only the docs marked for you, so handoffs between agents stay out of its lists, its search and its links. To mark a Markdown doc, add `audience: owner` to its front matter; to mark an HTML doc, add `<meta name="doc-audience" content="owner">`.

A repository that holds only docs can point its code citations, like `src/app.ts:42`, at the repository with the code. Name that repository in a `.lectern` file at the docs repository's root:

```text
code: app
```

## Run it

Lectern needs Node 24 and pnpm.

```sh
pnpm install
pnpm build
HOST=127.0.0.1 PORT=7777 node ./dist/server/entry.mjs
```

It has no login, so bind it to loopback as above, and put it behind something that controls access, such as `tailscale serve`, to read from another device.

For development, run `pnpm dev`, and `pnpm test` for the unit tests. To turn off Astro's anonymous usage data, run `pnpm astro telemetry disable` once.

## Build with Nix

On x86-64 Linux, build and test the files Git tracks in this checkout with a nixpkgs that provides Node 26 and pnpm 12:

```sh
nix-build -E 'let pkgs = import <nixpkgs> {}; in
  pkgs.callPackage ./nix/package.nix { src = builtins.fetchGit ./.; }'
PORT=7777 ./result/bin/lectern
```

The packaged server defaults to `127.0.0.1`. To use your own flake's nixpkgs, add Lectern as a source input:

```nix
inputs.lectern = {
  url = "github:frangkli/lectern";
  flake = false;
};
```

Pass that input to `pkgs.callPackage "${lectern}/nix/package.nix" { src = lectern; }` in your outputs.

After changing `pnpm-lock.yaml`, set `hash = lib.fakeHash;` in `nix/package.nix` and run the build above. Copy the hash Nix reports under `got:` into `hash` as a quoted string and rebuild.

## Settings

| Variable | Default | What it is |
|---|---|---|
| `LECTERN_ROOTS` | `~/workspace` | Folders holding your clones, separated by `:`. Lectern finds each clone's worktrees wherever they live. |
| `LECTERN_NOTES` | `~/workspace/notes` | The notes folder. |

## URLs

- `/<repo>/<branch>/<path>`: a doc in that branch's checkout, where `<path>` is relative to the repository root.
- `/<repo>/~local/<path>`: a doc in that repository's `docs/local/`.
- `/~notes/<path>`: a note.
- `/raw/…`: the same doc without Lectern around it: an HTML doc as a page, a Markdown doc as its source.

Git doesn't allow `~` in branch names, so these never collide with a branch.
