# Contracts

## Live voice-note listener WebSocket

`/api/admin/server/live-voice/ws` (spec/server-chat/07 §6.2, Inv 59) uses subprotocol `wixy-live-voice-v1` and
is authorised exactly like the call socket (origin / Access before accept, then `{"type":"auth","v":1,"token",
"label"}` within 5 s; close codes 4401 refused/expired/revoked, 4403 refused, 4408 deadline, 4429 capacity).
The server answers `{"type":"ready"}`; one socket per page multiplexes every live note it shows. Client text
(strict JSON, unknown fields rejected, <=4096 bytes; a bad one is answered `error bad_request`, more than 10
close the socket): `watch|unwatch|stop {attachmentId}`, `play {attachmentId,from:"start"|"live"|<sample int>=0}`
(a new `play` replaces the old stream; a sample index is aligned down to a 480 multiple and clamped to the live
edge), `credit {attachmentId,frames:1..500}` (a stream starts with ZERO credit and never exceeds what is granted;
held credit is capped at 1000), `pong {}`. Server text: `state {attachmentId,state:"recording"|"paused"|"ended",
durationMs,peaksFrom,peaks:[0..255],gaps:[[startMs,endMs],...]}` (`gaps` = the sender's microphone-dropout ranges so far, integer ms, memory only while live; whole array on watch/play, then only new one-second buckets about once a
second while something changed, at once on a state change; the last partial second is appended when the note
ends), `eof {attachmentId,sampleIndex}` (exact decoded samples at 24 kHz, not a 480 multiple), `error
{attachmentId?,code:not_found|forbidden|not_live|too_many_listeners|bad_request}` (`forbidden`: not a voice note,
or not yet sent in a message; at most 4 audio streams per note), `ping {}` every 2 s (answer `pong`; 6 s of
silence drops the socket). Audio is the call's 1008-byte binary frame with `byte1 = 2`, the attachment id,
a per-`play` sequence from 0 and the absolute sample index. A note that is deleted or wiped sends `state ended`
and is dropped. Nothing here is persistent. Detail: [`livechat.md`](livechat.md) (live voice notes).

## Private live-call WebSocket

`/api/admin/server/calls/ws` uses subprotocol `wixy-call-v1`, no query parameters,
one configured same-origin Origin and a verified Access assertion. It independently
enforces Access because HTTP middleware does not cover WS. After upgrade, within 5 s:
`{"type":"auth","v":1,"token":"<in-memory unlock token>","label":"Device"}`.
Success sends `{"type":"welcome","connectionId":"<32 hex>","deadline":<epoch seconds>}`
and `{"type":"presence","peers":[{"id":"<32 hex>","label":"Device","available":true}]}`.
No credentials enter URLs, cookies, subprotocols or storage.

Client controls: `invite {requestId,targetConnectionId}`, `accept|decline|ready|failed|end
{callId}`, `mute {callId,muted}`, `lease {callId,lease}`, `ack {callId,sequence}`, `pong {}`.
All carry `type`; schemas forbid extra fields. Server sends `incoming|outgoing
{callId,peer}`, `prepare|connected {callId}`, `capture {callId,lease}`, `muted {callId,muted}`,
`ended {callId,reason,requestId?}`, `unavailable {requestId}`, `ping {}`. `outgoing` also echoes
its originating `requestId`; only a matching outgoing attempt may adopt it. Media is fixed 1008-byte binary,
never JSON/base64. Canonical offsets, state/ownership, limits and gates:
[`spec/server-chat/04-voice-calls.md`](../../spec/server-chat/04-voice-calls.md).

The caller's `ended` always includes its original `requestId`, even when the writer
has not delivered `outgoing`. With no adopted call ID, only a matching pending request
may be retired. A terminal for an old outgoing request cannot stop a newer incoming
or accepted call; callee terminal envelopes omit `requestId`.

Client audio/setup failures use the existing `failed {callId}` control and receive
the existing pair terminal reason `audio_unavailable`. Human-readable failure
notices and bounded technical diagnostics are local UI state; no diagnostic
payload or additional fields are forwarded over the call socket.

Pre-upgrade denial closes with 4403 (the HTTP upgrade is rejected); after upgrade,
4401 means actual credential refusal/expiry/confirmed revocation, 4403 invalid protocol,
4429 socket/work capacity unavailable, 4408 verification/refresh/write deadline missed,
and 1009 transport oversize. Normal disconnect uses 1000; cancellation/shutdown uses
1001. Operational failure ends audio without locking the owner. Clients must not assume
browser JS can read a rejected upgrade's response body. No call state is persisted.

Each socket remembers only its last terminal epoch in memory: late end/decline/failure,
mute, lease and ack from that former pair, and in-flight old PCM, are discarded without
disconnecting presence or affecting a newer call. Invalid/missing membership, stale
accept/ready and third-socket actions remain rejected. This grants no join/resume authority.

Internal main-thread/worklet control is one coalesced `state` snapshot in flight:
`{type:"state",seq,playUntil,captureLease,captureUntil,enabled,revision}`. The worklet
acknowledges `{type:"state",seq}` only in an actual render quantum. A timely render
ack issues one receiver lease using its original wall/audio expiry. Capture returns
`{type:"capture",pcm,lease,revision,at}` with provenance latched at the first sample;
main thread and relay cannot relabel it with a newer capture lease.

The literal wire shapes wixy programs against: the HTTP route table, response
envelopes, error conventions, the two SSE streams, the browser↔iframe postMessage
protocol, and the named fixtures/entrypoints tests bind to. This documents **code
reality** (read from the actual return statements); [`spec/04-server.md`](../../spec/04-server.md)
§8 is the intent, [`spec/02-content-model.md`](../../spec/02-content-model.md) §8 the
draft/overlay semantics, [`spec/06-ai-chat.md`](../../spec/06-ai-chat.md) the chat contract.

> Anti-drift rule: adding/renaming/removing a route, or changing a response envelope or
> error status, updates **this file** — the canonical route table — in the same PR. CLAUDE.md's
> documentation map links here rather than duplicating the table, so update CLAUDE.md too only
> if the change alters what that map says.

## 1. Surfaces & auth

One FastAPI app (`wixy_server/app.py:create_app`) binds `127.0.0.1` only (uvicorn;
the cloudflared tunnel is the sole ingress). Three surfaces:

| Surface | Prefix | Auth |
|---|---|---|
| Public site | `/`, `/{path}` | none (must load with zero auth) |
| Admin | `/admin*`, `/api/admin/*` | CF Access JWT (`wixy_server/auth.py`) |
| Internal | `/internal/*`, `/healthz`, `/api/version` | none; loopback-only (`/internal*`+`/healthz` 404 if a CF edge header is present) |

**Auth mechanism** (`wixy_server/auth.py`): Cloudflare Access issues the JWT at the edge;
wixy only *verifies* it — no cookies, no login, no token issuance. Header
`CF-Access-Jwt-Assertion` → `verify_access_jwt(token, jwks, audience, team_domain)` →
`jwt.decode(..., algorithms=["RS256"], audience=<WIXY_CF_ACCESS_AUD>, issuer="https://<WIXY_CF_TEAM_DOMAIN>")`
(signature + `aud` + `iss` + expiry). `JwksCache` fetches `https://<team>/cdn-cgi/access/certs`,
TTL 6h. `is_admin_path` gates a path that equals or starts with `/admin/` or `/api/admin/`
(segment-matched — `/admin2` does **not** match). `WIXY_DEV_NO_AUTH=1` bypasses (refuses to
start if set while `WIXY_ENV=prod`). Verified author identity = `request.state.access_email`
(`claims["email"]`, else `claims["sub"]`; `"editor"` under dev bypass).

## 2. Route table

Handler column is `file:func`. "Auth: CF" = gated by the admin middleware. Response is the
**literal** success envelope (from the return statement). Error statuses per §3.

### Internal / version

| Method | Path | Handler | Auth | Response |
|---|---|---|---|---|
| GET | `/internal/ready` | `routes_internal.py:get_ready` | none | `{"ready": true}` — **404 (no body)** if a `Cf-Ray`/`Cf-Connecting-Ip` header is present |
| GET | `/healthz` | `routes_internal.py:get_healthz` | none | `{"ready": true}` (delegates to `get_ready`; same CF-edge 404) |
| POST | `/internal/warmup` | `routes_internal.py:post_warmup` | none | `{"warm": true}`; **503** on `CheckoutError`; 404 CF-edge |
| GET | `/internal/cookout/modes` | `routes_internal.py:get_cookout_modes` | none; loopback-only | `{"modes": ["classic", ...]}` — the ids of the Cookout game modes switched on (Classic first), the same list `GET /api/admin/server/cookout/options` shows, for `tooling/cookout/activate_modes.py` (no unlock token needed or accepted); **404 (no body)** if a `Cf-Ray`/`Cf-Connecting-Ip` header is present |
| GET | `/api/version` | `routes_version.py:get_version` | **none (public by design)** | `{"commit": {"sha_full": "<engine HEAD sha>"\|null, "count": <int\|null>}, "slot": <str\|null>, "version": <int\|null>, "edition": "fleet"\|"standalone", "syncBase": <str\|null>}` — `commit.count` (decisions/00109) is the engine's `v N` display number (first-parent count of HEAD; baked `WIXY_ENGINE_VERSION` preferred, git fallback, null on a gitless image); `version` is the SITE's live pointer, unrelated. Adds `X-Robots-Tag: noindex` when the project is non-indexable (Inv 37) |
| GET | `/api/version/notes?since=<sha>` | `routes_version.py:get_version_notes` | **none (public by design)** | `{"notes": [<plain-English line>, …]}` (decisions/00112) — the update popup's "What's new": `Release-note:` trailers from `<since>..HEAD`, deduped, chronological, ≤8; `since` hex-validated (anything else ignored → recent history), unknown `since` → recent history, no trailers/gitless → `["General bug fixes and improvements."]`; never a changelog, never a 500. Adds `X-Robots-Tag: noindex` when the project is non-indexable (Inv 37) |

### Admin API (`/api/admin/*`, all Auth: CF)

| Method | Path | Handler | Request | Response |
|---|---|---|---|---|
| GET | `state` | `routes_admin_api.py:get_state` | — | `{"project":{slug,name,domain}, "pages":[{slug,meta,lastModified,editable,pendingDelete}], "draft":{rev,opCount (SAME formula as publish/preview's — content ops + staged page adds/deletes + staged media replacements/deletions, decisions/00108)}, "live":{version,sha}\|null, "upstream":{aheadOfPublished:[{sha,subject,author,when}],fetchedAt}, "publishJob":{...}\|null, "chats":[<summary>], "adminSections":[<admin section>], "chatAttachmentsSupported":bool}`; 503 |
| GET | `content/{page}` | `get_content` | — | `{"content": <JsonObject>, "bindings": <dict>}`; 503, 404 |
| GET | `theme` | `get_theme` | — | `{"theme": <dict>}`; 503, 404 |
| GET | `global` | `get_global` | — | `{"global": <JsonObject>}` (`content/_global.json`, overlay-merged; an untouched file reads as `{}`, never 404 — decisions/00127) — the Contact main tab (decisions/00129) reads/writes `phone`/`email`/`address`/`mapCoords`/`mapSrc` here; 503 |
| PATCH | `draft` | `patch_draft` | `{"expectedRev":int, "ops":[{file,path,value}\|{file,path,discard:true}]}` | `{"rev": int}`; 503, **409** (RevConflict), **422** (`DraftValidationError` — the batch is structurally invalid against `builder/schemas/*.json`, e.g. a collection item missing a required field; rejected whole, the overlay is left untouched — decisions/00095) |
| DELETE | `draft` | `delete_draft` | — | `{"rev": int}`; 503 |
| POST | `draft/repair` | `post_draft_repair` | `{"expectedRev":int}` | `{"rev":int, "actions":[str], "validate":{"ok":bool,"errors":[<err>]}}`; 503, **409** (publish running, or RevConflict) — decisions/00095/00096, see §8 |
| GET | `media` | `get_media` | — | `{"media":[{name,url,contentSrc,source,sizeBytes,width,height,references:[...], stagedReplace?,stagedDelete?}]}` (a staged replacement's `url` serves the staged bytes from `/admin/draft-media-replace/<name>`); 503 |
| POST | `media` | `upload_media` | `multipart/form-data` field `file` | `{name,url,contentSrc,source:"draft",sizeBytes,width,height,references:[]}`; **422** (MediaUpload) |
| DELETE | `media/{name}` | `delete_media` | — | `{"deleted": true}` (draft upload) OR `{"stagedDelete": true}` (repo image — staged for the next publish); 503, 404, **409** (referenced) |
| PUT | `media/{name}` | `replace_media` | raw image body (≤15MB, PIL-verified, re-encoded per project media config) | `{name,url:"/admin/draft-media-replace/<name>",contentSrc,sizeBytes,width,height,stagedReplace:true}`; 404 (no such image), **422** (MediaUpload) |
| DELETE | `media-replace/{name}` | `unstage_replace_media` | — | `{"deleted": true}`; 404 (nothing staged) |
| DELETE | `media-deletion/{name}` | `unstage_media_deletion_route` | — | `{"deleted": true}`; 404 (nothing staged) |
| POST | `publish` | `start_publish` | `{"message":str, "expectedRev":int}` | `{"version":int, "sha":str}`; **409** (running/RevConflict), **422** (two distinct causes — a blocked draft: `validate_merged_for_publish` fails preflight, same check the review drawer previews, decisions/00095; OR nothing to publish: no staged changes AND no upstream commits pending), **502** (Publish/Checkout/Build) |
| POST | `report` | `post_report` | `{"context":str, "note":str\|null}` | `{"saved":true, "emailed":bool}` — always 200; a report is never "lost" over an SMTP hiccup (decisions/00096), see §8 |
| GET | `publish/stream` | `publish_stream` | — | **SSE**, see §4 |
| GET | `publish/preview` | `get_publish_preview` | — | `{"changes":{<fileKey>:[{key,kind,old,new,label,hint?,previewOnly?}]}, "titles":{<fileKey>:"Skin Boosters"} (decisions/00219: page nav label / meta title; `_global` = "Whole site"), "review":{pages:[{slug,title,count,notes}],pagesAdded,pagesDeleted,themeChanged,anyPage} (decisions/00220: which pages get an in-context frame), "opCount":int (content ops + staged page adds/deletes), "validate":{ok:bool,errors:[<err>]}}`; 503 |
| GET | `publishes?limit=` | `get_publishes` | query `limit?` | `{"publishes":[{...LedgerEntry, "live":bool}]}` newest-first; 503 |
| GET | `publishes/{version}/diff` | `get_publish_version_diff` | — | `{"version":int, "of":int\|null, "changes":{<fileKey>:[{key,kind,old,new,label,hint?,previewOnly?}]}, "titles":{...}}` (publish-preview's `changes` shape; `of` = the previous ledger entry's version, the diff baseline); 503, 404 |

`GET /admin/review/{page}.html?side=before|after|marked` (`routes_review.py`, decisions/00220; NOT under `/api`): admin-auth, `Cache-Control: no-store`, no editor overlay. `before` = checkout content (publish mode), `after` = checkout + draft overlay (publish mode, owner notes stripped), `marked` (default) = `after` with changed bindings marked (`<del class="wx-del">`/`<ins class="wx-ins">` word diffs, outlines, badges) and a `data-wx-change="<n>"` on each; `before`/`after` carry the attribute invisibly. 404 unknown page (or `before` for a page not live yet), 422 bad `side`, 503 checkout not ready.

| GET | `pages/{slug}/thumbnail` | `get_page_thumbnail` | — | `image/jpeg` bytes + `Cache-Control: no-cache` (client pins `?v=<draftRev>`); **404** (never captured) |
| PUT | `pages/{slug}/thumbnail` | `put_page_thumbnail` | raw JPEG body (≤2MB, PIL-verified, re-encoded) | `{"ok": true}`; **422** (oversize/unreadable) |
| POST | `restore` | `post_restore` | `{"version":int}` | `{"version":int, "sha":str, "of":int}`; **409** (running), 503, **422** (Restore) |
| POST | `pages/duplicate` | `post_pages_duplicate` | `{"from":str, "slug":str, "navLabel":str, "expectedRev":int}` | `{"rev":int}`; 503, 409, 404, **422** (PageOp) |
| POST | `pages/delete` | `post_pages_delete` | `{"slug":str, "expectedRev":int}` | `{"rev":int}`; 503, 409, 404 |
| POST | `chat/conversations` | `routes_chat.py:create_conversation` | `{"firstMessage":str\|null, "attachmentIds":[str]}` (`attachmentIds` optional, default `[]` — staged beforehand via `POST chat/uploads`; decisions/00110) | `<conversation summary>`; **422** (non-empty `attachmentIds` against a backend with `supports_attachments=False`), **502** (CmdChat) |
| GET | `chat/conversations` | `list_conversations` | — | `{"conversations":[<summary>]}` newest-first |
| POST | `chat/conversations/{id}/messages` | `send_message` | `{"text":str, "idempotencyKey":str, "attachmentIds":[str]}` (`attachmentIds` optional, default `[]`) | `{"accepted":true, "buffered":bool}`; 404, **422** (non-empty `attachmentIds` against a backend with `supports_attachments=False`), 502 |
| POST | `chat/conversations/{id}/attachments` | `upload_attachment` | `multipart/form-data` field `file` (image, ≤5MB) | `{"attachmentId":str, "width":int\|null, "height":int\|null}` (`width`/`height` are cmd's own CONVERTED-image dims, not the original upload's); 404, **422** (backend unsupported, or `AttachmentError` — oversize/wrong-type/unreadable), **502** (`AIBackendError` — cmd upload failed) |
| POST | `chat/uploads` | `upload_attachment_unscoped` | same multipart shape as the scoped route | same response shape — the session-less stage for the "New conversation" compose (no conversation exists yet; cmd treats the session id as an optional janitor hint only). **422** (backend unsupported, or `AttachmentError`), **502** |
| GET | `chat/uploads/{upload_id}/bytes` | `get_upload_bytes` | — | the upload's served (converted) bytes, proxied from cmd's own `GET /api/uploads/{id}/bytes` — what the transcript's thumbnails/lightbox point at (decisions/00110). `Cache-Control: private, max-age=31536000, immutable` (bytes never change after the upload-time conversion); **404** (unknown/expired id, mirroring cmd's own 404/410 via `UploadNotFoundError`), **422** (backend unsupported), **502** |
| POST | `chat/conversations/{id}/rename` | `rename_conversation` | `{"title":str}` | `<conversation summary>`; 404 |
| GET | `chat/conversations/{id}/stream?includeThinking=` | `conversation_stream` | query `includeThinking?` | **SSE**, see §4; 404 |

