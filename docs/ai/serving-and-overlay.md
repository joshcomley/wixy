# Subsystem: serving, draft overlay & preview

The read side of the server: how the public site is served, how draft edits layer over
published content, how the preview renders, and how the upstream watcher keeps the draft
fresh. The write side (publish/restore) is [publish-pipeline.md](publish-pipeline.md); the
HTTP shapes are [contracts.md](contracts.md). Spec: [`spec/04-server.md`](../../spec/04-server.md)
§3–4, §7 and [`spec/02-content-model.md`](../../spec/02-content-model.md) §8.

## Three read paths over one process

| Path | Route | Source | Editor? | Cache |
|---|---|---|---|---|
| Public (published) | `/`, `/{path}` (`routes_public.py`) | live pointer → `builds/<sha>/` | no | `max-age=300` HTML / `86400` bare assets / `immutable` fingerprinted assets |
| Draft preview | `/admin/preview/{page}.html` (`routes_preview.py`) | checkout ⊕ overlay, rendered live | **yes** | `no-store` |
| Archived version | `/admin/versions/{n}/{path}` (`routes_versions.py`) | a historical build (rebuilt if pruned) | no | — |

## Public serving (`routes_public.py`)

`GET /` + the catch-all `GET /{path:path}` (registered **last** so it never shadows admin/
internal routes). Reads the **atomic live pointer fresh per request** (`load_live_pointer` →
`pointer.build_dir`) — no in-process cache, so a publish takes effect with no restart. Serves
prebuilt static files, path-traversal-guarded (`_resolve_within_build_dir`). Before the first
bootstrap there is no `live.json` → **503 plain text** `"Site not yet published"` (never a
crash). A miss falls back to the build's `404.html`.

**Clean URLs (decisions/00128).** `_resolve_within_build_dir` delegates to `builder.serving.
resolve_site_path` (shared with the dev server, `builder/cli.py:cmd_serve`'s
`_CleanUrlHandler`): the literal path first (`/about.html` → `about.html`, `/` → `index.html`),
and on a miss — only when the request path doesn't end in `/` and its final segment has no
`.` — a retry with `.html` appended (`/about` → `about.html`, `/index` → `index.html` too, a
side effect of the same rule, not special-cased). A trailing slash (`/about/`) or an
already-extensioned miss (a genuinely missing asset) never gets the retry, so both 404 —
reproducing GitHub Pages' own behavior exactly (verified live against a real Pages
deployment: `/about` and `/about.html` both 200, `/about/` 404, no directory listing). There
are deliberately **no redirects** either direction — Pages itself can't redirect, so the
server mirrors Pages rather than diverging from it; the legacy `.html`-suffixed shape keeps
resolving forever. `_cache_control_for` keys off the RESOLVED path's suffix, so it stays
correct automatically regardless of which shape the request used. `page_url` (`builder/
nav.py`) is what the engine *emits* (nav hrefs, canonical/og:url, sitemap `<loc>`) — this
resolver is what it *accepts*, a strictly wider set.

**Fingerprinted public assets (decisions/00130).** `site.css`/`site.js`/`theme.css` are
referenced by every page under a bare, stable filename — served with a 24h cache, so a
browser or CDN edge that fetched one before a publish could keep serving those exact bytes
for up to 24h afterwards (the same class of bug decisions/00069 already fixed for the admin
UI's `/admin/static/*`, and hit in production here the same way: a merged, published fix
looked "unchanged" because the CDN edge cache — not this server — was still serving the
pre-publish bytes). `builder/assetcache.py`'s `fingerprint_asset_references` runs at the end
of `build_site`, once `site.css`/`site.js`/`theme.css`'s final bytes are known: every page's
bare `href="site.css"` / `src="site.js"` / `href="theme.css"` is rewritten in place to
`...?v=<content hash>`. A rebuild that changes an asset's bytes changes its hash, hence its
URL — no cache layer can hold a stale entry for a URL that didn't exist before. `_cache_
control_for` serves `public, max-age=31536000, immutable` only when the request's `?v=`
value is VERIFIED to equal `content_fingerprint(resolved)` (the resolved file's actual
current hash) — presence of `?v=` alone is not sufficient (a mismatched or stale value
falls through to the default; a naive presence-only check would let a stale fingerprint
replayed during a publish's propagation window pin the CURRENT bytes under the OLD URL,
immutably, poisoning it against a future publish that reverts to the old content). A
request for the same asset's bare (or mismatched) URL (only ever a transitional access,
from an HTML page cached in the ≤300s window before it itself revalidates and picks up
the new fingerprinted
references) keeps the unchanged 24h default.

## The live pointer (`live_pointer.py`)

`live.json` = `{sha, version, buildDir}`. `save_live_pointer` writes atomically
(`tempfile.mkstemp` in the same dir + `os.replace`); this is the **only** moment public
serving changes, written solely by the publisher's swap step and by `run_restore`. `load_live_
pointer` returns `None` before anything is published (caller serves 503), and recomputes
`build_dir` from `sha` via `paths.build_dir(sha)` rather than trusting the stored string (one
fewer traversal surface). Every other reader (preview, public, `/api/admin/state`) only reads
it (decisions/00014).

## The draft overlay (`overlay.py`)

The visual editor never writes content files — it accumulates a sparse overlay at
`draft/overlay.json`:
```json
{ "rev": 41, "baseSha": "31fa784…",
  "ops": { "index:hero.title": {"value":"…","ts":"…","by":"editor"},
           "index:treatments.cards": {"value":[…whole array…], …},
           "theme:colors.clay": {"value":"#B26E4A", …} },
  "pages": { "added": [{"slug":"aftercare-tips","fromSlug":"aftercare"}], "deleted": [] } }
