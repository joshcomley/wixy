# wixy — engine repo

Private live calls: [`spec/server-chat/04-voice-calls.md`](spec/server-chat/04-voice-calls.md),
[`docs/ai/livechat.md`](docs/ai/livechat.md), Inv 55. Route
`/api/admin/server/calls/ws` independently enforces Access + unlock/grant authorization.
`livechat/call_broker.py`/`call_protocol.py` and `routes_livechat_calls.py` are memory-only;
`admin-ui/src/server/call/` owns bounded AudioWorklet audio. A connected/muted call pauses
idle lock; every actual lock/detach ends it. No recording, transcription or call history.

Self-hosted CMS engine for `ca.cinnamons.uk` (Cottage Aesthetics), deployed and serving
production. The full build spec lives in `spec/` (read `spec/README.md` first) — it is
authoritative and decided; this file is quick orientation, not a substitute. The
**operator manual is [`docs/ai/`](docs/ai/architecture.md)** (start there for the mental
model, then the per-subsystem deep-dives and [invariants](docs/ai/invariants.md)) — `spec/`
is the decided intent, `docs/ai/` is the code reality + how to work. The INDEPENDENCE phase
(make her whole web presence run on her own accounts, dual-control with Josh's dev lane) is
specified in `spec/independence/` (read `spec/independence/README.md` first) — same
authority, layered on top of the base spec where it's silent.

**Status:** the v1 build is complete and deployed — all 13 milestones + the Uxer admin-UI
adoption shipped (50 `decisions/` entries; live at `ca.cinnamons.uk`). The
[`spec/independence/`](spec/independence/README.md) phase (owner-controlled infra, MIT fork,
pluggable AI, HTML setup guide) is now **in progress** — see `spec/independence/
09-work-plan.md` for milestone status.

## What's here

- `builder/` — pure Python library: parse templates, resolve `data-wx-*` bindings,
  build/validate/serve. No server imports. Importable standalone (the site repo's CI
  installs just this).
- `wixy_server/` — FastAPI app: public serving, `/admin` + `/api/admin/*`, draft overlay,
  publish pipeline, cmd-powered AI chat proxy. Imports `builder`.
- `admin-ui/` — admin shell + panels (strict TS, esbuild, no framework) → bundles into
  `wixy_server/static/admin/` (committed; CI checks for drift).
- `editor/` — the overlay injected into the live preview iframe (strict TS, esbuild) →
  bundles into `wixy_server/static/editor/`.
- `wixy_server/livechat/cookout_ingredient_images.json` + `cookout_catalogue.json` — the Cookout picture **manifest** (pins one immutable pack of ingredient pictures kept OUTSIDE git, by sha256; the pictures are not in this repo — Inv 60, `docs/ai/livechat.md` §24.3, `docs/ai/runbook.md`) and the ingredient **catalogue** (`what`, `visual`, `facts`); both may legitimately be empty, in which case the game shows emoji tiles.
- `wixy_server/adventure_public/` + `routes_adventure_public.py` — the PUBLIC, no-login Adventure Time (`WIXY_ADVENTURE_PUBLIC_HOST`, off by default): a host gate that confines that host to the public routes (Inv 61), the per-destination pack cache `public.db`, the research and Commons-only picture jobs, rate limits (`docs/ai/adventure-public.md`, spec `spec/adventure-public/`).
- `e2e/` — Playwright end-to-end flows against a local full stack (spec/08 §2).
- `projects/*.json` — per-site project registry (repo URL, domain, media limits);
  overridable per-deployment via `WIXY_SITE_REPO`/`WIXY_DOMAIN`/`WIXY_INDEXABLE` env
  vars (`wixy_server/registry.py`, spec/independence/01 §2.2).
- `deploy/standalone/` — the portable Docker deployment target (spec/independence/03);
  the fleet's own blue/green Slots deploy at the repo root is untouched by this.
- `guide/` — the independence-phase HTML guide for the site owner (spec/independence/07).
- `spec/` — the full, decided build specification (00–09).
- `spec/independence/` — the independence-phase specification (00–09 + README);
  layered on top of the base spec, same "decided, implement faithfully" authority.
- `docs/` — brief + design blueprint for the driving customer, Cottage Aesthetics.
- `decisions/` — architecture decision log (`NNNNN-slug/{title,decision}.md`).
- `todos/` — persistent per-workspace task lists (survive handovers).

The private chat's **Mutual reveal** uses GET and POST `/api/admin/server/mutual`.
See [contracts](docs/ai/contracts.md), [livechat](docs/ai/livechat.md#mutual-reveal)
and Inv 62.

The private unread voice list uses POST `/api/admin/server/voice-heard`,
the history snapshot and a separate stream cursor. See
[contracts](docs/ai/contracts.md) and [livechat](docs/ai/livechat.md#unheard-voice-notes).

## Persisted store schemas

| Store | Tables / purpose |
|---|---|
| `wixy_server/livechat/store.py` (`server.db`, schema version = `_LATEST_SCHEMA_VERSION`) | `messages` (incl. `reply_to_seq`, nullable self-referencing, `ON DELETE SET NULL`, for reply-to-a-message — Inv 51, the reply stores only the quoted seq, never a copy, plus `reply_quote_start`/`reply_quote_end` (schema v27), code point positions in the target's text for a reply to part of it; and view-once columns `view_once_s`, `view_tease`, `view_claim_id`, `view_claimed_at`, `view_claim_email` — Inv 52), `attachments` (incl. `view_once_renditions`; schema v25 adds `voice_gaps` on `uploads` and `attachments` — a voice note's microphone-dropout ranges as compact JSON `[[startMs,endMs],...]`, `uploads.voice_gaps` following the recording slice by slice and `attachments.voice_gaps` written only at promotion (`create_attachment_from_upload` / `end_live`); schema v23 adds `live_state` — `recording`/`paused` for a voice note still being recorded and heard live, presented as status `live` while the column stays `processing`; spec/server-chat/07, decisions/00212, Inv 59), `events`, `uploads` (schema v22 adds `live`/`device_id`/`last_chunk_at`/`duration_ms` for live voice uploads — a recording uploaded slice by slice while it is made; the janitor's stale clock is `COALESCE(last_chunk_at, created_at)`; spec/server-chat/06), `push_subscriptions`, `reactions` (cascades on message delete, Inv 49); `messages.canvas` (schema v14, a blank drawing-surface message), `voice_heard` (schema v29, private account markers cascading on attachment delete), `attachment_transcripts` (a voice note's opt-in transcript, `ON DELETE CASCADE`), `device_grants` (per-device "keep unlocked" credentials, Inv 48), `drawings`/`drawing_strokes` (the pen tool, one row per stroke, both cascade on the anchor message's delete — Inv 53), `mutual_reveals` (v26, one pending pair, v28 adds nullable `title`, cascades with its message, Inv 62), `wyr_rounds.reveal_deadline` (schema v17, temporary two-player Reveal window, cascades with the round), `adv_rounds`/`adv_rejected`/`adv_settings` (schema v20, the Adventure Time globe game: a round keyed by its anchor message and cascading with it, holding both spins, the landing, the roulettes and the researched holiday pack and its picture job (`images`, `pictures`: the slot map onto ordinary photo attachments on the anchor message, fetched by the server through `livechat/safe_fetch.py`; `images_started_at`/`images_tries` make a pending wait self-healing); the never-again list of rejected destination ids, which survives a message delete but not a wipe; and the shared include-advised-places preference, which a wipe leaves alone — Inv 56), `cookout_rounds`/`cookout_turns`/`cookout_recipes`/`cookout_generations` (schema v21 — the one Cookout schema, twists included, keyed by `generation`; schema v24 adds `cookout_rounds.mode`, the game mode, default `'classic'`, no CHECK, and re-settles the live-voice columns for a database the Cookout branch stamped 22; `cookout_generations` holds the superseded dish sets after a rescue swap; the Cookout ingredient-picking game: a round keyed by its anchor message and cascading with it, holding the two seats, the shuffled role order and the three dishes and their picture job (`images`, `pictures`, `images_generation` fencing); one row per turn with every pair dealt as an immutable snapshot; one row per "Bank this" recipe, the Recipe book being the rows in state `banked` — Inv 57); `deleted_storage`, `pending_wipe_cleanup`, `pending_scrub`; the last three are private erasure-recovery state (ids and tokens only), not chat-visible tombstones. See [`docs/ai/livechat.md`](docs/ai/livechat.md). |
| `wixy_server/adventure_public/store.py` (`Storage/<project>/adventure-public/public.db`, schema version table `schema_version` = 1; **never `server.db`**, Inv 61) | `packs` (one row per Adventure Time destination, the cache every public visitor shares: `state` `pending\|ready\|failed`, `run_id`, `pack_json`, `error`, `started_at` (the 24-hour tries window), `tries`, `next_try_at`, `images` `none\|pending\|done\|failed`, `images_started_at`, `images_tries`, `updated_at`, `rev`), `pictures` (`id` random 32 hex, `destination_id` cascading, `slot`, `ordinal`, `width`, `height`, `credit`, `page`, `caption`; the files are `adventure-public/pictures/<id>/full.jpg` + `thumb.jpg`, Wikimedia Commons only). See [`docs/ai/adventure-public.md`](docs/ai/adventure-public.md). |

## Dev commands

Python (interpreter: `pythoncore-3.14`; run `pip install -e ".[server,dev]"` once — the
`server` extra brings FastAPI/uvicorn/etc., needed by `python -m wixy_server`, the
`wixy_server/tests` suite, and `mypy` over `wixy_server/`):

```
ruff check .              # lint
ruff format .             # format
mypy                      # strict type-check (builder/ + wixy_server/)
pytest                    # full suite, -n 4 fixed (never -n auto)
python -m builder --help  # builder CLI: validate / build / serve / parity
python -m wixy_server     # run the server (loopback, WIXY_PORT default 8000; prod 9380)
```

TypeScript (in `admin-ui/` and `editor/` independently):

```
npm ci
npm run typecheck   # tsc --noEmit, strict
npm test            # vitest
npm run build       # esbuild → wixy_server/static/<name>/
```

E2E (`e2e/`, Playwright, headless, against a local full stack):

```
npm ci
npx playwright install --with-deps chromium
npx playwright test
```

## Rules that bind this repo

- The spec (`spec/00`–`09`) is decided — implement it faithfully, don't redesign or
  downscope. Where reality contradicts a cited fact, prefer reality and record a
  `decisions/` entry.
- New Python fully typed, `mypy --strict` green on `builder/` + `wixy_server/`. New TS
  strict (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), no
  framework, self-hosted assets only (no CDN).
- Never call the Anthropic/Claude API directly, anywhere in this engine — all AI
  inference goes through cmd (`spec/06-ai-chat.md`).
- Frontend bundles are committed; CI fails on drift (`git diff --exit-code` after a
  rebuild) — always run `npm run build` after touching `admin-ui/src` or `editor/src`
  and commit the output alongside the source change. On Windows, first make sure the
  working files are LF: a tool that writes CRLF (`git ls-files --eol | grep w/crlf`)
  puts Windows line endings into the `.map` files' embedded source text, and CI's Linux
  rebuild then differs (seen on the Tease rename, PR #284). Convert to LF, rebuild, commit.
- Tests parallelize via pytest-xdist with the fixed `-n 4` cap in `pyproject.toml`'s
  `addopts` — never pass `-n auto`.
- **Every commit message carries a `Release-note:` trailer** (decisions/00112): ONE
  plain-English sentence the site owner can read in the admin's update popup — no
  filenames, no PR numbers, no jargon. If the change has nothing user-visible, write
  exactly `Release-note: General bug fixes and improvements.` This is not optional
  polish: the update popup's "What's new in this version" list is harvested from
  these trailers by `/api/version/notes`, and CI's `release-note` job fails any PR
  with a non-merge commit missing one. A multi-commit PR may repeat the same
  trailer on each commit (the harvest dedupes).
- **Server-chat release-note rule (R14a):** the ONE delivery merge of
  `cmd/workspace-00029` to `main` is a squash with a hand-written body whose only
  `Release-note:` line is exactly `Release-note: Added a Server page showing your website's server status.`
  Never use GitHub's default squash body. After delivery, every commit that
  touches Server chat must use exactly `Release-note: General bug fixes and improvements.`;
  a Server-chat trailer must never name the chat, messages, photos, video, voice, PIN, or
  locking. `routes_version.resolve_release_notes` reads plain `git log --format=%B`, not
  first-parent history, so every commit trailer can reach the owner's update popup.
- Never author code in `D:\Servers\Wixy\` (that's the deployment target, a Slots
  blue/green checkout) — this repo is the source; see the global
  `D:\Servers\CLAUDE.md` worktree-guard rule. Branch here, PR, merge to `main`; Slots
  deploys it.
- Independence-phase milestones 2, 3, 4, 6 and 7 (spec/independence/09-work-plan.md)
  are SECURITY-GATED: open the PR, peer-message the spec author session with the PR
  number + that milestone's review checklist, and merge only after an explicit
  approval reply — never auto-merge those on green CI alone. Milestone 9 additionally
  needs a full Fable acceptance review before the phase is called done.
- Server-chat **voice-note transcription** goes only through cmd's `private=1` mode, and only while
  cmd's `GET /api/transcribe/capabilities` answers `{"private": true}` ([Inv 50](docs/ai/invariants.md),
  decisions/00166). Never send chat audio to cmd's plain `/api/transcribe` — it retains the audio and
  the text where the chat's delete and wipe can never reach them.
- `WIXY_EDITION=standalone` is the one operator-decided exception to the
  no-direct-Anthropic-API rule above (spec/independence/05 §2, milestone 6) — scoped
  to that backend only; the fleet edition (`WIXY_EDITION=fleet`, the default) keeps
  the cmd backend and the rule as stated.

## Documentation map (`docs/ai/`)

The AI operator manual — read the one you need; each uses exact identifiers and links rather
than duplicates. `spec/` is the decided intent; `docs/ai/` is the code reality + how to work.

| File | When to read it |
|---|---|
| [architecture.md](docs/ai/architecture.md) | **Start here** — mental model, data flow, the two-lane state machine, module map |
| [contracts.md](docs/ai/contracts.md) | The HTTP route table + literal response envelopes, error map, SSE + postMessage shapes, fixtures |
| [invariants.md](docs/ai/invariants.md) | The numbered load-bearing rules (+ known exceptions) — check before changing behaviour |
| [glossary.md](docs/ai/glossary.md) | Domain terms + every status machine (publish/chat/checkout) |
| [testing.md](docs/ai/testing.md) | Test matrix, fixtures, how to run (bare `pytest` — the `-n 4` cap is load-bearing) |
| [runbook.md](docs/ai/runbook.md) | Deploy (= merge `main`), rollback, bounce, creds, CI, health |
| [builder.md](docs/ai/builder.md) · [serving-and-overlay.md](docs/ai/serving-and-overlay.md) · [publish-pipeline.md](docs/ai/publish-pipeline.md) · [media.md](docs/ai/media.md) · [editor-and-admin-ui.md](docs/ai/editor-and-admin-ui.md) · [ai-chat.md](docs/ai/ai-chat.md) · [livechat.md](docs/ai/livechat.md) · [adventure-public.md](docs/ai/adventure-public.md) | Per-subsystem deep dives |

When you change a public surface (routes, schema, env vars, an invariant), update the matching
`docs/ai/` file **in the same PR** — this is the doc-maintenance contract below.

<!-- aim:doc-maintenance:start -->
## AI Operator: Documentation Maintenance

This project has documentation maintained by [aim-doc-mcp](https://github.com/joshcomley/Aim.Mcp.Common/tree/main/code/aim-doc-mcp).

**Before committing code changes** that touch the public surface (routes, schema, config, major modules), call `mcp__aim-doc-mcp__doc_rules` to get the canonical rules for this stack and apply the relevant update-mapping. The rules evolve in the MCP server, not here — that's why this block does not duplicate them.

**Periodically, or after large refactors,** ask the user to run `doc` to trigger a full audit sweep (fresh-agent comprehension test + gap-close loop).

**To disable** documentation maintenance for this project, run `doc_disable`. To re-enable, run `doc` again.
<!-- aim:doc-maintenance:end -->