`<conversation summary>` = `{convId, title, createdAt, status, failureReason, failureMessage,
working}` (`chats.py:conversation_summary`; `status ∈ pending|ready|failed`). `working`
(decisions/00097, 00099, 00100) is a live "is the assistant actively working on this right
now" flag — TTL-cached (~5s, `chat_working.WorkingCache`) from the same cmd `activity ==
"active"` check the open conversation's own stream-driven UI uses (`activity` is cmd's own
enum — `"active"|"idle"|"done"|"unknown"`, a session-store mtime-age threshold computed by
`engine/chats/session_introspect.py:_activity`, never a timestamp wixy parses itself);
always `false` for a `pending`/`failed` conversation
(never polled — only a `ready` one has a live cmd status worth checking). **Freshness differs
by call site**: `GET chat/conversations` actively refreshes stale entries (bounded 2s per
batch, regardless of cmd's own patience); `GET state`'s `chats` field reads the SAME cache
read-only (never triggers a refresh, zero added latency) — see [ai-chat.md](ai-chat.md).

`state.chatAttachmentsSupported` (decisions/00103) mirrors `app.state.ai_backend.
supports_attachments` — a cheap, non-I/O bool read (no live cmd call), gating whether the
chat composer's attach affordance renders at all. `true` for `CmdAIBackend` (the fleet
edition, the only one live at `ca.cinnamons.uk`); `false` for `AnthropicAIBackend`
(standalone/milestone 6, no attachment mechanism of its own yet).

`<admin section>` = `{id, navLabel, title, description, page, collections:[<admin
collection>]}`; `<admin collection>` = `{path, label, itemNoun, schema, alignAspect, tab,
fields:[<admin field>]}` — `alignAspect` is `{w, h} | null` (from the registry's
optional `"alignAspect": "W:H"`); when non-null AND the collection has ≥2 `image`
fields, the section panel offers the before/after aligner on its cards and in its add
flow (decisions/00111); `tab` is `string | null` (decisions/00125) — collections sharing
the same `tab` text render together under a switchable tab strip when a section has more
than one distinct group; `null`, or every collection sharing one group, renders exactly as
before (no tab UI); `<admin field>` = `{key, kind:"image"\|"text"\|"choice"\|"toggle"\|"url",
label, options:[{value,label}], optionsFrom:string\|null, required:bool}` (decisions/00098;
`toggle` added decisions/00117; `url` added decisions/00120 — same plain-input UI as `text`
plus an "Open ↗" link once the value looks like a real URL; `optionsFrom`/`required` added
decisions/00124) — a plain camelCase mirror of
`builder.config.ProjectConfig.admin_sections`
(`routes_admin_api.py:_admin_sections_snapshot`), registry-driven (Inv 1: no site literals
in engine code — `ca.json`'s `adminSections` array declares the actual "Before & After"
section; an empty registry reads as `[]`, never absent). Drives `admin-ui`'s dynamically
rendered nav entries + `sectionPanel.ts`'s management screen for each declared section —
see [editor-and-admin-ui.md](editor-and-admin-ui.md).

For a `choice`-kind field, `optionsFrom` (non-null) names another collection's dotted
path (e.g. `gallery.categories`) whose OWN current items supply the selectable options at
render time (each item's `value`/`label` text fields become one option), taking priority
over the static `options` array when both are present — this is what lets a project make a
choice set itself admin-editable (a category list) instead of a registry literal only a
developer can change (decisions/00124). `required` (default `false`) gates whether the
add-new-item wizard's Save button stays disabled while that field is blank
(`sectionPanelModel.isNewItemComplete`) — see [editor-and-admin-ui.md](editor-and-admin-ui.md).

`state.pages[].editable` = `(source.pages_dir / "<slug>.html").exists()` — a page is editable
iff its template is on disk, so a duplicated-but-unpublished page (staged only in the overlay)
is `editable:false` until publish (decisions/00024 §4 — page duplicate/delete; the pages panel
disables Edit rather than linking to a preview that would 404). The whole `state` read runs under `tree_lock()`
(`_build_state` → `_build_state_locked`) so a snapshot never observes a template
mid-replacement — see [serving-and-overlay.md](serving-and-overlay.md) §Concurrency.

### Engine (`/api/admin/engine/*`, all Auth: CF, **standalone edition only**)

spec/independence/04 §2. `wixy_server/routes_engine.py`. **404s entirely on the fleet
edition** (`settings.edition != "standalone"` or `settings.engine_repo` unset) — these
routes don't exist there, not merely gated. Talks to GitHub via `wixy_server/github.py`'s
`GitHubClient`, one shared `app.state.github_client` instance for the app's whole
lifetime (not constructed per request — decisions/00057).

| Method | Path | Handler | Request | Response |
|---|---|---|---|---|
| GET | `engine/status` | `get_engine_status` | — | `{"engineRepo":str, "currentSha":str\|null, "commitsBehind":int\|null, "changelog":[{sha,subject,author,when}], "checkedAt":float\|null, "stale":bool, "checkError":str\|null, "updateRun":{status,conclusion,htmlUrl,createdAt}\|null}`; **404** (not standalone) |
| POST | `engine/update` | `post_engine_update` | requires `Content-Type: application/json` (no body) | `{"triggered": true}`; 404, **415** (missing/wrong Content-Type — CSRF guard, no other admin mutation takes zero body so this is the one route a forged form POST could otherwise fire), **502** (GitHubApiError) |
| POST | `engine/rollback` | `post_engine_rollback` | requires `Content-Type: application/json` (no body) | `{"triggered": true}`; 404, **415**, **502** (GitHubApiError) |

`commitsBehind`/`changelog` are cached 15 min (`EngineStatusCache`, one process-lifetime
slot) — a stale/unreachable GitHub API falls back to whatever's cached (`checkError` set,
never a 5xx for the whole endpoint: "never blocking state"). `update`/`rollback` both
dispatch `.github/workflows/sync-upstream.yml` (lives in the engine repo, ships to her
fork via a normal sync) with a `mode` input — `sync` merges upstream and, on a clean
merge, re-tags the current GHCR `:latest` as `:rollback` before pushing; `rollback` does
no git/build at all, it just re-points `:latest` back at `:rollback` (a pure registry
retag) so Watchtower's own poll redeploys it. Neither route waits for the workflow to
finish — the Engine admin-ui card polls `status`'s `updateRun` field for progress.

### AI (`/api/admin/ai/*`, all Auth: CF, **anthropic backend only**)

spec/independence/05 §2. `wixy_server/routes_ai.py`. **404s entirely when
`settings.ai_backend != "anthropic"`** (the fleet's `cmd` backend has no
monthly-budget concept at all) — same "this feature doesn't exist here, not a
permission problem" reasoning as the Engine routes above.

| Method | Path | Handler | Request | Response |
|---|---|---|---|---|
| GET | `ai/budget` | `get_ai_budget` | — | `{"monthToDateUsd":float, "monthlyBudgetUsd":float}`; **404** (backend isn't anthropic), **502** (worker unreachable) |

### System (`/api/admin/system/*`, Auth: CF, **both editions**)

spec/independence/06 §3. `wixy_server/routes_system.py`. NOT edition-gated
(unlike Engine/AI above) — a system-health summary is meaningful on the
fleet edition too, which just reports `backup: {stale: true, ...}` always
(no `backup` compose service runs there). One combined fetch for the whole
Settings → System card.

| Method | Path | Handler | Request | Response |
|---|---|---|---|---|
| GET | `system/status` | `get_system_status` | — | `{"backup":{"lastAttemptAt":str\|null,"ok":bool\|null,"verified":bool\|null,"error":str\|null,"stale":bool}, "diskUsage":{"totalBytes":int,"usedBytes":int,"freeBytes":int}, "lastPublish":{"version":int,"when":str}\|null, "engine":{"currentSha":str\|null,"edition":str}}` |

`backup.stale` is `true` whenever no backup has ever run, the last run
failed or wasn't verified, or the last successful run is more than 48h old
(spec's own "banner when > 48 h") — computed server-side so the frontend
never does its own date math. Reads `wixy_server/backup/status.py`'s status
file (written by the separate `backup` compose service, never by this
process) off a fixed, non-configurable container path — see that module and
`routes_system.py`'s own docstrings.

### Server chat (`/api/admin/server/*`, Auth: CF **plus** a second in-app gate)

spec/server-chat/00-brief.md. `wixy_server/routes_livechat.py` +
`wixy_server/routes_livechat_media.py` + `wixy_server/routes_livechat_cookout.py` (Cookout, the `server/cookout*` rows) + `wixy_server/routes_livechat_adventure.py` (Adventure Time,
the `server/adventure*` rows below). The PIN-protected admin live chat (disguised as a
"Server" nav tab) — see [livechat.md](livechat.md) for the full picture. **Every route below
except `POST unlock`, `POST unlock-with-grant` and `GET media/*`** requires the header
`X-Wixy-Server-Token` (a signed, 12h-lived unlock token minted by `POST unlock` — or by
`POST unlock-with-grant` on a device that keeps itself unlocked, livechat.md §16 — held only in the browser's JS
memory — never localStorage/cookies/URLs); a missing/invalid/expired token (including a header
value that is not pure ASCII), or one passed as a query parameter instead of the header, is
**401** `{"error":"locked"}`. `GET media/*` is
signed per-URL instead (`?exp=&sig=`), since `<img>`/`<video>`/`<audio>` tags can't send a
header.

| Method | Path | Handler | Request | Response |
|---|---|---|---|---|
| POST | `server/unlock` | `unlock` | `{"pin":str(4-16 ASCII digits)}` — first a CSRF guard (no token exists yet to gate this route): the request must be `Content-Type: application/json`, must carry `X-Wixy-Server-Unlock: 1`, and a `Sec-Fetch-Site` header that is present must be `same-origin`; each of those three headers must appear exactly once, and a duplicated line is refused rather than decided by whichever value comes first (`unlock_request_refusal` in `livechat/tokens.py`); a refusal happens before the body is read or cmd is contacted, charging nothing; then the route parses the raw JSON body itself — any other body or PIN (invalid/empty/non-UTF-8 JSON, a non-object, a missing or misspelled `pin`, a non-string or nested `pin`, a shorter/longer/non-digit PIN) is answered locally and wixy never calls cmd for it | 200 `{"token":str,"expiresAt":float}`; 415 `{"error":"unsupported_media_type"}` (body not JSON); 403 `{"error":"forbidden"}` (guard header missing, or `Sec-Fetch-Site` not `same-origin`); **422 `{"error":"invalid_pin"}`** (every rejected body/PIN shape above — one redacted body, the submitted value is never echoed or logged); 401 `{"error":"wrong_pin","attemptsLeft":int\|null}`; 429 `{"error":"locked_out","retryAfterS":int}` + `Retry-After` header; 409 `{"error":"pin_changed"}` (cmd's PIN rotated mid-check, nothing spent); 503 `{"error":"not_configured"}` (unknown app key, or no verifier on standalone) / `{"error":"pin_service_unavailable"}` (cmd unreachable/faulted) |
| POST | `server/device-grants` | `create_device_grant` | `{"pin":str(4-16 ASCII digits),"label":str\|null(≤80, control characters dropped, no lone UTF-16 surrogate)}` — the same request guard as `unlock` first (JSON content type, `X-Wixy-Server-Unlock: 1`, `Sec-Fetch-Site` same-origin), then the unlock token, then the label (a bad one — including a lone surrogate, audit F5 — is refused BEFORE cmd is asked), then cmd verifies the PIN exactly as for `unlock` — an attempt is charged — through the same helper, so the mapping cannot drift | **201 `{"grantId":hex32,"secret":b64url(43 chars),"token":str,"expiresAt":float}`** with `Cache-Control: no-store` (the secret is returned here and nowhere else; the server keeps only its SHA-256); the returned `token` is BOUND to `grantId` (§9/audit F4 — the device is going into permanent mode at once, so an unbound token here would reopen the hole a later revoke is supposed to close); 401 `{"error":"locked"}` (no/invalid token — cmd is never asked); the guard's 403/415; 422 `{"error":"invalid_pin"}` (malformed PIN or body) / `{"error":"invalid","detail":…}` (bad label); and every PIN outcome of `unlock` with the SAME status and body (401 `wrong_pin`, 429 `locked_out` + `Retry-After`, 409 `pin_changed`, 503). An identity holds at most five live grants: a sixth revokes the oldest |
| POST | `server/unlock-with-grant` | `unlock_with_grant` | `{"grantId":hex32,"secret":b64url(43 chars)}` — the request guard first; **no token (the device is locked when it asks), no PIN, cmd is never contacted** | 200 `{"token":str,"expiresAt":float}` with `Cache-Control: no-store` — the token is BOUND to `grantId` (§9/audit F4); **401 `{"error":"grant_invalid"}` — one reason-free body for an unknown id, a wrong secret, a revoked grant, one unused for 30 days, another CF identity's grant, or any malformed `grantId`/`secret`**; 429 `{"error":"rate_limited","retryAfterS":int}` + `Retry-After` (10 failures per identity per minute, counted in memory per process; a refused guard or a non-object body is not a failure); 422 `{"error":"invalid","detail":…}` (body is not a JSON object); 403/415 the guard |
| DELETE | `server/device-grants/{grantId}` | `revoke_device_grant` | — (the guard headers, INCLUDING `Content-Type: application/json` even with no body, plus the token) | 204 (idempotent: revoking an already-revoked own grant is 204 again *while its row still exists* — see the known limit below); 404 `{"error":"not_found"}` for an unknown id, a malformed id, and another identity's grant — indistinguishable; 401 locked; 403/415. Revoking the grant a BOUND token is itself bound to ends that session too (§9/audit F4): the server never mints a replacement token here, so the client locks and re-asks for the PIN. **Known limit (audit F3, accepted, not fixed):** the janitor deletes a revoked row after 7 days; a repeat DELETE for that same now-gone id past that point is 404 `not_found`, indistinguishable from an id that never existed — idempotency in practice, not in the literal response code, past that window. Harmless: the client already clears its local keys on ANY non-2xx response to this route |
| DELETE | `server/device-grants` | `revoke_all_device_grants` | — (guard headers + token) | 204 — revokes every OTHER live grant of the requesting identity ("Sign out other devices"); a caller whose OWN token is bound to a grant keeps that one grant (§9/audit F4 sub-ruling (ii) — the button signs out *other* devices, not the one that clicked it); an unbound caller (a plain PIN session) revokes all of them; 401 locked; 403/415 |
| POST | `server/voice-heard` | `mark_voice_heard` | `{"ids":[str]}`, 1–256 IDs of 1–128 characters, no extra fields | 204 with no body. Adds markers for sent, non-view-once voice notes for the unlocked account. Duplicates and missing or ineligible IDs do nothing. 401 locked, 422 invalid input |
| GET | `server/messages?before=&limit=&around=&after=` | `get_history` | query `limit?:int(1-100,default 50)` and at most one of `before?:int`, `around?:int` (a message's neighbourhood, half either side), `after?:int` (the next page newer) (decisions/00208) | `{"messages":[<Message>], "hasMore":bool, "cursor":int, "voiceHeard":{"scope":str,"cursor":int\|null,"ids":[str]}}` with only this account’s heard IDs on the page and a private cursor on the newest page, ascending by `seq`; `around`/`after` also carry `"hasNewer":bool`, and `hasMore` then means anything older than this page; a deleted `around` target is simply absent; 422 (`limit` out of range, more than one of the three) |
| POST | `server/messages/search` | `search_messages` | (token) body `{q:str(1-200), before?:int, only?:int, limit?:int(1-100,default 30)}` | 200 `no-store` `{"results":[{"seq":int,"sender":str,"createdAt":float,"source":"text"\|"transcript","parts":[{"text":str,"match":bool}],"matched":[str]}],"hasMore":bool,"total":int}`, newest first; `total` counts the whole chat; `only` asks about one message; a POST so the words are never in a URL; view-once never found; 422 (bad `q`/`limit`); 401 locked |
| POST | `server/messages` | `send_message` | `{"clientId":str(8-64),"sender":str(1-32,trimmed),"deviceId":str(8-64),"text":str\|null(≤200000),"attachmentIds":[hex32](0-10),"replyToSeq":int(≥1)?,"replyQuote":{"start":int,"end":int}?,"wyrSeq":int(≥1)?}` — `replyQuote` optional: the part of the target's text being quoted, in code points, `0 ≤ start < end` (otherwise 422; a range past the end of the target's text quotes all of it); `replyToSeq` optional, omitted for an ordinary message; a target that no longer exists (or never did) is silently dropped, sending as a plain message, never a 500. `wyrSeq` optional: set when the message is sent from inside a game's chat — a would-you-rather round's OR an Adventure Time round's (the historical names `wyrSeq`/`wyrRef` mean "the game-chat anchor of ANY game"; renaming them would break cached clients mid-deploy) — the message is an ordinary one (it stays in the main chat) AND is associated with that round (`wyrRef` + `wyrRefKind` on the wire, Inv 54/56); a `wyrSeq` naming no game round is a 404, nothing is created | 201 `{"message":<Message>}` (200 + the SAME message on a replayed `clientId` — idempotent); 422 `{"error":"invalid","detail":str}` (empty text with no attachments, too long, bad sender, an unknown/already-used/failed attachment id, or `replyToSeq`/`wyrSeq` present and not an integer ≥1 — booleans rejected); 404 `{"error":"not_found"}` (`wyrSeq` names no would-you-rather or Adventure Time round) |
| PUT | `server/messages/{seq}/reactions` | `set_reaction` | `{"emoji":str,"sender":str(1-32,trimmed,no control chars),"reacted":bool}` — no other keys; `emoji` must be one of the six in `livechat/reactions.py`, compared as exact code points (the heart is U+2764 U+FE0F); `reacted` is the DESIRED state, not a toggle | 200 `{"message":<Message>}` — the message as the server now holds it; a request that changes nothing is still 200 but writes **no** `message_updated` event; 404 `{"error":"not_found"}` (unknown, deleted, or too-large `seq`; never a 500); 422 `{"error":"invalid","detail":str}` (emoji off the list, bad sender) or FastAPI's validation shape (unknown key, non-boolean `reacted`); 401 `{"error":"locked"}` |
| DELETE | `server/messages/{seq}` | `delete_message` | — | 204 when DB scrub and media cleanup are complete; otherwise 202 `{"erasurePending":true}`; idempotent even when the message is already gone |
| POST | `server/messages/canvas` | `send_canvas_message` | `{"clientId":str(8-64),"sender":str(1-32,trimmed),"deviceId":str(8-64)}` (extra keys → 422) — a text-less, attachment-less message with `canvas = 1`; runs the same notifier + push hooks as an ordinary send | 201 `{"message":<Message>}` with `"canvas":true` (200 on replayed `clientId`); 422 `{"error":"invalid","detail":str}` |
| POST | `server/wyr` | `create_wyr_round` | `{"clientId":str(8-64),"sender":str(1-32,trimmed),"deviceId":str(8-64)}` (extra keys → 422) — picks a random unplayed bank question — preferring one whose pictures the pool already holds — and supersedes any open round; with a pooled pair the two photo attachments are attached BEFORE the response, otherwise both pictures are painted in the background; runs the ordinary notifier + push hooks | 201 `{"message":<Message>}` with `"wyr":{"state":"voting","rev":1}` and, when a pooled pair was used, both photo attachments already present in `attachments` (ordinal 0 = option A, 1 = B; `processing` until the media queue renders them) (200 on replayed `clientId`; a replay consumes no pooled pair); 422 `invalid`; 503 `{"error":"game_unavailable"}` (empty bank) |
| GET | `server/wyr/{seq}?as=<sender>` | `get_wyr_round` | — | 200 the viewer-filtered view `{seq,state,rev,revealDeadline:number\|null,question:{id,category,a,b},images:"none"\|"pending"\|"done"\|"failed" (the picture job's state — a card waits only while pending),players:[{name,vote,answered,revealed}],you:{slot,vote,choice,guess,revealed}\|null,result:{players:[{name,choice,guess}],guessed:[bool,bool],agree:bool}\|null}` — `revealDeadline` is a Unix timestamp in seconds only while the 30-second two-player Reveal window is active; expired/legacy requests are presented as inactive. `result` is non-null only when `state=="revealed"`, and the other player's `choice`/`guess` appear nowhere else (Inv 54); a name asserted under a different sign-in than the one that took its slot is a stranger (`you:null`); 404 `{"error":"not_found"}` |
| POST | `server/wyr/{seq}/vote` | `vote_wyr_round` | `{"sender":str,"vote":"play"\|"skip"}` | 200 the caller's view; 404 `not_found`; 409 `{"error":"full"\|"bad_state"}` |
| POST | `server/wyr/{seq}/answer` | `answer_wyr_round` | `{"sender":str,"choice":"a"\|"b","guess":"a"\|"b"}` | 200 the caller's view; 404; 409 `{"error":"not_player"\|"bad_state"}` |
| POST | `server/wyr/{seq}/reveal` | `reveal_wyr_round` | `{"sender":str}` | 200 the caller's view; first press starts a 30-second window; a distinct second player press strictly before `revealDeadline` reveals the result; repeated first-player presses do not extend it, and an expired press starts a new window; 404; 409 `{"error":"not_player"\|"bad_state"}` |
| POST | `server/messages/view-once` | `send_view_once_message` | `{"clientId":str(8-64),"sender":str(1-32,trimmed),"deviceId":str(8-64),"attachmentId":hex32,"durationS":2\|5\|30\|null,"tease":bool,"spotlight":bool?,"replyToSeq":int(≥1)?,"replyQuote":{"start":int,"end":int}?}` — exactly one attachment (photo or video), no text; `tease` permitted only for photos; `spotlight` is a TRANSITIONAL alias of `tease` for tabs loaded before the rename (either key switches Tease on; remove after 2026-10-27, decisions/00172); 422 `not_ready` if attachment is not ready | 201 `{"message":<Message>}` (200 on replayed `clientId`); 422 `{"error":"invalid","detail":str}` or `{"error":"not_ready"}` |
| POST | `server/messages/{seq}/view-once/open` | `open_view_once` | `{"claimId":hex32,"sender":str(1-32,trimmed)}` — claims the single view; sender cannot claim own message (403 `own_message`) | 200 `{"durationS":int\|null,"tease":bool,"spotlight":bool,"kind":"photo"\|"video","mime":str}` (`spotlight` = transitional alias of `tease`, remove after 2026-10-27); 403 `{"error":"own_message"}`; 404 `{"error":"not_found"}`; 409 `{"error":"already_opened"}`; 422 `{"error":"invalid","detail":str}` |
| GET | `server/messages/{seq}/view-once/content` | `get_view_once_content` | — (`X-Wixy-View-Claim: <claimId>` header required; verified against claim and claimant identity; expires after 600s) | 200 raw stream (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`); erased via Inv 46 upon complete delivery; 403 `{"error":"forbidden"}` (missing/malformed/wrong claim header or wrong email); 404 `{"error":"not_found"}`; 410 `{"error":"expired"}` |
| POST | `server/wipe` | `wipe_chat` | exactly `{"confirm":"WIPE"}` | 204 when DB scrub and media cleanup are complete; otherwise 202 `{"erasurePending":true}`; every other body, including extra keys, is 422 |
| GET | `server/stream?after=&voiceAfter=` | `stream` | query `after?:int` (event cursor) and `voiceAfter?:int` (private history cursor, nonnegative) | **SSE**, see §4. Supplying `voiceAfter` enables id-less `voice_heard` frames with `{"cursor":int,"ids":[str]}` scoped to the unlocked account. Resume each cursor independently. |
| POST | `server/drawings` | `create_drawing` | `{"clientId":str(8-64),"anchorSeq":int(1-Sqlite max),"columnWidth":float(200-4000),"sender":str(1-32,trimmed),"deviceId":str(8-64),"stroke":{"strokeId":str(8-64),"color":str(one of the 8 in `livechat/drawings.py`),"width":2\|4\|8\|14,"points":[[int,int]](2-1000 pairs, x∈[-50,columnWidth+50], y∈[-20000,20000])}}` — `clientId` is the idempotency key (spec/server-chat/07-live-drawing.md §3/§4) | 201 `{"id":int,"rev":int}` (a fresh drawing); 200 (same body, a replayed `clientId` — the same drawing, unchanged); 404 `{"error":"not_found"}` (`anchorSeq` unknown or deleted); 409 `{"error":"full"}` (the anchor already has 20 drawings); 422 `{"error":"invalid","detail":str}`; 401 locked |
| POST | `server/drawings/{id}/strokes` | `append_drawing_stroke` | `{"strokeId":str(8-64),"color":str,"width":2\|4\|8\|14,"points":[[int,int]]}` — `strokeId` is the idempotency key | 200 `{"rev":int}` (a repeated `strokeId` is a no-op 200 with the CURRENT rev, unchanged); 404 `{"error":"not_found"}` (unknown, deleted or out-of-range drawing id); 409 `{"error":"full"}` (the drawing already has 200 strokes); 422 `{"error":"invalid","detail":str}` (a point's x is bounded by THIS drawing's stored `column_width`+50, applied by the store inside the append transaction because the body carries no `columnWidth`; the route's own pre-check only applies the global maximum); 401 locked |
| DELETE | `server/drawings/{id}` | `delete_drawing` | — | 204, idempotent (an unknown or out-of-range id is 204 too; either person may delete any drawing — Inv 46's "Delete for everyone" pattern, no ownership check). Erasure like `DELETE server/messages/{seq}` (spec 07 §6, Inv 53): the delete and the "a WAL scrub is owed" marker commit together, then the scrub runs BEFORE the answer, so **204 means the strokes' bytes are gone from `server.db` and its WAL**; **202 `{"erasurePending":true}`** means the delete committed and the background scrubber owes the rest (a client treats any 2xx as deleted); 401 locked |
| GET | `server/messages/{seq}/drawings` | `get_message_drawings` | — | 200 `{"drawings":[<Drawing>]}`, oldest `id` first, `[]` for a message with none or an unknown or out-of-range `seq` (never 404 — the summary already told the client whether to bother calling this); 401 locked |
| POST | `server/gift/open` | `post_gift_open` | `{"seq":int}` from 1 through 2^53−1. Relays only this number to each open stream, including the caller. No database access. | 200 `{"ok":true}`, 401 locked, 422 invalid, 429 after five requests in ten seconds per grant or unlocked token |
| POST | `server/drawings/live` | `post_drawing_live` | `{"drawingClientId":str,"anchorSeq":int,"columnWidth":float,"strokeId":str,"batch":int,"color":str,"width":int,"points":[[int,int]](≤200 pairs),"cancel":bool(default false)}` — `cancel:true` skips `color`/`width`/`points` validation entirely (a withdrawal carries no real stroke); relayed through the in-memory `DrawingBroker` to EVERY open `/stream` connection (the posting tab's own included) as an id-less `drawing_live` frame (§4) — **never persisted, logged, or written to a file** (Inv 40/46/53) | 200 `{"ok":true}`; 429 `{"error":"rate_limited","retryAfterS":int}` + `Retry-After` header (more than 30 batches/second for this device: its grant when the token is grant-bound, else this unlocked session's token, never a body field); 422 `{"error":"invalid","detail":str}` (also: `drawingClientId`/`strokeId` not 8-64 characters, `anchorSeq` not 1..2^53-1, `batch` not 0..10,000,000); 401 locked |
| POST | `server/adventure` | `create_adventure` | `{"clientId":str(8-64),"deviceId":str(8-64),"sender":str(1-32,trimmed)}` (extra keys → 422) — starts an Adventure Time round (livechat.md §23, Inv 56): a text-less anchor message + an `adv_rounds` row in `spin_lng`; every round still in `spin_lng\|spin_lat\|country\|destination` is abandoned in the same transaction (a `chosen` round never is); runs the ordinary notifier + push hooks | 201 `{"message":<Message>}` with `"adventure":{"state":"spin_lng","pack":"none","rev":1}` (200 on a replayed `clientId`); 422 `{"error":"invalid","detail":str}`; 503 `{"error":"game_unavailable"}` (no destination bank, or every destination rejected/banked) |
| GET | `server/adventure/bank` | `get_adventure_bank` | — (declared BEFORE `adventure/{seq}`) | 200 `{"trips":[{"seq","unitId","unitName","destination":<Dest>,"headline":str\|null,"pack":<pack state string>}]}`, banked rounds newest first (the headline is the research's, once it is `ready`); deleting a trip's message removes it |
| GET | `server/adventure/settings` | `get_adventure_settings` | — (declared BEFORE `adventure/{seq}`) | 200 `{"includeAdvised":bool,"advisedUnits":[{"id","name"}]}` — the game's shared preference (operator decision #2113): whether places under a whole-country UK "advise against all travel" are in the draw (default `false`) and the units it governs |
| PUT | `server/adventure/settings` | `put_adventure_settings` | `{"includeAdvised":bool}` (a real boolean; extra keys → 422) | 200 same body as GET. A real change bumps every round still in `spin_lng\|spin_lat` (their view's `eligible` is computed at READ time from the setting) and announces it, so both screens re-read; an unchanged value changes nothing. A wipe leaves it alone |
| GET | `server/adventure/{seq}` | `get_adventure` | — | 200 the round's view: `{seq,state,rev,serverNow:float,startedBy,eligible:[unitId]\|null (only while state is spin_lng\|spin_lat),spins:{lng:<Spin>\|null,lat:<Spin>\|null},landing:{point:[lng,lat],sea:bool,land:[lng,lat],centre:[lng,lat],landUnit,landUnitName}\|null,country:{candidates:[{id,name}],seed:uint32,rouletteAt:float,chosen:{id,name}\|null,by:str\|null}\|null,destination:{candidates:[<Dest>],seed:uint32\|null,rouletteAt:float\|null,chosen:<Dest>\|null,by:str\|null}\|null,pack:{state:"none"\|"pending"\|"ready"\|"failed"\|"unavailable",data:<Pack>\|null,error:str\|null,canRetry:bool,images:"pending"\|"done",pictures:{hero:[<Picture>],items:{"<sectionKey>:<itemIndex>":<Picture>}}},decidedBy:str\|null}`. `<Spin>` = `{by,from,delta,durationMs,at}`; `<Dest>` = `{id,name,region,lat,lng,kind,blurb}`; every time is epoch seconds on the SERVER's clock (`serverNow` lets a client work out its offset). `destination.seed`/`rouletteAt` are `null` when the country had exactly one destination left (the round went straight to `chosen`). `<Pack>` = `{headline,summary,wikipedia:str\|null,sections:[{key:"dishes"\|"food"\|"stay"\|"culture"\|"sights"\|"do"\|"practical",title,items:[{name,detail,url:str\|null,wikipedia:str\|null}]}],bestTime,gettingThere,travelAdvice,sources:[{title,url}]}`, already sanitised (only `http(s)` URLs; `wikipedia` is the English Wikipedia article TITLE the server used to find a picture — a hint, never a link to load). `dishes` (title "Local food to try", always the FIRST section when present, 4-6 items, each `url: null` and `wikipedia` = the article of the dish itself) lists the area's signature dishes and drinks; `food` ("Where to eat") lists specific places; a pack without `dishes` is valid. **Pictures** (spec 08 §4.3a, livechat.md §23, Inv 56): after the text pack lands `ready` the SERVER finds and fetches the pictures (the browser never contacts a third-party image host) and stores them as ordinary private photo attachments on the round's anchor message (so the anchor `Message.attachments` carries them — a client must not draw them as a photo strip). `<Picture>` = `{thumbUrl,fullUrl,credit,page,caption:str\|null}` — signed media URLs minted per response, `credit` e.g. `"Jane Doe, CC BY-SA 4.0"` or a site's name (shown small as "Photo: <credit>", linking to `page`, a Commons file page or the venue's page), `caption` e.g. the article's short description. `pictures.hero` = the hero photos in order (up to 6, typically 5); at most 22 pictures in all — hero 6, `dishes:<i>` 6, every other item 10; a dish with no qualifying photo is simply absent (text-only); `pictures.items` maps `"<section key>:<item index in that section's items>"` (e.g. `"food:0"`, `"sights:2"`) to its picture; only slots with a picture appear, and only once the attachment is `ready` (a still-processing one is omitted). `images` is `"pending"` while pictures are still on their way (the hunt is running, or a stored picture is still processing) and `"done"` otherwise — also when none are coming (no picture source on this server, nothing found, the round was rejected) and before the text pack exists. The round's `rev` (and `Message.adventure.rev`) moves each time a picture becomes ready, so a re-fetch on a `rev` change sees them. `canRetry` is true when `POST …/pack/retry` would be accepted; 404 `{"error":"not_found"}` (unknown, deleted, out-of-range or non-round `seq`) |
| POST | `server/adventure/{seq}/spin` | `spin_adventure` | `{"sender":str,"axis":"lng"\|"lat","from":number,"delta":number,"durationMs":number,"result"?:{"point":[lng,lat],"sea":bool,"land":[lng,lat],"centre":[lng,lat],"landUnit":unitId,"candidates":[unitId](1-10 unique)}}` (extra keys → 422). `\|from\|≤1e6`, `720≤\|delta\|≤3960`, `3500≤durationMs≤7000` (degrees / ms; all finite); every point `[lng,lat]` in degrees (lng∈[-180,180], lat∈[-90,90]); `result` is REQUIRED for `lat` and REFUSED for `lng`; `landUnit` and every candidate must be playable bank units (a whole-country-advised unit only while `includeAdvised` is on) and `landUnit` ∈ `candidates`. `lng` is valid in `spin_lng` (→ `spin_lat`); `lat` in `spin_lat` (→ `country`: stores landing + candidates, `seed = random uint32`, `rouletteAt = now + durationMs/1000 + 5`) | 200 the view; 409 `{"error":"bad_state"}` (wrong state, or a DIFFERENT move after the state advanced — replaying the SAME axis+from+delta is a 200 with the unchanged view); 422 `{"error":"invalid","detail":str}`; 404 |
| POST | `server/adventure/{seq}/stop` | `stop_adventure` | `{"sender":str,"stage":"country"\|"destination","choice":str(1-64)}` — `choice` is the candidate the presser SAW lit and must be in that stage's candidates. Country stop: the unit's top 5 remaining destinations (rank order, taken only if ≥40 km from every one already taken, any shortfall filled from the skipped ones; rejected + banked removed) become the roulette (`destination`, `seed`, `rouletteAt = now + 3.5`); exactly 1 left → straight to `chosen`. Destination stop → `chosen` and the holiday-pack job starts (`pack` is `pending`, or `unavailable` with no researcher) | 200 the view; 409 `{"error":"too_early"}` (before the roulette's `rouletteAt`, with 1 s tolerance), `{"error":"exhausted"}` (the country has nothing left in play — the round stays in `country`), `{"error":"bad_state"}` (wrong state or a different choice already made; the SAME stage+choice replayed is a 200); 422 `invalid` (choice not a candidate, bad shape); 404 |
| POST | `server/adventure/{seq}/decide` | `decide_adventure` | `{"sender":str,"decision":"bank"\|"reject"}` — only from `chosen`. `reject` also adds the destination to the never-again list in the same transaction, and ends a still-running research (`pack` → `failed`); `bank` keeps the trip (and takes the place out of later draws). A pack still `pending` when banked still lands | 200 the view (the SAME decision replayed is a 200; the opposite one is 409); 409 `bad_state`; 404 |
| POST | `server/adventure/{seq}/pack/retry` | `retry_adventure_pack` | `{"sender":str}` — valid for a `chosen` or `banked` round whose pack is `failed` (or `unavailable`) while a researcher exists; the pack goes back to `pending` and the job restarts. A pack already `pending` is a 200 no-op | 200 the view; 409 `bad_state` (pack `ready`/`none`, no researcher, or a `rejected`/undecided round); 404 |
| POST | `server/adventure/live` | `post_adventure_live` | `{"anchorSeq":int(1..2^53-1),"clientId":str(8-64),"axis":"lng"\|"lat","rotation":[lng,lat](finite, \|v\|≤1e6),"points":[[x,y,t]](0-32; \|x\|,\|y\|≤3 in globe-radius units; 0≤t≤600000 ms),"frame":int(0..10,000,000),"end":bool(default false)}` (extra keys → 422) — the dragger's finger trail (spec 08 §3.5), relayed to EVERY open `/stream` connection as an id-less `adventure_live` frame (§4) — **never persisted, logged, or written to a file** (Inv 40/46/56); no round lookup (it is only a relay) | 200 `{"ok":true}`; 429 `{"error":"rate_limited","retryAfterS":int}` + `Retry-After` (more than 30 frames/second for this identity — its OWN limiter, same authenticated key as drawing live); 422 `invalid`; 401 locked |
| POST | `server/cookout` | `create_cookout` | `{"clientId":str(8-64),"deviceId":str(8-64),"sender":str(1-32,trimmed),"blind":bool(default false, a real boolean),"mode":str(default "classic"; see "Cookout game modes" below)}` (extra keys → 422) — starts a Cookout round (livechat.md §24, Inv 57): a text-less anchor message + a `cookout_rounds` row in `picking`; any Cookout round still `picking` is abandoned in the same transaction (a `finished` one never is); binds the sender to slot 1, shuffles the role schedule and deals turn 1's first pair; runs the ordinary notifier + push hooks. `blind` is fixed for the round | 201 `{"message":<Message>}` with `"cookout":{"state":"picking","blind":bool,"mode":str,"pickedCount":0,"concepts":"none","bankedCount":0,"rev":int}` (200 on a replayed `clientId`); `Cache-Control: no-store`; 422 `{"error":"invalid","detail":str}`; 503 `{"error":"game_unavailable"}` (no ingredient bank, it cannot deal a pair, or the requested mode is not switched on by `WIXY_COOKOUT_MODES`); 401 locked |
| GET | `server/cookout/bank` | `get_cookout_bank` | — (declared BEFORE `cookout/{seq}`) | 200 `{"recipes":[{"seq":int,"conceptId":"a"\|"b"\|"c","title":str,"vibe":str,"description":str,"serves":2,"prepMinutes":int,"cookMinutes":int,"totalMinutes":int,"bankedAt":float,"requestedBy":str,"picture":<CookoutPicture>\|null}]}` — the Recipe book: only `banked` recipes, ordered `bankedAt` newest first, then `seq` newest, then `conceptId`; `picture` is `null` until that dish's picture attachment is `ready`; deleting the round's message removes its entries; `Cache-Control: no-store`; 401 locked |
| GET | `server/cookout/{seq}?as=<sender>` | `get_cookout` | — (`as` is the viewing display name, 1-32 chars, omitted = nobody) | 200 `<CookoutView>` (below), personalised and redacted for `as` and `Cache-Control: no-store`; 404 `{"error":"not_found"}` (unknown, deleted, out-of-range or non-Cookout `seq`); 422 `invalid` (`as` malformed); 401 locked. `<CookoutView>` = `{seq,state:"picking"\|"finished"\|"abandoned",rev,blind:bool,revealed:bool,players:[{slot:1,name:str,pickCount:0..5,picks:[<Ingredient>]\|null},{slot:2,name:str\|null,pickCount:0..5,picks:[<Ingredient>]\|null}],you:{slot:1\|2}\|null,current:{turn:1..10,player:1\|2,waitingForJoin:bool,role:"base"\|"protein"\|"produce"\|"accent"\|null,options:[<Ingredient>,<Ingredient>]\|null,offerIndex:0\|1\|2\|null,skipsRemaining:0\|1\|2\|null}\|null,history:[{turn,player,offers:[[<Ingredient>,<Ingredient>],…],choice:<Ingredient>\|null}],staples:[{id,name}],concepts:{state:"none"\|"pending"\|"ready"\|"failed"\|"unavailable",data:[<Concept>]\|null,error:str\|null},images:{state:"none"\|"pending"\|"done"\|"failed",pictures:{a:<CookoutPicture>\|null,b:…,c:…}},recipes:{a:<RecipeSlot>,b:…,c:…}}`. `<Ingredient>` = `{id,name,category,emoji,blurb}` (a resolved snapshot; `family` is a server-side draw detail and is not sent); `<Concept>` = `{id:"a"\|"b"\|"c",title,vibe,dishType,technique,description,pickedIngredients:[<Ingredient>],staplesUsed:[{id,name}],omitted:[{ingredient:<Ingredient>,reason}]}`; `<CookoutPicture>` = `{attachmentId,thumbUrl,fullUrl}` (signed media URLs minted per response); `<RecipeSlot>` = `{state:"none"\|"pending"\|"banked"\|"failed"\|"unavailable",requestedBy:str\|null,bankedAt:float\|null,error:str\|null,data:<Recipe>\|null}` and `<Recipe>` = `{serves:2,prepMinutes,cookMinutes,totalMinutes,ingredients:[{id,name,quantity,note}],steps:[{text,minutes:int\|null,uses:[id]}],tips:[str]}` (`totalMinutes` and every `name` are added by the server). **Blind redaction** (livechat.md §24, Inv 57): in a Blind round while `picking` the partner's `picks` are `null`, `current.role/options/offerIndex/skipsRemaining` are `null` unless it is the viewer's turn (`you.slot == current.player`), and `history` holds only the viewer's own turns; `revealed` is true for Open rounds and for a Blind round exactly when `state == "finished"` (all ten picks shown, the partner's skipped/unchosen pairs still hidden); an `abandoned` Blind round never reveals. `concepts.data`/`images.pictures` are present only while `concepts == "ready"`; a picture appears only once its attachment is `ready` |
| POST | `server/cookout/{seq}/join` | `join_cookout` | `{"sender":str}` — binds slot 2 (the explicit act that seats the second player; if the round was waiting at turn 2 with no pair, deals it) | 200 `<CookoutView>` (also when the sender already holds slot 2); 409 `{"error":"bad_state"}` (not `picking`, or the sender is slot 1 / slot 2 is taken by someone else); 404; 503 `game_unavailable`; 401 locked |
| POST | `server/cookout/{seq}/skip` | `skip_cookout` | `{"sender":str,"moveId":str(8-64),"turn":int(1-10),"offer":int(0-2)}` — deals a fresh pair for the same turn (only the active slot; `offer` ∈ {0,1}) | 200 `<CookoutView>` (the SAME `moveId` replayed is a 200 with nothing drawn); 409 `bad_state` (a different move for a turn/offer that is no longer current), `not_your_turn`, `not_player`, `skip_exhausted` (already on the third pair), `exhausted` (no legal pair can be drawn; nothing charged); 422 `invalid`; 404; 503 `game_unavailable` |
| POST | `server/cookout/{seq}/pick` | `pick_cookout` | `{"sender":str,"moveId":str(8-64),"turn":int(1-10),"offer":int(0-2),"ingredientId":str(1-64)}` — `ingredientId` must be one of the two ids on the live pair. Deals the next turn, or on turn 10 sets `state = finished`, `concepts = pending` (`unavailable` with no runner) and starts the concepts job | 200 `<CookoutView>` (a replayed `moveId` is a 200, no new job); 409 `bad_state`, `not_your_turn`, `not_player`; 422 `invalid` (also an `ingredientId` not on the pair); 404; 503 `game_unavailable` |
| POST | `server/cookout/{seq}/abandon` | `abandon_cookout` | `{"sender":str}` — End game: marks an open `picking` round `abandoned` (the starter before slot 2 joins, or either bound player) | 200 `<CookoutView>` (ending an already-`abandoned` round is also a 200); 409 `bad_state` (a `finished` round is never abandoned), `not_player`; 404 |
| POST | `server/cookout/{seq}/concepts/{conceptId}/bank` | `bank_cookout_concept` | `{"sender":str,"moveId":str(8-64)}` with `conceptId` ∈ `a\|b\|c` — "Bank this": opens the concept's `cookout_recipes` row `pending` (`unavailable` with no runner) and starts the full-recipe job. State-idempotent: a concept already `pending` or `banked` starts nothing | 200 `<CookoutView>`; 409 `bad_state` (round not `finished` with `concepts = ready`, or that concept's recipe already `failed`/`unavailable` — use `recipe/retry`), `not_player`; 404 (a `conceptId` other than `a\|b\|c`); 422 `invalid` (`moveId`, or a concept the round does not have) |
| POST | `server/cookout/{seq}/concepts/retry` | `retry_cookout_concepts` | `{"sender":str}` — valid for a `finished` round whose `concepts` is `failed` (or `unavailable` while a runner now exists); resets the concepts job AND the picture fields and restarts. Already `pending` is a 200 no-op | 200 `<CookoutView>`; 409 `bad_state`, `not_player`; 404 |
| POST | `server/cookout/{seq}/pictures/retry` | `retry_cookout_pictures` | `{"sender":str}` — valid when `concepts == "ready"`, `images != "pending"`, at least one of `a\|b\|c` has no picture and pictures are available; keeps the pictures already drawn and regenerates only the missing ones. Already `pending` is a 200 no-op | 200 `<CookoutView>`; 409 `bad_state`, `not_player`; 404 |
| POST | `server/cookout/{seq}/concepts/{conceptId}/recipe/retry` | `retry_cookout_recipe` | `{"sender":str}` — valid for a concept whose recipe is `failed` (or `unavailable` while a runner now exists) in a `finished` round with `concepts = ready`. Already `pending` is a 200 no-op | 200 `<CookoutView>`; 409 `bad_state`, `not_player`; 404 |
| GET | `server/cookout/options` | `get_cookout_options` | — (declared BEFORE `cookout/{seq}`) | 200 `{"styles":[{id,label,emoji,blurb}],"challenges":[{id,label,emoji,blurb}],"chef":bool,"pictures":bool}` — the fixed twist catalogues (livechat.md §24.1); `chef` = a runner exists (false on the standalone edition, so the sheet hides style / challenge / cloche / stars), `pictures` = ComfyUI is configured. Directive and picture text never leave the server. `Cache-Control: no-store`; 401 locked |
| GET | `server/cookout/ingredients?q=<2..40 chars>` | `search_cookout_ingredients` | — (declared BEFORE `cookout/{seq}`) | 200 `{"ingredients":[<Ingredient>]}` (≤ 20 bank entries; the Fridge-raid search); 422 `invalid` (`q` shorter than 2 or longer than 40); 503 `game_unavailable` (no bank); 401 locked |
| POST | `server/cookout/{seq}/lucky` | `lucky_cookout` | `{"sender":str,"moveId":str(8-64),"turn":int,"offer":int,"optionIds":[id,id]}` — Lucky dip: the server flips a coin between the two live options and commits it as a pick (same turn advance and Turn-10 behaviour; shares `pick_move_id`; sets `cookout_turns.lucky`). `optionIds` must equal the live pair (order-free) | 200 `<CookoutView>` (a replayed `moveId` is a 200, nothing drawn); 409 `bad_state` (stale turn / offer / pair), `not_your_turn`, `not_player`; 422 `invalid`; 404; 503 |
| POST | `server/cookout/{seq}/chaos` | `chaos_cookout` | same body as `lucky` — Chaos shelf: the active player, once per round, replaces BOTH live options with an exotic pair (no skip charged or refunded; the replaced snapshots stay in the turn's `replaced`) | 200 `<CookoutView>`; 409 `token_used` (already spent), `exhausted` (no exotic pair; nothing spent), `bad_state`, `not_your_turn`, `not_player`; 422; 404 |
| POST | `server/cookout/{seq}/veto` | `veto_cookout` | `{"sender":str,"moveId":str(8-64),"turn":int,"offer":int,"ingredientId":str}` — Partner veto: **Open mode only**; the non-active bound player, once per round, sweeps one live option off the active player's table; it is replaced in place by one legal fresh option | 200 `<CookoutView>`; 409 `bad_state` (Blind round, the active player, stale pair), `token_used`, `exhausted` (nothing spent), `not_player`; 422; 404. A pick of the swept option afterwards is `409 bad_state` (it was legal when seen), not 422 |
| POST | `server/cookout/{seq}/star` | `star_cookout` | `{"sender":str,"ingredientId":str}` — Secret stars: sets or changes the caller's star on one of THEIR OWN picks. State-idempotent. May start the concepts job (the chef gate) | 200 `<CookoutView>`; 409 `bad_state` (stars off, abandoned, or a DIFFERENT star after `stars.revealed` / once concepts left `none`), `not_player`; 422 `invalid` (not one of the caller's own picks); 404 |
| POST | `server/cookout/{seq}/wildcard` | `wildcard_cookout` | `{"sender":str,"moveId":str(8-64),"lift":bool}` — answers the cloche (`lift: true` draws a surprise 11th ingredient, `false` declines); may start concepts. A replay is a 200; a different answer after the cloche was answered is `bad_state` | 200 `<CookoutView>`; 409 `bad_state`, `exhausted` (no wildcard can be drawn — the cloche stays offered and Decline still works), `not_player`; 404 |
| POST | `server/cookout/{seq}/vote` | `vote_cookout` | `{"sender":str,"generation":int,"conceptId":"a"\|"b"\|"c"}` — Dinner vote. State-idempotent; changeable until both voted, then both are revealed and locked | 200 `<CookoutView>`; 409 `bad_state` (not `ready`, a non-current `generation`, a different vote after the reveal), `not_player`; 422; 404 |
| POST | `server/cookout/{seq}/swap/propose` | `propose_cookout_swap` | `{"sender":str,"moveId":str(8-64),"ingredientId":str}` — Rescue swap, step 1: send one basket ingredient (not a star) back; the server deals a replacement pair | 200 `<CookoutView>`; 409 `bad_state` (not `finished`+`ready`, a swap already used or proposed), `recipe_pending` (a current-generation recipe is being written), `exhausted` (no pair), `not_player`; 422 (a star / not in the basket); 404 |
| POST | `server/cookout/{seq}/swap/choose` | `choose_cookout_swap` | `{"sender":str,"moveId":str(8-64),"ingredientId":str}` — step 2: only the OTHER player chooses one of the two (choosing is the consent). Archives the current generation, bumps `generation`, restarts the concepts job and the pictures | 200 `<CookoutView>`; 409 `bad_state` (not proposed / id not in the pair), `not_your_turn` (the proposer), `recipe_pending`, `not_player`; 404 |
| POST | `server/cookout/{seq}/swap/cancel` | `cancel_cookout_swap` | `{"sender":str}` — either player while `proposed` → `none` (the swap is not used up). `none` is a 200 no-op | 200 `<CookoutView>`; 409 `bad_state` (already `done`), `not_player`; 404 |
| POST | `server/cookout/{seq}/recipes/{generation}/{conceptId}/cooked` | `mark_cookout_cooked` | `{"sender":str,"cooked":bool}` — We cooked it!: `true` stamps `cooked_at` / `cooked_by` (idempotent), `false` clears the stamp, both ratings and the photo link. Acts on that exact BANKED row of ANY generation | 200 `<CookoutView>`; 409 `bad_state` (the row does not exist or is not banked), `not_player`; 404 |
| POST | `server/cookout/{seq}/recipes/{generation}/{conceptId}/rating` | `rate_cookout_recipe` | `{"sender":str,"rating":1..5\|null}` — the caller's OWN slot rating (needs cooked); visible to both at once | 200 `<CookoutView>`; 409 `bad_state` (not banked / not cooked), `not_player`; 422; 404 |
| POST | `server/cookout/{seq}/recipes/{generation}/{conceptId}/photo` | `link_cookout_photo` | `{"sender":str,"messageSeq":int\|null,"attachmentId":str\|null}` — links the exact mini-chat photo `GET …/photos` returned, validated in the write transaction (a ready, non-view-once photo on a message in THIS round's mini chat) and stored as sent, never re-selected. Both null unlinks; exactly one null is 422 | 200 `<CookoutView>`; 409 `bad_state` (stale / deleted / not ready / wrong round / view-once / not cooked), `not_player`; 422; 404 |
| GET | `server/cookout/{seq}/photos?as=<sender>` | `get_cookout_photos` | — | 200 `{"photos":[{"messageSeq":int,"attachmentId":str,"sender":str,"createdAt":float,"picture":<CookoutPicture>}]}` — ONE entry per non-view-once message in the round's mini chat that has a ready photo (its lowest-ordinal ready one at GET time), newest first, ≤ 50; 409 `not_player`; 404; 401 locked |

**Cookout game modes (spec 09c, schema v24; all additive).** `POST server/cookout` takes `"mode":str` (default `"classic"`): unknown → `422 invalid`; a known mode not switched on by `WIXY_COOKOUT_MODES` → `503 {"error":"game_unavailable"}` checked before anything is written; a start-sheet twist the mode does not allow → `422`. `GET server/cookout/options` adds `"modes":[{id,label,emoji,blurb,intro:[str],turns,picksPerPlayer,twists:[str],fridgeKinds:[str]|null}]` listing ONLY switched-on modes (Classic first, always). `GET server/cookout/ingredients?q=&mode=` searches only the mode's `fridgeKinds` (breads for `toastie`); `mode` unknown → 422, switched off → 503. `<CookoutView>` adds `mode:{id,label,emoji,turns,picksPerPlayer,kinds:[{id,label,prompt}],anchorKind:"bread"|null}` (public), `current.role` is now the kind id (`"bread"`, `"cheese"`…; Classic unchanged; still `null` for a non-active Blind viewer), `current.turn` ranges `1..mode.turns`, `players[].pickCount` is `0..picksPerPlayer`, every pick/starter/basket/wildcard snapshot adds `kind:str|null` (rides with the pick), and `<Concept>`/Recipe-book entries add `build:{id,label}|null` (Recipe book also `mode:{id,label,emoji}`). `canChaos/canLucky/canVeto` follow the mode (`canChaos` is `false` on the bread turn; the chaos route answers `409 bad_state` there). A round whose stored `mode` this build does not know is served read-only (`mode.kinds == []`, no `can*` actions); every mutation on it answers `409 bad_state` ("this game needs a newer server") before writing, except `abandon`. The `Message.cookout` summary adds `mode:str`. `GET server/cookout/bank` entries' `ingredients` and `leftovers` snaps add `kind:str|null` (the same value as that pick's `PickSnap.kind`; `null` for Classic), and `mode:{id,label,emoji}` + `build`. `PickSnap.kind` is `null` for Classic. A Toasted sandwich start with a bad seed mix (two breads, or two fillings) answers `422 invalid` with detail `pick one bread and one filling to start with`; a non-bread fridge seed `pick a bread for this game`; an encore from another game mode `that round was a different game`.
| GET | `server/usage` | `usage` | — | `{"usedBytes":int,"quotaBytes":int,"freeBytes":int,"mediaAvailable":bool,"erasurePending":bool,"transcriptionAvailable":bool}` — the last is true only while cmd's capability probe answers `{"private":true}` (cached 60 s; always false on the standalone edition); it is what shows the Transcribe control |
| POST | `server/uploads` | `init_upload` | `{"kind":"photo"\|"video"\|"voice","mimeType":str,"sizeBytes":int(≥1),"filename":str\|null}` (a voice upload may add `"gaps":[[startMs,endMs],...]` — microphone-dropout ranges in integer ms, sanitised (non-numbers/bools/NaN dropped, clamped, sorted, merged, at most 64, first 256 items read), a malformed `gaps` is ignored and NEVER a 422); **live voice** (spec/server-chat/06 §2.1): `{"kind":"voice","mimeType":str,"live":true,"deviceId":str(8-64)}` — `sizeBytes` optional and ignored; **live-listened** (spec/server-chat/07 §6.1): the same plus `"listen":true` (needs `live`, else 422) — the attachment row is created with the upload, status `live`, and the response also carries `"attachment":<Attachment>` (`id == uploadId`, `liveState:"recording"`, `durationS:0`, `peaks:[]`); a chat already recording 2 live notes is 409 `{"error":"too_many_live"}` | 201 `{"uploadId":hex32,"chunkBytes":int,"maxBytes":int}` (`maxBytes` is 512 MiB for voice, 30 MiB photo, 1 GiB video); 413 `{"error":"too_large","maxBytes":int}`; 415 `{"error":"unsupported_type"}`; 422 (`sizeBytes` missing/0/negative for an ordinary upload; `live` for a kind other than voice; `live` without a valid `deviceId`; nothing is reserved); 507 `{"error":"storage_full"}` (quota/free space, checked against zero bytes for a live init); 503 `{"error":"media_unavailable"}` (ffmpeg, ffprobe or `pillow-heif` unavailable; text chat is unaffected) |
| GET | `server/uploads/unsent?deviceId=<id>` | `list_unsent_uploads` | query `deviceId` (8-64, required) — declared before every `uploads/{id}` route | 200 `{"unsent":[{"uploadId":hex32,"durationMs":int,"sizeBytes":int,"startedAt":float,"lastChunkAt":float}]}` — this device's **live voice** uploads that were never completed and have stored no slice for ≥ 20 s (so a recording still going in another tab is not offered; one with no slice yet is not listed), newest first; times are epoch seconds; nothing about content; a `listen` upload (it has an attachment from its first second, linked to its message or not) is never listed; 422 (bad/missing `deviceId`) |
| PUT | `server/uploads/{id}/chunks/{index}` | `put_chunk` | raw `application/octet-stream` body, ≤`chunkBytes`; optional `?durationMs=<int ≥0>` and `?gaps=<JSON [[startMs,endMs],...]>` (live only; ≤8192 chars, sanitised, unparseable = ignored, never 422; stored on `uploads.voice_gaps`, and handed to the live listeners' `state.gaps`, but NOT written to `attachments.voice_gaps` until promotion) | 204; 413 `{"error":"too_large","maxBytes":int}`; 422 (index out of range); 404 (unknown upload). **Live upload:** `index` must be the next missing one or an existing one (idempotent overwrite) — a gap is 409 `{"error":"out_of_order","next":int}`; the running total over `maxBytes` is 413 `too_large`; quota/free space exceeded is 507 `{"error":"storage_full"}` (the slice is not stored); an accepted slice updates the row's `size_bytes` (sum of the slices stored), `last_chunk_at` and, when sent, `duration_ms`; a slice for a recording that already ended (completed, auto-ended, recovered) is 409 `{"error":"not_live"}` and not stored (404 once the finished note's upload is gone); a slice of a live-listened note is also fed to its decoder |
| POST | `server/uploads/{id}/complete` | `complete_upload` | optional JSON `{"gaps":[[startMs,endMs],...]}` for an ordinary voice upload. **Live upload:** optional JSON `{"chunkCount":int(1-100000),"gaps":[[startMs,endMs],...]}` (body ≤16 KiB, else 422); omitted `chunkCount` = every present contiguous chunk; `gaps` present replaces the ones the slices carried, absent keeps them; a malformed `gaps` is sanitised away and NEVER a 422 (only an invalid `chunkCount` is) | 202 `{"attachment":<Attachment>}` (status `processing`; idempotent on retry); 409 `{"error":"incomplete","missing":[int]}` (a live upload: slices missing below `chunkCount`, or none at all); 422 `{"error":"size_mismatch"}` (ordinary only — a live upload's size is the sum of the slices) or a bad `chunkCount`; 404 (unknown upload); 409 `{"error":"not_live"}` when THIS process already ended the live-listened note itself (auto-end or startup recovery) — the sender's own repeated `complete` is still an idempotent 202. A live-listened note's `complete` ends the live phase: `live → processing` at once (the media queue is held off while the decoder drains), `eof`/`ended` go to listeners, then the normal pipeline to `ready`. An ordinary upload ignores any body |
| POST | `server/uploads/{id}/live-state` | `set_live_state` | `{"state":"recording"\|"paused"}` (strict; unknown fields 422) | 204 (a repeat is idempotent; a real change is one `message_updated`); 404 (unknown upload, malformed id, or a live upload nobody can hear); 409 `{"error":"not_live"}` once the recording ended or the note is finished (spec/server-chat/07 §6.1) |
| DELETE | `server/uploads/{id}` | `delete_upload` | — | 204 (always — a no-op once already promoted to an attachment; also how an unsent live recording is discarded, and an unsent live-listened note — attachment included — is discarded and its listeners told). A sent live note is deleted with `DELETE messages/{seq}`, which also removes its upload and ends its decoder |
| POST | `server/attachments/{id}/retry` | `retry_attachment` | — ("Try again" on a failed photo/video/voice note; decisions/00209) | 202 `{"attachment":<Attachment>}` (now `processing`; re-run from the archived original, the result arrives as a `message_updated` event); 409 `{"error":"not_failed"}` (processing or ready, or not on a sent message); 410 `{"error":"original_gone"}` (its seven-day window has passed); 503 `{"error":"media_unavailable"}`; 404 (malformed/unknown id); 401 locked |
| POST | `server/attachments/{id}/transcribe` | `transcribe_attachment` | — (opt-in, one voice note; **asynchronous** — Cloudflare cuts a proxied response at 100 s) | 202 `{"transcript":{"status":"pending"}}` (a job was started, or one already owns it; **on a `live` voice note** — spec/server-chat/07 §3 — 202 `{"transcript":{"status":"live","text":str,"tail":str}}` and the live transcription loop runs: finalised text is stored, the provisional tail is memory only, every pass that changed what people see is one `message_updated`, and after Stop one full-note pass makes it the normal `done` transcript; the finished transcript arrives as a `message_updated` stream event); 200 `{"transcript":{"status":"done","text":str}}` (already stored — no cmd call); 404 `{"error":"not_found"}` (malformed/unknown id, not a voice attachment, or not yet sent in a message); 409 `{"error":"not_ready"}` (still processing / failed processing); 429 `{"error":"rate_limited","retryAfterS":int}` + `Retry-After` (more than 6 new jobs a minute for this identity); 503 `{"error":"not_configured"}` (cmd cannot promise its private mode, or standalone — nothing is sent anywhere). A `failed` transcript is retried by calling this again. A note longer than 15 minutes is sent to cmd in consecutive ≤15-minute stretches (spec/server-chat/06 §2.4); one failed stretch fails the transcript. Inv 50 |
| GET | `server/media/{attId}/{rendition}?exp=&sig=[&g=][&dl=1]` | `get_media` | `rendition ∈ full\|thumb\|poster\|play`; query `exp:int`, `sig:b64url`, `dl?:1` (save instead of show: `Content-Disposition: attachment; filename="wixy-…"`; not signed — it grants nothing `inline` doesn't), `g?:hex32` — present only on a URL minted from a BOUND session (§9/audit F4), and part of the signed message (`media\|{attId}\|{rendition}\|{exp}\|{email}\|{g}`), so a caller can neither add nor strip it | 200/206 (Range-aware `FileResponse`, `Cache-Control: private, no-cache`, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`); 403 (bad/expired signature, email mismatch, malformed `g`, or — when `g` is present — the grant it names is no longer live); 404 (malformed id, unknown rendition, deleted/unknown attachment, view-once attachment, or missing file) |
| GET | `server/messages/links?before=&limit=` | `get_link_messages` | (token) `before?:int` (lowest seq held), `limit:1..100` (default 50) | 200 `{"messages":[<Message>],"hasMore":bool}` — only messages whose text has an `http(s)://` link (schema-v18 `has_link` index), one page ascending, newest page first; 422 (bad `limit`); 401 locked |
| GET | `server/mutual` | `active_mutual` | token | 200 `{"message":Message|null}` for the open pair, 401 locked |
| POST | `server/mutual` | `mutual_move` | token + `{"seq":int|null,"sender":str,"deviceId":str,"answer":str|null,"title"?:str|null}` (optional title on first seal only) | 200 `{"message":Message|null}` (null if concurrently removed), 409 `{"error":"mutual_conflict"}`, 422 invalid, 401 locked. [Moves and wire fields](livechat.md#mutual-reveal) |
| GET | `server/wyr/topics` | `get_wyr_topics` | (token) | 200 `{"topics":[{"id","label","count","selected"}],"all":bool}`; 401 locked |
| PUT | `server/wyr/topics` | `put_wyr_topics` | (token) `{"topics":[id]\|null}` — at least one known id, or `null` for every topic | 200 same shape as GET; 422 `{"error":"invalid"}` (empty list / unknown id); 401 locked |
| GET | `server/gallery?before=&limit=` | `get_gallery` | (token) `before?:"<seq>.<ordinal>"`, `limit:1..200` (default 100) | 200 `{"items":[<Attachment> + {"seq","ordinal","createdAt","downloadUrl":str\|null,"filename"}],"hasMore":bool}` newest first — ready photos/videos on sent messages only, never view-once (Inv 52) nor a would-you-rather round's pictures; 422 (bad `limit`/`before`); 401 locked |
| GET | `server/push/config` | `get_push_config` | — (token) | 200 `{"enabled":bool,"publicKey":str\|null}`; 401 locked |
| GET | `server/push/subscriptions/{deviceId}` | `get_push_subscription` | — (token) | 200 `{"subscribed":bool,"endpoint":str\|null}`; 401 locked |
| PUT | `server/push/subscriptions/{deviceId}` | `put_push_subscription` | `{"endpoint":str,"keys":{"p256dh":str,"auth":str}}` (token) | 204; 401 locked; 422 (invalid endpoint host / malformed JSON) |
| DELETE | `server/push/subscriptions/{deviceId}` | `delete_push_subscription` | — (token) | 204 (idempotent); 401 locked |
| POST | `server/push/subscriptions/{deviceId}/test` | `post_push_test` | — (token) | 200 `{"ok":bool,"statusCode":int}`; 401 locked; 404 (device not subscribed); 422 (unsafe endpoint); 429 `{"error":"rate_limited"}` + `Retry-After: 5` (1 request per 5s per device) |

`<Message>` = `{seq:int, clientId:str, sender:str, text:str\|null, attachments:[<Attachment>],
reactions:[<Reaction>], createdAt:float, replyTo:<ReplyTo>\|null,
viewOnce:{durationS:int\|null, tease:bool, spotlight:bool}\|null, drawings:[<DrawingSummary>],
wyr:{state:str, rev:int}\|null, wyrRef:int\|null, wyrRefKind:"wyr"\|"adventure"\|"cookout"\|null,
adventure:{state:str, pack:str, rev:int}\|null,
cookout:{state:str, blind:bool, pickedCount:int, concepts:str, bankedCount:int, rev:int, generation:int, waiting:("stars"\|"wildcard")[], swap:str, dinnerDecided:bool, cookedCount:int}\|null}`
(`spotlight` = transitional alias of `tease`, remove after 2026-10-27, decisions/00172).
`wyr` is the round summary on a would-you-rather round's own message (never the answers); `wyrRef` is the
anchor seq of the game round (of ANY game — would-you-rather or Adventure Time) a message was sent in the
game chat of (`null` for every ordinary message and for the round's own message; always present from a
v16 server — an older server omits it, read as `null`). `wyrRefKind` says which game that anchor is —
`"adventure"` when the anchor is an `adv_rounds` row, else `"wyr"`; `null` exactly when `wyrRef` is
`null` — resolved at read time in the same query, because a client paging history may not have the anchor
message loaded (from a v20 server; an older one omits it). `adventure` is the Adventure Time round's
summary on its own anchor message (`state` ∈ `spin_lng\|spin_lat\|country\|destination\|chosen\|banked\|
rejected\|abandoned`, `pack` ∈ `none\|pending\|ready\|failed\|unavailable`; never the spin, the landing
or the pack — fetch `GET server/adventure/{seq}`); `null` for every other message.
`cookout` is the Cookout round's summary on its own anchor message (`state` ∈ `picking\|finished\|abandoned`,
`concepts` ∈ `none\|pending\|ready\|failed\|unavailable`, `pickedCount` 0..10, `bankedCount` 0..3 recipes banked so far;
**never an ingredient, an offer, a name or a recipe**, so the broadcast leaks nothing in Blind mode — fetch
`GET server/cookout/{seq}?as=`); `wyrRefKind = "cookout"` when a message was sent in a Cookout round's mini chat;
`null` for every other message (livechat.md §24, Inv 57).

**Cookout twists (livechat.md §24.1, spec 09a §4) change these earlier Cookout rows additively** (a core-era client keeps
working; a round that uses no twist is byte-for-byte the core):

- `POST server/cookout` gains optional `style` (`StyleId` | `"spin"` | null), `challenge` (`ChallengeId` | null), `wildcard`
  (bool), `stars` (bool), `fridgeSeedId` (a bank id | null) and `encore`
  (`{fromSeq, generation, conceptId, kind:"leftovers"|"remix", seedIds:[1-2 ids]}` | null); extra keys are still 422. An
  unknown enum, an unknown seed, an invalid encore source or a chef-only option (style / challenge / wildcard / stars)
  without a runner is `422 invalid`. All are immutable for the round.
- `POST …/skip` gains optional `optionIds:[id,id]`; present, it must equal the live pair (order-free) or the skip is `409
  bad_state` (a veto or chaos can change the pair without changing `offer`).
- `POST …/concepts/{conceptId}/bank`, `…/concepts/retry`, `…/pictures/retry` and `…/recipe/retry` gain optional
  `generation:int`; a mismatch with the round's current generation — or a missing one on a generation-2 round — is `409
  bad_state` with no write, event or job. A Bank whose `moveId` is in the round's `bank_move_ids` ledger is a 200 replay
  across generations. Bank and recipe retry are `409 bad_state` while a swap is `proposed`.
- New errors: `409 token_used` (chaos / veto already spent by the caller) and `409 recipe_pending` (a swap while a
  current-generation recipe is being written).
- `<CookoutView>` gains (all defensive-parser friendly): `setup:{style:{id,label,emoji}|null, styleSpun, challenge, wildcard,
  stars, fridgeRaid, encore:{kind,fromSeq,fromTitle}|null}`, `generation`, `starters:[<PickSnap>]` (public in both modes),
  `players[].chaosUsed|vetoUsed`, `you.chaosUsed|vetoUsed`, `current.chaosPair|vetoed|canChaos|canLucky|canVeto`,
  per-turn `seed|replaced|chaosOffer|lucky` in `history`, `basket` (the effective basket once revealed), `gate:{waitingFor:
  ("stars"|"wildcard")[]}`, `wildcard:{state:"off"|"armed"|"offered"|"lifted"|"declined", ingredient}`,
  `stars:{enabled,mine,partnerChosen,revealed,partner}`, `vote:{you,partnerVoted,revealed,votes,match}|null`,
  `swap:{state:"none"|"proposed"|"done", available, by, out, pair, in}`, `concepts.data[].challengeNote|totalMinutes`,
  `recipes.<id>.generation|cooked`, `<RecipeSlot>.data.cookware?`, and `generations:[{generation, basket, concepts,
  pictures, vote:{votes,match}, recipes}]` for the archived (read-only) dish sets. `<PickSnap>` = `<Ingredient>` plus
  `turn:1..10|null` and `via:"pick"|"lucky"|"chaos"|"seed"|"wildcard"|"swap"`. **Redaction is server-side Python** (Inv 57):
  stars and votes are hidden from the partner in BOTH modes until their own reveal; the partner's `picks`, chaos flag and
  chaos pair follow the Blind rules; `canVeto` is `null` in Blind; archived `votes`/`match` are non-null only when both
  archived votes exist; an abandoned round reveals nothing new.
- `Message.cookout` gains `generation:int`, `waiting:("stars"|"wildcard")[]`, `swap:"none"|"proposed"|"done"`,
  `dinnerDecided:bool` (true only after both votes are revealed and match) and `cookedCount:int` — counts and flags only.
- `GET server/cookout/bank` entries gain `generation`, `cooked:{cookedAt, ratings:[{name,rating}], photo}|null`,
  `dinnerPick:bool`, `style` / `challenge` (`{id,label,emoji}|null`), `ingredients:[<Ingredient>]` and
  `leftovers:[<Ingredient>]` (the dish's omitted items, which feed the Remix / Leftovers encore buttons); archived-generation
  entries resolve from `cookout_generations`.
**Cookout pictures and catalogue text (livechat.md §24.3, spec 09b §E, Inv 60)** add read-time fields to the Cookout rows
above. A client that predates them keeps working (it ignores unknown keys), and a server without a pack sends `null`s:

- Every `<Ingredient>` / `<PickSnap>` snapshot (`players[].picks`, `starters`, `basket`, `history` offers and choices,
  `current.options`, `current.chaosPair`, `wildcard.ingredient`, `swap.out|pair|in`, a concept's `pickedIngredients` and
  `omitted[].ingredient`, `generations[]` snapshots, `GET server/cookout/ingredients` results and Recipe-book
  `ingredients`/`leftovers`) gains `what:string|null` (the catalogue's plain "what it is" line, 10-60 chars, or `null`) and
  `image:{card:string,thumb:string}|null`. `card` and `thumb` are same-origin paths `/admin/cookout-img/<64 hex>.webp`
  (the 512 px and 160 px renditions); `image` is non-null only when the manifest names the id AND both files exist on this
  server, so it is always both or neither. The stored snapshot is not changed: both fields are looked up by id when the view
  is serialised, so a better picture shipped later appears on old rounds too.
- `<PickSnap>` gains `facts:string[]|null` (2-3 fun facts, or `null` when the catalogue has none for the id) **only** on
  `players[].picks` entries and the lifted `wildcard.ingredient`, **and only when `state != "picking"`**. During `picking`
  the key is absent. Starters and `basket` entries never carry `facts` (the chef stage reads the revealed `players[].picks`).
- `staples:[{id,name,image}]` and a concept's `staplesUsed:[{id,name,image}]` gain `image` (`{card,thumb}|null`), the same
  shape; the three seasonings `water`, `salt`, `black-pepper` have catalogue entries too.
- `GET server/cookout/options` is unchanged; only the ingredient lists above are enriched. `Message.cookout` is unchanged.
- **Blind:** enrichment only decorates snapshots that are already in the viewer's redacted view, so it can never add a
  partner's ingredient (id, name, `what`, `image` or picture hash); a hidden `picks` stays `null`.
- **The picture route is not an `/api/admin/server/` route.** `GET /admin/cookout-img/{sha}.webp` (row in the `/admin` table
  below) needs Cloudflare Access like the admin bundles but **no unlock token and no signed URL**, because it serves
  catalogue data that is the same for everyone. It serves only content-addressed manifest shas, so the URL is immutable and
  the browser cache is the only cache.
`<DrawingSummary>` = `{id:int, rev:int}` — never the strokes themselves (spec/server-chat/
07-live-drawing.md §4); a client that sees an entry it lacks, or a newer `rev` than it has,
fetches the body with `GET server/messages/{seq}/drawings`. `<Drawing>` (that route's own
per-drawing shape) = `{id:int, rev:int, sender:str, columnWidth:float, strokes:[<DrawingStroke>]}`;
`<DrawingStroke>` = `{strokeId:str, color:str, width:int, points:[[int,int]]}`, ordered by the
stroke's own creation order. `<Reaction>` =
`{emoji:str, count:int, senders:[str]}` — only emoji with at least one reactor, in the
allowlist's order, `senders` oldest first; the reactor's `by_email` audit value is never
returned. `<Attachment>` = `{id:str, kind:"photo"\|"video"\|"voice",
status:"live"\|"processing"\|"ready"\|"failed", liveState?:"recording"\|"paused" (present only while `live`), width:int\|null, height:int\|null,
durationS:float\|null, peaks:[float]\|null, gaps:[[startMs,endMs],...]\|null (a voice note's microphone dropouts, integer ms, clamped to `durationS*1000`; `null` for none), urls:{full?,thumb?,poster?,play?}, animated:bool,
retryable:bool, transcript:null\|{status:"pending"}\|{status:"live",text:str,tail:str}\|{status:"failed"}\|{status:"done",text:str}}` — `urls`
carries only READY renditions, each a freshly per-response HMAC-signed path (never
precomputed/stored); view-once attachments carry `urls: {}` (fail closed, Inv 52). `animated` is true only for a ready photo whose stored mime is `image/gif` (processing keeps only an ANIMATED GIF as GIF) and whose `full` rendition is on the wire — the bubble then shows `full` instead of the still `thumb`; always false for view-once (its `urls` are empty). `retryable` is true only for a `failed` attachment of a sent message whose archived original is still inside its seven-day window — the UI's "Try again" (decisions/00209). `transcript` is `null` until someone asks for one (voice notes only); the
machine `failure` reason is never on the wire.

`<ReplyTo>` = `{seq:int, sender:str, text:str\|null, truncated:bool, media:<ReplyToMedia>\|null, partial?:true}`
(round 2 ruling item 10 §(3), Inv 51) — built fresh from the target's LIVE row on every read,
never stored on the reply itself. `text` is the target's text cut to 300 Unicode code points
(`truncated` is true exactly when it was cut); `null` for an attachment-only target. When the reply
quotes part of the target, `text` is that part, `media` is `null` and `partial:true` is present
(absent otherwise).
`<ReplyToMedia>` = `{kind:"photo"\|"video"\|"voice"\|"mixed", count:int, durationS:float\|null,
thumbUrl:str\|null, viewOnce?:bool}` — `null` for a text-only target; `kind` is the quoted attachments' shared
kind or `"mixed"`; `durationS` is the single voice note's or video's duration only when
`count===1`; `thumbUrl` is a freshly signed URL for the FIRST attachment's `thumb` (photo) or
`poster` (video) rendition, only when that attachment is `ready` and not view-once (`null` for view-once) —
never `full`/`play`, and never present for a voice note; `viewOnce: true` is set when quoting a view-once target.
One level only: `<ReplyTo>` never nests another `<ReplyTo>`. `GET media/*`'s signature/expiry rules apply to
`thumbUrl` exactly as to any other signed media URL.

### Preview / versions / shell / public

| Method | Path | Handler | Auth | Response |
|---|---|---|---|---|
| GET | `/admin/preview/{page}.html` | `routes_preview.py:get_preview_page` | CF | `HTMLResponse` (draft-merged page, **editor injected**), `Cache-Control: no-store`; 503, 404 |
| GET | `/admin/versions/{n}/{path}` | `routes_versions.py:get_version_asset` | CF | `FileResponse` (archived build, editor **not** injected); 503, 404 |
| GET | `/admin/cookout-img/{sha}.webp` | `app.py:get_cookout_image` | CF (no unlock token) | a Cookout ingredient picture by content hash (livechat.md §24.3, Inv 60): `200` `FileResponse` with `Content-Type: image/webp`, `Cache-Control: private, max-age=31536000, immutable`, `ETag: "<sha>"`, `X-Content-Type-Options: nosniff`; `304` (no body, same `Cache-Control`/`ETag`/`nosniff` headers, no `Content-Type`) when `If-None-Match` is `"<sha>"`, `W/"<sha>"` or the bare `<sha>`; `404` `{"detail":"Not Found"}` for a name that is not `<64 lowercase hex>.webp`, a sha that is not a card or thumb sha of the loaded manifest (even if a file with that name exists), or a manifest sha whose file is missing from this server's object search path |
| GET | `/admin`, `/admin/` | `app.py:get_admin_shell` | CF | `HTMLResponse` (`admin_shell.html` instant-render shell, all `/admin/static` asset refs content-fingerprinted `?v=<hash>` at import), `Cache-Control: no-cache` |
| GET | `/admin/{rest:path}` | `app.py:get_admin_shell_deep_link` | CF | same shell for every SPA panel path (`/admin/pages`, `/admin/edit/<page>`, … — decisions/00087; registered AFTER the static/guide/draft-media mounts so those win, BEFORE the public site catch-all) |
| GET | `/uxer-style.json` | `app.py:uxer_style` | none | `FileResponse` (Uxer MCP dev tooling) |
| GET | `/.uxer-web-port` | `app.py:uxer_web_port` | none | port string (the file read runs in a worker thread), or `"0"` 404 |
| — | `/admin/static/uxer/*`, `/admin/draft-media/*` | `StaticFiles` mounts | CF | file bytes / 404 |
| — | `/admin/static/*` | `staticcache.FingerprintedStaticFiles` mount | CF | file bytes / 404; requests carrying `?v=` get `Cache-Control: public, max-age=31536000, immutable`, others get StaticFiles defaults (ETag/Last-Modified) — decisions/00069 |
| GET | `/admin/guide/*` | `StaticFiles` mount (`html=True`) | CF | file bytes; `/admin/guide/` root and extension-less paths resolve `index.html` — spec/independence/07's HTML guide (milestone 8), built by `guide.build` from `guide/chapters/*.html`, committed output under `wixy_server/static/guide/` |
| GET,HEAD | `/` | `routes_public.py:get_root` | none | `FileResponse index.html` from live build; **503 plain text** `"Site not yet published"` if no live pointer |
| GET,HEAD | `/{path}` | `routes_public.py:get_path` | none | `FileResponse` from live build (**registered last** — catch-all); 503 plain text; 404 → `404.html` or `"Not found"`. HTML `Cache-Control: public, max-age=300`; `site.css`/`site.js`/`theme.css` requests whose `?v=` is VERIFIED against `content_fingerprint(resolved)` (not merely present — fingerprinted by `builder/assetcache.py` at build time) get `public, max-age=31536000, immutable`, others (a bare or mismatched `?v=`, and every other asset) get `public, max-age=86400` — decisions/00130. `/images/*` responses (any status, including a 404) additionally get `X-Robots-Tag: noindex` when the project is non-indexable (Inv 37); every other path under this catch-all — HTML pages, `site.css`/`site.js`/`theme.css`, any other static asset — never does |

Clean URLs (decisions/00128): `/{path}` resolves an extensionless path (`/about`) to
`<path>.html` with no redirect when the literal path misses — `builder.serving.
resolve_site_path`, shared with the dev server (`builder/cli.py:cmd_serve`). A trailing
slash (`/about/`) never falls back and 404s, matching GitHub Pages' own behavior (verified
live) — no directory-index resolution either. The legacy `/<slug>.html` shape keeps
resolving forever (never redirected away).

**Robots header (Inv 37, `wixy_server/robots_header.py`):** a project-wide middleware
(registered alongside the admin-auth middleware in `create_app`) adds `X-Robots-Tag:
noindex` to exactly two path categories, only when the project is non-indexable: `/images/*`
(above) and the two version-JSON routes (`/api/version`, `/api/version/notes`, above) — the
non-HTML sibling of the per-page HTML `noindex` meta tag (Inv 35), which can't be observed
inside a non-HTML response body. Classification is by request path alone, never response
status or content-type. **Deliberately narrow — not a blanket "every non-HTML route"
rule:** `/admin*`/`/api/admin*` (already CF-gated) and `/internal/*`/`/healthz` (already
404 to any externally-headered request) are excluded unconditionally; `/uxer-style.json`
and `/.uxer-web-port` (both public, non-HTML, listed above) and every other static asset
(`site.css`/`site.js`/`theme.css`, any file outside `/images/`) remain outside this
follow-up's scope and carry no `X-Robots-Tag` regardless of `indexable` — a future addition
to the allowlist is its own deliberate decision, not an automatic consequence of a route
being public.

Router include order in `create_app` is load-bearing: internal → version → preview →
admin_api → chat → engine → ai → system → versions → (inline `/admin`, uxer) →
static mounts → **public last**.

### Public Adventure Time host (workspace 00065, Inv 61; only when `WIXY_ADVENTURE_PUBLIC_HOST` is set)

A separate application behind the outermost host gate (`adventure_public/gate.py`; `docs/ai/adventure-public.md`
§1): a request whose `Host` is the public host reaches **only** the routes below — any other path is a plain
`404` (`text/plain`, body `Not found`), any other method on these paths a plain `405`, every WebSocket is
refused — and every response carries `X-Robots-Tag: noindex`, the strict `Content-Security-Policy`,
`X-Content-Type-Options: nosniff` and `Referrer-Policy: strict-origin-when-cross-origin`. On every other host
these routes do not exist. No auth, no cookies, nothing a visitor sends is stored (the rate-limit counters are
in memory only). Handlers: `routes_adventure_public.py`.

**Not ready (`503`).** If the public store did not prepare at start (its folder or database could not be created —
logged, the private chat is unaffected), every page and API route (`/`, `/d/{code}`, `/api/bank`,
`GET|POST /api/pack/{code}`, `/media/...`) answers `503`, `Content-Type: text/plain`, body
`Adventure Time isn't available right now - please try again in a little while`, `Cache-Control: no-store`,
`Retry-After: 30`, and touches no storage (a `POST` creates no row). `/assets/{name}`, `/robots.txt` and
`/manifest.webmanifest` need no store and are still served.

| Method | Path | Response |
|---|---|---|
| GET,HEAD | `/` | `text/html` page shell (dark; `<div id="adventure-public-root">`; `<link href="/assets/app.css?v=…">`, `<script src="/assets/app.js?v=…" defer>`; one `<script type="application/json" id="adventure-public-boot">`); `Cache-Control: no-cache` |
| GET,HEAD | `/d/{code}` | the same shell with `<title>` `<place> — Adventure Time` and Open Graph / Twitter tags (`og:title` = the place, `og:description` = `<Country> · <blurb>`, `og:url` = `https://<host>/d/<code>`, `og:image` = the pack's first hero thumbnail (absolute URL) once ready, else absent); unknown or malformed code: **404** with the shell, the message "That place isn't on the map any more" and a "Spin the globe" link already in the root, boot `"missing": true`. All text HTML-escaped. `no-cache` |
| GET,HEAD | `/assets/{name}` | the client bundle (`app.js`, `app.css` and anything else in `wixy_server/static/adventure-public/` except a source map: the public bundle is built without one and any `*.map` name is `404`), the three shared imagery files `adventure-world.json` / `adventure-satellite.webp` / `adventure-atlas.webp` (from `static/admin/`) and the icons `icon-192.png` / `icon-512.png` / `apple-touch-icon.png`; any other name (hidden, dotted, a subpath, the admin bundle) `404`. `?v=<hash>` equal to the file's current content hash: `public, max-age=31536000, immutable`; else `no-cache` |
| GET | `/api/bank` | `{"version":1,"countries":{"<unit id>":{"name":"Portugal","advice":null\|{"level":"against_all_travel","checked":"YYYY-MM-DD"},"destinations":[{"id":"PRT.lisbon","code":"c9za9p","name":"…","region":"…","lat":38.7,"lng":-9.1,"kind":"city","blurb":"…"}]}}}` — rank order, every unit, built once at start; `ETag` (`If-None-Match` → `304`), `Cache-Control: no-cache`, `Vary: Accept-Encoding`, gzip (own `-gzip` ETag) when asked |
| GET | `/api/pack/{code}` | `{"code","destinationId","state":"none"\|"pending"\|"ready"\|"failed","data":<holiday pack JSON, as livechat.md §23>\|null,"error":str\|null,"canRetry":bool,"images":"pending"\|"done","pictures":{"hero":[Picture],"items":{"<section>:<i>":Picture}},"retryAfterS":int\|null}` with `Picture` = `{"thumbUrl":"/media/<id>/thumb.jpg","fullUrl":"/media/<id>/full.jpg","credit","page","caption":str\|null}` (same-origin URLs). `images` is `pending` only while ready-pack pictures are still being found. `canRetry`: a POST would start research now (`none`: true; `failed`: once `next_try_at` has passed; a non-cmd backend: never). `retryAfterS`: seconds a failed pack must still wait. With no researcher: `{"state":"failed","error":"Holiday packs aren't available right now","canRetry":false}`. Unknown code `404` `{"error":"not_found"}`. `Cache-Control`: `public, max-age=60` for a ready pack whose pictures are settled, else `no-store`. A settled pack (ready with its pictures done or failed; or failed and waiting) is read from an in-memory cache, dropped by any write to its row |
| POST | `/api/pack/{code}` | empty body; `Origin` must equal `https://<host>` (`403` `{"error":"forbidden"}`); unknown code `404` `{"error":"not_found"}`. Starts research when the pack is `none` or `failed` past `next_try_at`, else answers the current view (idempotent) — always `200` with the view above. Over the limits (30 starts / rolling hour overall, 6 / client, a client being an IPv4 /24 or an IPv6 /48): `429` `{"error":"rate_limited","retryAfterS":N}` + `Retry-After: N`; a request that starts nothing never uses a slot, and a start that never reached cmd (cmd unreachable) or could not be handed to a job is given back (the pack reads `failed`, retryable in a minute) |
| GET,HEAD | `/media/{id}/{thumb.jpg\|full.jpg}` | `id` = 32 lower-case hex; `image/jpeg`, `Cache-Control: public, max-age=31536000, immutable`; anything else `404` |
| GET,HEAD | `/robots.txt` | `User-agent: *` / `Disallow: /` |
| GET,HEAD | `/manifest.webmanifest` | `application/manifest+json` (name, `start_url` `/`, `display` `standalone`, the two icons) |

Boot block: `{"code":"259fiy"|null,"origin":"https://<host>","assets":{"world":"/assets/adventure-world.json?v=…","satellite":"/assets/adventure-satellite.webp?v=…","atlas":"/assets/adventure-atlas.webp?v=…"}}` (plus `"missing":true`,
`"code":null` for an unknown `/d/` code).

## 3. Error conventions

- **Default envelope**: every in-handler `raise HTTPException(status, detail=...)` yields
  FastAPI's standard **`{"detail": "<string>"}`**. This covers all 503/404/409/422/502 above.
- **Auth 401 is a different shape** (`auth.py:_unauthorized_response`): on `/api/*` admin
  paths → **401** `{"error": "unauthorized", "detail": "<why>"}`; on non-`/api/` admin (page)
  paths → **302 redirect to `/`**, no body.
- **Body validation**: unhandled `RequestValidationError` → FastAPI default **422**
  `{"detail": [<per-field>]}` (no custom override).
- **Public serving errors are plain text**, not JSON: 503 `"Site not yet published"`,
  404 `"Not found"` or a served `404.html`.
- **One global exception handler is registered** (`app.py`, added for the server-chat
  feature): `@app.exception_handler(HTTPException)` — when a route raises
  `HTTPException(status_code=…, detail=<dict>)`, the dict is returned **verbatim** as the
  top-level JSON body (not wrapped under `"detail"`). A `str` detail (every OTHER route's
  own usage, unchanged) still gets the default `{"detail": "<string>"}` envelope. This is
  how `/api/admin/server/*`'s literal shapes (`{"error":"locked"}`, `{"error":"invalid",
  "detail":...}`, …) coexist with every other route's plain-string convention. Every domain
  exception below is still caught **per-handler** and mapped — this global handler only
  changes how an already-raised `HTTPException`'s BODY is serialized, it never decides
  which status code to raise:

| Exception (module) | → HTTP |
|---|---|
| `CheckoutError` (`checkout.py`) | 503 (inside publish it is **wrapped** as `PublishError("pulling")` → 502, not raw) |
| `BuildError` (`builder/errors.py`) | 404 (content/theme/preview/pages) / 502 (publish) |
| `RevConflictError` (`overlay.py`) | 409 |
| `DraftValidationError` (`draft_validate.py`) | 422 (`PATCH draft` only — `exc.summary`; the fuller `exc.details` is logged, not returned) |
| `MediaUploadError` / `MediaNotFoundError` / `MediaReferencedError` (`media.py`) | 422 / 404 / 409 |
| `PublishError` (`publisher.py`) | 502 |
| `RestoreError` (`restore.py`) | 422 (admin) / 503 (versions asset, version diff) |
| `PageOpError` | 422 |
| `CmdChatError` (`cmdchat.py`) | 502 |
| `ChatNotFoundError` (`chats.py`) | 404 |
| `AttachmentError` (`chat_attachments.py`) | 422 |
| publish already running | 409 (raised directly) |

Validation errors from the builder are surfaced verbatim: `ValidationError.to_dict()` =
`{code, message, file?, key?}`; `validate` responses carry `{"ok": bool, "errors": [...]}`.

## 4. SSE streams

Both are `text/event-stream`; each event is `data: <json>\n\n`. The browser opens an
`EventSource`; **the browser never talks to cmd** — wixy polls and fans out.

**Publish** — `GET /api/admin/publish/stream`. Each `data:` = a job snapshot
`{"id","stage","log","version","error","isRunning"}`, or `{"stage": null}` when no job is
running. `stage ∈ pulling|merging|committing|building|verifying|swapping|done|failed`
(`publisher.py:PublishStage`).

> **`POST /api/admin/publish` is synchronous, and the stream is a *separate* progress
> channel.** `routes_admin_api.py:start_publish` stores the new job at `app.state.publish_job`,
> then awaits `run_publish` to completion on a worker thread (`anyio.to_thread`) and returns
> the terminal `{version, sha}`. A client tails `GET /api/admin/publish/stream` (which reads
> that same single app-wide `publish_job`) concurrently for live stages. A second overlapping
> `POST` → **409** (`"a publish is already running (job <id>)"`). So the `{version, sha}`
> envelope and the SSE stream are not redundant — one is the awaited result, the other the
> progress feed for the same job.

**Chat** — `GET /api/admin/chat/conversations/{id}/stream?includeThinking=<bool>`
(`routes_chat.py:_stream_events`). Four event kinds (discriminated by `type`):
- `{"type":"message","message":{index,role,kind,text,timestamp,toolName,truncated}}` —
  `kind ∈ text|tool_use|tool_result|thinking|error`; `thinking` omitted unless `includeThinking=true`.
  An assistant `text` message's `text` has any `wixy-tasks` fenced block already stripped out
  (decisions/00097) — the owner's bubble never shows raw protocol JSON.
  **`attachments` (decisions/00110)**: a user message carrying images adds
  `"attachments":[{uploadId,name,width,height}]` (present only when non-empty — a plain
  message's envelope is byte-identical to before this feature). Recovered server-side
  two redundant ways: cmd's driver-path `Attachments:` footer (parsed out of the text —
  the owner never sees raw machine paths) and wixy's own send log (`chat-sends.json`,
  covering stream-json sends whose image blocks cmd's decoder drops). Bytes via
  `GET chat/uploads/{uploadId}/bytes` (§2). A preamble-only first message that carries
  attachments (an image-only conversation start) is emitted with `text:null` rather
  than dropped — the bubble renders thumbnails-only.
- `{"type":"status","status":{activity,processKind,handoverState}}` — emitted only on change.
- `{"type":"tasks","tasks":[{label,status}],"messageIndex":int}` (decisions/00097) — the LATEST
  `wixy-tasks` block an assistant text message embedded, `status ∈ pending|doing|done`. Emitted
  independently of the `message` event for the same poll tick — gated on the TASKS changing,
  not the surrounding text (a re-emitted block with only a status change can leave the cleaned
  message text byte-identical to what was already sent, so this needs its own diff or a real
  progress update would never reach the client). The client keeps only the latest tasks array,
  not a history — a reconnect naturally replays whichever `tasks` event was most recently
  current.
- `{"type":"error","detail":...}` — cmd unreachable past the transcript grace window.

Server-side the stream diffs the latest message batch against `sent_messages` (cmd has no
`since=` filter), follows handover chains (adopts the leaf session, rewrites `chats.json`),
and distinguishes brand-new-session transcript lag (quiet retry) from a real outage.

**Messages are owner-filtered before emission** (`_owner_visible`, decisions/00093): the site
preamble is stripped out of the first user message, and a preamble-only first message is not
emitted at all — unless it carries attachments (decisions/00110: an image-only first message
survives as `text:null` + `attachments`, thumbnails-only). So the indices a client sees can
skip `0`, and a `text` may be shorter than what cmd's own `/messages` returns for the same
index. Upstream transcripts are unmodified.

**Server chat** — `GET /api/admin/server/stream?after=<cursor>`
(`routes_livechat.py:_stream_events`). **Structurally different from the two streams
above**: this is a real named-event SSE stream (`id: <n>` / `event: <type>` / `data:
<json>` lines, reconnect via `after=<last id>`), not the `data: {"type":...}` convention
Publish/Chat use — the client is a `fetch()` streaming reader carrying the
`X-Wixy-Server-Token` header (plain `EventSource` can't set custom headers).

- `event: message` / `id: <event_seq>` / `data: <Message>` (§2's `<Message>` shape) — a new
  message.
- `event: message_updated` / `data: <Message>` — an existing message's current state changed: an
  attachment changed status (e.g. `processing` → `ready`), a voice note's transcript changed state
  (`pending` when a job starts, then `done`/`failed`; also at startup for a job that died with its
  process), someone added or removed a reaction (the frame carries the full current `reactions`;
  a `PUT …/reactions` that changes nothing emits no event), or an attachment finished processing on
  a message that some OTHER message quotes — fired for every reply whose quote points at that
  message, so its rendered quote picks up the new thumbnail (Inv 51). Never fired for a reply on
  the TARGET's delete — see `message_deleted` below. The client patches a transcript-only,
  reactions-only, or quote-thumbnail-only change into the live bubble in place.
- `event: locked` / `data: {}` — the token expired mid-stream, OR (§9/audit F4) the
  connection's token is bound to a device grant that was revoked since the connection
  opened — checked on the same ~2s loop tick as the poll below; the server closes the
  connection right after sending this.
- `: ping` (a bare comment line, no `event:`/`data:`) every 15s, to keep the connection
  alive through proxies.
- `event: message_deleted` / `data: {"seq":int}` — the client removes that bubble if present;
  a missing bubble is a no-op. Also the LIVE-path signal a reply's quote needs to disappear
  (Inv 51 — one of three mechanisms, not the only one; see Inv 51's own text): the client
  removes the `.wx-srv-quote` element in place from every bubble/echo quoting that seq, and
  cancels the composer's pending reply if it targets that seq. This event is never delivered
  across a lock (the stream resumes from a fresh cursor on reattach); a reattach that refreshes a
  reply with `replyTo: null`, and `attach()`'s own check of a pending reply's target, cover that
  case instead.
- `event: wiped` / `data: {}` — the client clears loaded history and pending echoes; the stream
  remains open.
- `event: gift_open` carries `{"seq":int}` without an event ID. This temporary signal uses the same bounded
  queues as live drawing. A matching open gift on Cupcake’s screen can react once. The server never replays it.
- `event: drawing_live` / **no `id:` line** / `data: {"drawingClientId":str,"anchorSeq":int,
  "columnWidth":float,"strokeId":str,"batch":int,"color":str,"width":int,"points":[[int,int]],
  "cancel":bool}` — spec/server-chat/07-live-drawing.md §4, Inv 53. An in-progress stroke
  relayed from `POST server/drawings/live` through the in-process `DrawingBroker`, entirely
  separate from `events_after`/the notifier: it **never advances the reconnect cursor** (the
  loop drains this connection's own bounded `LiveDrawingQueue` first, every tick, before
  polling the database) and is **never persisted, logged, or written to any file** — a
  client's own in-progress handwriting is chat content. The queue holds at most 64 frames per
  connection; past that, the OLDEST is dropped (live preview is deliberately lossy). Sent to
  EVERY open connection, including the posting tab's own (the client ignores a frame for a
  `drawingClientId` it is itself drawing; do not remove that filter). A client drops a live stroke
  it has not seen updated for 5s. The stored stroke this preview stands in for arrives, as
  usual, via a `message_updated` frame once `POST server/drawings` or `.../strokes` commits.
- `event: adventure_live` / **no `id:` line** / `data: {"anchorSeq":int,"clientId":str,
  "axis":"lng"\|"lat","rotation":[lng,lat],"points":[[x,y,t]],"frame":int,"end":bool}` —
  spec/server-chat/08-adventure-time.md §3.5, Inv 56. The Adventure Time swipe trail relayed
  from `POST server/adventure/live` through the SAME in-process broker and the same per-connection
  64-frame queue as `drawing_live` (the broker generalised so a frame carries its SSE event
  name; drawing frames are unchanged): id-less, never advances the cursor, never persisted or
  logged, drops the oldest past 64, sent to every open connection including the poster's own
  (the client ignores a frame carrying its own `clientId`). `points` are finger positions since
  the last frame in globe-radius units relative to the globe centre, `t` ms since the drag began;
  `rotation` is the globe's `[λ, φ]` at the frame, `end` closes the trail. The stored spin that
  follows arrives, as usual, via a `message_updated` frame (the message's `adventure` summary
  changed) and `GET server/adventure/{seq}`. Every Adventure Time mutation announces itself only
  through the existing `message_updated` event — there is no new persisted event type.

Per-connection loop: read `events_after(cursor)`; if any, look up each event's CURRENT
message content and emit one frame per distinct message (**coalescing** — a `message` +
`message_updated` for the same message in one poll batch collapse into a single frame,
typed `message`); if none, wait up to 2s on an in-process notifier (`LiveChatNotifier`)
before re-polling — this 2s re-check, not the notifier, is what a slot-swap overlap (two
processes, one SQLite file) relies on to never strand a message the notifier never fired
for.

## 5. Draft op contract (`DraftOp`)

The unit of edit shared by the editor overlay, the admin shell, the `PATCH /api/admin/draft`
body, and the overlay store on disk. Key = `<file>:<dotted.path>`:

```ts
type DraftOp =
  | { file: string; path: string; value: JsonValue }   // set
  | { file: string; path: string; discard: true };      // discard one key
```

`file ∈ <page-slug> | "_global" | "theme"`. **Scalar keys overlay per-key; a collection
(`data-wx-list`) overlays as the whole array** — there is no valid overlay path *inside* an
array (`dotted_get`/`dotted_set` descend dicts only). Overlay wins per key; any un-drafted
key flows through from `origin/main` (so AI-lane upstream edits appear in the draft). See
[`spec/02-content-model.md`](../../spec/02-content-model.md) §8 and
[serving-and-overlay.md](serving-and-overlay.md).

A collection item MAY carry an optional `visible: boolean` (Inv 28, decisions/00117) —
absent/`true` = shown, `false` = hidden from the public build but still present (marked) in
the draft preview. Canonical form: the key exists ONLY when `false`; a whole-array op that
re-shows an item must omit the key rather than send `true`.

## 6. Browser↔iframe postMessage protocol

The admin shell (`admin-ui/`) hosts the live-preview iframe; the editor overlay (`editor/`)
runs **inside** it. They communicate only by `postMessage`, always with the explicit
same-origin string (never `"*"`), runtime-validated after crossing the boundary. The
protocol file is **byte-identically duplicated** at `admin-ui/src/protocol.ts` and
`editor/src/protocol.ts` (deliberate — decisions/00015; keep them in sync by hand).

Every message is `{ wx: 1, type: <string>, ... }` — `wx: 1` is the protocol-version
discriminator (`isWxEnvelope`).

**Shell → overlay** (`ShellToOverlayMessage`): `init{page,bindings,draftRev,browseMode?}` ·
`applyOps{ops:DraftOp[]}` · `setDevice{device:"desktop"|"tablet"|"mobile", scale?}` ·
`themeVars{vars:Record<string,string>}` · `themeFonts{url}` · `select{key}` ·
`setBrowseMode{enabled}`.
(`setDevice.scale` is the whole-iframe viewport-simulation scale, optional and absent = 1;
the composer counter-scales by it — decisions/00075. `init.browseMode` is optional and
absent = off, same convention — browse mode, decisions/00091: while on, the overlay
suspends editing chrome/interception so every click just navigates or is inert, like
browsing the real site. The shell's edit-bar toggle owns the session-lifetime value —
`setBrowseMode` flips an already-loaded overlay live; `init.browseMode` carries the
current value to whatever overlay boots next, since a real iframe navigation wipes all
prior overlay JS state.)

**Overlay → shell** (`OverlayToShellMessage`): `ready{}` · `op{file,path,value}` ·
`navigate{page}` · `selected{key,kind,rect}` · `mediaRequest{key}`.

Supporting types: `BindingKind = "text"|"img"|"href"|"bg"|"attr"|"list"|"if"`;
`PageBindings = {page, fields: BindingField[]}`; `BindingField = {key, kind, attr?, items?}`.

The one-edit flow and the two special reuses of `applyOps` (media replace, theme live
preview) are in [editor-and-admin-ui.md](editor-and-admin-ui.md).

## 7. Named fixtures & entrypoints

- **`builder/tests/fixtures/mini-site/`** — a complete tiny site (pages, partials, content,
  `_global.json`, theme, images) the builder unit suite renders/builds/validates against;
  `builder/tests/fixtures/project.json` is its registry entry. `builder/tests/conftest.py`
  builds a `SiteSource` from it (function-scoped).
- **`builder/tests/parity/baseline/`** — per-page `desktop.png`/`mobile.png` screenshots +
  `probe.json` (resolved text/links/computed-style) captured from the reference site; the
  parity harness (`builder/tests/parity/{capture,compare,runner}.py`) diffs against these.
- **`wixy_server/tests/fake_cmd.py`** — `create_fake_cmd_app` (ASGITransport double of both
  cmd surfaces) + `FakeCmdServer` (real ephemeral-port uvicorn for the websocket). Makes the
  chat suite hermetic. The E2E fixture (`e2e/fixture_server.py`) wires one fake-cmd port into
  a real wixy app.
- **CLI entrypoints**: `python -m builder {validate|build|serve|parity}` (`builder/cli.py`);
  `python -m wixy_server` (`wixy_server/__main__.py:main` → `uvicorn.run(host="127.0.0.1",
  port=<WIXY_PORT>)`). `builder`'s public API is re-exported from `builder/__init__.py`
  (`build_site`, `validate_site`, `render_page`, `load_site_source`, `SiteSource`, `Theme`, …).
- **`live_cmd` pytest marker** — the one test needing a real local cmd (9320/9321); excluded
  by the default `addopts` (`-m "not live_cmd"`), run explicitly during deploy verification.

## 8. Draft write gate, repair & report (decisions/00095, 00096)

Three layers close the gap the 2026-07-28 gallery publish-corruption incident exposed — a
structurally-broken overlay op could be written, and a blocked publish surfaced as a raw
error dump with no recovery path. `wixy_server/draft_validate.py` is the shared core all
three read from.

- **The write gate** (`draft_validate.normalize_set_ops` → `check_structural`, run inside
  `_apply_draft_patch` before `apply_patch`): every `SetOp` in a `PATCH draft` batch is first
  silently NORMALIZED (leading-slash repo-image src rewritten to the relative form **iff** the
  file exists — `rewrite_leading_slash_src`; an ALREADY-PUBLISHED staged upload re-pointed
  `/admin/draft-media/<name>` → `images/<name>` **iff** the staged copy is gone and
  `images/<name>` exists — `rewrite_published_draft_media_src`, decisions/00115; an nbsp-only
  text placeholder collapsed to `""` —
  mirrors `editor/src/contentModel.ts`'s `normalizeEmptyText`), then checked
  STRUCTURALLY — type/required/properties/`additionalProperties` against
  `builder/schemas/*.json` for a `COLLECTION_RULES` key (plus `treatments.sections`' `cards`
  and `_global.footer.*`, the two nested shapes `builder.validate` also special-cases) —
  **deliberately without `pattern`** (`jsonschema_lite.validate_against_schema`'s new
  `skip_pattern=True`), so a freshly-added, not-yet-filled-in list item is still a valid draft
  state. A violation raises `DraftValidationError` (`summary` + `details: tuple[str,...]`);
  the whole batch is rejected, the overlay untouched — never a partial write.
- **Publish preflight** (`start_publish`'s `_preflight`, before a job/lock exists) and the
  **review-drawer preview** (`GET publish/preview`) both call `draft_validate.
  validate_merged_for_publish(merged, paths)` — the FULL schema check, `pattern` included
  (`builder/schemas/gallery-slider.schema.json` / `gallery-tile.schema.json` require every
  image `src` to match `.*\S.*`, i.e. non-blank — the one field the incident's gutted items
  had gone fully empty). Same function, so "the drawer showed it as publishable" and "publish
  preflight agrees" can never drift.
- **`POST draft/repair`** (`draft_repair.run_repair`) — deterministic, no AI. Re-normalizes
  every existing op, then for a `COLLECTION_RULES` op repairs item-by-item against the FULL
  schema **and against whether each image ref actually resolves to a file** (decisions/00115 —
  a well-formed src pointing at nothing passes every schema check, and is exactly what blocks
  a publish): fill missing required fields from the base checkout's same-index item; else
  replace the item with base; else drop it if there's no base counterpart — a repaired array
  that ends up identical to base is DISCARDED as a whole op, not left as a same-valued `SetOp`
  (Inv 6: a later real upstream edit to that key must still flow through). An op that
  normalize ALONE corrected is still written back (the pre-00115 code skipped it when no item
  needed repairing, so a repair could report success having changed nothing). A non-collection
  op whose image ref still doesn't resolve after normalize is discarded outright. Returns
  `actions` — plain-English sentences built from the page's own `meta.navLabel` (never a raw
  field name, Inv 1) — and re-runs `validate_merged_for_publish` so the caller knows whether
  the draft is now actually publishable or still needs the owner's Report path.
- **`POST report`** (`reports.submit_report`) — gathers the current validate result, the raw
  overlay, the last publish job snapshot, the live pointer, the last 5 ledger entries,
  upstream-ahead commits, and the engine sha into one bundle, saves it unconditionally to
  `Storage/projects/<slug>/reports/<UTC yyyymmddTHHMMSSZ>.json`, and best-effort emails it
  (stdlib `smtplib` STARTTLS, `WIXY_REPORT_SMTP_*`/`WIXY_REPORT_EMAIL_*` env vars) — a send
  failure is logged and reported as `emailed: false`, never raised (the save already
  happened). `context` is a short caller-supplied tag (e.g. `"publish-blocked"`,
  `"publish-failed"`), not validated against an enum.