```
Key = `<file>:<dotted.path>`, `file ∈ <slug> | "_global" | "theme"`. Written atomically
(`atomic_write_json`) on every accepted PATCH. **Overlay algebra** — all raise
`RevConflictError` on `expected_rev` mismatch and return an overlay at `rev+1` (Inv 9):
`apply_patch` (SetOp writes a key, DiscardOp pops it), `add_page` (seeds a
`<slug>:meta.navLabel` op + a `PageAdd`), `delete_page` (appends to `pages_deleted`),
`discard_all` (empties everything, **still bumps rev**). `by`/`now` are explicit params (never
system clock / hardcoded — restore writes ops programmatically, decisions/00011).

## Merged content (`merged_content.py:merge_overlay`) — load-bearing

Computes `content = checkout ⊕ overlay` and is used by both preview and publish:
1. Deep-copies `page_contents` + `global_content`; `theme_dict = theme_to_dict(theme)` or
   `None`.
2. `pages_added`: seed `page_contents[slug] = deepcopy(page_contents[from_slug])` (content
   only — the template is copied at publish time).
3. Each op: `key.partition(":")` → dispatch to `_global` / `theme` (only if present) / a
   known page slug via `dotted_set`. **Unknown slug → skip** (tolerates a partially-stale
   draft, e.g. a page deleted upstream). Overlay wins per key; un-drafted keys flow through
   from the checkout — so an AI-lane upstream edit shows in the draft (Inv 6).
4. `pages_deleted` is **deliberately not applied here** — deletion takes effect at publish,
   so a staged-for-deletion page keeps rendering in the draft.
5. Returns `dataclasses.replace(source, …)`.

## Item-level visibility (`visible: false`, Inv 28)

A second, independent hidden-content marker alongside `data-wx-if`/`data-wx-hidden`
([invariants.md](invariants.md) Inv 10): a collection item's `visible: false`
(`builder/bindings.py:_expand_list`) is dropped entirely
from a **publish** build, but kept — marked `data-wx-item-hidden="1"` (`ATTR_ITEM_HIDDEN`) — in
**preview**, same asymmetry, same reasoning (the editor needs to reach it; `validate` needs to
still check its bindings). This is a genuinely separate mechanism from `data-wx-if`/
`data-wx-hidden`: `data-wx-if` conditionally renders one bound element/subtree from a page- or
item-scoped boolean expression; `visible` is a per-item convention on a *collection list item's
own object*, with no expression to evaluate — just `item.get("visible") is False`. Both reach
the editor the same way (a preview-mode-only DOM attribute the overlay reads back), but they are
independent: an item can carry `data-wx-if`-bound content internally AND be a hidden collection
item at the same time, and the two markers never collide (`data-wx-hidden` sits on whichever
element carries `data-wx-if`; `data-wx-item-hidden` sits on the item's own root,
`[data-wx-list-item]`).

## Preview render + editor injection (`preview.py`)

`GET /admin/preview/{page}.html` → `render_preview_page`: `build_site_source` +
`load_overlay` + `merge_overlay` → `builder.render_page(mode="preview")`, all under
`tree_lock()`. Injects `editor.js`/`editor.css` (`EDITOR_SCRIPT_PATH`/`EDITOR_STYLESHEET_PATH`
— both content-fingerprinted `?v=<hash>` URLs, decisions/00069) and a
`<script type="application/json" id="wx-bindings">` blob (the page's binding map). If
the watcher's last fetch is older than `preview_staleness_threshold_s` (default 10s) it runs
an on-demand `fetch_once` first so freshly-merged upstream commits surface promptly. Must stay
fast (`no-store`; it's only reloaded on a hard refresh — live edits are DOM-applied
client-side).

## Upstream watcher (`watcher.py`)

`watch_upstream` loops forever (until the lifespan cancels it): `fetch_once` then
`sleep(interval_s=60)` (`sleep` injectable for tests). `fetch_once` keeps `paths.repo`
fast-forwarded to `origin/main` off the request path — but **first checks the publish lock
and no-ops if it's live** (never fast-forwards the tree out from under an in-flight publish).
Lock liveness = mtime age `< _LOCK_STALE_AFTER_S = 600s`, which also **self-heals an orphaned
lock** left by a hard process-kill (Inv 18). Fetch failures — and a non-fast-forward (diverged)
`origin/main`, which `ensure_checkout` raises as a hard `CheckoutError` (Inv 8) — degrade
gracefully **in the watcher**: `fetch_once` records them in `WatcherStatus.last_error` (stale
badge after 5 min), keeps the checkout at its last-good sha, and never forces. (The same non-ff
is *not* softened during a publish — `run_publish`'s `pulling` step propagates it as a hard
`PublishError`, [publish-pipeline.md](publish-pipeline.md).) `/api/admin/state`'s `upstream` block (`aheadOfPublished` + `fetchedAt`) drives the draft
chip and the chat "preview updated" chip.

## Concurrency (`treelock.py`)

One process-wide **re-entrant** `threading.RLock` exposed as `tree_lock()`, guarding the
Storage working tree. Every mutation (`ensure_checkout` fetch+ff, publisher materialize/
commit/reset) and every tree read (state, content, preview) runs in an `anyio.to_thread`
worker, so this gives readers a mutation-consistent snapshot with no async plumbing.
Re-entrant because the publisher holds it across a step that calls `ensure_checkout` (which
re-acquires). Held one step at a time — **never across the multi-second build/verify** (those
read a committed, quiescent tree). It exists to close the 2026-07-19 Edit-button-latch race:
`GET /api/admin/state` computes each page's `editable` as `pages/<slug>.html` existing on disk,
and an unlocked read racing a working-tree mutation (the watcher's fast-forward, or a publish's
materialize/`_reset_hard`) could observe a template mid-replacement, report `editable:false`,
and the shell would cache it. `_build_state` wraps the whole read in `tree_lock()` so a snapshot
never sees a half-replaced tree. Cross-process coordination is the separate `publish.lock` file
+ the single serving process (Inv 18).

## Media serving & staging

Uploads are processed by `media.py` (see [media.md](media.md)) and staged at
`draft/media/<name>`, where the basename `<name>` = `<hash8>-<upload-slug>.<ext>`, served for
preview at `/admin/draft-media/<name>` (the full basename; a `StaticFiles` mount under
`/admin`, so CF-Access-gated). On publish, staged files referenced by the overlay are moved
into the site repo's `images/` and their `{src}` refs rewritten from `/admin/draft-media/<name>`
to `images/<name>` ([publish-pipeline.md](publish-pipeline.md)).

## First-serve bootstrap (`bootstrap.py`)

## Owner notes in preview (`previewOnlyClasses`, decisions/00218 + 00219)

Publish removes every element carrying a `previewOnlyClasses` class (`strip_preview_only`).
Preview keeps them and (`mark_preview_only`) tags each `data-wx-preview-only="1"`, adding
`data-wx-hidden="1"` when its text is empty after bindings. The overlay's `.wx-note-bar` label +
**Mark as done** hang off that attribute, and editor CSS hides `[data-wx-preview-only]
[data-wx-hidden]` outright (display:none) — unlike a `data-wx-if` section, which only dims.
Marking done = the normal text `op` with value `""`.

`bootstrap_if_needed` is the server's own "publish zero" so `ca.cinnamons.uk` serves the site
from first startup, before any human Publish. Idempotent: a no-op once `live.json` exists, or
if the checkout isn't ready / has no pages yet (it silently returns `False` rather than
raising — `except CheckoutError, BuildError:` at line 52, PEP 758, Inv 14). Called from the
app lifespan (right after the watcher's initial fetch) and by `install.py`.
