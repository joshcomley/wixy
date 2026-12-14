# Runbook

## Live calls

For an Answer→Call-button reset, refresh/unlock both browsers after a diagnostic
release, read the visible failure notice on each device, and use **Copy call
details**. It copies only the current attempt's bounded technical stages, not
audio/chat data or credentials; clipboard failure shows selectable text instead.
No diagnostic upload is automatic. Safari/iPhone setup candidates resume a
capture-induced suspension only during explicit setup; background/active-call
interruptions still end the call. A controlled reproduction is not affected-device
acceptance: retain the observed phone/browser and actual result separately.

A vanished Transcribe control after temporary unavailability now triggers bounded
GET-only capability rechecks while chat remains attached. Recovery does not retry
or send the note automatically. Private ASR must still advertise `private:true`
immediately before any audio request; never use non-private transcription to
troubleshoot this feature.

Run `python -m wixy_server` with one process; it uses `call_protocol.SERVER_OPTIONS`
to bound WS messages/queues, disable compression and limit graceful shutdown to 2 s.
Alternative launchers must use those same options; plain Uvicorn defaults do not enforce
the call transport bounds. The existing tunnel must support WebSocket upgrades through
Access on `/api/admin/server/calls/ws`; no TURN/router ports are used. Exact allowed
Origin is `https://<configured project.domain>` (development uses explicit loopback).
Do not widen Origin to arbitrary Host/forwarded values or wildcard subdomains.

Restart/redeploy ends calls. Blue/green instances do not share presence: old sockets
must drain/close when the old service stops; participants must reconnect and call again.
Do not interpret a temporary absence across instances as shared call state. Verify
Slots' actual drain and the production hostname upgrade before claiming live acceptance.

Call work has dedicated four-job admission and eight-job refresh executors. A route
timeout/cancel ends audio promptly but cannot kill an already-running synchronous
job. That job keeps its permit until return. Non-daemon jobs can delay interpreter
exit beyond Uvicorn's two-second grace despite `shutdown(wait=False)`. The source
`slots.wixy.yaml` specifies `force_kill_host: true`; verify the actual hard-stop/drain
with a blocked-worker probe before live acceptance. Cancellation alone is not proof
that a database or JWKS thread stopped.

Local proof: `e2e/tests/server-calls.spec.ts` uses two Chromium contexts with synthetic
microphones and real worklets/sockets; checks rendered audio, muted idle pause, forced
main-thread stall, fresh consent, panic teardown and fresh idle countdown. This does not
prove physical mic/speaker echo, phone background behavior, cellular connectivity or
production latency. The linked [review's real-device gate](../../spec/server-chat/voice-call-architecture-review.md#acceptance-and-real-audio-validation)
remains required; never retain conversation audio as test evidence.

Ops, deploy, rollback, and creds for the deployed **`Wixy`** service. Authored intent:
[`spec/07-hosting-deploy.md`](../../spec/07-hosting-deploy.md). The deploy-script bug history
is decisions/00037, 00039, 00040.

> **Never author code in `D:\Servers\Wixy\`** — it's the deployment target (Inv 19). Branch in
> this repo → PR → merge `main`; Slots deploys. Editing a slot is silently overwritten.

## At a glance

| Thing | Value |
|---|---|
| Fleet service | **`Wixy`** (Devfleet-supervised, **not** SCM) |
| Install root | `D:\Servers\Wixy\` (`%AIM_ROOT%\Servers\Wixy`, never `C:\D`) |
| Loopback port | **9380** |
| Public URL | `https://ca.cinnamons.uk` (`/admin*` behind CF Access; `/` public) |
| Health | `curl http://127.0.0.1:9380/healthz` → `{"ready":true}` |
| Version/slot | `GET /api/version` → `{commit:{sha_full}, slot, version}` |
| Logs | `D:\Servers\Wixy\Storage\logs\` |
| Bounce | `POST http://127.0.0.1:9999/restart/Wixy` (Devfleet; never `Start-Service`/NSSM) |
| Devfleet status | `http://127.0.0.1:9999/status` (the signal of record) |

## Deploy = merge to `main`

Standard Slots blue/green (modeled on Loom). `slots.wixy.yaml` declares the consumer
(`install_root: D:\Servers\Wixy`, `layout: blue_green`, `branch: main`,
`poll_interval_secs: 30`; service `Wixy`, `restart_strategy: nssm_restart`,
`force_kill_host: true`, `port: 9380`; build steps `_pip_install_venv` + `_testclient_validate`;
smoke probes `GET /healthz`==200 and `GET /api/version` with `commit.sha_full` matching the
deployed sha — the **anti-stale gate**). The consumer is registered in
`D:\Servers\Slots\Storage\config\consumers.json`.

Flow: merge wixy `main` → within ~30s Slots fetches + hard-resets the **inactive** slot to
`origin/main`, builds its `.venv`, smoke-probes it, flips `active.txt`, restarts `Wixy` via
Devfleet. No manual step. Force an immediate cycle:
`POST http://127.0.0.1:9270/api/actions/poke/wixy` (a 403 "no HMAC secret" is normal;
404 means Slots didn't load the consumer). **Site publishes do NOT ride this path** — they're
Wixy's own pipeline ([publish-pipeline.md](publish-pipeline.md)) and survive engine swaps
because builds live in `Storage\`.

`deploy.py` hooks (Slots imports them from the inactive slot): `pre_validate` (fetch +
hard-reset; raises `DeployError` = graceful-skip on "nothing to deploy" / already-attempted
sha); `_pip_install_venv` (build `<slot>/.venv.new` fresh, then `_atomic_swap_dir` — **never**
in-place rmtree, Inv 21); `_testclient_validate` (boot the app with `WIXY_DEV_NO_AUTH=1` and
assert `/healthz`==200); `post_swap` (mirror `launcher.py`+`deploy.py` to the install root);
`post_restart` (health probe, `fn(ctx)` arity — Inv 21). `DeployError` (graceful-skip) is
rigorously distinct from `BuildStepError` (a real failure) so a build error is never silently
swallowed.

`launcher.py` (the Devfleet entrypoint, argv never changes) reads `active.txt`, sets env
(`WIXY_PORT=9380`, `WIXY_ENV=prod`, `WIXY_SLOT`, UTF-8 trio), `chdir`s to the active slot, and
runs its venv's `python -m wixy_server` as a **blocking `subprocess.run`** (never `os.execv` —
Inv 21).

## First install (`install.py`, idempotent)

Creates `Slots\{blue,green}` + `Storage\`, clones the engine into both slots, builds both
venvs (pythoncore-3.14 → `requirements.txt` → `pip install --no-deps .`), writes
`active.txt=blue`, mirrors `launcher.py`/`deploy.py` to root, seeds `Storage\.env` (copying
CF_* from `D:\Servers\Loom\.env`), clones the **site repo** to `Storage\projects\ca\repo`, and
**bootstraps serving** (builds `origin/main` HEAD → `builds\<sha>\`, writes `live.json` v0).
It prints — but does not perform — the Devfleet/Slots/Cloudflare registration follow-ups. Flags
`--wixy-repo-url`, `--skip-venv`.

## Cookout game modes: switching a mode on, and the rollback rule

A v21 server process accepts a database at a higher schema version and ignores `cookout_rounds.mode`;
handed a Toasted sandwich round it commits wrong writes (spec 09c §5.6). So a non-Classic round must
never exist while an older process can reach the database.

- **Setting:** `WIXY_COOKOUT_MODES` in `Storage\.env` (comma-separated non-Classic mode ids that may
  be *created*; absent/empty = Classic only; an unknown id is ignored with a warning; Classic can
  never be switched off; rounds of a loaded mode that already exist keep working if it is cleared).
  Standalone edition: set it in the container environment.
- **Release with it absent**, let Slots deploy, and wait until no process runs from the previous slot.
- **Then, on the hub**, from the canonical clone or a worktree (NEVER a Wixy slot, whose venv has no `psutil`), the
  delivery coordinator runs it with the hub's Python (`%LOCALAPPDATA%\Python\pythoncore-3.14-64\python.exe`):
  `python tooling/cookout/activate_modes.py --enable toastie` (no token: it reads the loopback-only `GET /internal/cookout/modes`, because the in-app unlock token needs the PIN entered in the operator's browser, which no agent can do). It refuses
  (non-zero, nothing changed) unless Devfleet shows Wixy running, the active slot's `store.py` is
  schema >= 24, the live database's `user_version` is >= 24, no process runs from the OTHER slot (this check fails
  closed: it needs `psutil` from the `dev` extra and refuses if the process list or any python/wixy process's
  working directory cannot be read) and `GET /internal/cookout/modes` answers; it prints every check, writes the setting atomically (a temp file in the same directory, fsynced, then `os.replace`d, so an interruption
  leaves the old `.env` whole; the previous file is kept as `.env.bak`; other `.env` lines kept
  byte for byte), restarts Wixy in place (`POST :9999/restart/Wixy`) and verifies `/internal/cookout/modes` now lists
  the mode. `--disable toastie` removes it the same way (no checks needed).
- **Rollback:** run `python tooling/cookout/activate_modes.py --check-rollback <commit>` FIRST. Never
  roll back to a commit below schema 24 while a non-Classic round exists; targets must be v24-or-later.

## Rollback

- **Site content**: use **Restore** in the admin History panel (or `POST /api/admin/restore
  {version}`) — flips the live pointer instantly to a past version's build; nothing is
  committed until the owner next publishes. This is the owner-facing, always-available path.
- **Cookout game modes first:** before ANY Wixy rollback (a revert, `deploy.py --rollback`, a slot swap back) run `python tooling/cookout/activate_modes.py --check-rollback <commit>` for the target (§ "Cookout game modes" above). Never roll back to a schema-21 commit while a non-Classic Cookout round exists: a v21 process mis-handles it and writes wrongly.
- **Engine**: revert the offending merge on `main` (Slots redeploys the reverted state) — or,
  on the box, `python deploy.py --rollback` swaps `active.txt` back to the previous slot. The
  previous slot's build is still intact until the next successful deploy overwrites it.

## Project registry (`projects/ca.json`)

One in-repo, code-reviewed JSON file per site (`builder/config.py:load_project_config`; loaded
at startup, one project in v1 but nothing assumes it — Inv 1):

| Field | Value (ca) | Meaning |
|---|---|---|
| `slug` | `"ca"` | project id; keys all Storage paths (`Storage/projects/<slug>/`) |
| `name` | `"Cottage Aesthetics"` | display name |
| `repo` | `…/cottage-aesthetics-preview.git` | the **site** repo cloned into `Storage/projects/<slug>/repo` |
| `defaultBranch` | `"main"` | branch the checkout tracks (fetch/ff-only) |
| `cmdProject` | `"cottage-aesthetics-preview"` | the cmd clone dir for the AI chat lane (which cmd project, not host) |
| `domain` | `"ca.cinnamons.uk"` | used in `<head>` OG/canonical + sitemap |
| `locale` | `"en-GB"` | site locale |
| `indexable` | `false` | gates `robots.txt`/`noindex`/`sitemap.xml` (build-time) plus the live `X-Robots-Tag: noindex` response header (request-time, Inv 37) on `/images/*` and the exact endpoints `/api/version` and `/api/version/notes` — never a broader `/api/version*` prefix; stays `false` permanently for this staging/admin host — the public canonical builds with a CLI `--indexable true` override instead (see "Public site: GitHub Pages custom domain" below) |
| `media` | `{maxLongSidePx: 2000, jpegQuality: 85}` | the upload downscale/re-encode limits ([media.md](media.md)) |
| `previewOnlyClasses` | `["draft-flag"]` | class names of notes for the owner ("review this before launch"): kept in the editor preview, **removed from every published build** (decisions/00218) |

## Config & secrets

- **Env vars** (runtime, in `Storage\.env` unless noted): `WIXY_PORT`, `WIXY_ENV`,
  `WIXY_STORAGE_ROOT` (env-only, chicken/egg), `WIXY_SLOT` (set by launcher), `WIXY_DEV_NO_AUTH`
  (dev/test bypass — refuses to start if set while `WIXY_ENV=prod`, Inv 12),
  `WIXY_CF_TEAM_DOMAIN` + `WIXY_CF_ACCESS_AUD` (consumed by the JWT middleware),
  `WIXY_ADVENTURE_PUBLIC_HOST` (the public Adventure Time host; off when empty — see
  [Public Adventure Time](#public-adventure-time-at-adventurecinnamonsuk-workspace-00065-inv-61-decisions00216)).
  `.env` values are overridden by process env.
- **CF Access**: `/admin*` + `/api/admin*` sit behind a **dedicated, isolated** Access app
  (`Wixy Admin (Cottage Aesthetics)`), scoped to only `ca.cinnamons.uk/admin` +
  `/api/admin` — the public `/` has no Access. Its AUD differs from every other fleet app's, so
  a session for another app cannot open this admin. Provisioned by
  `tooling/provision_ca_cloudflare.py` (elevated, via the admin gate).
- **CF_* provisioning creds** (`CF_API_TOKEN`, `CF_ACCESS_TOKEN`, `CF_ZONE_ID`,
  `CF_ACCOUNT_ID`, `CF_TUNNEL_ID`) live in `D:\Servers\Loom\.env`, copied into `Storage\.env`
  by install; used **only** by the provisioning tool, never read by the running server.
  Cloudflare constants: zone `cinnamons.uk`=`fceebc59…`, account=`39cb5b14…`,
  tunnel=`d5e53534-66c0-4076-a695-3841826aa76f`.
- **Git auth**: the sentinel clone URL `https://x-access-token@github.com/joshcomley/wixy.git`
  (fleet askpass). Every git subprocess passes `-c credential.helper=` + a 60s timeout.

## Public Adventure Time at `adventure.cinnamons.uk` (workspace 00065, Inv 61, decisions/00216)

The public, no-login Adventure Time is served by the **same wixy process** as `ca.cinnamons.uk`, on its own
hostname, behind a host gate (`docs/ai/adventure-public.md`). It is **off unless configured**:

- **Env var** (`Storage\.env`, fleet edition only; the standalone edition refuses to start with it set):
  `WIXY_ADVENTURE_PUBLIC_HOST=adventure.cinnamons.uk` — a bare, lower-case host name (no scheme, port or path).
  Unset/empty = the gate and the public routes do not exist. Changing it needs a restart
  (`POST http://127.0.0.1:9999/restart/Wixy`).
- **Hosting.** `adventure.cinnamons.uk` → the hub's cloudflared ingress → `http://127.0.0.1:9380` (the same origin
  as `ca.cinnamons.uk`; the gate tells them apart by `Host`, which cloudflared preserves). DNS via
  `cloudflared tunnel route dns <tunnel> adventure.cinnamons.uk`. **No Cloudflare Access app** — the host is
  deliberately public (follow the `commission-subdomain` skill; a new hostname is public until an Access app is
  created, so none is created here). Check: `curl -sI https://adventure.cinnamons.uk/admin` must be `404` with
  `content-security-policy` and `x-robots-tag: noindex`; `curl -s https://adventure.cinnamons.uk/api/bank | head -c 120`.
- **Deploy** is the normal merge-to-`main` Slots swap; the env var is deployment configuration, not code.
- **Storage.** `Storage/projects/<slug>/adventure-public/` — `public.db` (+ `-wal`/`-shm`), `pictures/<id>/full.jpg` +
  `thumb.jpg`, `research/` (cmd's empty working folder). A rebuildable cache: deleting the folder only means packs are
  researched again. It is never in `server.db` and not in the backup allowlist.
- **Cost / abuse.** At most 30 new research runs per rolling hour overall, 6 per client address, one run per
  destination ever (plus 10-minute-doubling retries, 3 per 24 h). To see what the public game has researched:
  `sqlite3 public.db "select state, count(*) from packs group by 1"`. To force a place to be researched again:
  `delete from packs where destination_id = '<id>'` (its pictures cascade; remove `pictures/<id>` dirs the sweep then
  finds orphaned within the hour).
- **cmd calls** use `caller: wixy-adventure-public-pack` (the private game's is `wixy-adventure-pack`), so cmd's run
  ledger tells them apart.

## Server-chat media and erasure

Install the normal server extra (`pip install -e ".[server]"`): Pillow is a core
dependency and `pillow-heif==1.7.0` is in the server extra for HEIC/HEIF photos. The media
queue also requires both `ffmpeg` and `ffprobe` on `PATH`. `WIXY_FFMPEG` and `WIXY_FFPROBE`
can each point to an existing executable file instead. A bad explicit path does not fall back
to `PATH`. If either binary is missing, startup logs `server-chat media pipeline unavailable`,
`server.mediaProcessing` reports `unavailable`, and media upload initialization returns 503;
text chat remains available. The same happens when `pillow-heif` cannot be imported (startup
logs `pillow-heif is unavailable; Server chat media uploads are disabled`): the media queue is
not started and uploads return 503. Install/fix the missing dependency and restart Wixy to
resolve the startup configuration.

Server-chat settings are read by `wixy_server/settings.py`:

| Environment variable | Setting | Default and effect |
|---|---|---|
| `WIXY_SERVER_PIN_APP_KEY` | `server_pin_app_key` | `wixy-livechat`; cmd PIN-service app-key identifier, not a secret or PIN. Register the PIN in cmd. |
| `WIXY_SERVER_MEDIA_QUOTA_MB` | `server_media_quota_bytes` | 20,480 MiB (20 GiB); per-project chat-media quota. |
| `WIXY_SERVER_MIN_FREE_MB` | `server_min_free_bytes` | 1,024 MiB (1 GiB); minimum free-space floor. |
| `WIXY_SERVER_UPLOAD_CHUNK_BYTES` | `server_upload_chunk_bytes` | 8 MiB; clamped to 64 KiB–16 MiB. |
| `WIXY_FFMPEG` | `ffmpeg_path` | Empty means resolve `ffmpeg` from `PATH`; otherwise must name an existing file. |
| `WIXY_FFPROBE` | `ffprobe_path` | Empty means resolve `ffprobe` from `PATH`; otherwise must name an existing file. |
| `WIXY_COMFY_URL` | `comfy_url` | Empty disables the would-you-rather pictures (rounds are text-only). Fleet: `http://127.0.0.1:8199`, the Devfleet `ComfyUi` child. |
| `WIXY_COMFY_OUTPUT_DIR` | `comfy_output_dir` | The folder ComfyUI writes to (its `--output-directory`); required with `WIXY_COMFY_URL` — wixy deletes its own pictures there after each run; unset means pictures stay disabled. |
| `WIXY_WYR_IMAGE_MODEL` | `wyr_image_model` | `krea2-turbo-nvfp4` (default), `boogu-turbo-nvfp4`, or `qwen21-base-int8` (Qwen-Image 2.1 base; ~25 s a picture on the 5060 Ti). |
| `WIXY_WYR_POOL_SIZE` | `wyr_pool_size` | How many would-you-rather questions' pictures to paint AHEAD of time (default 100, `0` = off, clamped to 1000, a malformed value falls back to 100). Only meaningful with `WIXY_COMFY_URL` + `WIXY_COMFY_OUTPUT_DIR` set. About 2.7 MB per question under `Storage/projects/<slug>/server/wyr-pool/`; filling stops when free disk drops within 1 GiB of the chat's own free-space floor. Setting `0` removes the pool at the next start. |
| `WIXY_COOKOUT_IMAGES_DIR` | `cookout_images_dir` | Optional path. An extra Cookout picture object directory searched FIRST (layout `<2 hex>/<sha256>.webp`); tests and the e2e fixture server use it. Unset on the fleet. |
| `WIXY_COOKOUT_IMAGES_BAKED_DIR` | `cookout_images_baked_dir` | Optional path. The read-only baked pack searched LAST; the Docker image sets it to `/app/cookout-pack/objects`. See "Cookout ingredient pictures" below. |

Cookout (livechat.md §24) adds exactly one setting for the game itself, `WIXY_COOKOUT_MODES` (which non-Classic game modes may be created; see "Cookout game modes" below and livechat.md §24.4); round 2's two picture settings are the last two rows above (§24.3). Its dish pictures use the same ComfyUI pair (`WIXY_COMFY_URL` + `WIXY_COMFY_OUTPUT_DIR`), the same single-slot image limiter and the same `wyr_` output prefix as would-you-rather, so with ComfyUI unset the dishes simply have no pictures; and while a Cookout is painting, the would-you-rather background pool fill yields to it. Its AI runs use the existing cmd settings and are `unavailable` on the standalone edition. Operationally: `Storage/projects/<slug>/server/cookout-tmp/` holds in-flight picture downloads (swept at startup and every 60 s once older than 15 minutes; an empty folder is normal) and `.../server/cookout-jobs/` is the empty working folder of the hidden cmd runs. A game whose dishes show "couldn't come up with dishes" or a dish that stays "Writing recipe..." is retried from its own card; both jobs give up after 15 minutes and resume after a restart.

The `*_MB` values are multiplied by 1,048,576. The quota and free-space floor are enforced
when an upload is initialized. cmd must have the PIN app registered under the configured
`server_pin_app_key` (default `wixy-livechat`); Wixy calls cmd's loopback verify route and
fails closed with 503 if it is missing or unreachable. See [livechat.md](livechat.md) for
the media pipeline and HTTP details.

`GET /api/admin/system/status` includes `server.mediaProcessing`: `unavailable` when ffmpeg,
ffprobe or `pillow-heif` is unavailable, `degraded` after at least three consecutive failures
in the media queue or erasure worker, and `ok` when media is available without that failure
threshold. Health reads reset to zero after five minutes without another failure. The decoy
displays this real status and never displays chat activity.

The erasure worker starts immediately and retries every two seconds. It resumes `deleted_storage`
file removals and `pending_scrub` WAL work, and runs the full orphan-path sweep at startup and
while a `pending_wipe_cleanup` token exists. Schema migration v6 imports a legacy
`server/scrub.pending` file into `pending_scrub`; if Windows denies reading it, Wixy preserves
the file and records durable work for retry. Delete/wipe return 202 with
`{"erasurePending":true}` only after their database transaction has committed; the flag at
`GET /api/admin/server/usage` stays true until both the WAL scrub and file cleanup finish. Do
not manually remove a marker or clear a journal row. If the flag remains true, inspect Wixy
logs for cleanup errors, restore filesystem access, and allow the worker to retry; restarting
also retries legacy-marker import and startup recovery.

The separate hourly janitor runs once at startup, then every hour. It removes stale uploads and
unclaimed orphan attachments after 24 hours, removes raw upload sources for ready attachments,
retries archiving failed originals, expires an unarchived failed original after seven days, and
prunes completed cleanup tombstones after seven days. Pending cleanup rows are not aged out.

## Cookout ingredient pictures (livechat.md §24.3, Inv 60, decisions/00202)

The pictures are **not in git**. The repo holds only the manifest (`wixy_server/livechat/cookout_ingredient_images.json`)
and the catalogue (`cookout_catalogue.json`); the picture bytes are content-addressed files, delivered as one immutable
tar "pack" per version attached to a GitHub Release of `joshcomley/wixy` (tag and asset `cookout-images-v<N>`,
`https://github.com/joshcomley/wixy/releases/download/cookout-images-v<N>/cookout-images-v<N>.tar`), and pinned in the
manifest by the tar's sha256. With the empty manifest (`pack: null`) or a missing pack nothing breaks: every ingredient
shows its emoji tile.

**Where things live**

| What | Where |
|---|---|
| Object store (shared by both blue/green slots) | `<WIXY_STORAGE_ROOT>/cookout-images/objects/<2 hex>/<sha256>.webp` (fleet: `D:\Servers\Wixy\Storage\cookout-images\objects`) |
| Registry of every manifest ever registered | `cookout-images/registry/manifests/<manifest digest>.json` (digest = sha256 of the manifest file's bytes) |
| Pins (who still needs which manifest) | `cookout-images/registry/pins/slot-<16 hex>.json` (a running server; `leaseUntil` = now + 900 s, refreshed every 300 s, `retiredAt` set on clean shutdown) and `pending-<digest>.json` (written by `install`, no lease) |
| In-flight downloads and the reservation | `cookout-images/incoming/` (`<digest>.<rand>.part`, `<digest>.reserve`); anything older than 1 hour is swept at startup and on the next registration |
| The one cross-process lock | `cookout-images/.lock` (OS file lock: every registration, pin change, install, self-heal extraction and GC takes it; downloads happen outside it) |
| Generation work directory (journal, masters, renditions, `PAUSE`) | `%AIM_ROOT%\Servers\Wixy\Storage\cookout-images\work` by default (`--work-dir` overrides) |
| Baked pack in the standalone image | `/app/cookout-pack/objects` (read-only, never collected) |

**The two environment variables** (both optional paths, read by `settings.py`; not secrets):

- `WIXY_COOKOUT_IMAGES_DIR` -> `Settings.cookout_images_dir`: an extra object directory searched FIRST (tests, the e2e
  fixture server). Layout `<dir>/<2 hex>/<sha256>.webp`.
- `WIXY_COOKOUT_IMAGES_BAKED_DIR` -> `Settings.cookout_images_baked_dir`: searched LAST; the Docker image sets it to
  `/app/cookout-pack/objects` (an image layout fact, so it is baked with `ENV`, decisions/00051 #6).

Search order, first hit wins: `WIXY_COOKOUT_IMAGES_DIR`, `<storage>/cookout-images/objects`, `WIXY_COOKOUT_IMAGES_BAKED_DIR`.
A picture is served (and `image` is non-null on the wire) only when BOTH the card and thumb of an ingredient are found.

**The pack CLI** (stdlib only; `--storage` is the storage ROOT, e.g. `D:\Servers\Wixy\Storage`, not the `cookout-images`
folder; `--manifest` defaults to the committed manifest):

```
python wixy_server/livechat/cookout_pack.py status --storage D:\Servers\Wixy\Storage
python wixy_server/livechat/cookout_pack.py gc     --storage D:\Servers\Wixy\Storage
python wixy_server/livechat/cookout_pack.py cancel --storage D:\Servers\Wixy\Storage --digest <manifest digest>
python wixy_server/livechat/cookout_pack.py install --storage D:\Servers\Wixy\Storage --tar <pack.tar> [--manifest M] [--min-free-bytes N]
python wixy_server/livechat/cookout_pack.py fetch  --dest <dir> [--manifest M] [--url U]      # Docker-build style, no registry
python wixy_server/livechat/cookout_pack.py verify --dest <dir> [--manifest M]                  # every manifest sha present and correct
python wixy_server/livechat/cookout_pack.py placeholders --dest <dir> [--manifest M]           # e2e fixtures: one tiny valid WebP per sha
```

- `status` prints JSON: object count and bytes, every pin (`id`, `digest`, `kind`, `holder`, `createdAt`, `leaseUntil`,
  `retiredAt`), the registered manifest digests, and `pendingOlderThan30Days` (a forgotten pending pin is made visible
  here; it never expires on its own).
- `cancel` removes one `pending-<digest>` pin (prints `cancelled` or `no such pending pin`). Use it when a prepared pack
  will not be merged; the next GC then collects its objects. Only `cancel`, or a slot pin for the same digest being written
  (the new slot starting), removes a pending pin.
- `install` verifies the tar against the manifest (sha256, byte size, member names, per-object sha256), registers the
  manifest, writes the pending pin, extracts into `objects/` and runs a GC, all in one locked section. It is what
  `images.py publish` runs, so a new slot has every picture the moment it starts.
- `gc` deletes every object that no pin holds. It keeps the objects of any manifest with a live slot pin (lease in the
  future, not retired), any pending pin, and any slot pin retired less than 72 hours ago (rollback window); never deletes an
  object whose mtime is under 1 hour old; then removes pin files retired 72+ hours ago and manifests nothing references.
  It **fails closed**: if a pin or a registry copy it needs cannot be read, it deletes nothing and logs a warning. The
  running server also runs it once a day and after a successful self-heal (only if it holds its own pin). There is no other
  deletion path.
- Exit status `1` with `error: ...` on stderr for a `PackError`, busy lock (`StoreBusy`), refused download (`FetchRefused`)
  or I/O error.

**Download admission and the byte ceiling** (applies to the server's self-heal and to `fetch`). Before any byte is
downloaded: `need = bytes + (installedBytes - bytes of manifest objects already present) + 64 MiB` and
`free_space(storage) - need >= WIXY_SERVER_MIN_FREE_MB` (the same floor chat uploads use; the Docker build uses a floor of 0 and
`need` against free space only). This budget is separate from the chat-media quota and is never counted in it. A refusal
(`FetchRefused`) is logged, leaves existing objects untouched and is retried at the next 6-hour tick. A reservation file
`incoming/<digest>.reserve` is written under the lock and a second fetch, from any process, refuses (`StoreBusy`) while a
live (under 1 hour old) reservation exists, so there is one pack download at a time per store. The download then streams to
`incoming/<digest>.<rand>.part` with 30 s timeouts and a 15-minute deadline, aborts at the first byte over `bytes`, must end
at exactly `bytes`, must match the pack sha256, and is scanned member by member before extraction (at most `objects` members,
none over 2 MiB, a running total at most `installedBytes`, names exactly `objects/<2 hex>/<sha256>.webp`, regular files
only). The `.part` file and the reservation are removed on every exit.

**A missing pack self-heals.** At startup the server registers its slot pin first, then (in the background, never blocking
boot) checks that every manifest object is on the search path. If any is missing and the manifest has a `pack.url`, it runs
the admitted, bounded fetch above into `<storage>/cookout-images/objects`, reloads, and garbage-collects. Failure is logged
(`Cookout picture self-heal failed` / `download refused`) and retried every 6 hours; meanwhile the affected pictures are
emoji tiles. A busy store lock (another process installing or collecting) delays the pin or the heal to the next 300 s tick,
never boot. So after a deploy, no manual step is needed on the fleet when the operator already ran `install`; on a fresh box
the first start downloads ~150 MB from the GitHub Release.

**Releases are never deleted.** Every `cookout-images-v<N>` release asset is kept forever: a fork, an older revision, or a
bare server's self-heal may pin any manifest ever shipped, and content addressing cannot recover bytes from a deleted URL.
Only the local object cache is garbage-collected. If a pack ever has to move, copy it to a durable archive whose stable URL
every shipped manifest can reach (the `COOKOUT_PACK_URL` build arg, or a documented mirror) before touching the original;
that is an operator decision, not a tooling step.

**Regenerating pictures and publishing a new pack** (all under `tooling/cookout/visual/`; offline, hub only; use the
Python in `pythoncore-3.14`; the modules import their siblings by plain name, so run the scripts by path):

1. *Catalogue first* (only if entries change): `catalogue.py build` (or `author` / `factcheck` / `audit`), then
   `validate_catalogue.py` (add `--allow-partial` while incomplete). The committed catalogue is rewritten whole, sorted.
2. `images.py plan` draws the pilot once (40 random ids from each of the 15 categories, recorded seed; never redrawn) and
   the category-interleaved rest into `<work>/images/plan.json`.
3. `images.py run --phase pilot --render-only` renders the pilot (use `--checker haiku|luna`, `--limit N`, and drop
   `--render-only` to check as it goes). Then `calibrate.py` runs the 100-picture spot check and writes
   `triad/cookout/r2/image-calibration.{md,html}`; its mechanical recommendation (§24.3) picks the checker for
   `images.py run --phase rest --checker <chosen>`. Both are resumable from the journal (`<work>/images/journal.jsonl`,
   `runs.jsonl`); a restart skips accepted ids and checks pictures rendered before it.
4. `images.py status` prints counts by state and a measured ETA. The render needs `WIXY_COMFY_OUTPUT_DIR` in
   `WIXY_ENV_FILE` (default `D:\Servers\Wixy\Storage\.env`; `images.py run` exits 2 without it) and `WIXY_COMFY_URL`
   (default `http://127.0.0.1:8199`, hub's ComfyUI).
5. `images.py apply-overrides` writes any attempt-3 `visual` rewrites back into the committed catalogue.
6. `images.py publish [--dry-run]` builds the deterministic tar (sorted members, zeroed metadata, so identical pictures
   give an identical sha256), creates release `cookout-images-v<N>` ("Cookout ingredient pictures v<N>") with the tar via
   `C:\Program Files\GitHub CLI\gh.exe`, downloads it back and compares the sha256, writes the new manifest, `install`s the
   pack under a pending pin, and runs two checks, either of which stops the publish: the history check (every manifest
   version ever committed must still answer its pack URL with exactly its `bytes`) and, from v2 onward, the clean install
   check (`clean_install_check`: a fetch and full install of the OLDEST manifest that names a pack into fresh temporary
   storage with no cache, so a fork or old revision that still pins v1 can always get its pictures). Then open the PR with the new manifest (+ catalogue); after
   merge Slots deploys, the new slot's pin replaces the pending pin, and the old slot's objects stay for the 72-hour
   rollback window.

**The `PAUSE` file.** Create `<work>/PAUSE` (default `...\Storage\cookout-images\work\PAUSE`; note it sits in the work
directory itself, not under `images/`) to stop a run between pictures; `images.wait_for_idle` checks it before each
picture, so a picture already rendering finishes first. Delete the file and re-run `images.py run` to resume (the journal
makes the restart cheap). It is the supported way to free ComfyUI for a long game session or a reboot.

**Never starving live games.** The batch submits ONE picture at a time and only when ComfyUI's `/queue` has shown nothing
running and nothing pending on three consecutive polls one second apart, so a live Cookout dish picture or would-you-rather
picture waits behind at most one batch picture (~9-25 s); no server code is involved and the server's own image limiter is
unaffected.

**Where the pilot ran (measured, workspace 00058).** The generation pilot ran as a **scheduled task on the hub in an
Interactive session** (never session 0), **not** as a cmd Grid task: the hub's Grid workers take CI jobs only, so a Grid
submission for this work cannot be placed there. (The spec still says "Grid task on a hub worker"; that was the plan, the
measured reality is the scheduled task, and the `images.py` docstring now says so. Run it the same way: Task Scheduler,
`LogonType=Interactive`, `RunLevel=Limited`, output redirected to a log, resumable.)

**Rollback / disk.** To roll back to older pictures, revert the manifest PR: the previous slot pin and its objects are kept
for 72 hours after retirement, and the older pack is always still downloadable. `status` is the first thing to run if disk
looks full: objects are only ever freed by `gc`, and a pending pin holds its pack until `cancel`.

## Voice-note transcription (a cmd dependency, gated by a probe)

The Transcribe control on voice notes ([livechat.md](livechat.md) §15, [Inv 50](invariants.md),
decisions/00166) talks to cmd's on-box speech-to-text, and **only** through cmd's *private mode*:
`GET http://127.0.0.1:9320/api/transcribe/capabilities` must answer `{"private": true}`, and every
request is `POST /api/transcribe` with `private=1` and `cleanup=0`. cmd's plain route retains audio
and transcripts (`dictation-audio/`, `asr-shadow.jsonl`), which is why the probe gates everything.
There is no setting and no environment variable: the cmd base URL is a module constant, like the
PIN service's, and the standalone edition (no cmd) is always unavailable.

- **Off by default, self-enabling.** Until cmd's private mode is deployed the probe fails, the
  Transcribe button is hidden, `GET /api/admin/server/usage` reports `transcriptionAvailable:false`
  and the route answers 503 `not_configured`; no audio is ever sent. When cmd is updated, the
  control appears the next time someone unlocks the chat once the probe's 60 s cache has turned
  `true` (the client reads `transcriptionAvailable` once per unlock, and hides the control if the
  server answers 503) — no wixy restart or configuration.
- **Check it live.** With a signed-in admin session, unlock the Server chat and read
  `/api/admin/server/usage`: `transcriptionAvailable` must be `true`. Tap Transcribe on one test
  note, and confirm **nothing new appears under cmd's `dictation-audio/` and no line is added to
  `asr-shadow.jsonl`** — that is the acceptance test for the private mode itself.
- **A note stays `Transcribing…` / a `failed` transcript.** Failures are logged without any text
  (`livechat: cmd transcription …`); the reason is stored server-side as `failure` on the
  `attachment_transcripts` row (`unavailable`, `warming`, `timeout`, `rejected`,
  `invalid_response`, `media_missing`, `too_long`, `interrupted`, `error`). `warming` means the
  speech models are still loading after a restart — Retry in a minute. After a wixy restart any
  `pending` row is failed (`interrupted`) so it can be retried.
- **Load.** It shares the hub's GPU/CPU with dictation; wixy runs one transcription at a time and
  at most 6 new ones a minute per person. cmd's budget is 60 s plus half the note's length.
- **Erasure.** The transcript is deleted with its message and by "Delete all messages"; nothing
  needs cleaning in cmd (that is the point of the private mode).

## CI (`.github/workflows/ci.yml`, on push-to-main + all PRs)

- **`python`** (ubuntu, py3.14): `pip install -e ".[server,dev]"` + `playwright install`;
  `ruff check` + `ruff format --check`; `mypy` (strict); `pytest` (the `-n 4` addopts, `-m
  'not live_cmd'`).
- **`frontend`** (ubuntu, node 22): for both `admin-ui/` and `editor/` — `npm ci`, typecheck,
  vitest, `npm run build`; then the **bundle-drift gate** `git diff --exit-code --
  wixy_server/static` (Inv 2).
- **`e2e`** (needs python+frontend): install the server extra, `npm ci` in `e2e/`,
  `playwright install`, `npx playwright test`.

`.github/workflows/capture-baseline.yml` — manual `workflow_dispatch` to regenerate the parity
baseline; it **builds** the site (`python -m builder build`) then rebaselines against the build
output (never the raw checkout — decisions/00043).

## Public site: GitHub Pages custom domain

The public site also deploys as a static build to **GitHub Pages**, serving the operator's
own custom domain (independent of `ca.cinnamons.uk`, which stays the staging/admin home —
see decisions/00126). "Staging" here means non-indexable, not confidential: `ca.cinnamons.uk`'s
`/` is publicly reachable with no authentication, same as before and after decisions/00135;
only `/admin*`/`/api/admin*` sit behind CF Access. This lives entirely in the **site repo**
(`joshcomley/cottage-aesthetics-preview`), not here:

- `wixy_server/checkout.py:push_live_mirror` force-pushes the current live pointer's sha to
  `refs/heads/wixy-live` on the site repo's origin, at the end of every successful publish
  and restore (Inv 32) — **only this server ever writes that ref.**
- The site repo's `.github/workflows/pages.yml` triggers on pushes to `wixy-live` (plus
  `workflow_dispatch`), checks out that exact ref, checks out this engine, and runs
  `python -m builder build --domain "$WIXY_PUBLIC_DOMAIN" --indexable true` before deploying
  via `actions/deploy-pages`. It deliberately never deploys the site repo's `main` HEAD
  directly — that would ship agent-merged content without the owner's Publish/Restore gate.
- **`WIXY_PUBLIC_DOMAIN`** — a repo Actions **variable** (Settings → Secrets and variables →
  Actions → Variables) on the site repo, holding the bare apex domain (no scheme, no `www.`,
  no trailing slash). The workflow no-ops green (a `not-configured` job, not a failure) when
  it's unset — safe by default on a fork. **Changing the operator's domain later = edit this
  variable AND the Pages "Custom domain" box (repo Settings → Pages) to the same value, then
  either wait for the next publish or re-run the workflow manually** — nothing here needs a
  code change.
- **Bootstrap (first time only, or after a from-scratch reinstall):** `wixy-live` doesn't
  exist on the site repo's origin until the first publish/restore after this feature shipped.
  To bring an already-live site under Pages without waiting for the owner's next publish:
  push the CURRENT live sha (`D:\Servers\Wixy\Storage\projects\ca\live.json`'s `sha` field)
  straight to `refs/heads/wixy-live` from a site-repo clone, then manually dispatch the
  workflow (`gh workflow run pages.yml --ref main -R joshcomley/cottage-aesthetics-preview`)
  — the bootstrap push itself won't auto-trigger a run (next bullet explains why).
- **The site repo's `github-pages` deployment environment must allow the `wixy-live`
  branch**, or the workflow's `deploy` job fails with "Branch 'wixy-live' is not allowed to
  deploy to github-pages due to environment protection rules" — GitHub's environment branch
  policy check gates on the triggering ref (`github.ref`), not on what a checkout step
  happens to check out. On `joshcomley/cottage-aesthetics-preview` this is already configured
  (Settings → Environments → `github-pages` → Deployment branches and tags now lists
  `gh-pages`, `main`, and `wixy-live` — the first two pre-existed; `wixy-live` was added
  during this feature's rollout, decisions/00013 in the site repo). A **fresh** Pages setup
  (a fork, or a from-scratch reinstall) may need the same one-time addition — this is a pure
  repo-settings change (`gh api -X POST repos/<owner>/<repo>/environments/github-pages/
  deployment-branch-policies -f name=wixy-live -f type=branch`), not something the workflow
  YAML can configure itself. It requires repo-admin-level credentials — the fleet's ordinary
  bot-PAT is deliberately admin-less and 403s on this call; use the operator's own token.
- **Known gap, not a bug:** GitHub resolves a push-triggered workflow run from the *pushed
  commit's own tree* — so pushing a sha that predates `pages.yml` existing on `main` (true for
  the bootstrap push above, and true for a restore to a version published before this feature
  shipped) moves `wixy-live` correctly but triggers **no** Pages run. The public domain then
  lags until the next publish whose sha postdates the workflow file, or a manual
  `workflow_dispatch`. This is accepted and documented (decisions/00126), not something to
  "fix" by chasing GitHub's trigger resolution.
- The full click-by-click setup (GitHub repo variable + Pages custom-domain box, Name.com DNS
  records, HTTPS enforcement, troubleshooting) is
  [`docs/go-live-github-pages.html`](../go-live-github-pages.html) — written for the site
  owner/operator, not an engineering doc.

## Health & internal surface

`/healthz` (alias of `/internal/ready`), `/internal/warmup`, `/internal/ready`, `/internal/cookout/modes`, `/api/version`.
`/internal/*` + `/healthz` return a bare **404** to any request carrying a `Cf-Ray`/
`Cf-Connecting-Ip` header (they answer loopback probes only — Inv 12); `/api/version` is public
by design. With no `live.json` the public surface returns **503**, never a crash. Node index:
`C:\Admin\Index.md` should list `Wixy :9380 (ca.cinnamons.uk)`.

## Server chat device grants

A device that kept itself unlocked (livechat.md §16) is trusted until its grant is revoked or is
unused for 30 days. **Rotating the PIN at cmd does not revoke grants.** If a device was lost, open
the Server settings sheet on a device you still trust and use **Sign out other devices** (`DELETE
/api/admin/server/device-grants`). This revokes every OTHER live grant of your identity and spares
the one the device you clicked it on is itself using — the copy "Done — your other devices are
signed out." is literal, not the device you are on too. Revocation ends a lost device's session
(and any media link it had open) within about **2 seconds** — the next request it makes, or the
next tick of its open chat stream — not merely stops it minting a fresh token (spec §9, audit F4,
Inv 48). **Known residual, stated honestly:** the lost device's push subscription still receives
the payload-less "new message" ping until it is separately removed; the ping shows no content, and
opening it still needs the PIN. A device that was signed out shows the ordinary decoy on its next
visit. There is no list of grants in the UI. To inspect them directly: `sqlite3
Storage/projects/<slug>/server/server.db "select id, email, label,
datetime(last_used_at,'unixepoch'), revoked_at is not null from device_grants"` — ids, hashes and
timestamps only, no secrets and no chat content. Do not delete rows by hand while the server is
running; the janitor prunes revoked rows after a week.
