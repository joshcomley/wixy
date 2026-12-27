# Subsystem: server chat (the "Server" panel)

## Live voice calls (workspace 48)

Setup recovery (workspace48 follow-up): after capture returns, `CallAudio.prepare`
may resume a non-running/non-closed context once, with a stopped guard after the
await; it never auto-resumes an interrupted connected call. The first valid
`connected` transition starts a fresh controller liveness clock, because a
permission chooser may have paused timers before any media was active. The
existing connected-call freshness/lease/stall budgets remain unchanged.

`call/diagnostics.ts` holds at most32 technical stage entries for the current
attempt. Failure UI offers **Copy call details** (or selectable text if clipboard
access fails), a Dismiss call details button, and one browser-console diagnostic
per failed attempt. Dismissing also invalidates pending clipboard fallback UI.
Only stage names, relative timings, allowlisted audio states/error names, numeric
sample rates/socket close codes and extracted browser/OS version numbers are
included. Audio, messages, transcripts, device/peer labels, socket/call IDs,
credentials, URLs, full user agents and exception text/stacks are excluded.
No diagnostics are automatically uploaded or written to app persistence. A new
explicit attempt, incoming invite, connection opening or detach/lock resets the
trace. Idle transport failures start their own trace and use the existing status
instead of overlaying the thread. Technical failures use the
existing `failed {callId}` action; the pair receives the existing
`ended {reason:"audio_unavailable"}` and displays a visible explanation. That
legacy reason covers several technical failures, so peer wording does not infer
a microphone-permission problem. Both pulse and socket-message stall checks take
the same visible failure path; an expired socket message is discarded.

Transcription availability recovery uses only `GET /usage`: while unavailable,
the attached thread rechecks after15 seconds, with a5-second abortable HTTP
budget. Attachment generation, abort, timer cancellation and late-response guards
prevent an old result/401 from changing a new attachment, including the same
session object. Silent renewal replaces probe ownership while retaining known
availability; its GET starts independently of history success or wipe generation.
Detach/teardown cancels the owner and resets availability. An affirmative server flag
restores Transcribe and clears the obsolete unavailable notice; recovery never
automatically requests a transcript or sends audio. The server's fresh private
capability check before transcription remains authoritative (Inv50).

The compact call controls mount in the thread header immediately after the ⋯
menu (`thread.mountCallControls`). Call/Answer use a phone icon; Decline/Cancel/End
use a hang-up icon; Mute/Unmute use microphone icons with pressed state. Each has
an accessible name and tooltip. There is no header drop-down: the phone icon opens
a device list and a separate Call confirmation. Opening/cancelling that list sends
no invite and acquires no audio; only the confirmation enters the existing call
path. Missing devices cannot silently change the selected recipient. Controls use
the shared surface/ink/border theme tokens. Status remains a
live screen-reader announcement. This placement changes no call ownership or consent.

`routes_livechat_calls.py` serves the ephemeral `/api/admin/server/calls/ws` WebSocket.
`livechat/call_broker.py` owns at most one immutable pair of socket IDs; it never writes
the store, SSE, audio, transcripts or notifications. Same-email tabs remain distinct.
Access JWT verification precedes upgrade; a strict same-origin first-frame unlock token
uses `tokens.validate_server_token`, including device-grant revocation. The effective
expiry is the earlier Access/unlock expiry. Origins come from the configured project
domain (HTTPS); explicit development loopback origins are permitted only with dev auth.

`server/call/controller.ts` owns presence, consent and teardown. `audio.ts` owns tracks,
context and the self-hosted fingerprinted `call-worklet.js`. Both accept before capture;
both ready before media. A call attempt holds exactly one `voiceCall`
idle suspension from invite sent / incoming call shown (`holdCall()`), through ringing,
connecting and connected or muted, with no gap. Any end (decline, cancel, ring/setup
timeout, failure, socket loss) releases it in `teardownCall`, restarting a fresh countdown. The hold
is taken with `hooks.suspendLive` and the controller's 100 ms `pulse()` calls `touch()` on it (and on
the setup `micPermission` hold); `panel.ts` treats a hold untouched for `LIVE_HOLD_STALE_MS` (3 s) as
stranded by a frozen page: `idleRanOutWhileAway` ignores it and counts the silence from its last heartbeat,
a late `touch`/`release` locks (`idleAway`) when that already passed the idle period, otherwise the
countdown continues from the last heartbeat (never a fresh window). A callee stops taking the ring hold after
2 consecutive unanswered incoming rings with no `hooks.activityCount()` change in between; actual lock, shield
detach, pagehide, disposal, grant failure or connection failure stops audio immediately.
Ringing is bounded server-side (30 s ring, 20 s setup), so the pause cannot outlive an attempt. A renewed unlock token ends the call and reconnects only
presence; it never resumes audio. Recording a voice note and a call cannot own the mic
together. Existing tab/screen-lock policies are unchanged. See **Inv 55**.

The wire format, bounds and validation gates are canonical in
[`04-voice-calls.md`](../../spec/server-chat/04-voice-calls.md) and its linked review.
`call_protocol.SERVER_OPTIONS` is used by the production entry point and E2E fixture:
4096-byte WS messages, receive queue 4, compression off. Audio is mono 24 kHz int16,
20 ms frames. At most five receiver credits and five capture transfer buffers; bounded
100 ms relay queues, 200 ms playout ring and 300 ms freshness leases. Controls use an
80/s bucket (50 acknowledgements + ten leases/s plus UI/heartbeats), burst 100.
TLS is transport protection, **not E2EE**; hub and Cloudflare can see live PCM. Calls end
on interruption/redeploy and never reconnect automatically. One process per site only.
Local Chromium synthetic duplex is proven; physical-device listening, phone behavior,
actual-tunnel latency/loss and the 15-minute duplex gate remain unproven until recorded.

Repair ownership: broker `CallWork` uses dedicated executor futures, admission <=4
and refresh <=8. Actual future completion or pre-start cancellation returns the slot;
cancelling its awaiting route does not. `@transition` defers overflow eviction until
the outer synchronous mutation exits, so terminal cleanup removes stale controls.
4401 is reserved for actual credential refusal/expiry/confirmed revocation; unavailable
capacity or overdue verification ends audio without revoking the owner's session.

Capture buffers carry immutable production-time lease/revision/time and recycle owned
storage in finally. One coalesced graph state is acknowledged only by rendering;
receiver leases are issued only after a timely render ack, preserving original expiry.
An explicit Answer-pending guard prevents replacing the preparation graph on repeats.

Every caller terminal echoes the originating request ID so early decline/overflow
cannot strand an invite whose `outgoing` was purged before delivery. Broker
`_media_other` gates admission/dequeue with both cached authorities and call lifetime;
expired endpoints are unlinked immediately, retaining the 4401/4408 distinction.
`_drop` and failed invitation setup avoid redundant presence broadcasts; the
16-control overflow contract is unchanged.

On persisted pagehide the controller detaches unconditionally. The panel records an
eligible cache restore and runs its ordinary visible/shield/idle/expiry policy before
calling `chatView.attach` again. This ordinary reattach refreshes thread history,
signed media and SSE as well as fresh call presence; drafts must survive. It restores
no call ID, microphone, audio graph or idle suspension. A real lock/dispose clears the
restore marker. Constructor failure on Answer declines immediately; microphone
ownership disables starting Call/Answer while presence-only reconnection stays usable.
Persisted pagehide itself runs the existing hidden policy in case visibilitychange
is missing; the following hidden notification is idempotent until a visible return.
The owner distinguishes an unseen, temporarily exempt and handled hide. If call
teardown releases the final picker/permission exemption during a pending cache hide,
`completeCachedHiddenPolicy` finishes policy immediately, before presence can reopen.
It also runs when an earlier exempt visibility hide reaches persisted pagehide after
permission ended. Rechecks retain the original hide timestamp for screen-lock evidence.
Still-held exemptions and ordinary non-cache chooser returns keep their existing rules.

A hidden human↔human live chat for admin users, disguised as a **"Server"** nav tab inside
the already CF-Access-gated `/admin`. Not the AI assistant, not visitor-facing — its own
storage, routes, and second auth gate, entirely separate from `chats.py`/`cmdchat.py`/
`draft/media/`. Full decided design: [`spec/server-chat/00-brief.md`](../../spec/server-chat/00-brief.md).
This manual describes the current implementation; where intent and code differ, follow the
code and record the difference in `decisions/`.
Numbered guarantees: [invariants.md](invariants.md) 40–47, 48 (permanent unlock), 49 (reactions),
50 (transcription, §15), 51 (reply to a message, §12), 52 (view-once media, §17) and
53 (live drawing, §18) and 54 (the would-you-rather game, §19).

## 1. The disguise (why it looks like nothing is here)

- The nav entry says **"Server"**, never "Chat" — it shows real server status (uptime,
  engine version, disk free, media-processing health) with **no visible entry point** into
  the chat.
- **R2 v1.3 (operator decision #974, overriding the brief's original R2 text):** a SINGLE
  tap anywhere inside the Server panel element (not the nav/topbar around it) reveals an
  "Open server settings" button, which re-hides after 10s idle. Tapping the affordance opens
  a PIN pad titled "Unlock server" — a tap that lands within 400ms of the reveal itself is
  ignored, so one accidental rapid double-tap can't reveal-and-open in the same motion.
  Multi-tap has **no meaning on the decoy**. Inside the unlocked chat view, two qualifying
  primary-button taps (≤400ms apart) lock instantly, subject to the v1.5.2 boundary rule below.
- **R3 v1.5.2 (gesture boundaries):** a control that opens an in-page menu, sheet, confirm
  step, dialog or lightbox carries `data-srv-gesture-boundary`. Its tap can complete and lock
  a run started by a preceding ordinary tap, but by itself cannot start a run; a third rapid
  tap on boundary controls still locks. Only primary-button pointerdowns count. This lets a
  causal choice flow such as ⋯ → Delete for everyone → Delete run at human or Playwright speed,
  while a double-tap on the bubble or thread still locks. The settings gear, photo lightbox
  thumbnail, P8 menu trigger, Delete for everyone item, and Delete all messages row are marked;
  final-action buttons and toggles are not. The exact classifier is in
  `admin-ui/src/server/gestures.ts` and is covered by `admin-ui/tests/server/gestures.test.ts`.
- Once unlocked: 10 seconds of no activity fades back to the decoy — or 60 seconds on a
  device where the owner ticked **Extend auto-lock to 1 minute** in the chat's settings sheet
  (§11); a panic button, a multi-tap inside the chat, `Escape`, tab-hidden, or routing away
  all lock instantly. A reload never restores the unlocked state (Inv 42).
- Locking **detaches the chat subtree from the document** — nothing chat-shaped remains
  readable in the DOM once locked.

This is the frontend's job (P4/P5/P6); P1 (this doc's main subject) is the backend those
panels talk to.

## 2. Auth: two independent gates, stacked

1. **CF Access** (Inv 12, unchanged) — the same JWT gate every `/admin*`/`/api/admin*` route
   already has. Nothing server-chat-specific here.
2. **The unlock token** — a second, in-app gate layered ON TOP of CF Access, never a
   replacement for it (Inv 12 amendment). See §3.

**wixy holds zero PIN state** (Inv 41) — not in code, not in `Storage/.env`, not in its own
DB. There is no PIN field anywhere in `Settings` (`wixy_server/tests/test_routes_livechat.py
::TestSettingsHaveNoPinField` asserts this directly — a grep-style guard against ever adding
one). The PIN is verified entirely by cmd; see §4.

A device the owner has told to **keep itself unlocked** has a second way to obtain the unlock
token: a device grant (§16), created only with the PIN, which mints the same token through
`POST /unlock-with-grant`. It replaces typing the PIN — never the token, never CF Access.

## 3. Unlock tokens and signed media URLs (`livechat/tokens.py`)

- `POST /api/admin/server/unlock` (§5.1 of the brief) mints an **unlock token** on a
  correct PIN: `b64url(json{v,e,iat,exp,n}) + "." + b64url(HMAC-SHA256(secret,
  b"unlock|" + payload_b64))`, `secret` = 32 random bytes at `Storage/projects/<slug>/
  server/secret.key` (created race-safely across blue/green slot processes,
  `tokens.load_or_create_secret`). TTL 12h absolute.
- The token is bound to the CF Access email (`e`) that requested it — `require_server_token`
  (the route-level gate every other route calls first) rejects a token presented under a
  *different* email, so it can't outlive a change of admin on the shared device.
- Held **only in JS memory** on the client — never localStorage/sessionStorage/cookies/URLs.
  Sent as the `X-Wixy-Server-Token` header; a token in a query string is rejected outright
  (the header is the only place `require_server_token` ever looks). A header value that is not
  pure ASCII fails verification like any other malformed token and gets the same
  `401 {"error":"locked"}` — never a server error (`tokens.verify_unlock_token` rejects it
  before any HMAC work; `TestTokenRequired::test_non_ascii_unlock_token_is_401_locked`).
- **Signed media URLs** (§5.6, for P2b's `GET media/*` — `<img>`/`<video>`/`<audio>` can't
  send custom headers): `MediaSigner` mints `?exp=<token's own exp>&sig=<HMAC(secret,
  "media|{attId}|{rendition}|{exp}|{email}")>` per attachment, per response — never
  precomputed or stored, always freshly signed against the CURRENT requester's (email, exp).

## 4. The PIN itself: `livechat/pinclient.py` (the zero-PIN-state hop)

`POST /unlock` forwards the submitted PIN + the CF email (as `subject`) to cmd's
app-key-scoped, loopback-only PIN-verify service — `CmdPinVerifier`, the only place a PIN
value ever exists in this process, and only for the duration of one outbound HTTP call.
Settings: `WIXY_SERVER_PIN_APP_KEY` → `server_pin_app_key` (default `"wixy-livechat"` — an
**identifier**, not a secret). cmd owns the registered PIN, the comparison, and the
failed-attempt lockout (per-subject **and** app-wide ladders); wixy never sees or stores
either.

**Real contract** (cmd workspace #875 PR #3068 — supersedes the brief's original
strawman shape; see brief §5.1's own "v1.4" note for the full mapping table):

```
POST http://127.0.0.1:9320/api/pins/<app_key>/verify     # app key in the PATH, plural "pins"
Content-Type: application/json                            # required (CSRF guard), else 415
body: {"pin": "<4-16 digits>", "subject": "<CF email, omitted if empty>"}
```

wixy validates **4–16 ASCII digits locally** and never calls cmd for anything else — cmd
charges an attempt **before** checking it, so a stray keypress must never burn one. The
`unlock` route (`routes_livechat.py`) reads the raw JSON body itself instead of binding a
Pydantic model, and rejects every malformed shape (invalid or non-UTF-8 JSON, a non-object
body, a missing or misspelled `pin` key, a non-string or nested `pin`, or a `pin` that is not
4–16 ASCII digits) with one redacted `422 {"error":"invalid_pin"}` **before**
`verifier.verify()` is ever reached; the submitted value appears in no response or log line
(Inv 41).

**Retry policy** (`CmdPinVerifier._post_with_narrow_retry`) — the one place in this whole
feature where getting retries wrong double-counts a wrong PIN toward the owner's real
lockout: **at most one retry, and only on a connection error that provably never reached
cmd** — `httpx.ConnectError` (refused/DNS) or `httpx.ConnectTimeout` (timed out
*establishing* the connection). Both mean nothing was ever written to the socket. Every
other transport failure (`ReadTimeout`, a dropped connection mid-response) gets exactly one
attempt, because the request MAY already have reached cmd.

**Mapping cmd → wixy's own `/unlock` response** (`pinclient._map_response`, verbatim from
the brief's table): cmd's 200 is trusted only if the body genuinely says `ok: true` (a
malformed/garbage 200 is treated as `unavailable`, never as success — the one outcome that
mints a token must never come from trusting a status code alone); a 401 with `locked: true`
normalizes to the SAME outcome a genuine 429 produces (the owner sees one consistent
"try again in Ns", never two different UI paths for what is functionally the same lockout);
404 (`unknown_app`) → `not_configured`; 409 (`pin_changed` — cmd's PIN rotated mid-check,
nothing spent) → wixy's own 409; 400 `invalid_app_key` (misconfiguration) → `not_configured`;
400 `invalid_request`, 403, 413, 415 are all wixy-side bugs or a misrouted deployment
(logged as `ERROR`) — but **not the same wixy-side outcome**: 400 `invalid_request` maps to
**422** (the frozen contract's own distinction: "wixy validates first, so this is a wixy
bug" gets a 422 like a locally-invalid PIN does — as `{"error":"invalid","detail":...}`, not
`invalid_pin` — and is provably unreachable in practice, since the route's manual 4–16
ASCII-digit check already rejects anything that could trigger it), while 403/413/415 map to
the closed-fail `unavailable` → 503 — see `pinclient.py`'s own docstrings for the exhaustive
table.

**Tests use a fake cmd** (`wixy_server/tests/fake_cmd.py`'s `/api/pins/{app_key}/verify`
double — `FakeCmdState.register_pin_app(app_key, pin)`) — the real PIN value never appears
anywhere in this repo (it's public on GitHub); see
[`spec/server-chat/00-brief.md`](../../spec/server-chat/00-brief.md)'s own banner about that.

## 5. Store (`livechat/store.py`) — `LiveChatStore`, SQLite (WAL)

One `server.db` per project at `Storage/projects/<slug>/server/server.db`. A fresh
`sqlite3.Connection` per call (never held across calls — safe under `anyio.to_thread.
run_sync` handing different calls to different worker threads, and correct across a
blue/green slot-swap overlap, since WAL + `busy_timeout=5000` handle cross-process
contention at the file level). Every method is **synchronous**; route handlers wrap each
call in `anyio.to_thread.run_sync`.

Tables: `messages`, `attachments`, `events`, `uploads`, `push_subscriptions`, `reactions`,
`deleted_storage`, `pending_wipe_cleanup`, `pending_scrub`, `attachment_transcripts` (a voice
note's opt-in transcript, `ON DELETE CASCADE` from its attachment — §15), `voice_heard` (v29,
[private markers](#unheard-voice-notes) with the same cascade), `device_grants`
(schema v9, §16 — auth credentials, not chat content, so delete/wipe leave them alone), and
`drawings`/`drawing_strokes` (schema v13, Inv 53, §18 — cascade on the anchor message, exactly
like reactions). Schema migrations are serialized under the SQLite writer lock.
`deleted_storage` retains internal attachment/upload tombstones and retry status; it is not a
message/event tombstone and is never returned to chat clients. `pending_wipe_cleanup` records a
wipe's filesystem sweep token so a crash cannot lose cleanup of orphaned paths. Schema v4 adds the
partial `idx_deleted_storage_pending` index containing only incomplete cleanup rows. Schema v5
adds a per-tombstone generation so a late requeue cannot be cleared by an older cleanup pass, plus
an age index for completed rows. The hourly janitor prunes completed tombstones after seven days;
pending tombstones are never pruned. Schema v6 adds singleton `pending_scrub`, written in the same
transaction as delete/wipe. Startup imports a legacy `scrub.pending` file into this row before
trying to remove it; an access failure retains durable scrub work and the file for retry. Schema v7
adds `reactions` (decisions/00164), described under "Reactions" in §6. Schema v8 adds
`attachment_transcripts` (decisions/00166/00167), described in §15; a database that reaches v8
through a migration path older than this table's own step still gets it via
`_ensure_attachment_transcripts_table`'s idempotent `sqlite_master` check on every connect.
Schema v9 adds `device_grants` (Inv 48), described in §16. Schema v10 adds
`messages.reply_to_seq` (nullable, self-referencing, `REFERENCES messages(seq) ON DELETE
SET NULL`) for reply-to-a-message (round 2 ruling item 10, Inv 51), plus the partial index
`idx_messages_reply_to` — required, not tuning: `wipe()`'s bulk `DELETE FROM messages` searches
this child column once per deleted row for the `SET NULL` action, and unindexed that measured
17.6s vs 0.2s at 20,000 messages (one in three a reply). A reply persists only the target's seq;
its quote (sender, a 300-code-point text snippet, and a media summary) is resolved at read time
from the target's live row by `list_messages`/`get_messages`, one level only, and is never stored.
Schema v13 adds `drawings`/`drawing_strokes` (Inv 53, live drawing — the pen tool), described in
§18; the number is 13, not 11 or 12, because those were already spent by view-once media and the
Spotlight→Tease rename (decisions/00172) by the time this feature landed.
Two transaction shapes:
- `BEGIN IMMEDIATE` for writes needing a race-safe conditional check (an attachment's lease
  claim, `create_message`'s idempotent client-id insert) — serializes concurrent claimants
  across threads AND processes.
- `BEGIN` (deferred) for a multi-SELECT read needing one consistent snapshot —
  `list_messages`'s cursor is the events high-water mark from the SAME transaction as the
  messages it returns.

**Attachment leases** (`claim_processing`/`renew_lease`/`finish_attachment`, consumed by
P2's media queue): `lease_owner`/`lease_expires_at` columns; a lease past its expiry is
reclaimable by a different owner (crash-resume); `finish_attachment` is a silent no-op if
the caller no longer holds the lease (stolen) **or the row no longer exists at all**
(§17.1 — a future delete/wipe race).

**A cold-start concurrency fix (P2b, 2026-09-14):** `_connect()`'s migration check-then-act
(read `user_version`, `CREATE TABLE` if not yet migrated) is not itself atomic across
connections, and `PRAGMA journal_mode = WAL`'s one-time conversion does **not** respect
`busy_timeout` the way ordinary reads/writes do — it fails immediately with `OperationalError:
database is locked` rather than retrying. Both surfaced the moment P2b's media queue started
polling `claim_processing` concurrently with the very first request against a brand-new DB
file (measured: 100% failure across 160 concurrent cold-start connections without the fixes
below, 0% with them). Fixed with: every `CREATE TABLE` in the schema now says `IF NOT EXISTS`
(a racing duplicate migration attempt becomes a harmless no-op), and the `journal_mode = WAL`
switch retries with a short backoff (up to ~1s) instead of raising on the first
`OperationalError` — see `LiveChatStore._connect`'s own comments for the measured detail.
This applies to every SQLite database opened by more than one connection near true first-ever
startup (blue/green included), not just the media queue's own polling.

## 6. The SSE stream (`GET /stream?after=<cursor>`)

Full wire shape: [contracts.md](contracts.md) §4. Per-connection loop
(`routes_livechat._stream_events`):

1. Check token expiry — past it, emit `event: locked` and close.
2. Fetch `events_after(cursor)`. None → wait up to 2s on `LiveChatNotifier` (in-process
   `anyio.Event` swap), then re-poll.
3. Some → advance `cursor` to the batch's max `event_seq` (forward progress guaranteed
   regardless of what's emitted), group by `message_seq`, fetch each group's CURRENT
   message content, and emit one **coalesced** frame per message (a `message` + a
   `message_updated` for the same message in one batch collapse into a single `message`
   frame).
4. Every 15s, a bare `: ping` comment line, independent of the poll cadence.

**Why the 2s re-check matters more than the notifier**: `LiveChatNotifier` only wakes SSE
loops in the SAME process. A blue/green slot-swap runs two processes against one SQLite
file for a window — a message a sibling process writes is picked up by THIS loop's next 2s
re-check even though that write never touched this process's notifier at all. Proven
directly in `test_routes_livechat.py::TestStreamEvents
::test_cross_process_write_is_picked_up_by_the_2s_recheck` (two `LiveChatStore` instances,
one db file, the writing instance's own notifier never called).

**§17.2 migration v2** rebuilds the content-free `events` table on upgrade, accepts
`message_deleted`/`wiped`, makes `message_seq` nullable for `wiped`, and preserves
`sqlite_sequence`'s high-water mark. Every store connection enables `PRAGMA secure_delete=ON`.
The stream emits `message_deleted` as `data: {"seq":int}`, emits `wiped` as `data: {}`, and
skips a stale `message`/`message_updated` event if its message row has already vanished.

### Delete and wipe (P8)

Any unlocked chat user may hard-delete any message for everyone. Deletion removes its message
and attachment rows, media/upload/failed directories, and prior `message`/`message_updated`
events, then appends one `message_deleted` event. Repeating a delete adds no second event and
returns 204 or 202 according to the scrub result. The client removes the bubble optimistically
and removes remote bubbles from the same `message_deleted` event; the stream is the source of
truth.

**Client timeouts, retries and reconciliation.** Delete and wipe requests use a dedicated
30-second timeout (`serverFetch` in `admin-ui/src/server/api/http.ts`; ordinary chat requests
keep 10 seconds and upload chunks 120), so a slow but successful erasure is not abandoned by
the client. A timeout or network failure of either request is an *unknown outcome*
(`ServerErasureOutcomeUnknownError`), distinct from a definite HTTP failure. For the wipe the
class is broader: `wipeChat` (`api/messages.ts`, `isUnknownOutcomeStatus`) also treats a 408 or
any 5xx as unknown, because Cloudflare answers for the origin and a gateway status says nothing
about whether wixy's commit landed. `deleteMessage` still treats any non-OK status as a definite
failure:

- **Delete** is idempotent, so `deleteMessage` (`api/messages.ts`) retries an unknown outcome up
  to three times, after 1, 2 and 4 seconds (at most four requests). If it still cannot be
  confirmed, the bubble is restored with "Couldn't confirm the delete — try again". A definite
  HTTP failure other than 401 is not retried and restores the bubble with "Couldn't delete
  message. Try again."; a 401 locks the chat. If the delete did commit, its `message_deleted`
  event removes the bubble anyway, even after a restore.
- **Wipe** is never retried, because a repeat would delete anything sent since. A definite
  failure (a 4xx) keeps the two-step confirmation open with "Couldn't delete everything — try
  again". On an unknown outcome the settings sheet shows "Couldn't confirm — checking…"
  immediately, before any history request. `thread.ts` (`reconcileUnknownWipe`) then pages the
  whole history and compares server message sequence numbers against the newest sequence the
  client knew when it sent the wipe; browser and server clocks are never compared. That
  boundary is only trustworthy if the history had loaded when the wipe was sent (`boundaryKnown`
  in `thread.ts`). If it had, any message at or before the boundary means the wipe did not
  commit; if it had not, the boundary is 0 and "nothing at or before it" would be vacuously
  true, so the only proof of a commit is an **empty** history. When the wipe did not commit the
  history is restored and the retry message is shown. Otherwise the wipe counts as done,
  messages newer than the boundary are kept, and the `/usage` erasure poll starts. If the
  history request itself fails, the thread keeps retrying that request — never the wipe — after
  1, 2, 4 and 8 seconds and then every 15 seconds, until it gets a definite answer, sees a
  `wiped` event on the stream, or the chat locks. A lock or teardown abandons the check
  (`ServerWipeAbandonedError`) and the sheet resets its control quietly. The sheet's own
  `/usage` poll and its "Status unclear. Check the messages to confirm." ending
  (`settingsSheet.ts`) apply only if `onWipe` itself rejects with an unknown outcome and no
  reconciler exists, which the real thread never does. A `wiped` event from the stream settles
  any of these cases.

Covered by `admin-ui/tests/server/erasureRequests.test.ts`,
`admin-ui/tests/serverThread.test.ts` and `admin-ui/tests/serverSettingsSheet.test.ts`, and by
`e2e/tests/server-chat.spec.ts` (a delete whose response is delayed 12 seconds still ends
removed on both clients).

The settings sheet's two-step **Delete all messages** action requires exactly
`{"confirm":"WIPE"}`. Wipe clears messages, attachments, pending uploads, all events, and the
contents of `media/`, `uploads/`, and `failed/`, then appends one `wiped` event. The client
clears loaded history and pending echoes; the stream remains connected. Message/event sequence
numbers, push subscriptions, `secret.key`, `vapid.json`, and localStorage identity values stay
intact. Delete and wipe never dispatch push notifications.

Both operations enable secure delete and use `PRAGMA wal_checkpoint(TRUNCATE)` (tried after a non-locking `PASSIVE` pass, so a stale
reader cannot starve writers; success still needs TRUNCATE busy 0 and an empty WAL). A 204 means the
WAL is empty, deleted text is absent from both database files, and media-file cleanup completed.
The route gives the scrub up to 10 seconds; if a reader still blocks it, the route retains the
database-backed `pending_scrub` row. Delete and wipe transactions record deleted storage IDs and
the scrub marker before commit.
Both routes publish the deletion event immediately after commit and before file cleanup. Every
post-commit cleanup exception is logged and returns 202; committed deletion is never turned into
an error response. Each WAL checkpoint attempt waits no more than 250 ms for SQLite's busy lock;
the route's ten-second deadline includes waiting for `LiveChatStore.scrub_guard()`, and lock
timeout returns pending. A WAL `stat()` error other than `FileNotFoundError` is treated as an
incomplete scrub and retried, not raised from the worker.
If an unlink fails (for example, Windows reports a file-sharing violation), the durable cleanup
record remains pending and the two-second worker retries at startup and while the app runs. It
removes files before retrying the database scrub. `/usage` exposes one `erasurePending` flag;
202 returns `{"erasurePending":true}`, and the settings sheet polls until it clears. `GET /media`
checks that the attachment row still exists
before opening a signed rendition, so an old URL returns 404 even while a locked file awaits
cleanup. Wipe cleanup sweeps only paths without live attachment/upload rows, preserving uploads
created after the wipe transaction. **NTFS/SSD byte-level shredding is not claimed**, since
overwrite-in-place is not reliable on SSDs. If the media worker finishes after deletion removed
its row, its post-finish check re-queues cleanup for any paths it recreated. The worker scans
unreferenced `media/`, `uploads/`, and `failed/` entries once at startup, then repeats that sweep
only while a wipe-sweep token remains pending. It enumerates paths before consulting a batched
snapshot of live attachment/upload rows and acts only on paths without a live row. A failed
startup sweep creates a durable retry token. Chunk writes shield the write-and-row-check sequence
from cancellation. If a late write finds its upload deleted, it
re-marks that upload for durable cleanup, even when an earlier cleanup already completed.
Route-owned and background WAL scrubs serialize under `LiveChatStore.scrub_guard()` and read the
current marker after acquiring the guard; a route skips its scrub if the worker already cleared it.
Media cleanup clears a pending row only if its generation is unchanged; a late requeue increments
the generation so an older cleanup pass cannot lose it.

### Reactions

Full design: [`spec/server-chat/04-reactions.md`](../../spec/server-chat/04-reactions.md);
decisions [00164](../../decisions/00164-server-chat-reactions/decision.md) (server) and
[00165](../../decisions/00165-reactions-patch-in-place-stream-is-truth/decision.md) (client);
guarantees: Inv 49. Not part of the AI chat (`chats.py`/`cmdchat.py`) — decisions/00110's split stands.

A reaction is one row of `reactions(message_seq, sender_key, sender, emoji, by_email, created_at)`,
primary key `(message_seq, sender_key, emoji)`. The reactor is `sender_key`, the trimmed, case-folded
sender name (`livechat/reactions.py::reactor_key`) — the same identity as "mine" and push
self-exclusion, not the device, so one person on two devices is one reactor. `sender` keeps the
spelling first typed; `by_email` is audit only and never returned. The `message_seq` foreign key is
`ON DELETE CASCADE`: with `foreign_keys=ON` on every connection, an OLDER slot process that has never
heard of the table can still hard-delete a message during a blue/green overlap, and the cascade
carries the reactions away (and `secure_delete` zeroes them), so delete and wipe stay erasing
(Inv 46). `_delete_message`/`_wipe` deliberately do not mention the table.

`LiveChatStore.set_reaction(seq, sender, by_email, emoji, reacted, now)` runs in one `BEGIN
IMMEDIATE` transaction: it checks the message exists (else `MessageNotFoundError`, and an
`IntegrityError` from the write maps to the same error), then `INSERT OR IGNORE` / `DELETE`, and
appends a `message_updated` event **only when a row actually changed**. It returns the current message
and whether anything changed. `list_messages`, `get_messages` and `_load_message` all load reactions
through `_load_reactions_for` (allowlist order across emoji, oldest reactor first within one), so
history, the send response and the stream all carry `reactions` via `message_json`.

The six allowed emoji are `REACTION_EMOJIS`, each an exact code-point sequence (the heart is U+2764
U+FE0F) compared with no normalisation. `admin-ui/src/server/reactions.ts` is the browser's copy and
`test_livechat_reactions.py` parses it and fails on any difference.

`PUT /api/admin/server/messages/{seq}/reactions` (`routes_livechat.py::set_reaction`, contract in
[contracts.md](contracts.md)) takes `{emoji, sender, reacted}` — the DESIRED state, so a retry after a
dropped response cannot flip it back. It validates the token, then the emoji, then the sender (the
`POST /messages` rules), then the `seq` (0 or beyond SQLite's integer range is a 404, since the
integer would otherwise raise `OverflowError` and become a 500). On a change it calls
`notifier.publish()`. It dispatches no push: the message hooks fire only for a created message. The
stream needs no change: a `message_updated` is re-read and coalesced like any other, and a message
plus its reaction in one batch collapse into one `message` frame.

## 7. Web Push (`livechat/push.py`, `server/pushToggle.ts`)

Push is an explicit Android-only opt-in. `GET /api/admin/server/push/config` returns
the project's uncompressed P-256 VAPID public key; subscription status and mutations
use the protected `/push/subscriptions/{deviceId}` routes. Subscription endpoints are
validated against the frozen HTTPS push-service allowlist before they are stored. The
VAPID key pair is persisted race-safely in the private server directory's `vapid.json`.

The opt-in is reachable from the UI. Each time the settings sheet opens, `settingsSheet.ts`
mounts `pushToggle.ts` into its push slot — only on an Android-capable browser (an Android user
agent with `PushManager`, `serviceWorker` and `Notification`) and only once the chat has a
display name; the sheet unmounts it on close. Desktop and other browsers see an
informative note that notifications are currently supported on Android devices only.
`e2e/tests/server-push.spec.ts` proves both: a desktop browser shows no toggle control,
and an Android browser enables and disables the subscription through the sheet.

After a message commits, the registered dispatch hook sends a payloadless Web Push
request to every subscription except the message's device and case-insensitive sender.
Requests use a shared HTTPX client with a 10-second timeout and concurrency capped at
four. A 201 records success; 404/410 deletes the subscription; other failures are
counted and the subscription is deleted after ten consecutive failures.

The service worker is served at `/admin/server-sw.js` before the admin SPA catch-all.
It emits only the generic `Server` title, with a body chosen at random from a small fixed set of
equally generic phrases (`NOTIFICATION_BODIES` — Inv 45; rotating avoids Chrome flagging a
site that repeats byte-identical notifications as spam, degrading the display), issues it silently for
a visible focused Server page to satisfy the browser's `userVisibleOnly` push contract
without disrupting the user, and routes notification clicks to `/admin/server`. It has
no fetch handler. Upon showing the notification, `handlePush` notifies active clients via
both `postMessage({ type: "push-shown" })` and a `BroadcastChannel("wx-server-push")` event
to confirm display.

`server/pushToggle.ts` derives an **honest state** rather than trusting the server's record alone:
1. `Notification.permission === "denied"` immediately yields a `blocked` state with guidance to allow notifications in site settings.
2. If the server says subscribed, the browser verifies that a service worker registration exists at scope `/admin/` and that `pushManager.getSubscription()` returns an active subscription whose endpoint equals the server's stored endpoint.
3. If the server says subscribed but the browser lacks permission, lacks a registration, or has a mismatched/missing subscription, the toggle enters a `needs_re-enabling` state with a single-tap repair button ("Re-enable notifications") that re-subscribes and updates the server.
4. When enabled, a "Send me a test notification" button allows verification. Tapping it starts a visible 10-second countdown ("Sending in 10s… you can switch away from Chrome now") before the request fires (operator report, round 2: dispatching immediately made it impossible to actually leave the foreground before the push arrived, so a foreground-only failure could never be distinguished from a true backgrounded-delivery failure). After the countdown, it calls `POST /api/admin/server/push/subscriptions/{deviceId}/test` (token-gated, rate-limited to 1 request per 5 seconds per device). This route sends one payloadless push to the calling device's own subscription only (bypassing sender exclusion) after re-validating the endpoint.
5. Round-trip evidence: If the service worker confirms display within ~60 seconds via BroadcastChannel or client postMessage, the UI reports "Your phone received the test and showed it." If the push service accepts the request (201) but the phone does not confirm within that window, it reports "Google accepted it but your phone did not confirm within ~60 seconds" alongside plain-English troubleshooting hints (check Android Settings -> Apps -> Chrome -> Notifications is On; Chrome -> Settings -> Site settings -> Notifications must allow this site; battery saver / "restrict background" can delay or drop them). The wait was originally 10 seconds; extended after a live investigation (round 2) on a real device could not tell "arrives late" apart from "never arrives" in that window. If the push service rejects the request, it reports "The push service rejected it (status N)".

## 8. Media processing, chunked uploads and the queue (P2a/P2b)

**Processing (`livechat/processing.py`, P2a) — pure, no DB/settings coupling.** Every
function takes explicit input/output paths and (for voice/video) explicit `ffmpeg`/
`ffprobe` paths; callers own everything stateful. The pipeline for every attachment:

1. **Sniff magic bytes first** (`sniff`/`sniff_path`) — before ffmpeg/ffprobe ever sees the
   file. This is the load-bearing hardening: an HLS playlist or ffconcat script renamed to
   `.mp4` has no recognised magic bytes, so it's rejected here and never reaches a
   subprocess (§2's ffmpeg SSRF/LFI concern). The sniffed container is checked against the
   claimed kind (`MediaProcessingError("kind_mismatch")` on a mismatch) before any
   processing starts.
2. **Photo** (Pillow + `pillow-heif==1.7.0`, included by the server extra): an 80MP pixel cap
   is checked immediately after `Image.open()`, before `.load()`/`.convert()`/
   `exif_transpose()` — a decompression bomb (huge declared dimensions, tiny file) is rejected
   without ever decoding pixel data. A still image then goes through, in this order:
   (a) `exif_transpose`; (b) **colour management** — an embedded ICC profile is converted to
   sRGB with the perceptual intent (a failed conversion logs a `WARNING` and continues with the
   pixels as they are, never failing the upload; alpha is carried across); (c) **normalization
   to 8-bit RGB or RGBA** — palette modes (`P`/`PA`) keep their colours, alpha is kept for
   `RGBA`/`LA`/`PA` and for any image with a `transparency` entry (a PNG tRNS chunk or a GIF
   transparent index), 16-bit greyscale (`I;16*`/`I`) is scaled 0–65535 → 0–255 through a
   lookup table (`round(v * 255 / 65535)`, so 32768 becomes 128 — never clipped), and every
   other mode, CMYK included, goes through Pillow's own `convert()`; (d) the **metadata strip**
   — the image is rebuilt from those normalized raw pixels (not a round-tripped save), so EXIF,
   ICC and text chunks are gone, and the profile is not re-attached because the pixels are
   already sRGB; (e) long edge ≤4096 (full) / ≤480 (thumb). The output format then follows
   transparency, not the source format — see the photo table below.
3. **Voice**: AAC-LC mono 64kb/s `m4a`, duration from the **output** (MediaRecorder webm has
   none in its own header), 64-bucket RMS peaks normalized against the clip's own loudest
   bucket. A voice note may run **4 hours** (`VOICE_DURATION_CAP_S`; it was 15 minutes — R11,
   spec/server-chat/06). The peaks pass decodes PCM at `voice_peak_sample_rate(duration)` =
   `clamp(floor(7_200_000 / duration_s), 100, 8000)` Hz — the full 8 kHz up to 15 minutes, 500 Hz at
   4 hours — so it never decodes more than 7.2 million samples.
4. **Video**: remux (`-c copy`) iff h264/yuv420p/long-edge≤1920/fps≤60/audio is aac-or-absent
   — the display-matrix rotation side data survives untouched (`-map_metadata -1` strips
   metadata *tags*, not stream side data). Otherwise transcode (libx264 veryfast crf23, same
   caps), relying on ffmpeg's default autorotate to bake rotation into the pixels. A poster
   frame at `-ss min(1, dur/2)`, long edge ≤960, and then a grid `thumb.jpg` (long edge ≤480)
   cut from that poster by `processing.make_thumbnail` — the gallery's tile (workspace 00046).
   The video's renditions are therefore `play`, `poster`, `thumb`. Media sent before this
   existed is caught up by `livechat/thumbnails.py` (see §21).
5. **Subprocess hygiene**: Windows `BELOW_NORMAL_PRIORITY_CLASS|CREATE_NO_WINDOW`, POSIX
   `nice -n 10`; every ffprobe/ffmpeg call pins `-f <demuxer> -protocol_whitelist file`; every
   rendition write is atomic (temp name, then `os.replace`). **Timeouts (decisions/00209):** a
   *transcode* (voice encode, voice peaks pass, video encode/remux) runs through
   `_run_transcode` with `-nostdin -nostats -progress <file>` and is killed only when ffmpeg's
   `out_time_us` stops advancing for `_STALL_S` (120 s) or it passes a per-kind ceiling
   (`_VOICE_CEILING_S` 6 h, `_VIDEO_CEILING_S` 3 h) — never on a fixed wall clock, because the
   low-priority child is starved, not stuck, on a host at 100% CPU. Only the small fixed-cost
   steps (ffprobe, the one-frame poster) keep the 5-minute `_DEFAULT_TIMEOUT_S`. Every failure is
   logged by the queue as a WARNING (kind, id, seconds taken, reason, ffmpeg's own diagnostic —
   never message content).

**Photo renditions** (`processing.process_photo`; the first matching row applies):

| Source | `full` | `thumb` |
|---|---|---|
| animated GIF | the original bytes, untouched, as `full.gif` — the one documented exception to "metadata stripped" (a GIF carries no EXIF/GPS, and re-encoding an animation buys nothing); its recorded width/height are the original's | the first frame through steps (a)–(d) and the 480px cap: `thumb.png` if that frame has transparency, otherwise `thumb.jpg` |
| has alpha (any other format) | `full.png` | `thumb.png` |
| opaque PNG or opaque static GIF | `full.png` (lossless) | `thumb.jpg` (q80) |
| any other opaque source (JPEG, WebP, HEIC/HEIF) | `full.jpg` (q88) | `thumb.jpg` (q80) |

The signed-media route resolves the `thumb` rendition as `thumb.png` or `thumb.jpg`, whichever
exists (see the media-route paragraph below).

`process(kind, src, *, output_dir, ffmpeg, ffprobe)` dispatches to the three and never
returns a partial/failed result — a caller that catches `MediaProcessingError` has nothing to
clean up beyond `output_dir` itself.

**Uploads (`livechat/uploads.py`, P2b) — §5.5.** `init_upload` checks (cheapest-first): the
media-pipeline gate (ffmpeg **and** ffprobe **and** `pillow-heif` all available — see
`resolve_binaries` below), the declared MIME type against a per-kind allowlist, the declared
size (`sizeBytes` must be at least 1: the route's request model rejects 0 or a negative value
with a 422, and `init_upload` itself refuses it as defence in depth, so such a size cannot
bypass the quota arithmetic) against the per-kind cap (photo 30MiB / voice 512MiB / video
1GiB), then quota
(`media_bytes_used + pending_upload_bytes + size > quota`) and the free-space floor
(injectable `disk_usage`, default `shutil.disk_usage`). `write_chunk` is idempotent
(`.part` then rename); `assemble` verifies every expected chunk is present (`missing` list on
409), checks the assembled size against the declared size (422 on mismatch), and is itself
**idempotent on retry** — a `/complete` replay after the first one already promoted the
upload returns the same attachment rather than re-assembling or erroring (same posture as
`create_message`'s `clientId` replay).

**Live uploads (spec/server-chat/06, decisions/00210).** A voice note is uploaded *while it is recorded*:
`POST /uploads` with `live: true` + `deviceId` (voice only, 422 otherwise; `sizeBytes` omitted/ignored,
 the row starts at 0 and quota/free space are checked against zero bytes). The recorder's 15 s slices are
 `PUT`  as chunks, **strictly in order** (`prepare_live_chunk`): the index must be the next missing
 one (count of contiguous chunk files) or an existing one (idempotent overwrite); a gap is 409
 `out_of_order` with `next`. The running total over the kind's cap is 413 `too_large` and
 quota/free-space is 507 `storage_full`, both before the slice is written. Each accepted slice
 (`store.record_live_chunk`) sets the row's `size_bytes` (sum of the slices), `last_chunk_at` and
 (`?durationMs=`) `duration_ms`. `complete` takes an optional `{"chunkCount": n}` (omitted = every
 present contiguous chunk; slices missing below it are 409 `incomplete`) and `assemble` joins them by
 plain concatenation — slices of one `MediaRecorder` session are one continuous WebM/MP4 stream — settling
 the row's size to the bytes joined (a live upload has no declared size to mismatch). `GET
 /uploads/unsent?deviceId=` (`store.unsent_live_uploads`) lists this device's live uploads that were
 never promoted and have stored no slice for ≥ 20 s (`UNSENT_IDLE_S`), newest first — the client
 offers them as an "Unsent voice note" to Send (`complete`) or Discard (`DELETE`); nothing is ever
 sent automatically. Schema v22 adds `uploads.live` / `device_id` / `last_chunk_at` /
 `duration_ms` (existing rows migrate as ordinary uploads). Wipe and the deletion journal treat a live
 upload exactly like any upload.

**The upload id becomes the attachment id.** There is no separate "original file path"
column on `AttachmentRow` — the convention *is* the pointer: the media queue looks for its
source at `uploads/<attachmentId>/assembled`. The `uploads` DB row stays alive (for
`pending_upload_bytes` accounting) until the queue resolves the attachment, success or
failure, at which point it — and the staged file — are removed (success) or the original is
archived to `failed/<id>/original.<ext>` (failure, kept 7 days after the latest failure).

**Try again (decisions/00209).** `POST /attachments/{id}/retry` puts a `failed` attachment of
a sent message back to `processing` (`store.requeue_failed_attachment`, which emits the same
`message_updated` events as `finish_attachment`). The queue's `_do_work` then finds no staged
`uploads/<id>/assembled` and processes `failed/<id>/original.<ext>` **in place**
(`media_queue.failed_original_path`) — never moved back under `uploads/`, whose id is already
tombstoned for cleanup. Success removes the archive; a further failure leaves it untouched and
`utime`s its folder, restarting the seven-day window; neither file present fails
`original_missing`. The wire's `Attachment.retryable` (`models.attachment_retryable`) is true for
a failed attachment of a sent message inside `FAILED_ORIGINAL_RETENTION_S`; the admin UI shows a
"Try again" button only then.

**The queue (`livechat/media_queue.py`, P2b) — `run_forever`, one app-lifetime task.**
Claims via `store.claim_processing` (`owner=f"{pid}-{uuid}"`, 120s lease), spawns one child
task per claim into an unbounded dispatch group, then feeds `processing.process()` off the
event loop via `anyio.to_thread.run_sync`. Concurrency: a `video` claim acquires a
`CapacityLimiter(1)`, everything else acquires a shared `CapacityLimiter(2)` — chosen
**after** claiming, since `claim_processing`'s frozen signature has no kind filter. The
per-attachment lease-renewal loop starts the moment a row is claimed, **before** it may have
to wait behind a full limiter, so a claim queued behind busy workers never goes lease-stale
and gets double-claimed. **Crash-resume needs no special code**: `claim_processing`'s own
query (unclaimed OR lease expired) already re-surfaces a row orphaned by a killed process the
instant its lease lapses — `run_forever`'s ordinary claim loop on the next startup *is* the
recovery path.

**The delete/processing race:** after `finish_attachment` (itself a silent no-op against a
concurrently-deleted row, per `store.py`), the queue re-reads `get_attachment`. If the row is
gone, it journals cleanup for any paths this worker recreated — the journal writes, like every
other store call here, run in worker threads so the event loop never blocks on SQLite; the
erasure worker removes them with the same retryable deletion path as request-side cleanup.

**`resolve_binaries`** (called once at `create_app` time): `WIXY_FFMPEG`/`WIXY_FFPROBE`,
falling back to `shutil.which` — but an **explicit** override must point at a file that
actually exists (`Path(...).is_file()`), or it's treated as unresolved. This catches an
operator typo in the env var as a clean 503 at upload time, rather than deferring the failure
to per-upload processing deep inside the queue. It returns the queue worker's `QueueConfig`, or
`None` when either binary is unresolved. `app.py` then sets `app.state.livechat_media_available`
to true only when that config exists **and** `pillow-heif` imported (`processing.
PILLOW_HEIF_AVAILABLE`), so a missing ffmpeg, ffprobe or HEIF decoder gates media the same way:
uploads return 503 `media_unavailable`, `GET /usage` reports `mediaAvailable: false`, the
decoy's "Media processing" row degrades to `unavailable`, the queue task is never started at
all (nothing valid to run it with), and text chat is unaffected. The janitor still runs (pure
DB/filesystem housekeeping, no ffmpeg dependency).

**Janitor (`livechat/janitor.py`, P2b/P8) — `run_once`/`run_forever`, hourly.** Ages out
uploads >24h (`stale_upload_ids`; measured from `COALESCE(last_chunk_at, created_at)`, so a live
recording is never swept while it is still sending slices, and rechecked in the delete transaction), unreferenced attachments >24h (`orphan_attachment_ids`,
keyed off `message_seq IS NULL` — never touches anything a message references, regardless of
its processing status), and `failed/` entries >7 days (by directory `mtime`, since there's no
DB row backing them). It rechecks orphan/upload eligibility in the delete transaction and queues
filesystem cleanup only when that conditional delete succeeds. It also prunes completed erasure
tombstones older than seven days, never pending ones. `run_once` takes an explicit `now`, never
reads the clock — every age threshold is test-driven, not slept through. `run_forever` sweeps
once immediately at app start and then hourly, so a test that seeds a live app's store directly
must use real-clock timestamps: a 1970-dated orphan is reaped mid-test (decisions/00157).
It also deletes staged raw uploads left behind on ready attachments; those sources have no
diagnostic-retention window once safe renditions exist.

The same module's `run_scrubber_forever` is a separately supervised app-lifetime task. It resumes
the database-backed scrub marker at startup and attempts `TRUNCATE` every two seconds until the WAL
is empty, then compare-and-clears the marker and performs one best-effort checkpoint. Legacy
`scrub.pending` files are imported once at startup and removed; a denied removal is retried on the
next startup. A failed-original archive is retried by the hourly janitor and its staged original is
removed after the seven-day diagnostic retention window.

**Media route (`routes_livechat_media.py`, P2b) — `GET /media/{attId}/{rendition}`, §5.6.**
The one route besides `POST /unlock` that skips `require_server_token`, since
`<img>`/`<video>`/`<audio>` can't send a custom header — `verify_media_signature` (§3) gates
it instead. `attId` is validated as exactly 32 lowercase hex chars *before* the signature
math runs (cheap defense in depth; a forged id can never pass the HMAC anyway, since it's
covered by the signature). The stored `renditions` tuple carries rendition **names**
(`"full"`, `"thumb"`, `"play"`, `"poster"`), never file paths — the actual filename's
extension (`full.jpg`, `full.png` or `full.gif`; `thumb.png` or `thumb.jpg`) is resolved by
trying each of P2a's possible outputs for that name in turn, since exactly one of them ever
exists per attachment and rendition.
An explicit MIME map (not `FileResponse`'s extension-guessing) sets `Content-Type`, because
`X-Content-Type-Options: nosniff` plus a wrong/generic content type would silently break
playback in the browser. Served via Starlette `FileResponse` (200/206, Range-aware).
`dl=1` (the gallery's save links) changes only the disposition to `attachment; filename="wixy-<UTC
date>-<UTC time>-<id8>[-thumb|-poster].<ext>"`; it is not part of the signature because it grants
nothing `inline` does not already.

## 9. Settings (`WIXY_SERVER_*`, `WIXY_FFMPEG`/`WIXY_FFPROBE`)

| Env var | Setting | Default | Notes |
|---|---|---|---|
| `WIXY_SERVER_PIN_APP_KEY` | `server_pin_app_key` | `"wixy-livechat"` | an identifier, never a secret — **no PIN setting exists** |
| `WIXY_SERVER_MEDIA_QUOTA_MB` | `server_media_quota_bytes` | 20480 MiB (20 GiB) | R10 — enforced at upload init (P2b); MB values multiply by 1024² |
| `WIXY_SERVER_MIN_FREE_MB` | `server_min_free_bytes` | 1024 MiB (1 GiB) | R10 — the disk free-space floor, enforced alongside the quota |
| `WIXY_SERVER_UPLOAD_CHUNK_BYTES` | `server_upload_chunk_bytes` | 8 MiB | clamped to 64 KiB–16 MiB |
| `WIXY_FFMPEG` / `WIXY_FFPROBE` | `ffmpeg_path` / `ffprobe_path` | `""` (resolve via `PATH`) | overrides must point to existing files; either binary missing — or `pillow-heif` not importable — makes media uploads return 503 while text chat works |
| `WIXY_COMFY_URL` | `comfy_url` | `""` (images off) | would-you-rather pictures (§19): base URL of the local ComfyUI (fleet: `http://127.0.0.1:8199`); empty or `WIXY_EDITION=standalone` means text-only rounds |
| `WIXY_COMFY_OUTPUT_DIR` | `comfy_output_dir` | `""` | the folder ComfyUI writes its output to (fleet: `E:\ImageGenLab\out-wyr`, its `--output-directory`); **required with `WIXY_COMFY_URL`** — this server deletes its own pictures there after each run (Inv 54), and without it pictures stay disabled |
| `WIXY_WYR_POOL_SIZE` | `wyr_pool_size` | `100` | pictures for this many upcoming would-you-rather questions are painted ahead of time (§19); `0` = off (and a stale pool is removed at start), clamped to 1000, a malformed value means 100 |
| `WIXY_WYR_IMAGE_MODEL` | `wyr_image_model` | `krea2-turbo-nvfp4` | which proven model recipe in `wyr_images.IMAGE_MODELS` to drive (`boogu-turbo-nvfp4` is the fast alternative; `qwen21-base-int8` is Qwen-Image 2.1 base, 25 steps, the model the Cookout ingredient pictures were drawn with) |

`ProjectPaths` (`storage.py`) gets `server_dir`/`server_db`/`server_secret`/`server_vapid`/
`server_media`/`server_uploads`/`server_failed` — created **lazily** (like `reports_dir`),
not by `ensure_project_dirs`: a project that never unlocks the chat never needs the
directory. Plus three per-item helpers (P2b): `server_upload_dir(uploadId)` →
`uploads/<uploadId>/`, `server_attachment_media_dir(attachmentId)` → `media/<id[:2]>/<id>/`
(the two-level fan-out keeps any one directory from accumulating thousands of entries),
`server_failed_dir(attachmentId)` → `failed/<id>/`.

## 10. Background containment and recovery

`wixy_server/background.py` wraps app-lifetime work in `ContainedTaskGroup`. Long-running loops
(`livechat-media`, `livechat-erasure`, and `livechat-view-once-backstop`, among others) use `supervise`: exceptions are logged,
health is recorded, and loops restart with exponential backoff capped at 60 seconds. One-shot
work uses `spawn`, which logs and contains an exception. No worker exception can cancel the
lifespan task group; media-queue items and push recipients are also isolated from sibling items.

The erasure worker starts immediately and retries every two seconds. It removes
`deleted_storage` paths, resumes `pending_scrub` WAL work, and runs the full wipe/orphan sweep at
startup and while `pending_wipe_cleanup` exists. The hourly janitor runs once at startup and then
every hour: it removes stale uploads and unclaimed orphan attachments after 24 hours, removes
raw upload sources for ready attachments, retries archiving failed originals, expires an
unarchived failed original after seven days, and prunes completed cleanup rows after seven days.
It never ages out pending work. The view-once backstop (`livechat-view-once-backstop`, spec 06) runs
once at startup and then every 30 seconds: it sweeps claimed view-once messages older than 600
seconds where the claimant disconnected or abandoned the download, permanently deleting their
database rows and storage. The Adventure Time holiday-pack job (`livechat-adventure-pack`, §23) is a
`spawn`ed one-shot per round (started by the route that chose the place, and resumed for every
`pending` pack by `AdventurePackRunner.resume` at startup); it contains its own failures by marking the
pack `failed`, and shutdown cancels it without marking anything so the next start resumes it.

If `/api/admin/server/usage` reports `erasurePending: true`, delete/wipe has committed and the
worker still owes WAL or file cleanup. Check server logs for filesystem errors, restore access,
and allow automatic retry; a restart also retries startup recovery and legacy-marker import.
Do not manually clear `pending_scrub`, `deleted_storage`, or the wipe-sweep token. Schema v6
imports legacy `server/scrub.pending` into `pending_scrub`; an unreadable marker is retained and
a durable row is created so privacy work is not lost.

`/api/admin/system/status` reports `server.mediaProcessing` as `unavailable` when ffmpeg,
ffprobe or `pillow-heif` is unavailable, `degraded` after at least three consecutive
media-queue or erasure-worker failures, and `ok` when media is available without that failure
threshold. The reported failure count resets after five minutes without another failure.

## 11. Frontend: the lock/gesture state machine (P4, `admin-ui/src/server/`)

The router/nav/shell wiring is ordinary (`router.ts` gets a `server` route with no
parameters; `shell.ts`'s `NAV_ROUTES` gets it last, and an injectable `mountServerPanel` seam
mirrors the AI chat panel's own `mountChatPanel` pattern — real DOM listeners would otherwise
leak across shell unit tests that never tear the panel down).

**`lockModel.ts`** is a PURE reducer, `(state, event, now) => {state, effects[]}` — every
decision about what state comes next lives here, with no DOM/timer/network access, so it has
100% branch coverage in vitest. States: `decoy`, `revealed`, `pin` (with an optional
`wrong`/`lockedOut`/`unavailable` error), `verifying`, `chat`, `fading`, plus the two round-2 states
`granting` and `shielded` (§16). One deliberate
design choice: R6's eight lock triggers (`idle`, `panic`, `multiTap`, `escape`, `hidden`,
`routeAway`, `unauthorized`, `expired`) are ALL modelled as one `{type:"lock", cause}` event
rather than eight bespoke ones — `idle` is the sole exception, going through `fading` first
only when raised from `chat` (every other state locks straight to `decoy`). There is
deliberately no "needs a display name" sub-state tracked here: §6's first-unlock name prompt
is the mounted chat view's own internal concern (R8 — it reads `localStorage["wx-srv-name"]`
itself), since the frozen `ServerChatView` interface (`types.ts`) has no hook to report one
back.

**`gestures.ts`** — TWO independent Pointer-Events-only detectors, both excluding
`textarea`/`input`/`[contenteditable]`/`audio`/`video` targets (so text entry and native
media seeking never trigger either one) and both using `performance.now()` (so Playwright's
`page.clock` controls them deterministically in e2e):
- `createTapDetector`/`attachTapListener` (R2 v1.3) — fires on every single qualifying tap,
  no counting. `panel.ts` attaches this to the panel's OWN root element (not `document`) —
  "not nav/topbar" is free that way, since an event outside the root's subtree never reaches
  a listener attached to it.
- `createMultiTapDetector`/`attachMultiTapListener` (R3, precision revised to v1.7 by
  decisions/00163: a scroll flick or two different menu items were registering as a
  panic lock) — two RECOGNIZED taps (see below) within `MULTI_TAP_INTERVAL_MS` (400ms),
  `MULTI_TAP_RADIUS_PX` (32px) of each other and resolving to the same tap zone
  (`tapZoneOf`: the nearest `button`/`a[href]`/`[role="button"]`/`[role="menuitem"]`/
  `label`/`.wx-srv-bubble` ancestor, or a shared background zone) count as one
  multi-tap. A gesture-boundary tap closing a run started elsewhere is exempt from the
  radius/zone gates (v1.5's "may close, never open" is unchanged). Attached to
  `document` in the CAPTURE phase for the panel's whole mounted lifetime, so a tap
  inside a `stopPropagation()`'d descendant is still seen; only the reducer's
  `chat`/`fading` states give the resulting event any meaning.

Both detectors are fed by one shared `attachTapRecognizer`: what counts as a TAP at
all (R3 v1.7 part 1) is a primary-button `pointerdown` followed by its own `pointerup`
(same `pointerId`), moved ≤ `TAP_SLOP_PX` (10px) and held ≤ `TAP_MAX_MS` (300ms), never
interrupted by `pointercancel` — what the browser fires when it takes a touch over for
scrolling. A flick, a drag or a long-press is therefore never a tap for either
detector, closing the same false-positive class on R2's decoy reveal too.

Brief v1.5.2's `GESTURE_BOUNDARY_SELECTOR` reads `[data-srv-gesture-boundary]` from the
pointer target or its ancestors. The boundary tap counts normally first, so it can still
complete a run started elsewhere; if it doesn't lock, the detector clears the partial run
afterward. Classify a pair by asking whether tap 1 made control 2 appear under the finger:
causal flows such as settings → sheet option or photo → lightbox close use a boundary, while
independent controls such as Send → 📎/🎤 keep normal cadence. The native file picker doesn't
need a marker, and the mic start/stop toggle deliberately remains non-boundary.

**`panel.ts`** owns everything `lockModel.ts` deliberately doesn't: the idle timer
(`IDLE_LOCK_MS` = 10s, or `IDLE_LOCK_EXTENDED_MS` = 60s for the unlocked chat only — see
"Extend auto-lock to 1 minute" below) and fade timer (`FADE_MS` = 800ms), the token-expiry
timer, R7's suspension bookkeeping (`LockHooks.suspend(reason)` — reference-counted per call,
the idle timer stays paused while ANY suspension is active and restarts with a FRESH full idle
period (10s, or the chat's configured 60s) the moment the last one releases; `filePicker`
alone carries a `PICKER_SUSPEND_MAX_MS` = 5-minute safety auto-release), the R7 activity
listener set (`pointerdown`/`pointermove`/`touchstart`/
`touchmove`/`wheel`/`keydown`/`input` — deliberately NOT `scroll`, so a programmatic
scroll-to-bottom on an incoming message can never keep the chat visible), a dedicated
`document` `keydown` listener for `Escape`, and a `visibilitychange` listener whose `hidden`
lock is skipped only while `filePicker` or `micPermission` is suspended (R6's one named
exception — `recording`/`mediaPlaying` do NOT excuse it).

Locking always runs `ServerChatView.detach()` then removes `element` from the document — the
view instance itself is created once (on the first successful unlock) and kept alive across
every subsequent lock/unlock cycle within one page visit, only ever `dispose()`d when the
panel itself is torn down (routing away from `/admin/server`, which `panel.ts` treats as one
more R6 lock cause so cleanup runs through the same path). This is the mechanism draft text
and in-flight uploads survive a lock on (R6) — `attach(session)` is called again with a
FRESH `ServerSession` on each unlock, never a stale one.

`panel.ts` calls the `createServerChatView` factory in `server/chatView.ts` after the first
successful unlock. It retains that view through later lock/unlock cycles and disposes it only
when routing away from `/admin/server`.

**Recording keeps the screen awake.** While a voice note records (including paused),
`recorder.ts` holds a Screen Wake Lock (`navigator.wakeLock.request("screen")`, injectable as
`wakeLock`), so the phone's own display timeout cannot background the page — a `hidden` lock
(which `recording` deliberately does not excuse) would otherwise detach the chat and discard the
note. Released in `cleanup()`; a late-resolving request releases itself; unsupported or refused
is silent. Idle-lock suspension and the fresh full idle period on stop were already R7 behaviour.

**Voice-note playback controls** (`mediaRender.ts` `renderVoice`): a full-width waveform with a
playhead line (`--wx-srv-seek` 0..1 on `.wx-srv-voice-scrub`, driven by `timeupdate`) and, below it,
a draggable tab (`.wx-srv-voice-seek-tab`, `role=slider`, pointer-captured drag, arrow keys ±5s) so a
finger never covers the line. Under that one row: back, play/pause and forward icon buttons (44px)
and the elapsed time. A tap on back/forward jumps 10s (`VOICE_SKIP_S`); holding past
`VOICE_HOLD_DELAY_MS` (350ms) scrubs continuously at `VOICE_HOLD_SEEK_RATE` = 2.5x net of normal
playback (100ms ticks, real elapsed time) until release. Keyboard activation (click with `detail` 0)
also skips 10s. Seeking never touches the `mediaPlaying` suspension; pointer events count as R7 activity.

### Unheard voice notes

A received, ready, ordinary voice note is unread from the device's first use of the feature
until any of the listener's tabs plays 90% naturally, requests transcription, shows or hides
the transcript, reads the expanded text in the chat, or dismisses it. A paused seek does
nothing. To count an expanded transcript, `thread.ts` checks for text under the pointer
hit test in the visible thread or unread list after a second without scrolling. This
includes words retained after a failed re-transcription. Returning to a background tab
starts a fresh second. Covered paragraphs within the viewport are checked once a second
so closing a sheet starts a new read interval without requiring a scroll. Unrelated
updates and scrolling behind the list leave the visible paragraph's interval intact.
Returning from a game or canvas starts a fresh check even at the same scroll position.
Resizing the visible thread or unread list also checks newly exposed text, including
when the phone keyboard closes without scrolling.
An incoming transcript update by itself does not count.

`voiceInbox.ts` uses the verified Access account. The server derives an opaque scope
from the site secret and case-folded Access email. People sharing a sign-in share this
state, including the empty identity in local development. The display name still excludes
your own messages. The first account to upgrade on a browser inherits its old
`wx-srv-voice-heard` cache. Each scope now keeps its own `{since, ids}` in local storage
(latest 1000 IDs), merges storage events, and reconciles previously local reads as pages load.
A blocked cache leaves the display name, device ID and local reads in memory for the
current visit. A failed write retries while unlocked. Reads during a token renewal
stay provisional until the account is confirmed. Retrying a failed first history request
restores both stream cursors and saves reads made while only the message stream was available.
The retry loads markers back to the oldest message already shown by that stream.

Each `voice_heard` row is unique by attachment and scope. A private sequence lets the
[history and stream contracts](contracts.md) replay concurrent additions across tabs,
reconnects and processes. There is no shared message update or sender receipt. The newest
page takes its private cursor before reading messages so a racing read is replayed.
Older pages supply their own subset of IDs without advancing the live cursor.
Paging back or jumping to a message waits for a renewal snapshot. A page that
crosses a renewal is fetched again, even if the previous token expired mid-request,
so it includes reads covered by the new cursor.

When a loaded unread note scrolls off the top, `.wx-srv-unheard-tab` opens the list
below the chat header. **Dismiss all** marks the current list in batches of up to 256
attachment IDs. Each item still has Dismiss and Go to message. Neither action deletes
notes. The count, list and navigation refresh together. A message with playing audio or
video stays in the list until all its players pause or end. On renewal, a ready message
with a voice note keeps its playing media in place, including when it also contains
photos or videos. The players take their renewed URLs when playback stops. Paused,
unfinished players keep their position. An open photo refreshes in place only if
the lightbox still shows the previous URL for that photo. A transcript
read in the list stops counting immediately and stays visible until it scrolls away
or is dismissed. These retained copies still receive quote removals, reactions and
refreshed media URLs. Lock and teardown close the list.

**Going to each unheard note in the chat** (`thread.ts`, decisions/00207). Each list item also has
**Go to message** (`.wx-srv-unheard-goto`, a gesture boundary): it closes the list and reveals that
note in the thread, in context (`revealMessage`: scrolled to the middle and highlighted, as a
quote's jump to its original is), and opens `.wx-srv-unheard-nav`, a bar floating at the bottom of
the thread just above the composer: `‹ Previous` · `"2 of 3 unread voice notes"` · `Next ›` · ✕.
Previous / Next go to the nearest unheard note before / after the current one, oldest first, and
show only where there is one; once the current note is listened to the label reads `"N more unread
voice notes"` and the steps still work from where it was; the bar goes when nothing is left unheard,
on ✕, and on every lock or teardown. The count tab hides while the bar shows. The bar is
`data-srv-gesture-exempt`: Next is tapped in quick succession on purpose and must never trip R3's
double-tap lock (Escape and the panic ✕ still lock at once). **A jump holds the thread**
(`threadScroll.hold()` until `scrollend`, at most `REVEAL_HOLD_MAX_MS`): while a smooth scroll
runs the thread still reads as stuck to the bottom, and a message arriving meanwhile snapped it back
there, undoing the jump (measured 3 of 10 e2e runs; it applied to a quote's jump too).

**Composer focus + the header ... menu.** With `promoteToFullWidthOnMultiline` (Server chat only) the
text box takes its own full-width line the moment it is focused (`chatComposer.ts`
`promotedByFocus`), not only once the text wraps. When focus leaves it goes back to its place —
unless the draft has grown past one line (a newline, or it still wraps in the narrow inline box) —
but never mid-gesture: collapsing at the instant of a blur moved every control (and the thread
above) under the tap that caused it, so a double-tap on a message or a tap on a button missed
(measured by the `server-tap-precision`/`server-reply`/`server-view-once` e2e). The collapse waits
`COLLAPSE_AFTER_BLUR_MS` (450ms) after the blur and for no pointer to be down; a refocus cancels it.
Attach/mic stay at the left and Send keeps its place at
the right edge (`margin-left: auto` in the promoted row), so no button moves when the box jumps up.
The header's `⋯` button (`.wx-srv-more-button`, first of the right-hand buttons) opens
`.wx-srv-more-menu`; its first item, **Canvas**, calls `POST /messages/canvas` and opens the new
canvas in the **Canvas tab** (below; decisions/00206). A **canvas message** (schema v14,
`messages.canvas INTEGER NOT NULL DEFAULT 0`; wire `canvas: true`; no text, no attachments) renders in
the thread as a full-width bubble: a head row (`.wx-srv-canvas-bubble-head`) with an **Open** button
(`.wx-srv-canvas-open`, a gesture boundary) and `.wx-srv-canvas-surface`, a muted theme-coloured
surface at a fixed 4:5 aspect ratio, carrying the canvas's drawing. The thread keeps it as the record
of when the canvas was started; it is drawn on in the tab. Quoting a canvas shows only the sender.

**The Canvas tab** (`canvasPane.ts`, decisions/00206). A canvas takes the chat's ONE second tab —
`gameTabs.ts` `GameKey` includes `"canvas"` — so opening one replaces whatever game held it (still only
Chat plus one tab), and a game started later replaces the canvas the same way. Starting a canvas opens
its tab on the starter's screen; a canvas started on another screen (the other person's, or the same
person's other device) is OFFERED (the tab with a dot) — never one already in the chat when it loads
(`canvasBaseline`, set from the first fully loaded history), and never over a game that is on screen
right now (it waits in the chat, where Open opens it). Open on any canvas, an older one too, shows it in
the tab and drawing carries on there. The pane is full screen like a game's (the chat header and
composer hide): a head with "Your canvas" / "<name>'s canvas", the pen's Undo, Redo and Pen buttons and
✕ (closes the tab; the canvas stays in the chat), the pen toolbar, and the largest 4:5 canvas that fits
(`.wx-srv-canvas-frame`, width set by a ResizeObserver; never scrolled). It runs its OWN
`mountDrawingLayer` whose only anchor is the canvas shown (`threadWrap` = the frame, so a stroke can
only start on the canvas); the pen comes on when the tab shows and goes off (session ended, strokes
stored) when it hides. The thread forwards every pen event to it (`attach`, `detach`, `teardown`,
`sync` after each render, `handleLive` for that canvas only, `messageDeleted`, `wiped`). The canvas has
no chat of its own: its registration says `itemChat: false`, so `chatTarget()` is the main chat while
it shows; its FAB (`OverlayOptions.onFab`) goes back to the Chat tab, and a new message floats in as
over a game. A deleted canvas closes its tab.

**Extend auto-lock to 1 minute** is a per-device checkbox in the chat's settings sheet
(`settingsSheet.ts`: a real `<label for>` row, at least 44px tall, default off). It stores `"1"`
under the localStorage key `wx-srv-idle-extended` (`server/idlePreference.ts`; absent, an
unreadable store, or any other value all mean off) and nothing about it is sent to the server.
Only the **unlocked chat's** idle lock — the first-unlock name prompt included — becomes 60s:
`lockModel.idleTimeoutMs(state, idleLockMs)` gives `chat` the duration the UI layer chose and
every other state that runs the idle timer (the decoy's "Open server settings" re-hide, the PIN
pad's idle close) the fixed 10s; the 60s value lives once, as `IDLE_LOCK_EXTENDED_MS` in
`constants.ts`. The 800ms fade, R7 suspensions, every other lock cause and reload are
unchanged. `panel.ts` reads the preference each time it (re)starts the idle timer and
re-schedules when it changes (the sheet's window event, or another tab's `storage` event)
against the recorded start of the current idle period, so a tick or untick applies at once but
never restarts the clock — only real user activity, or a suspension ending, does. The unlock
token lives 12 hours (`UNLOCK_TOKEN_TTL_S`), far past the longer idle window. An open settings
sheet also follows a change made in another tab, so its box never shows a stale "off" over an
active 60s. Covered by `admin-ui/tests/server/{idlePreference,lockModel,panel}.test.ts`,
`admin-ui/tests/serverSettingsSheet.test.ts` and the "auto-lock box" cases in
`e2e/tests/server-lock.spec.ts`.

**The settings sheet never outgrows its host** (`chat.css`). It is anchored to the bottom of
the chat host and is capped to the host's height minus what its content-box adds on top
(bottom padding, safe-area inset, borders — built from the same `--wx-srv-sheet-*` variables as
the padding, so the two cannot drift), scrolls its own contents, and pins its header (with the
close X) to the top of that scroll. Without that, on a short Android phone — where the push
row makes the sheet tallest, at roughly 668px of viewport height or less, or any landscape
phone — a content-height sheet grew upward past the host and its X ended up under the admin's
navigation, unreachable. The "android settings sheet" cases in `e2e/tests/server-lock.spec.ts`
use an Android user agent plus push stubs (so the push row really renders) and hit-test the X,
Delete all messages and Lock at 360x800/668/640/600/560 and 640x360.

Test coverage: `lockModel.ts` and `gestures.ts` both at 100% branch coverage
(`admin-ui/tests/server/{lockModel,gestures}.test.ts`); `panel.test.ts` covers the full
unlock flow, every R6 trigger (asserting `.wx-srv-thread` is actually ABSENT from the DOM,
not just hidden), R7's suspension timer math on a fake clock, and instance survival across
lock/unlock. `e2e/tests/server-lock.spec.ts` drives the same matrix in a real browser with
`page.clock`, desktop and mobile legs both.

## 12. Frontend chat and media (P5b/P6b)

`admin-ui/src/server/chatView.ts` owns the name prompt and stream lifecycle;
`admin-ui/src/server/thread.ts` owns message history, rendering, and the shared composer from
`admin-ui/src/chatComposer.ts`. `chatView.ts` guards the stream with an attach epoch that every
attach, detach and dispose advances: a lock that lands while history is still loading can never
open a stream afterwards, and a stale `locked` event or 401 from a previous unlock is ignored
(Inv 42). The chat composer enables its paperclip for `image/*` and
`video/*`, stages selected files immediately, and keeps Send disabled until every upload has
finished. Its progress element reflects uploaded bytes. A picker opening calls
`hooks.suspend("filePicker")`; the composer releases that suspension on the input's `change`
or `cancel` event. P4 also has a five-minute safety release for browsers that fail to emit
either event.

The 🎤 control uses `server/recorder.ts`. It requests microphone permission, hides the composer
text input and Send button in favour of a dedicated recording row, provides a Pause/Resume button
that freezes the elapsed recording timer and excludes paused intervals from the delivered audio
duration, supports stop and cancel, and passes the resulting `File` into the same staged-upload
flow. Locking calls the recorder's `detach()` to end an unfinished recording and release
the microphone. A new recorder is created on the next attach because a detached recorder is
terminal. Recordings shorter than one second are discarded with a “Too short” hint and never
uploaded.

A voice note is uploaded **while it is recorded** (spec/server-chat/06, decisions/00210):
`recorder.start(15000)` emits a slice every 15 s (`onSlice(blob, index, elapsedMs)`, 64 kbit/s
requested, `VOICE_MAX_DURATION_MS` = 4 h as a runaway guard only — there is no 15:00 auto-stop,
and the timer shows h:mm:ss past an hour). `liveUpload.ts` inits a live upload at start, PUTs
slices strictly in order with one in flight (resyncing to the server's `next` on a 409
`out_of_order`), and on Stop sends the last slice then `complete` with `chunkCount` (retried on a
transient failure or a 409 `incomplete`). The recorder still keeps every slice in memory until the
upload is confirmed, so if the live upload fails permanently the Stop path uploads the kept blob
the ordinary way and nothing is lost. **Cancel** deletes the live upload (`DELETE /uploads/{id}`);
a **lock or page loss mid-recording abandons it instead**, leaving it on the server. On the next
attach `unsentVoice.ts` asks `GET /uploads/unsent` for this device (excluding its own upload still
in progress) and shows an "Unsent voice note · 12:31" card beside the composer with **Send**
(`complete` without `chunkCount`, then the ordinary message send; it sends to the main chat if the
original thread is gone) and **Discard**. Nothing is ever sent automatically, and nothing is kept
in browser storage — the recording lives on the server.

The Server-chat composer and the AI chat composer share cmd's key rules (`chatComposer.ts`): on a
keyboard device Enter sends while the draft is a single line; Shift+Enter or Ctrl/Cmd+Enter inserts
a newline; once the draft holds a newline Enter only inserts newlines and Ctrl/Cmd+Shift+Enter (or
the Send button) sends. On a touch device (`pointer: coarse`) Enter is always a newline. When the
draft contains a newline or soft-wraps in the inline row, the textarea moves above the controls at
full width and keeps that layout until the draft clears; it grows to 180px, then scrolls
internally. While a voice note uploads/sends, the
recording row stays in place with disabled controls and a centered throbber; the in-flight state
has an accessible status label.

A voice note that fails to send stays pending in `thread.ts` (`pendingVoiceNote`) with **Retry**
and **Discard** buttons side by side, so the owner is never stuck behind a note that cannot be
sent. Retry reuses the same `clientId` and, once the upload finished, the same attachment, so it
can never post a duplicate. The note is discarded automatically only on a verdict about the note
itself: at the upload stage a 400, 413 or 415 (`isDefinitiveUploadRejection` in
`server/upload.ts`); at the send stage a 422 or any other 4xx except 403, 408 and 429
(`isDefinitiveSendRejectionStatus` in `api/messages.ts`). Anything else (a network block, a
timeout, a 5xx, a gateway 403) keeps the note and offers Retry. A 401 locks the chat and also
keeps the note. An uploaded attachment left
behind by a discard is reaped by the server's janitor. Covered by
`admin-ui/tests/serverThread.test.ts`.

### Live voice notes: the client (spec/server-chat/07, decisions/00211)

Wire contract: [`07-live-voice-notes.md`](../../spec/server-chat/07-live-voice-notes.md) §6 (this section
is the client's side of it; the server's is built against the same text).

**Mode switch (`liveVoice/modeMenu.ts`, `thread.ts`).** Long-pressing the mic (500 ms, a move of more
than 10 px cancels it) opens a small `role="menu"` of **Voice note** / **Live voice note** (menuitemradio),
fixed above the button and kept inside the viewport (320 px included). The press that opened it must not
also record: `consumeClickSuppression()` swallows the click that follows (and expires after 700 ms, so a
finger slid off the button never eats the next tap). Other ways in: `contextmenu` (a right click, the
ContextMenu key, Shift+F10, Android's touch long-press) and ArrowUp/ArrowDown on the focused button;
Escape, an outside press, Tab, a resize and every lock close it; it cannot open while recording, sending
or in a call. The mic button carries `aria-haspopup="menu"`, `aria-expanded` and an `aria-description`.
The choice (`voiceMode` in `thread.ts`) lives **in memory only, for the life of the page**: it survives a
lock/unlock (the view instance does) but never touches localStorage, sessionStorage or IndexedDB.
In live mode the idle mic is red-tinted with a pulsing LIVE dot (`wx-srv-record-button--live`) and is named
"Record a live voice note".

**Sender (`thread.ts`, `liveUpload.ts`, `recorder.ts`).** The recorder's `sliceMs()` is read at each start:
`VOICE_SLICE_MS` (15 s) or `LIVE_SLICE_MS` (1 s). On `onStart` in live mode the thread creates a
**listened-to** live uploader (`createServerLiveUploader(..., { listen: true })`: the init also carries
`listen:true` and returns the live `attachment`). `uploader.opened()` settles to `opened` (with the
attachment), `too_many_live` (409) or `failed`. On `opened` the message goes out **at once** through the
ordinary `POST /messages` with `attachmentIds:[uploadId]` (reply target and game chat captured at that
moment; retried 1/2/4 s with the same `clientId` while the network answers `unavailable`). The recording
row reads **LIVE · 0:42** (**LIVE · Paused 0:05**) with a pulsing dot. **Pause/Resume** call
`uploader.setLiveState` (`POST /uploads/{id}/live-state`, the latest wish wins, a few retries, ignored once
the server says 404/409) and the recorder flushes the audio so far with `requestData()` just before pausing,
so listeners are not left missing the last second until the resume. **Stop** is spec 06's `complete`;
nothing is posted again because the message already exists (a retry after a lock or failure reuses the
upload, never a second message). **Cancel** becomes **Delete for everyone** (a trash icon) once the message
exists, behind a confirm ("They may already have heard part of it", Keep recording / Delete for everyone);
confirming runs the existing message delete (`deleteForEveryone`), which ends the decoder, closes
listeners and removes the upload on the server, so the client does not also `DELETE /uploads/{id}`. Before
the message exists nobody can have heard anything, so Cancel is the plain cancel (and a message that lands
afterwards is deleted at once). A recording under one second is taken out of the chat the same way.

**What happens when it goes wrong (decisions taken, never losing audio).**
- *409 `too_many_live`*: the same recording carries on as an ordinary spec 06 live upload; the slices
  recorded so far (kept only until the init is answered) are replayed into it, and a short neutral notice
  says why. Any other failure to open: no live message; Stop uploads the kept recording whole as before.
- *A listened-to upload is patient.* A slice that cannot be sent because of the network or a 5xx is retried
  with backoff for up to 45 s (`patienceMs`, inside the server's 60 s no-chunk auto-end) instead of giving
  up after three tries; a definite refusal (`not_live`, 4xx) fails at once. It **never deletes** what the
  server holds when it fails (a message references it and people may be listening): the server ends it
  after 60 s and processes what arrived.
- *If it cannot be finished* (`finish()` resolves `null`: the connection stayed down, or the server had
  already ended the note), the **whole kept recording** is uploaded as an ordinary voice note and sent as a
  **new** message (a new `clientId`, so it cannot be mistaken for the live one) with the notice "The live
  voice note was cut short, so the whole recording was sent again". Listeners keep the live note with what
  they heard; the sender loses nothing. (Only the remainder cannot be uploaded alone: later slices of one
  MediaRecorder stream are not decodable without the first one's header.)
- *A lock mid-recording* abandons the uploader and deletes nothing: the live note stays in the chat and the
  server ends it itself after 60 s without audio.

**Listener (`liveVoice/`).** `renderAttachment` draws a voice attachment with status `live` through
`liveVoice/bubble.ts` (without a hub it is a plain "Live voice note…" line). The bubble has a **LIVE** badge,
a waveform of the newest 64 seconds (one bar per second from the hub's `peaks`, the newest bar red while
recording), **Play** (from the start), **Jump to live**, ordinary pause/resume (pause = `stop`, resume =
`play` from the position reached), a time `0:09 / 0:23`, and a status line: **Paused** while the sender is
paused, **Finishing…** after the sender stops, **Reconnecting…** when the socket dropped, or why audio did
not start (`too_many_listeners` and so on). The sender's own device shows the same growing waveform without
Play or Jump to live (`ownMessage`): it must not play the microphone it is recording into. Audio holds the
`mediaPlaying` idle suspension; the per-device "ask before playing" confirm applies. A `message_updated` for
a live note that changes only its status (`live`/`processing`), `liveState`, peaks, duration or transcript
is **patched into the same bubble** (`differOnlyInLiveOrTranscript` + `patchLiveVoiceBlocks`), never a
rebuild, so a stream that is playing is not cut off. When the note becomes `ready` the thread rebuilds the
bubble as the ordinary player; the disposed live bubble leaves a **handover** in the hub (position and
whether it was playing), which the new file bubble takes (`takeHandover`): it loads the file's metadata,
seeks to the same position and plays on if it was playing (a browser that refuses `play()` without a tap
leaves it paused at that position). A listener whose stream reaches `eof` simply hears the tail play out
(the position is the note's end; the note is marked heard).

**The hub (`liveVoice/hub.ts`, `protocol.ts`).** One WebSocket per page, `/api/admin/server/live-voice/ws`,
subprotocol `wixy-live-voice-v1`, opened only while something watches or plays. First frame
`{"type":"auth","v":1,"token","label"}`; after `ready` it sends `watch` for every registered bubble (peaks
are accumulated from `state` messages; a gap in `peaksFrom` re-watches once). `play` is called from the
user's tap (that is what starts the AudioContext on iOS) and is followed by `credit` 50; the hub then tops
up so that **frames buffered + credit granted and not yet received never exceeds 100 (2 s)**, in grants of
10-500 once outstanding credit falls under 25. A frame the server had no credit for, a repeat, a wrong
attachment, a call frame (byte 1 = 1) or one not contiguous with the last is never played. One audio
stream at a time (a new `play` replaces the old); `error` frames reach the bubble; `ping` is answered with
`pong`. A drop reconnects with backoff (0.5 s doubling to 15 s), re-authenticates, re-watches and resumes
an audio stream from the sample after the last frame received, keeping what is queued. Close code 4401
locks the chat. A renewed token reconnects (resuming the stream); `detach()` (every lock) closes the socket
and stops audio but keeps the registrations of bubbles still on screen for the next `attach()`.

**Audio (`liveVoice/worklet.ts`, `player.ts`).** The call's worklet processor keeps a 200 ms ring under
300 ms leases, which cannot hold the up-to-2 s a credit window allows, so live voice has a sibling
processor, `wixy-live-voice`, **in the same self-hosted module** (`call/worklet.ts` imports it, so the one
fingerprinted `call-worklet.js` carries both and the call's processor is still registered last). It has a
fixed 3 s ring (never grows; a frame that does not fit is dropped and reported), starts after 100 ms
queued, resamples 24 kHz to the context rate, reports samples played about every 65 ms (that is what the
credit and the position are computed from) and `drained` once an `eof`-marked stream has played out.
`LiveVoiceAudio` owns the context and node; epochs make a report from before a `clear` harmless. The audio
frame decoding is the call's header (`!BBH16sIQII8s`) with byte 1 = 2.

**Transcript.** The transcript object gains `{"status":"live","text","tail"}` (spec 07 §6.3). Transcribe is
offered on a `live` note (and on a stopped note still showing its live transcript: `isTranscribableVoice`),
the finished sentences render normally and the unfinished tail greyed italic, repainted on every pass
(possibly shorter, when the engine decides a sentence ended earlier); "Listening…" until words arrive;
Hide/Show work; after Stop the normal `done` object replaces it. Text is set with `textContent`.

**Layout.** Every piece works at 320-360 px and on desktop (rendered and screenshotted at 320, 360 and
1200 px in light and dark: no horizontal overflow; the menu, the live row, the confirm and the bubble all
wrap). New styles are at the end of `server/chat.css` and use the shared tokens (`--wx-danger*`).

**Tests.** `tests/server/liveVoice{Protocol,Worklet,Player,Hub,Bubble}.test.ts`,
`tests/serverThreadLive{Send,Listen}.test.ts` (mode switch, the sender flow, the fallbacks, patch-in-place
and the handover), `tests/serverLiveUploadListen.test.ts`, `tests/serverRecorderLive.test.ts`,
`tests/serverTranscriptLive.test.ts`.

`server/api/uploads.ts` adapts `server/upload.ts` to the authenticated `serverFetch` wrapper.
It captures the current `ServerSession` when an upload starts, sends the chunked
`POST /uploads` → `PUT /uploads/{id}/chunks/{index}` → `POST /uploads/{id}/complete` sequence,
and maps uploaded-byte progress back to the composer. The shared `serverFetch` wrapper
preserves the caller's abort signal while applying its request timeout. Ordinary chat API
requests use a 10-second timeout; upload requests allow 120 seconds per chunk for slower
mobile uplinks; delete and wipe requests use their own 30-second timeout (§6). Locking
detaches the thread but keeps staged files and in-flight uploads in
memory; reattaching supplies a fresh session, while any upload already in flight continues
with its captured session. Removing a chip aborts its upload and makes a best-effort
authenticated `DELETE /uploads/{uploadId}` after init; failed uploads use the same cleanup,
so the server releases pending quota promptly. The aborted chip removal doesn't show an error.
On each reattach, `thread.ts` re-reads loaded history pages to mint fresh signed media URLs
for the new token expiry, and reconciles retained rows against that refreshed range before
advancing the stream cursor so deletes and wipes during a lock cannot resurface old messages.
Leaving the route disposes the view and aborts its uploads.

On send, `thread.ts` posts the staged attachment IDs in the message request. It uses
`server/mediaRender.ts` for processing/failed states, the photo grid and shared lightbox,
native video, and the voice-note player with waveform. The settings button and photo
thumbnails that open the lightbox carry `data-srv-gesture-boundary` per brief v1.5.2's R3
surface boundary. `gestures.ts` consumes that marker: a boundary tap can close a run begun
elsewhere, but an unmatched run is cleared afterward; non-primary clicks do not count.
P8's in-page choice controls use the same marker convention. During each message-list redraw,
unchanged message nodes are reused, so another incoming message does not interrupt active
playback. Replaced or deleted rows dispose their own media; lock detach pauses all players,
clears their sources, and releases each `mediaPlaying` suspension. These files and signed media
URLs remain separate from the site's `draft/media/` and public build, as documented in
[media.md](media.md#private-live-chat-attachments).

**Reactions in the thread** (`thread.ts`, `messageActions.ts`, `reactions.ts`). Under a message's
text and attachments, `renderBubble` adds a `.wx-srv-reactions` row (hidden when empty) of chip
buttons — glyph and count, `aria-pressed` for the reader's own, a `title` listing who reacted. Tapping
a chip calls `toggleReaction(seq, emoji)`, which sends `PUT …/reactions` with the opposite of the
reader's current state and the reader's display name; the menu's new emoji row (six round buttons at
the top of the ⋯ menu and the long-press sheet, `menuitemcheckbox`, each carrying
`data-srv-gesture-boundary` because it appears from the tap that opened the menu) calls the same
function. Chips are **not** gesture boundaries. A tapped chip dims and disables until the answer; a
reaction being added shows at once as a dimmed chip of one; a failure shows one line for five seconds
and a 401 locks. The trap the design answers: when a message differs from its rendered version only in
its reactions (`sameExceptReactions`), `renderThreadList` patches the row in place and calls the open
menu's `update()`, instead of rebuilding the bubble — a rebuild disposes media and would cut off a voice
note or video someone is playing on every reaction. A `PUT` response is applied only if no newer
message state arrived while it was out (`contentRevision`) and the chat was not wiped meanwhile
(`contentGeneration`); otherwise the stream supplies the state. A message from a server that predates
reactions (a blue/green swap) is read as having none. Covered by `admin-ui/tests/serverThread.test.ts`,
`serverMessageActions.test.ts`, `tests/server/{reactions,setReaction}.test.ts` and
`e2e/tests/server-reactions.spec.ts`.

Verification: `admin-ui/` runs `npm run typecheck` and `npm test`; the integrated browser
coverage is `e2e/tests/server-media.spec.ts` together with `server-chat.spec.ts` and
`server-lock.spec.ts`. The fixture server sets a 64 KiB chunk size so the photo case exercises
multiple chunks. Voice coverage launches Chromium with fake media-device and permission
flags and does not install the Playwright clock.

### GIFs (decisions/00180)

A phone keyboard's GIF picker (Samsung's KLIPY, Gboard/SwiftKey's Tenor, Giphy) puts a **link**
into a web text box, not the image. The composer's `onTextInput` hook runs `takeGifLinks`
(`server/thread.ts`): every whitespace-separated token that `isGifLink` accepts (`server/gifLink.ts`
— https, no userinfo, a `.gif` path, host equal to or a subdomain of `klipy.com` / `tenor.com` /
`giphy.com`) is lifted out of the text (with one neighbouring space) and staged through the
composer's `stageFromSource`: a placeholder "GIF" chip that holds Send like an upload in flight
and whose ✕ aborts the fetch. `fetchGifFile` downloads it **in the browser** (`credentials:
"omit"`, `referrerPolicy: "no-referrer"`; all three hosts answer `Access-Control-Allow-Origin: *`,
measured 2026-10-13), refuses anything over the 30 MiB photo cap or not starting `GIF87a`/`GIF89a`,
and the resulting `image/gif` File goes through the ordinary photo upload. The server never fetches
a URL on anyone's behalf (no new route, no SSRF surface). A link that cannot be fetched is put back
into the text with a one-line reason, and remembered so later edits do not retry it.

The More (⋯) menu's **Fry** item stages the bundled Fry squint GIF
(`wixy_server/static/server-chat/fry-squint.gif`, served at `FRY_GIF_URL` =
`/admin/static/server-chat/fry-squint.gif`, fetched same-origin) the same way; it does not send by
itself.

In the thread, an attachment with `animated: true` (a ready photo stored as `image/gif` with its
`full` rendition on the wire — processing keeps only an ANIMATED GIF as GIF, §8) shows `full`
instead of the first-frame `thumb`, at its own aspect ratio up to 240px wide
(`.wx-srv-photo-animated`), with a small "GIF" badge. Reply quotes keep the still `thumb`.
View-once GIFs carry no renditions on the wire, so `animated` is false for them (Inv 52). Covered
by `admin-ui/tests/serverGif.test.ts`, `wixy_server/tests/test_livechat_attachment_animated.py`
and `test_livechat_fry_gif.py`.

### A message's action menu, and replying to part of a message (decisions/00222)

**The menu never moves the chat.** `messageActions.ts` opens it by the dots, a right-click or a 500 ms
hold. It is `position: fixed` and `menuPlacement.ts` (`placeMenu`, pure) puts it below the message, or
above when there is no room below, or to the side of a tall message when the menu fits there.
It stays below the chat's header so the lock button remains reachable. For a message that fills the
screen, the menu stays clear of the spot that was pressed.
Too little room makes it scroll inside itself. While it is open the thread is held
(`threadScroll.hold()`), the message is ringed and the others are dimmed (`:has()` in `chat.css`), and
it takes no presses until the finger that opened it lifts (`wx-srv-message-actions-arming`). It is
placed again when its contents change, on a resize and on a scroll. Never call `scrollIntoView` for it.

**Selected words.** `quoteSelect.ts` watches the browser's own selection inside one bubble and offers a
bar (Reply, Copy). On a touch screen the bubbles are `user-select: none` (holding opens the menu), so the
menu's "Select text" enables one message at a time: tap a word, tap another to extend to it, or hold and
drag as usual. Its text is `data-srv-gesture-exempt` meanwhile, or two quick taps would lock the chat.
The menu's Reply uses the same selection and then reads "Reply to selection". Selecting all the visible
words is an ordinary reply. The Markdown renderer tracks the source positions of selectable text nodes.
`quoteRange.ts` converts those positions to code points for the API. Only those positions are sent
(`replyQuote`, Inv 51).

**Emoji on their own.** `emojiOnly.ts`: one emoji is drawn at 3rem, two or three at 2rem; with any other
text, or with an attachment, they stay the size of the text. The optimistic echo uses the same class.

Tests: `admin-ui/tests/server/{menuPlacement,quoteRange,quoteSelect,emojiOnly}.test.ts`,
`admin-ui/tests/serverMessageActions.test.ts`, `e2e/tests/server-message-menu.spec.ts`.

### Reply to a message (round 2 ruling item 10, Inv 51)

`server/replyTo.ts` is the one place both the composer's reply preview and every rendered quote
build from: `replyToFromMessage(message)` mirrors the server's `reply_to_json` client-side (a
required drift guard — both are asserted against the shared fixture
`spec/server-chat/fixtures/reply-to-cases.json`, by `test_livechat_reply_to_driftguard.py` and
`admin-ui/tests/server/replyTo.test.ts`), and `renderReplyQuoteContent` renders the shared inner
quote block (accent bar, sender or "You", a 2-line-clamped snippet, and a 40px thumbnail or a text
label) that every context wraps differently: a sent bubble wraps it in a `<button class="wx-srv-
quote">` (tap-to-scroll, `data-srv-gesture-boundary`, an accessible name reading "Show the
original message from <name>"); the composer's reply bar (`.wx-srv-reply-bar`, above the input
row, hidden by default like the jump pill) and the optimistic echo wrap it in a plain, non-
interactive `<div>`.

`thread.ts` picks a target via the message action menu's "Reply" item (`messageActions.ts`, first
above "Copy text" on every confirmed message); the target becomes part of the composer's own
draft — a local `ServerComposerDraft` wraps `chatComposer.ts`'s frozen `takeDraft`/`restoreDraft`/
`discardDraft` alongside the reply target, rather than widening that shared-with-the-AI-chat
component's type, since only server chat uses its `keepInputLive` draft mechanism at all. A failed
send restores the reply target with the text; a successful one discards it. A voice note captures
the reply target the moment recording stops (the bar clears at once) and keeps it across retries
(same `clientId`). Escape never cancels a reply (R3's panic lock is unrelated); only ✕, a send, the
target's own deletion, and a wipe do. A lock (`detach()`) keeps the pending reply in memory exactly
like the draft text, but does abort an in-flight scroll-to-original.

Tapping a sent bubble's quote (`scrollToOriginal` in `thread.ts`) scrolls to the original, centres
it, and highlights it for ~1.5s (`scrollIntoView`'s own `behavior` option is `"auto"` under
`prefers-reduced-motion`, never a CSS `scroll-behavior` — that would also make `loadOlderPage`'s
own precise `scrollTop` restoration animate, breaking its "never visually jump" guarantee). If the
original isn't on screen, it is shown in its own neighbourhood, one request however old it is
(`showMessage`; see "Search, the date strip and Message info", decisions/00208). A tap in a game's
pop-up goes to the chat first. A load already holding the single history-load slot is waited for,
so a second quote tapped mid-load is not mistaken for a deleted target. A
`scrollToOriginalGeneration` counter aborts a stale run's continuation (never its underlying network
call) on a lock, a wipe, or another tap; the quote shows busy (`.wx-srv-quote-busy`) meanwhile. Only
the server's answer lacking the original (deleted in the meantime) removes the quote, via the same
path `message_deleted` uses; a network failure leaves it.

Client-side erasure (Inv 46/Inv 51) — see Inv 51's own text for the full three-mechanism picture
(audit F3/F9: an earlier version of this doc called `message_deleted` the "only signal", which is
false and reads as an invitation to delete the other two as redundant). Live and unlocked, the
server does not fan out `message_updated` for a reply on the target's delete, so
`message_deleted{seq}` is what `removeQuotesTargeting(seq)` reacts to: it removes the
`.wx-srv-quote` element IN PLACE from every loaded bubble and pending echo whose quote targets
`seq`, and cancels the composer's pending reply if it targets `seq`, never re-rendering a whole
bubble (the same voice/video cut-off trap Inv 46's own client mechanism avoids for delete) —
clearing the pending reply's bar content too, not merely hiding it (F8). Across a lock, where that
event is never delivered (the stream resumes from a fresh cursor on reattach), `patchQuote` and
`attach()`'s own pending-reply check do the equivalent job, because the server always resolves
`replyTo` fresh on every read. Quote freshness the other direction is a real `message_updated`,
fanned out server-side by `finish_attachment` to every reply of the message whose attachment just
finished — the same `patchQuote` path patches just that bubble's quote, in place.

## 13. Delivery status

The feature branch contains the P1–P8 implementation and the fixes from the pre-delivery audit;
P7 closes this manual, invariants, and decision log, and they describe the code as built. The
code parcels are: P1 (settings, storage paths, the `livechat/` package's `models`/`store`/
`tokens`/`pinclient`/`notifier`, `routes_livechat.py` — unlock/history/send/stream/usage, the
`fake_cmd.py` PIN double, the `server` field on `GET /api/admin/system/status`); **P2a**
(`livechat/processing.py`, §8 above); **P2b** (`livechat/{uploads,media_queue,janitor}.py`,
`routes_livechat_media.py`, §8 above — `mediaProcessing` reflects media-dependency availability
(ffmpeg, ffprobe and `pillow-heif`) and supervised media/erasure health (`unavailable`,
`degraded`, or `ok`)); **P3a/P3b** (Web Push — VAPID keys, the service worker, protected push
routes, the dispatch hook, and the Android toggle, mounted in the settings sheet — §7);
**P4** (frontend lock/disguise/PIN-pad core
— §11 above — the router/nav entry, the lock state machine, the decoy, the PIN pad, and the
orchestrating panel that wires both gesture detectors, R7's idle/suspension timers, and every
R6 lock trigger); **P5b** (the real chat view and thread); **P6a/P6b** (upload, recording,
rendering, and media wiring; §12 above); P8 adds hard delete, wipe, transactional erasure
journals, and restartable cleanup (see §6).

Delivery to `main` and live verification are separate release steps.

## 14. Release notes and delivery merge (R14a)

The ONE feature delivery merge from `cmd/workspace-00029` to `main` must be a squash with a
hand-written body whose only `Release-note:` line is exactly
`Release-note: Added a Server page showing your website's server status.` Never accept
GitHub's default squash body: it copies the individual commit messages, including descriptive
trailers, into the release commit. `routes_version.resolve_release_notes` runs plain
`git log --format=%B`, not first-parent history, so every commit's trailer can reach the
owner-facing update popup. After delivery, every commit touching Server chat must carry
exactly `Release-note: General bug fixes and improvements.` and no release-note line may name
the chat, messages, photos, video, voice, PIN, or locking.

## 15. Voice-note transcription (opt-in, private)

Spec: [`spec/server-chat/05-voice-transcription.md`](../../spec/server-chat/05-voice-transcription.md);
privacy and cost note: [decisions/00166](../../decisions/00166-voice-transcription-privacy-and-cost/decision.md);
design record: [decisions/00167](../../decisions/00167-voice-transcription-design/decision.md);
guarantee: [Inv 50](invariants.md). A **Transcribe** button on a ready voice note; never automatic,
never on upload.

**The cmd hop (`livechat/transcribe.py`, `CmdTranscriber`).** cmd's plain `POST /api/transcribe`
retains the audio and transcript (a rolling `dictation-audio/` buffer, the ASR shadow log), where
delete and wipe cannot reach them, so wixy uses it only through cmd's **private mode**: form fields
`private=1` and `cleanup=0` (no LLM sees the text), multipart `audio`, and **no `session_id`, no
`context`**. It first calls `GET /api/transcribe/capabilities` and needs a literal
`{"private": true}` (a definitive answer is cached 60 s; a NON-answer — timeout, transport error,
5xx — is cached 5 s and the cheap questions keep answering yes for 10 min after cmd's last definitive
yes; the cache is also dropped on a transport failure or unexpected status from the transcribe call;
the probe has a whole-call time limit). A definitive false or missing/malformed answer ⇒ unavailable.
`available(fresh=True)` skips the cache and memory: a job uses it immediately before any audio
leaves, retries a non-answer 3 × (8 s timeout, 1 s apart) and sends nothing if cmd still cannot
answer (decisions/00190). The client never hides Transcribe/Retry/Re-transcribe on the availability
flag: a tap answered "unavailable" shows the red line AND a fresh pop-up each time. Response mapping: 200 with `text` (or `raw`) → ok (an empty
string is a valid "nothing said"; more than 200,000 characters is refused as invalid); 503
`asr_warming` → `warming`; other 503/5xx/transport → `unavailable`; 400/413/415/422 → `rejected`;
budget exceeded → `timeout`. No retries. `create_app(..., transcriber=)` is the injection seam
(default `CmdTranscriber()` on the fleet, `None` on standalone); tests and the e2e fixture point it at
`fake_cmd.py`'s double, whose `transcribe_private_supported=False` behaves like today's retaining cmd
(it records what it would have kept in `transcribe_retained`, which the privacy tests assert empty).

**Storage.** `attachment_transcripts(attachment_id PK → attachments(id) ON DELETE CASCADE, status
pending|done|failed, text, failure, engine, created_at, updated_at)`. Every attachment load goes
through one joined `SELECT` (`_SELECT_ATTACHMENT`), so `AttachmentRow.transcript` can never be
missing. The table's existence is ALSO checked independently of `PRAGMA user_version` on every
connect (a plain `sqlite_master` read, free once it exists) — three round-2 branches each
independently claim the next schema version for their own new table, so a database that reached the
current version through a sibling branch's migration must not be left permanently missing this one.
`begin_transcript` decides start/pending/done/gone in one write transaction and announces a
new `pending` with `message_updated`; `finish_transcript` is an `UPDATE` whose row count says whether
the row still exists (a result after delete/wipe is discarded, no event); `fail_stale_pending_
transcripts` runs at startup, and a job cancelled by shutdown records itself `failed` (`interrupted`)
under a shield on its way out — only if the row is still `pending` (`only_if_pending`), so it can
never erase a finished transcript. (Slots restarts Wixy in place with a forced stop, so in a real
deploy the startup sweep, not this handler, is what clears such a row.) The `failure` code
(`unavailable`, `warming`, `timeout`, `rejected`, `invalid_response`, `media_missing`, `too_long`,
`interrupted`, `error`) is server-side only.

**The route and job (`routes_livechat.py`, `livechat/transcription.py`).**
`POST /attachments/{id}/transcribe` answers at once: 404 (not a sent voice note), 409 (not ready),
200 (already `done` when not re-transcribing), 202 (fresh job, or re-transcribing an existing `done`
row via `?retranscribe=1` / `?force=1` which replaces it in place via
`begin_transcript(restart_done=True)`, or this process already has a job for it —
`TranscriptionRuntime.inflight` is the single-flight authority), 503 `not_configured`, 429 (6 new jobs
a minute per identity), else the note is claimed in process before the first `await`, a `pending` row is
written and a job runs on the contained group → 202. A `pending` row with no job behind it (its outcome
could not be recorded) is restarted by the next request (`begin_transcript(restart_pending=True)`). The job
(`TranscriptionRuntime.run_job`) waits for the global one-at-a-time slot, reads
`media/<id[:2]>/<id>/play.m4a`, asks cmd afresh whether it still promises private mode, sends it with a budget of **60 s + 0.5 × the
note's seconds**, and records `done`/`failed`, which appends `message_updated`; the stream delivers
`Attachment.transcript` to every device. `GET /usage` gains `transcriptionAvailable`.

**A note longer than 15 minutes (spec/server-chat/06 §2.4).** One request to cmd never carries more
than `TRANSCRIBE_STRETCH_S` (15 minutes) of audio, so the 60 s + 0.5 × seconds budget stays per
request. `plan_stretches(duration)` cuts the note into consecutive stretches (all but the last exactly
15 minutes, the last running to the end; a note within 15 minutes + 0.5 s tolerance is one stretch and
is sent whole, exactly as before). For each stretch `processing.cut_voice_stretch` copies
`-ss/-t` of `play.m4a` (`-c:a copy`, under the progress watchdog) into a temporary file at
`server/transcribe-tmp/<job>/stretch.m4a` in the server's private storage; the file is deleted as soon
as it is read, the job directory is removed in a `finally` (so also on failure and cancellation), and
`reset_loop_state` empties `transcribe-tmp/` at startup. Before **every** stretch cmd is asked afresh
that it still promises private mode (Inv 50), then the stretch goes through the same
`Transcriber.transcribe` call. The texts are joined with one space in order (an empty stretch — pure
silence — adds nothing); one failed stretch fails the whole transcript with that stretch's failure
code (`error` if the cut itself failed), retryable as ever. `TranscriptionRuntime` takes the ffmpeg
path (`ffmpeg=`; `None` when the media pipeline is unavailable). The 200 000-character response bound
of `transcribe.py` applies per stretch; the joined text has no further bound.

**Frontend (`admin-ui/src/server/transcript.ts`).** Per voice note, one `.wx-srv-transcript` block:
Transcribe (only while `transcriptionAvailable`, read once per attach) → "Transcribing…" spinner →
text + per-device Hide/Show (a `Set` in `thread.ts`, memory only) + Re-transcribe (re-POSTs with
`?retranscribe=1`, replacing finished text in place; if the re-transcribe attempt fails, the prior
successful transcript text is preserved rather than wiped) → or an error + Retry. A
transcript-only `message_updated` is patched into the live bubble (`differOnlyInTranscripts` →
`patchTranscriptBlocks`) so a playing `<audio>` is never disposed; anything else still rebuilds the
bubble. A `202` reply cannot overwrite a newer stream update (a quick job's update can beat the
reply). Text is set with `textContent`, never markup; the control is not a gesture boundary.

**Operating it.** See [runbook.md](runbook.md) ("Voice-note transcription"): the feature stays hidden
until cmd's private mode is deployed and the probe answers `true`; verify a real note end to end.

## 16. Device grants and the lock checkboxes (round 2, `spec/server-chat/03-permanent-unlock.md`)

**What it is.** A per-device setting, switched on with the PIN from the settings sheet, that keeps
the chat unlocked on that device until someone locks it on purpose. Spec §1 is the ruling and
Inv 48 the rule; this section is the code as built.

### Server

- **Migration v9** (`store._SCHEMA_V9_DEVICE_GRANTS`, `_LATEST_SCHEMA_VERSION` — the one place the
  version lives; tests import it) adds `device_grants(id, secret_hash, email, label, created_at,
  last_used_at, revoked_at)`. `CREATE TABLE IF NOT EXISTS`, so it is idempotent across a blue/green
  overlap. `livechat/grants.py` owns the constants (five live grants per identity, 30-day idle
  expiry, seven-day revoked-row retention, the 10-failures-a-minute limit), `new_grant()`, the
  strict canonical-base64url secret parser and the display-label cleaner.
- **Routes** (contracts.md): `POST /device-grants` (guard → token → label → cmd PIN → create),
  `POST /unlock-with-grant` (guard → failure limit → validate → redeem → mint),
  `DELETE /device-grants/{id}` and `DELETE /device-grants` (guard → token → revoke). The PIN check is
  the extracted `_verify_pin` helper `/unlock` also uses; `_request_guard_refusal` is the shared
  guard. `LiveChatStore.redeem_device_grant` runs every check against a fixed dummy hash when the id
  is unknown so an unknown id and a wrong secret cost the same, and stamps `last_used_at` only on
  success.
- **Failure limiter** (`GrantFailureLimiter`, `app.state.livechat_grant_limiter`): per identity, in
  memory, per process. It stops a misbehaving client hammering the database; it is not the security
  control (a 256-bit secret cannot be guessed).
- **Janitor** (hourly, `janitor.run_once`): revokes live grants unused for 30 days, deletes rows
  revoked for more than seven (`secure_delete` zeroes them).
- **Other identity's grant = 404.** Revoking someone else's grant, or an unknown or malformed id, is
  `404 {"error":"not_found"}` — indistinguishable. Revoking your own already-revoked grant is 204
  *while its row still exists* — the janitor deletes it after 7 days, past which a repeat DELETE is
  404 like an unknown id (audit F3, accepted: the client already clears its local keys on any
  non-2xx response here, so this is harmless in practice). `Cache-Control: no-store` is set on the
  two responses that carry a credential.
- **Bound tokens end their session on revoke (§9, audit F4).** `POST /device-grants` and
  `POST /unlock-with-grant` both mint a token carrying the grant id as payload key `"g"` (32
  lowercase hex; `POST /unlock`'s PIN-minted tokens never carry it). `require_server_token`
  re-checks a `"g"`-bearing token's grant is still live (`store.is_device_grant_live`, a read-only
  PK lookup, no write) on every request; `GET /stream`'s loop repeats the same check on its
  existing ~2s tick; a bound `GET /media` URL carries `&g=` and folds the grant id into its HMAC
  (`media|{attId}|{rendition}|{exp}|{email}|{g}`), so it dies with the grant too. Revoking a grant
  therefore ends every session and media link minted from it within about 2 seconds — not just
  future mints. **No route ever exchanges a bound token for an unbound one** — that would be a way
  around this fix. `DELETE /device-grants` ("Sign out other devices") revokes every OTHER live
  grant of the identity, reading the caller's OWN grant off its own token's `"g"` and sparing it
  (an unbound caller — a plain PIN session — spares nothing, so it revokes all of them); the copy
  "Done — your other devices are signed out." is therefore literally true. `DELETE
  /device-grants/{ownId}` — turning the setting off — kills the session bound to it at once, on
  purpose.

### Client (`admin-ui/src/server/`)

- `deviceGrant.ts` — the two localStorage keys and their events; `api/grants.ts` — the four calls
  (all send the guard headers; `createDeviceGrant` attaches the token by hand because a wrong PIN is
  a 401 that must NOT be read as "locked").
- `lockModel.ts` — the reducer takes `LockContext.grantActive` as an input (no second machine):
  with it, `lock idle` and `lock routeAway` are ignored from `chat`/`fading`. New states:
  `granting` (a mount is minting this visit's token — the panel shows NOTHING, not even the decoy)
  and `shielded` (§8, below). Pure policy functions: `pausesGrant`, `hiddenPolicy`, `classifyHide`,
  `shieldOutcome`, `effectiveLockSettings`.
- `panel.ts` — **mount**: with the setting on and not paused, `startGrantUnlock` goes
  `decoy → granting → chat` (no decoy, no PIN); a 401 whose body is `{"error":"grant_invalid"}`
  clears both keys, ANY OTHER 401/failure (an edge/guard failure the route itself never sends,
  offline, 429) keeps the grant and
  shows the decoy without forgetting it. A hide while `granting` drops the in-flight attempt
  (`retryGrantUnlockOnVisible = true`) rather than adopting a late answer; the next return to the
  decoy retries the mint from scratch. **Pausing**: panic, a multi-tap, Escape, and a lock caused by
  a checkbox all set `wx-srv-grant-paused` immediately. A background switch pauses at the MOMENT the
  shield begins (`beginShield` sets `shieldPausedGrant`), not when it later resolves — a page
  reloaded, closed or discarded mid-shield is found paused, never silently left unlocked. Only a
  restore (`commitShieldRestore`) undoes that pause; `grantUsable()` still treats a shielded-but-not-
  yet-resolved chat as active so a token due to expire while shielded can keep renewing. A correct
  PIN clears the pause before the transition. **Renewal**: `armSessionTimers` schedules a re-mint
  `GRANT_RENEW_BEFORE_MS` (5 min) before expiry and one last try at expiry; a renewal re-attaches the
  chat view with the new session (`ServerChatView.attach` may be called again while attached — the
  view reopens its stream from the saved cursor and refreshes the signed media URLs, which are bound
  to the OLD token's expiry). A renewal is put off while a voice note or video is playing (it would
  restart), never past the last minute. `hooks.lockNow("unauthorized")` renews instead of locking
  while a grant is active — unless a renewal happened in the last 10 s (then the server is refusing
  tokens for a reason a fresh one will not fix, so it locks). Failure with `grant_invalid` clears the
  keys and locks; any other failure retries every 30 s until the token really expires (a departure
  from the original brief, found necessary by the independent review — a transient renewal failure
  must not strand an active grant locked). A `disposed` flag is set in `teardown()` and checked by
  every async continuation (`adoptSession`, the renewal callback, the shield resolver) so a renewal
  or shield outcome landing after teardown never re-attaches a torn-down chat or re-arms a timer.
  **Unload**: a reload, navigation or closing tab fires `pagehide` (`persisted` false) and then
  `visibilitychange → hidden`; `panel.ts` ignores that hide (`unloading`), otherwise every reload
  would count as a tab change and pause the grant (found by `server-permanent-unlock.spec.ts`; a unit
  test cannot see it because jsdom never unloads). A page entering the back/forward cache
  (`persisted`) stays an ordinary background switch. **Idle while away**: the idle period is checked
  on return against the wall clock, not a timer (a suspended tab runs no timers); if it already ran
  out, the lock fires with cause `idleAway` INSTANTLY on return — a touch does not get a chance to
  restore what was already idle. An idle fade already in progress when the page went away is
  completed on return (`onVisible` finishes it) rather than left for a stray touch to cancel.
  **A PIN unlock is never itself bound (§9, audit F4):** `grantActive` reads false for the brief
  window between a successful PIN verify and `bindGrantAfterPinUnlock` settling
  (`pendingGrantBind`), even if a stored grant is present and unpaused — otherwise a device that
  re-entered its PIN after a panic would run a never-auto-locking chat on an unbound 12h token, the
  same hole by another door. That function fires right after `verifyOk`: if the device holds an
  unpaused grant it exchanges via `unlock-with-grant` at once (the pause was already cleared, so
  the grant is eligible the instant the exchange starts); success adopts the bound session
  (`adoptSession`, same as a renewal); `grant_invalid` forgets the grant but never locks the PIN
  session just obtained; a network error leaves both alone. Early-return paths (no grant, paused,
  superseded by a lock/re-verify/teardown) all run before the function's first `await`, so
  `pendingGrantBind` is never left stuck true.
- `settingsSheet.ts` — the "Keep this device unlocked" row (ticking opens an inline PIN pad and
  stores NOTHING until the server says yes; unticking clears locally FIRST, **locks the chat at
  once via `hooks.lockNow("grantOff")` (§9, audit F4 — the server never re-mints on revoke, so
  nothing could undo this)**, then a best-effort `DELETE`), "Sign out other devices", the auto-lock
  row greyed out while the setting is on, and the two lock rows below. The "On" note reads "On ·
  Lock with the ✕ or a double-tap. Turning this off locks the chat — you'll need the PIN next
  time." — the consequence stated plainly before the tap that causes it. The inline pad is marked `data-srv-gesture-exempt`, so tapping its digits in
  quick succession never counts as R3's multi-tap. The greyed-out auto-lock row carries its own note
  ("Off — nothing to extend while this device is kept unlocked") so the reason is not silent; each
  dynamic note (`keepNote`, the auto-lock note, `lockNote`, `signOutStatus`) is `role="status"` and
  linked from its checkbox(es) via `aria-describedby` (`lockNote` is shared by both lock checkboxes,
  since one note explains the pair) — a screen reader announces WHY a row changed state, not just
  that it did (reviewer finding, round 2).

### "Lock when I change tab" / "Lock when I lock my screen" (§8)

Both boxes are per device, always shown, ticked by default. A hidden document in an open chat:

| tab | screen | on `hidden` | on return |
|---|---|---|---|
| on | on | lock at once | — |
| off | off | nothing (idle still applies unless a grant is active) | — |
| on | off | shield | restore only on a screen-lock event seen between hide and return |
| off | on | shield | restore only on NO screen-lock event **and** a proven device |

A **shield** puts the decoy up and detaches the chat like a lock, but keeps the in-memory session.
On return the decoy stays up until a `screenState = "locked"` event arrives or `SHIELD_WAIT_MS`
(500 ms) passes.

**The cause of a hide is judged from WHEN the lock event was dispatched, not merely whether one
happened (Architect ruling, §8, full text linked from decisions/00161)**: `screenLockEvidence`
(`lockModel.ts`) takes every screen-lock event's `performance.now()` timestamp plus the hide and
end times and asks two questions — CAUSAL (an event landed in
`[hideAt - SCREEN_LOCK_EVIDENCE_BEFORE_MS, hideAt + SCREEN_LOCK_EVIDENCE_AFTER_MS]` = `[hideAt -
1000, hideAt + 2000]` ms — a device may report the lock just ahead of the page actually hiding, so
the window opens 1 s early) and ANY (an event landed anywhere in `[hideAt, endAt]`, including one
batched and delivered only once the frozen page resumes). `classifyHide` then gives `screenLock`
(causal evidence), `tabChange` (device **proven** and NO event at all, causal or batched, in the
whole window) or `ambiguous` (anything else — including a proven device with a merely-batched
event, which says nothing about why THIS hide happened) and `shieldOutcome` restores the chat only
for a KNOWN cause whose own box is unticked. **Ambiguous always stays locked.** The proof
(`wx-srv-screenlock-proven = "1"`) is set ONLY by a causal event, never a batched one, and is
cleared on mount whenever there is no detector able to have earned it (permission not granted, or
no Idle Detection API at all) — a stale proof from a since-revoked permission cannot keep restoring
chats a device can no longer actually prove.

**A second background switch inside one absence taints the shield** (`shieldTainted`): the evidence
window is anchored to the ORIGINAL hide, so a hide → show → hide before the first shield resolves
makes the cause of the second hide unreadable against it. The taint makes the eventual return stay
locked regardless of what the evidence says, and is also set if a lock event fires while a restore
is only waiting on a token renewal (`restoreAfterRenewal`) — a screen lock arriving mid-renewal
must win over a renewal that happens to land first.

A device becomes proven the first time a CAUSAL screen lock is seen during a hidden interval, and
loses it when the permission goes or the detector stops. Until then "tab off + screen on" locks on
every switch and the sheet says why. A screen lock while the page stays visible (desktop Win+L)
locks at once if the screen box is ticked. A checkbox-caused lock pauses an active grant — see
"Pausing" above for exactly when. R7's picker/mic exemption still prevents a lock or a shield.

The only way to tell a screen lock from a tab switch is Chromium's Idle Detection API
(`screenWatcher.ts`; not Safari or Firefox; a permission asked for from a tap, and only when the owner
makes the two boxes differ). Where it is unsupported or denied the two boxes **follow each other**:
`effectiveLockSettings` uses the tab box's value when they agree and locks when they disagree, so
losing the detector can never quietly turn a lock the owner asked for into no lock. On return from
a shield the idle period is checked against the wall clock: an idle period that ran out while away
still locks unless a grant is active.

**On-device timing is unverified.** How an Android phone orders `visibilitychange` and the detector's
events across a power-button lock, an app switch and a tab switch has not been measured on the
operator's phone. The design fails closed without that: an unproven device keeps locking on every
switch. Verify on the phone before telling the owner the two boxes can differ there.

## 17. View-once media and tease reveal (round 2 item 13, `spec/server-chat/06-view-once-media.md`)

View-once photos and videos disappear permanently once viewed. The item is used up the moment
the server hands its bytes over once, through a claim-bound route; the server erases the message
straight after that through the ordinary Inv 46 delete path. The display duration (2 s, 5 s, 30 s,
or no time limit) is solely how long the client shows it.

### Schema (migration v11; `view_tease` renamed from `view_spotlight` in migration v12, decisions/00172 — a pure rename, no behavior change)
- `messages.view_once_s`: `INTEGER` (`CHECK(view_once_s IS NULL OR view_once_s IN (0, 2, 5, 30))`) — `0` = no limit; `NULL` = ordinary message.
- `messages.view_tease`: `INTEGER NOT NULL DEFAULT 0` (`CHECK(view_tease IN (0, 1))`) — photo only.
- `messages.view_claim_id`: `TEXT` (32 lowercase hex characters generated by claimant).
- `messages.view_claimed_at`: `REAL` (epoch seconds).
- `messages.view_claim_email`: `TEXT` (CF identity of claimant).
- `idx_messages_view_claimed`: partial index on `messages(view_claimed_at) WHERE view_claimed_at IS NOT NULL`.
- `attachments.view_once_renditions`: `TEXT` (JSON list, view-once only).

### Fail-closed linklessness (Inv 52)
In the same write transaction that creates the view-once message, the store:
1. copies the attachment's `renditions` into `view_once_renditions`;
2. sets `renditions = '[]'`.
Consequences:
- `attachment_json` and reply quote's `thumbUrl` mint no URLs in any code path (including older slot processes).
- `GET /media/{attId}/{rendition}` returns 404 for any attachment whose message is view-once.
- Send requires attachment `status == "ready"` (422 `not_ready`), so media processing never runs after send.

### Routes
- `POST /messages/view-once`: Dedicated send route (older processes answer 404/405, failing closed). Holds exactly one attachment (photo or video) and no text.
- `POST /messages/{seq}/view-once/open`: Atomically claims the view. Sender cannot open own message (403 `own_message`). First claimant wins (200 with `{durationS, tease, kind, mime}`); subsequent claims return 409 `already_opened`.
- `GET /messages/{seq}/view-once/content`: Requires header `X-Wixy-View-Claim: <claimId>`. Verifies digest match and expiration (`now < view_claimed_at + 600`, else 410 `expired`). Streams the raw photo/video rendition with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- **Post-download erasure:** When the response body has been delivered completely, the server erases the message via `delete_message_for_scrub` and `_finish_committed_erasure` on the contained task group (Inv 47). A broken connection erases nothing, allowing retry.
- **Backstop janitor:** Supervised loop running at least every 30 s erases claimed view-once messages older than 600 s.

### Client: sending
- **Redesigned twice on operator report (round 2), then ratified with conditions.** Attempt 1 was
  a small "①" badge in the corner of a staged photo/video chip, with its picker appended INSIDE
  that 56px chip — a box with `overflow: hidden` — so the picker rendered completely invisible on
  every tap, on every device (not merely small: genuinely clipped to zero visible area). Attempt 2
  (a composer-bar button + `position: fixed` sheet) fixed the clipping but always retargeted to
  the most-recently-staged file, clearing the previous flag automatically. The Architect's
  ratification (`spec/server-chat/06-view-once-media.md` §3.1, amended; decisions/00169) kept
  attempt 2's button/sheet but REVERSED its targeting rule to sticky, and added the conditions
  below.
- **Current design:** a full-size, clearly labelled button (`.wx-srv-view-once-toggle-button`,
  "⏱ View once") in the composer's button row, next to 🎤/📎. It is ALWAYS rendered (never
  `hidden`, so its position never jumps) and `disabled` whenever nothing staged is a photo or
  video. It carries `data-srv-gesture-boundary` (it opens a new surface, the sheet, under the
  finger).
- **Sticky target (ratification condition #3):** once a file is flagged, that flag STAYS on that
  exact file. Staging a further file never moves it. Only removing the specifically-flagged file
  clears it — the button then falls back to the most recently staged eligible file, unflagged.
  Before anything is flagged, the button targets the most recently staged eligible file by
  default (so it always has SOME target to open the sheet against).
- **The sheet shows the one file it targets** (condition #1): a thumbnail (reusing the same
  preview URL the chip itself renders from) and the file name, so there is no doubt which staged
  attachment it applies to when several are staged. Duration choices (2 s / 5 s / 30 s / no
  limit) plus a Tease switch for photos; a separate "Send normally" button clears the flag
  (condition #4, only shown once something is flagged).
- **The chip carries its own status marker** (condition #4): a small, non-interactive "⏱ 5s"-style
  label drawn INSIDE the 56px chip's own box (a status badge, not a popup — no clipping concern
  for something that fits within the box it lives in).
- **Escape stays the panic lock** (condition #6): the sheet has no Escape handler of its own, so
  the keypress bubbles to the document-level panic-lock listener unimpeded; the sheet's own close
  affordances are its ✕, "Send normally"/a duration pick, or a tap on its backdrop.
- Driven by `ChatComposerOptions.onChipsRendered`, a generic hook (fires on every chip re-render,
  including the last chip's removal, with the FULL currently-staged file list) any composer
  caller can use without reaching into the shared component's internal DOM. A transition to a
  FULLY EMPTY staged list always disables the button (nothing to apply it to) but must NOT touch
  the sticky flag itself — `takeServerDraft()` (the send path) clears the live composer as an
  implementation detail of lifting the draft, which re-renders chips with none staged, and
  `sendViewOnceDraft` is about to read that exact File's flag moments later. Only a file
  specifically absent from an otherwise NON-EMPTY staged list is treated as a real removal.
- A hard guard in `sendViewOnceDraft` additionally refuses to send if more than one staged file
  is flagged — defense in depth (the sticky, single-target UI design already makes this
  unreachable through normal use, but `fileViewOnceSettings` is exposed to callers/tests).
- **Real-click e2e coverage** (condition #7): `e2e/tests/server-view-once.spec.ts` clicks the
  actual button and sheet at desktop, 360px and 390px viewports, asserting both a genuine
  bounding box AND that `document.elementFromPoint` at its centre resolves to the control itself
  — the stronger check a plain `toBeVisible()` cannot give (an invisible overlay stacked above a
  control at a higher z-index still passes `toBeVisible()` while silently eating the click).

### Client: viewer and tease reveal
- Fullscreen overlay (`viewOnceViewer.ts`):
  - Photos drawn to `<canvas>` from `createImageBitmap(blob)` (blocks context menu and "Save image").
  - Videos play in `<video>` with no controls, `playsinline`, `disablePictureInPicture`, and `controlsList="nodownload noremoteplayback"`.
  - Countdown SVG ring begins on first painted frame.
  - Closes on: timer ending, ✕ button, Escape, `visibilitychange` -> `hidden`, lock/detach, wipe. Does NOT close on `message_deleted`.
  - Resource release: closes `ImageBitmap`, clears canvas, revokes object URLs, empties video src, drops Blob references.
  - Idle suspension (Inv 43 / R7): timed views hold `viewOnce` suspension, released on close; video holds `mediaPlaying`; no-limit photo holds no suspension.
- Tease reveal (photos only):
  - Automatic Lissajous path: `x = cx + Ax·sin(3θ + π/2)`, `y = cy + Ay·sin(2θ)`, 16 s cycle, clamped to drawn image.
  - Opaque black mask with circular cut-out, outer 15% feathered via radial gradient.
  - Size slider (6% to 35% radius of shorter side, default 12%) and Speed slider (0.5x to 3x in 0.25 steps, default 1x, `.wx-srv-view-once-speed-slider`), each a labelled row ("Size", "Speed") so both fit a 360px phone. Both are the recipient's own controls, never sent or stored. The size slider stays the only `.wx-srv-view-once-slider` (the e2e locator is strict).
  - **Speed is a clock, not a divisor.** The path is a function of an animation clock that advances each frame by `frame gap x speed` (`advanceTeasePhase`, `teasePaint.ts`) and is never rewritten, so moving the slider never makes the cut-out jump; `(wall time x speed) mod cycle` would. At 1x the clock equals wall time since first paint. The drag-resume timings stay real time.
  - Dragging moves cut-out under pointer; releasing pauses for 1.5 s, then resumes toward Lissajous path easing smoothly over 600 ms without jump.
  - `prefers-reduced-motion`: static centered cut-out, automatic movement disabled, and no Speed slider (nothing to speed up).
  - The maths and painting live in `teasePaint.ts` (`computeTeaseCoords`, `advanceTeasePhase`, `teaseGeometry`, `paintPhoto`, `paintTeaseMask`); `viewOnceViewer.ts` re-exports the older names.
- Compose-time Tease preview (`teasePreview.ts`, mounted by `thread.ts`'s View-once sheet): ticking Tease shows the sender's own staged photo with the real moving cut-out at the default size and speed, drawn by the same `teasePaint.ts` code as the viewer. It reuses the staged file's existing preview URL, stops on untick, sheet close, or when its element leaves the page (a lock tears the chat down), shows nothing if the image fails to decode, and paints once under reduced motion. The sheet scrolls (`max-height: 100%`) so a short phone never loses its top or close button.

### Honest limits
- A screenshot, screen recording, or external camera cannot be prevented by a web application.
- While displayed, bytes reside in recipient browser memory. View-once guarantees the server retains nothing and the ordinary client never shows it twice.
- OS app-switcher snapshots may be captured when hiding. The viewer closes on hide, but the operating system's snapshot mechanism is outside browser control.

## 18. Live drawing: the server (spec/server-chat/07-live-drawing.md, Architect ruling
2026-09-26, Inv 53)

The pen tool: either person draws freehand on top of the thread, live, and the drawing
sticks to the message it was drawn near and scrolls with the chat. This section is the
SERVER half (schema, routes, the live relay); the client half (the drawing surface,
gestures, rendering) is §19.

### Anchoring and coordinates (the client's job, stored verbatim)
A drawing anchors to one message (`anchor_message_seq`) and stores its geometry in *draw
space*, the drawer's own thread-column width in CSS px (`column_width`, `CHECK BETWEEN
200 AND 4000`): `x` from the column's left edge, `y` from the anchor bubble's top edge,
both integers. The server never computes or re-derives a position — it stores exactly what
the client measured and validated, and a viewer rescales by `viewer column width /
column_width` entirely client-side (spec §1).

### A drawing is a session; each stroke is its own row (F2)
A **drawing** (`drawings` table) is every stroke made from turning the pen on to turning it
off (or the session ending). It carries `client_id` (the create idempotency key, exactly
`create_message`'s own `clientId` pattern), the anchor, `sender`/`device_id`/`by_email`
(audit only, never on the wire), `column_width`, and a `rev` that increments on every
stroke appended. Each **stroke** (`drawing_strokes`, primary key `(drawing_id,
stroke_id)`) is stored the moment it ends (pointerup) — colour and width are per-stroke,
because the operator can change the pen mid-drawing — never batched until the session ends,
so a closed tab loses at most the stroke under the finger. `stroke_id` is the append
idempotency key: a repeat is a no-op that changes nothing and appends no event, the exact
shape as `set_reaction`'s "only a real change appends the event" rule.

### Schema v13 (`_SCHEMA_V13_DRAWINGS`, `wixy_server/livechat/store.py`)
```sql
CREATE TABLE drawings(
  id INTEGER PRIMARY KEY AUTOINCREMENT, client_id TEXT NOT NULL UNIQUE,
  anchor_message_seq INTEGER NOT NULL REFERENCES messages(seq) ON DELETE CASCADE,
  sender TEXT NOT NULL, device_id TEXT NOT NULL, by_email TEXT,
  column_width REAL NOT NULL CHECK(column_width BETWEEN 200 AND 4000),
  rev INTEGER NOT NULL DEFAULT 1, created_at REAL NOT NULL, updated_at REAL NOT NULL);
CREATE INDEX idx_drawings_anchor ON drawings(anchor_message_seq);
CREATE TABLE drawing_strokes(
  drawing_id INTEGER NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
  stroke_id TEXT NOT NULL, ord INTEGER NOT NULL,
  color TEXT NOT NULL, width INTEGER NOT NULL, points TEXT NOT NULL,
  created_at REAL NOT NULL, PRIMARY KEY(drawing_id, stroke_id));
```
The number is **13**, not the spec's original placeholder of 12 — the Spotlight→Tease
rename (decisions/00172) landed first and took v12, so this feature's migration was
renumbered past it at build time; the spec text is amended in place to say 13, marked as an
amendment, rather than left wrong. Both foreign keys are index-covered — `idx_drawings_anchor`
for `drawings.anchor_message_seq`, and `drawing_strokes`'s own primary key (which leads with
`drawing_id`) for its FK to `drawings.id` — the same lesson reply-to's schema v10 measured
(17.6s vs 0.2s at 20,000 rows). `ON DELETE CASCADE` on both is load-bearing for the same
reason as reactions' (decisions/00164): an older blue/green-overlap process that has never
heard of these tables can still hard-delete a message, and the cascade — not that older
process — removes the drawing and its strokes with it (Inv 46/49/53).

### Persistence rides the existing event machinery (F3, no new event type)
A create, an appended stroke, or a delete each appends exactly one EXISTING
`message_updated` event for the anchor — identical in shape to a reaction changing. The
`Message` wire shape carries only a summary, `drawings:[{id,rev}]` (`DrawingSummary`,
`models.py`), never the strokes: a history page of 50 messages must not carry megabytes of
points. A client that sees a summary entry it lacks, or a newer `rev` than it has, fetches
the body with `GET /messages/{seq}/drawings` — `{"drawings":[{id,rev,sender,columnWidth,
strokes:[{strokeId,color,width,points}]}]}`. The `events` table itself is untouched: no
rebuild, no new `EventType`, so replay/coalescing/reconnect/blue-green behaviour are
unchanged for every OTHER consumer of that table.

### Routes (`routes_livechat.py`, token required on every one)
`POST /drawings` (create + first stroke, idempotent on `clientId`, 404 on an unknown/deleted
`anchorSeq`, 409 `full` past 20 drawings on one anchor); `POST /drawings/{id}/strokes`
(append, idempotent on `strokeId`, 404 on an unknown/deleted drawing, 409 `full` past 200
strokes); `DELETE /drawings/{id}` (204, always, idempotent — either person may delete any
drawing, Inv 46's pattern, no ownership check); `GET /messages/{seq}/drawings` (every
drawing for that anchor, with strokes; `[]` rather than 404 for an unknown `seq`, since the
summary already told the client whether to bother asking). Validation (422 `invalid`):
colour is one of the 8 hex values in `livechat/drawings.py` (`DRAWING_COLORS`), width is one
of `{2,4,8,14}` (`DRAWING_WIDTHS`) — both shared with the browser's own copy
(`admin-ui/src/server/drawings.ts`) through the reaction-emoji drift guard's own pattern,
enforced by `test_livechat_drawings.py`; points are 2-1000 integer pairs with `x` in
`[-50, columnWidth+50]` and `y` in `[-20000, 20000]`, checked as the RESULT of the client's
own Ramer-Douglas-Peucker simplification, never re-simplified server-side. Full contract:
[contracts.md](contracts.md) §2/§4.

### The live relay: a separate, deliberately lossy channel (F3, Inv 53)
`POST /drawings/live` batches a stroke's in-progress points (~every 50ms client-side, at
most 200 points/batch and 30 batches/second per DEVICE — `SlidingWindowRateLimiter`,
429 `rate_limited` + `Retry-After` past the cap; the budget is the authenticated identity
(`_live_relay_budget_key`: the device grant when the token is grant-bound, else a hash of the
token), never a body field, because a token holder chooses every body field and a budget keyed
by `drawingClientId` is reset by inventing a new id per request; two people drawing at once are
two tokens, so neither throttles the other; the limiter drops idle keys once a window, so its
table stays bounded by the keys active within one window). Every id and counter in the body is
bounded like its create/append twin (`drawingClientId`/`strokeId` 8-64 characters, `anchorSeq`
1..2^53-1, `batch` 0..10,000,000, else 422), because a frame is copied verbatim into up to 64
queued frames per open stream. The relay is a NEW in-memory
`DrawingBroker` (`livechat/drawing_broker.py`) — deliberately NOT the `LiveChatNotifier`,
which carries no payload and only means "re-read the database". Each open `/stream`
connection registers its own `LiveDrawingQueue` (a `deque(maxlen=64)`, oldest dropped past
capacity — the "bounded queue of 64 items, overflow drops the oldest" the spec asks for) via
`broker.register()`, drains it every stream-loop tick (before the ordinary persisted-event
poll, so a live frame's latency is never held up by a coalescing pass over unrelated
messages), and unregisters on disconnect. `LiveDrawingQueue.event` is raced against
`LiveChatNotifier.current_event` through a shared `wait_on_any` helper (`notifier.py`), so
the stream loop wakes on either wire without needing two poll loops. Both events are
captured at the TOP of each loop iteration, before the queue is drained and before any
awaited read: a `push`/`publish` swaps in a fresh event and sets the old one, so an event read
only at the wait (after the grant check and `events_after` have yielded) is already the fresh
unset one, and a frame pushed in that gap would sit for the whole 2 s re-check. The relay is sent to
EVERY open connection, including the posting tab's own — the client, not the
server, ignores a frame for a drawing it is itself drawing, matched by `drawingClientId`.
The loop checks token expiry and grant liveness BEFORE it drains the queue, so a locked stream is
never handed a queued frame.
A final `{...,"cancel":true}` withdraws a stroke; `cancel:true` skips colour/width/points
validation entirely (a withdrawal carries no real stroke to validate).
**Nothing about a live batch ever reaches `server.db`, a file, or a log line** — the broker
holds a frame only as long as it takes to hand it to each queue; live points are chat
content exactly like a stored stroke, so Inv 40/46/53 apply to them too. The SSE frame
itself carries **no `id:` line**, so it can never advance anyone's replay cursor (wire shape:
[contracts.md](contracts.md) §4). Revocation, token expiry, and the `locked` event apply
unchanged, because the relay rides the same stream connections those already gate — `POST
/drawings/live` requires the token like every other route.
**Honest limit:** during a blue/green overlap, a live frame reaches only streams on the SAME
process, because the broker is in-process — a deploy overlap lasts minutes, and stored
strokes still reach everyone within 2s through the existing cross-process database re-check
(§6 above). No push notification for drawings, exactly like reactions.

### Erasure (F4, Inv 53)
Deleting the anchor message cascades to its drawings and strokes (the schema's own FK, not
application code — proven directly by deleting the anchor through a raw `DELETE FROM
messages` connection that has never imported the drawing store methods at all). Deleting a
drawing removes its row and, by cascade, its strokes. A wipe explicitly clears both tables
in the same transaction as every other one, even though the cascade already covers it, so
the wipe's intent is never implicit. There are no drawing files (rendering is client-side
SVG), so nothing is queued in `deleted_storage`.

### Privacy (Inv 40)
Drawings live only in the private Server-chat `server.db`, under
`Storage/projects/<slug>/server/` — nothing about them (not even a hint of their existence)
reaches the site repo, a build, a publish, a `reports.py` diagnostic bundle, or a backup
snapshot; `wixy_server/tests/test_reports.py` pins a drawing-specific sentinel absent from
the report bundle alongside the existing whole-`server_dir` exclusion.

### Tests
`wixy_server/tests/test_livechat_drawings.py` (palette allowlist, the TS/Python drift
guard, migration v12→v13 on a database frozen at v12 and on a fresh database, store
create/append/delete idempotency and limits, `CHECK` constraint enforcement, ordering, a
concurrency test with two `LiveChatStore` connections appending to the same drawing at
once, and the cascade-erasure raw-bytes proofs) and
`wixy_server/tests/test_routes_livechat_drawings.py` (auth on every route, the full
validation matrix, every error code, the live relay's rate limit and per-connection
isolation, the bounded queue's drop-oldest policy, and the `drawing_live` SSE frame never
disturbing the replay cursor).

## 19. Live drawing: the client (the pen) (round 2, `spec/server-chat/07-live-drawing.md`)

Either person can draw freehand on the thread with the pen. A drawing sits on the message it
was drawn on and scrolls with it. It appears live on the other screen while it is being
drawn, is stored stroke by stroke, and can be selected and deleted for everyone. The server
side (schema, routes, the live relay and erasure) is §18. This section covers the client
(`admin-ui/src/server/`). The design decisions are in decisions/00176.

### Module map
- `drawings.ts`: the palette (`DRAWING_COLORS`, 8 hex values), the thicknesses
  (`DRAWING_WIDTHS` = 2/4/8/14), their spoken labels, the server's limits mirrored as
  constants, and the client tuning (`RDP_EPSILON_PX`, `LIVE_BATCH_INTERVAL_MS`,
  `LIVE_STROKE_TIMEOUT_MS`, `LIVE_KEEPALIVE_MS`, `SECOND_FINGER_WINDOW_MS`/`_SLOP_PX`,
  `SELECT_HIT_RADIUS_PX`, `DRAWING_Y_SPLIT_PX`). **Drift guard both ways:** the two lists are
  each one `export const NAME = [...] as const;` line. The server's
  `test_livechat_drawings.py` parses them, and `tests/server/drawings.test.ts` parses
  `wixy_server/livechat/drawings.py` (the reaction-emoji guard's pattern, Inv 49).
- `drawingGeometry.ts` (pure): draw space ↔ viewer space, `chooseAnchor`, RDP simplification
  and `prepareStoredPoints`, `strokesBounds`/`svgBox`, `pathData`, `hitTestDrawings`.
- `drawGesture.ts` (pure, the caller supplies every timestamp): the pointer state machine
  (idle / stroke / pan / draining) that turns Pointer Events into stroke and pan effects.
- `drawingLive.ts`: the lossy live channel. `createLiveSender` belongs to the drawer and
  `createLiveReceiver` to every other screen.
- `drawingModel.ts` (pure data): this client's record of stored and pending drawings, and the
  rules that reconcile it with the server.
- `drawingSync.ts`: storing strokes, deleting drawings, and fetching what a summary says is new.
- `drawingLayer.ts`: everything in the DOM: the Pen button, the toolbar, the Draw surface, the
  `<svg>`s, live previews, Select mode and the lifecycle. `thread.ts` mounts it.
- `api/drawings.ts`: the routes, the verdict mapping, and validation of everything read back
  (`parseStoredDrawing`, `parseDrawingSummaries`, `parseLiveFrame`). Path data is built only
  from these checked integers, never from a server string (§1).

### The Pen button and the toolbar
- **The Pen button is in the chat HEADER** (`.wx-srv-pen-button`, "✎", before ⚙), not the
  composer: a third composer control pushed the text box under its 120 px floor on a 360 px
  phone (decisions/00169). It is a 44×44 px button whose visible 36 px face
  (`.wx-srv-pen-face`) matches ⚙ and ✕. A `-4px` margin keeps the header row's 36 px layout.
  It carries `data-srv-gesture-boundary`, `aria-pressed` (pen on/off), and `aria-expanded` (toolbar open/collapsed).
  It does nothing while locked. While the pen is on, tapping the Pen button toggles the toolbar open or collapsed
  without turning the pen off.
- **Header Settings cog swap & Undo/Redo:** While the pen is on, the header settings cog
  (`.wx-srv-settings-button`) is hidden, and **Undo** (`.wx-srv-pen-undo`) and **Redo**
  (`.wx-srv-pen-redo`) buttons take its place for strokes made during the current drawing session.
  Undo pops the latest stroke; if it was the drawing's sole stroke, the drawing is deleted locally
  and via `sync.deleteDrawing` (and a live cancel frame is emitted), while for multi-stroke drawings
  remaining strokes are re-stored under a new key. Redo restores undone strokes and stores them
  on the anchor message. Both buttons carry `data-srv-gesture-boundary`.
- **Keyboard parity:** `Ctrl+Z` / `Cmd+Z` (undo) and `Ctrl+Y` / `Ctrl+Shift+Z` / `Cmd+Shift+Z`
  (redo) operate undo/redo globally while draw mode is active.
- **Header Close button abandons:** In draw mode, clicking the header Close button
  (`.wx-srv-panic-button`, ✕) immediately abandons in-progress session drawings (discards active
  and stored strokes from model, view, and server, resets undo/redo stacks) and exits draw mode
  without a confirmation dialog and without locking the chat (Inv 42 exception). Outside draw mode,
  ✕ locks the chat as panic. (Escape continues to lock immediately even mid-stroke).
- **The toolbar** (`.wx-srv-pen-toolbar`, `role="toolbar"`) sits between the header and the
  thread. It holds the 8 colour swatches and the 4 thicknesses (in Draw mode), a **Draw |
  Select** switch, **Collapse** (in Draw mode, `.wx-srv-pen-collapse`, which tucks the toolbar away so the full thread
  area is drawable while strokes stay live), and **Done** (which exits pen mode and clears undo/redo session history). In Select mode it shows the hint,
  **Next drawing** (the keyboard route to a drawing) and **Delete drawing**
  (`data-srv-gesture-boundary`, since it opens the confirmation). "Delete this drawing for
  everyone?" then replaces them with Delete / Cancel. Notices use the status line
  (`role="status"`, cleared after 5 s).
- **On a phone (≤ 480 px) it is two fixed lines in every mode, whatever the device's font**
  (`chat.css`, the `max-width: 480px` block):
  - Line 1 is what the mode acts on: the colours, the selection's two buttons, or the delete
    question with Delete / Cancel.
  - Line 2 is always **Draw | Select, then the mode's slot** (the thicknesses in Draw mode, the
    hint in Select mode, nothing during the question), **then Collapse (in Draw mode), then Done**.
    The switch comes first, so it never moves under the finger when the mode changes.
  - The slot is the only part that gives. The thicknesses start at 24 px wide each (always
    44 px tall) and grow back towards 44 px into the room the labels leave, and the hint wraps
    inside it (at most three lines fit the 44 px line). Collapse displays an icon without its label on phone widths.
  - DOM order is the desktop line's (and so the keyboard's). CSS `order` arranges the phone's
    two lines, and the hint is a direct child of the toolbar, not of the select group.
- **Why it is built this way (measured, decisions/00176 #13):** the first layout gave line 2
  fixed-width thicknesses. It fitted two lines in Windows' Segoe UI but needed THREE (146 px)
  in Ubuntu's DejaVu Sans, which is what CI's runner draws `system-ui` with, and in Verdana,
  on both a 360 and a 390 px phone. Its Select mode also pushed "Delete drawing" onto a line of
  its own, and the switch jumped from after the thicknesses to the line's start on every mode
  change.
- **Measured now (real Chromium):** 100 px, two lines, in every mode at 390 and 360 px, in
  Segoe UI, DejaVu Sans, Arial (the same letter widths as Linux's Liberation Sans) and Verdana,
  with nothing clipped or overflowing. The thicknesses measure 40–44 px wide in Segoe UI or
  Arial and 35–42 px in DejaVu Sans or Verdana. On desktop the toolbar is one line, 54 px.
  `server-drawing.spec.ts` checks all of this in every mode, with the device's own font and
  again with a forced wide one (`useWideFont`: Verdana, or else DejaVu Sans). Only a font far
  larger than any default would wrap line 2, and it would still never overflow.
- **The thread stays where it is** (`keepThreadInPlace`): any change in the toolbar's height
  (pen on or off, a mode switch, a notice, the question) adds that change to
  `thread.scrollTop`. Without this, the newest messages slid under the composer when the pen
  came on, and a view stuck to the bottom later jumped about 90 px.

### Layout and anchoring (§1)
- `thread.ts` wraps `.wx-srv-message-list` in `div.wx-srv-thread-content` (`position:
  relative`). The drawing layer (`.wx-srv-drawing-layer`: `z-index: 1`, `pointer-events:
  none`, `overflow-anchor: none`) is the list's sibling inside that wrapper, **never inside the
  list**, because `renderThreadList` removes children of the list that it does not know about.
- Each drawing is one `<svg class="wx-srv-drawing" data-anchor-seq="N">` (`aria-hidden`).
  Its `viewBox` is in draw space. Its box is the anchor's top plus the bounds × the scale
  `s = viewer column width / columnWidth`, so the browser scales x, y and the stroke width
  uniformly and a circle stays a circle. The box is clipped to the thread's visible width, so
  there is never a sideways scrollbar. Vertically it is never clipped, so a drawing below the
  last bubble grows the scroll area.
- **Two kinds of pixel, kept apart (decisions/00205).** The admin's own zoom control
  (`admin-ui/src/zoom.ts`, Settings → zoom; Ctrl +/−) puts CSS `zoom` on `<html>`. Under it,
  `getBoundingClientRect` and pointer `clientX/Y` are CLIENT px (0.9× at 90%), while
  `clientWidth`, `scrollTop` and the svg's `left`/`top`/`width` are LAYOUT px. `measureFrame`
  reads the factor once (`cssZoom`: `Element.currentCSSZoom` where the browser has it,
  otherwise the content's box width over its unrounded computed width — WebKit has no
  `currentCSSZoom`) and every measured distance is divided by it before it is written back or
  compared with a layout value; `originOf`'s scale is client px per draw px, so pointer
  positions still map straight into honest draw space; Select's tap and its 12 px reach, the
  two-finger pan and the toolbar's scroll compensation are converted the same way. Mixing the
  two placed every drawing `zoom` × its distance from the top of the whole thread — at 90% in a
  long chat, thousands of px off screen — so the person using zoom saw canvases and never any
  ink, while the other screen saw her strokes ~10% small. Drawings stored before the fix by a
  zoomed screen keep that ~10% shrink (it cannot be told apart afterwards); they stay on the
  right message.
- **A drawing on a canvas is placed by the canvas's surface (decisions/00206),** not by the column
  and the bubble's top: draw space is the canvas bubble at the drawing's `columnWidth`, whose surface
  spans `[CANVAS_INSET_PX, columnWidth - CANVAS_INSET_PX]` (7 px: the canvas bubble's border plus
  padding). `canvasPlacement` maps it onto any surface box, so the inline canvas (whatever sits above
  its surface in the bubble, such as the Open row) and the Canvas tab's full-screen canvas show the same
  drawing on the same spot at any width; `deps.canvasSurface(seq)` hands the layer the surface, and a new
  drawing on a canvas declares `canvasColumnWidth(surface width)`. Drawings made inline before the tab
  were bubble-relative with the surface 7 px inside, so they keep their place exactly — except ones
  drawn on the OTHER person's canvas, which then had a name label above the surface: they now sit that
  label's height (about 20 px) higher.
- **Positions are always read from the live DOM**, never copied. They are re-read on every
  `renderThreadList` (`drawingLayer.syncMessages`, called before the stick-to-bottom
  decision), by a ResizeObserver on the column and the thread (images loading, rotation, the
  toolbar), and once per frame during a stroke.
- **The anchor** is the confirmed bubble whose top is the nearest one at or above the first
  stroke's start. A start above every bubble anchors to the topmost bubble, with a negative
  offset. Anchors come from `drawingAnchors()`/`drawingAnchorElement()` in `thread.ts`: only
  confirmed, connected bubbles, never an optimistic echo or a bubble fading out after a
  delete. A new drawing declares `columnWidth` = the measured column, clamped to 200–4000.
- **One drawing per pen session (§2):** later strokes join the session's drawing. A stroke
  starts a new drawing on its own nearest anchor if it starts more than
  `DRAWING_Y_SPLIT_PX` (16 000 px of draw space) from the first anchor, so no point can
  cross the server's ±20 000 bound, or if the drawing already has 200 strokes. The session
  ends when the pen turns off, on any lock, when the page is hidden (the pen stays on), or on
  a wipe.

### The Draw surface and gestures (§5)
- In Draw mode, `div.wx-srv-draw-surface` lies over the thread inside `.wx-srv-thread-wrap`:
  `z-index: 1` (below the jump pill's 2), `touch-action: none`, pointer capture, and a right
  inset that leaves a desktop scrollbar draggable. It carries `data-srv-gesture-exempt`, so
  the multi-tap lock ignores it and rapid dots never lock. Escape still locks at once; ✕ abandons
  the drawing session and exits draw mode without locking (Inv 42 exception).
- **One finger, pen or mouse draws.** A second TOUCH finger that lands within 150 ms of the
  first and before the first has moved 12 px cancels the stroke (a live `cancel`, nothing
  stored) and starts a two-finger pan that scrolls by the centroid's movement. Any other extra
  pointer is ignored until every pointer lifts (`drawGesture.ts`).
- The mouse wheel over the surface is passed on to the thread. A ctrl+wheel is a trackpad
  pinch and is swallowed, so zoom stays off.
- For the length of one stroke the thread is held in place (`ChatThreadScroll.hold()` in
  `admin-ui/src/chatThreadScroll.ts`, shared with the AI chat). A message arriving
  mid-stroke then shows the jump pill instead of sliding the chat out from under the finger.
- A finished stroke is simplified with RDP at 0.75 px, rounded to integers inside the
  server's bounds, and deduplicated (`prepareStoredPoints`). A tap becomes a two-point dot. A
  stroke still over 1 000 points is simplified again with a doubled tolerance, and evenly
  thinned as a last resort, so it is never refused for its length.

### Live strokes (§4, `drawingLive.ts`)
- **Sender:** at most one `POST /drawings/live` in flight, at least 50 ms apart (so at most 20
  a second, inside the server's 30) and at most 200 points each. Each batch after a stroke's
  first starts with the previous batch's last point, so the receiver draws connected pieces
  and a lost batch shows as a gap. `batch` increases per stroke. A 429 pauses sending for the
  server's `retryAfterS` (clamped to 0.25–10 s). A finger held still re-sends its last point
  every 2 s. A cancel frame goes out only if something was sent. Live posts time out after
  4 s rather than the usual 10. The timer always re-arms to the earliest thing owed: a stale
  keepalive timer once held a new stroke's preview back by up to 2 s (red/green tested).
- **Receiver:** it ignores frames for this screen's own drawings (the server relays to every
  stream), frames for a stroke already stored or cancelled (remembered for 60 s), and batches
  older than one already drawn. A stroke with no update for 5 s is dropped. Previews are
  their own `<svg class="wx-srv-drawing wx-srv-drawing-live">`. The stored stroke replaces
  the preview when a fetch brings it (`finish`), and a late frame never brings it back.
- An incoming frame is not input: watching someone draw does not keep the chat awake
  (Inv 43).

### Storing, retries and delete (`drawingSync.ts`)
- **Each own drawing has a FIFO queue**, with one write in flight at a time. The first
  stroke is `POST /drawings` (the create, idempotent by `clientId`). The rest are `POST
  /drawings/{id}/strokes` (idempotent by `strokeId`). A write with an unknown outcome (a
  network error, a timeout, a 5xx, 408, 429, or a 403, which only Cloudflare Access or a WAF
  can send here) is retried with the SAME keys after 1, 2, 4 and 8 s, then every 15 s.
- **Verdicts:** 404 drops the drawing and tombstones its id. 409 on create means the message
  already has 20 drawings (a notice). 409 on append moves the remaining strokes into a new
  drawing on the same anchor (`model.split`), and the pen session continues there. 422 drops
  only that stroke ("Couldn't save part of the drawing."). A 401 locks the chat.
- **A lock pauses everything:** timers are cleared and nothing new is sent with a token that
  was let go. The next unlock resumes with the fresh token. Answers already in flight still
  apply.
- **Delete** (Select mode): the drawing leaves the screen at once, and its id is tombstoned.
  - A drawing with an id is deleted by that id (`DELETE`, retried after 1, 2 and 4 s). Its
    unsent strokes are held back. An append already in flight is harmless: it either lands
    before the delete (which removes it too) or after it (and gets a 404).
  - A drawing whose create has not answered yet may or may not exist on the server, and only
    that create's verdict can say. The create alone is carried on, retried with the same
    `clientId` on the usual backoff and through locks, until it answers. The drawing is then
    deleted by the id it gives. If the create is refused outright, nothing was made.
  - If the delete fails ("Couldn't delete the drawing. Try again."), or a lock interrupts
    it, the drawing comes back whole. Its held-back strokes are queued again and stored, and
    a refetch brings the server's version.

### Reconciliation (`drawingModel.ts`)
- **A summary only triggers a fetch; the GET is the only authority.** When a message's
  `drawings: [{id, rev}]` summary lists something unknown or newer, or leaves out an id this
  client knows, one `GET /messages/{seq}/drawings` runs after 60 ms. The need is checked
  again when the timer fires: usually the drawer's own create answer has arrived by then. At
  most one fetch runs per message (a newer summary re-runs it once afterwards), and at most 4
  overall. A missing or malformed `drawings` field means "unknown", never "none", as in a
  blue/green overlap with an older server.
- **The epoch rule:** a fetch removes a drawing for being absent only if this client knew
  that drawing before the fetch was sent. Otherwise a fetch the server answered just before
  this client's own create committed would delete the drawing it had just made.
- An answer older than one already applied for the same message is dropped. Own drawings are
  matched to fetched ones by `strokeId`, so a fetch that beats the create's answer adopts the
  drawing and never shows it twice. Tombstones are drawing ids only, never content.
- **The drawer never re-fetches its own strokes:** for an own drawing, every revision up to
  the number of strokes SENT is already accounted for (verified in e2e: the drawer makes no
  GET). Only the other screen's drawings trigger stick-to-bottom
  (`onRemoteContent` → `afterContentChange(false)`); this screen's own confirmations never do.

### Select mode
- Drawings stay `pointer-events: none` even in Select mode. The spec allows them to take
  pointer events there, but they are instead hit-tested geometrically: a tap within 12 viewer
  px of a stroke's visible edge (thickness included) selects the whole drawing, and the
  closest drawing wins. A selection therefore never blocks scrolling.
- A tap is recognised from Pointer Events with the lock recognizer's own rule (moved at most
  `TAP_SLOP_PX` = 10 px, held at most `TAP_MAX_MS` = 300 ms), in capture listeners on the
  thread, and never from `click`. Measured in Chromium's phone emulation, a touch tap produced
  `pointerup` and no click at all. A tap that selects swallows its follow-on click for 700 ms,
  so a link or photo underneath does not also act. Selecting shows a dashed outline
  (`.wx-srv-drawing-selection`).
- **Accepted hazard (driver ruling, KEEP AS SPEC):** a select tap followed within 400 ms by
  "Delete drawing" locks the chat, because the button is a gesture boundary and the tap is an
  ordinary one. The same pattern exists today for a bubble tap followed by ⚙. The e2e acts
  at a human pace between controls.

### Lock, lifecycle and erasure
- `thread.ts` calls `drawingLayer.detach()` FIRST in its own `detach()`. The pen turns off,
  and a stroke in progress is withdrawn with a live cancel posted at once, while this unlock's
  token is still in hand (`liveSender.shutdown()`). The surface, live previews, observers and
  every timer then go. Stored and pending drawings stay in memory, like the thread's messages
  and draft.
- `attach(session)` resumes the store queue and fetches with the fresh token. `teardown()`
  (leaving the panel) drops everything.
- `messageDeleted(seq)` (both the optimistic delete and the `message_deleted` event) removes
  that message's drawings and previews in place. A message that disappears from the rendered
  list does the same. `wiped()` turns the pen off and drops every drawing, preview, queue and
  fetch.
- A drawing is patched in place: the same `<svg>` and the same `<path>` per `strokeId`. A
  bubble is never re-rendered for a drawing, so the voice/video cut-off trap from reactions
  cannot happen here.

### Tests
- vitest: `admin-ui/tests/server/{drawings,drawingGeometry,drawGesture,drawingLive,
  drawingModel,drawingSync,drawingsApi,drawingLayer,threadDrawing}.test.ts`, plus
  `serverStream.test.ts` (the `drawing_live` frame, no cursor move) and
  `serverChatCss.test.ts` (the pen classes that are toggled hidden).
- e2e: `e2e/tests/server-drawing.spec.ts`, with two identities, desktop, and 390 and 360 px
  phones with touch. B sees A's stroke live before A lifts, then stored in the same place,
  and it survives a reload. The drawing scrolls with its message and follows it when the
  message above grows. B selects and deletes it and it vanishes for both. Deleting the anchor
  message removes it. Rapid dots never lock, and Escape mid-stroke locks at once and B's
  preview goes. At phone widths every control is hit-tested with `elementFromPoint`, one
  finger draws, and two fingers scroll without drawing. At the admin's 90% zoom on a canvas
  under a long thread, the drawer's ink is under the pen mid-stroke and once stored, the other
  (unzoomed) screen shows it at the same place and size on the canvas, and a Select tap on it
  selects it (decisions/00205). The fixture runs ONE chat per worker
  with no reset, so assertions are scoped per anchor
  (`svg.wx-srv-drawing[data-anchor-seq="N"]`).

### Honest limits
- **Text re-wraps at other widths (spec §1).** A drawing stays on the right message, but on a
  much narrower or wider screen a circle drawn around particular words may not sit exactly on
  them. Both people mostly use phones of similar widths, where the scale is about 1.
- **Blue/green overlap:** live frames reach only streams on the same server process. Stored
  strokes still reach everyone through the database re-check.
- **A reconnect mid-stroke** misses that stroke's live preview. The stored stroke arrives
  with the next `message_updated`.
- **On a narrow phone with a wide font the thickness buttons get narrower**: 35–36 px wide at
  360 px in DejaVu Sans or Verdana, never below 28 px, and always 44 px tall.
- **The select-then-delete boundary hazard** described above.
- **A lost create answer can re-create a drawing the other person has just deleted.**
  Deletes keep no record of client ids (the same tombstone-free design as messages, Inv 46).
  So if a create's answer is lost and the other person deletes the drawing before the retry
  arrives, the retry creates it again.
- **Leaving the panel stops a pending delete:** a delete still waiting on its create (above)
  ends if the panel is torn down before that create answers.


## Mutual reveal

The private thread's + menu opens an independent answer field and an optional “What is it?” title. The chat draft
is untouched. `server/mutualReveal.ts` keeps one open pair above the composer.
`server/mutualView.ts` draws the same ink bar for every sealed answer and scrubs
both away on a live result, respecting reduced motion. History opens directly.

- `POST /mutual` starts a pair with a null seq and a trimmed text answer
  of 1–200 Unicode code points, including joined emoji and internal spaces.
  A starter can include a plain-text `title` of up to 80 Unicode code points
  after trimming. It is visible to both participants immediately. Only
  titled pairs include `mutual.title` in history, active and stream responses.
  Missing, null and blank titles retain the untitled format. A nonblank
  title on any later move returns 422.
  ASCII control characters and unpaired surrogates are rejected. Send the
  open seq and an answer to join, or the open
  seq and null answer to tap Reveal. Use the original name, browser device ID
  and authenticated email for each seat. The two names and device IDs must
  differ. As in Cookout, shared sign-ins rely on the participants being honest.
- `GET /mutual` recovers the active message on a conflict. The newest
  `GET /messages` page also includes `pendingMutual: Message` when a pair
  is open, even if its anchor is outside the page. Stream events use the same
  projection. Only pair messages carry `mutual` with `names: string[]`,
  `starter: string|null`, `remainingMs: number`, and `answers: [string,string]|null`.
  The server samples time after acquiring the write lock. An expired tap
  displays as inactive. The next tap opens a fresh ten-second window.
- Schema v26 stores the pair in `mutual_reveals`, keyed by `messages.seq`.
  Schema v28 adds nullable `title` to that row. It stays with the pair when
  the anchor moves and is never copied into ordinary message text.
  The pending placeholder has no body and stays out of the scrolling list.
  The completing transaction moves the pair to a new message at the tail,
  deletes the placeholder and emits its deletion followed by the result.
  The result is visible to the unlocked chat like an ordinary message.
  Either participant can cancel an open pair using normal message deletion.
  Delete and wipe cascade (Inv 62).
  Tests live in `test_livechat_mutual.py` and `serverThread.test.ts`.

## 19. The would-you-rather game (workspace 00045, decisions/00182, Inv 54)

The header's ... menu has a **Would you rather?** item. It starts a round: a card in the thread
showing a question with two options, each with a picture. Both people vote Play/Skip; if both
play, each privately answers *which would I rather* and *which will the other pick*; once both
answered, each presses **Reveal**, and only when both have does anyone see the answers.

- **Storage** (schema v17): `wyr_rounds` (one row per anchor message — state, `images` job state
  `none|pending|done|failed`, the two player slots with name/sign-in email and
  `vote`/`choice`/`guess`/`reveal`, and nullable `reveal_deadline` for the server-owned 30-second
  two-player Reveal window, `rev`). A stale deadline is inactive in reads and is reset atomically
  by the next Reveal mutation; no timer worker is required. Played questions are derived from the existing rounds
  (no separate table). Store methods: `create_wyr_round`, `vote_wyr`, `answer_wyr`, `reveal_wyr`,
  `get_wyr_round`, `wyr_used_ids`, `wyr_round_is_paintable`, `create_wyr_image_attachments`
  (both pictures, one transaction), `fail_wyr_images`, `fail_stale_wyr_images` (startup); errors `WyrRoundNotFoundError`/`WyrRoundFullError`/
  `WyrBadStateError`/`WyrNotPlayerError`. States: `voting -> answering -> revealing -> revealed`,
  or `skipped`. Starting a round supersedes any open one.
- **Wire**: `Message.wyr = {state, rev} | null`; `GET /wyr/{seq}?as=` also returns
  `revealDeadline` (Unix seconds or `null`); routes `POST /wyr`, `GET /wyr/{seq}?as=`,
  `POST /wyr/{seq}/vote|answer|reveal` (contracts.md). The viewer-filtered view
  (`wyr_game.wyr_view_json`) is the only path answers leave the store.
- **Questions**: `wyr_questions.json` (2,472 questions across 25 categories; ids permanent,
  append-only) loaded once at `create_app` into `app.state.livechat_wyr_questions`;
  `wyr_questions.pick_question` chooses an eligible category uniformly at random, then an
  unplayed question uniformly within it. This keeps every topic category equally likely even
  when category sizes differ. Questions are not repeated until all bank entries have been used;
  then the cycle restarts. Each carries a scene description per option; a per-category style
  suffix is appended before painting.
- **Pictures**: attached to the round when it is created — instantly from the picture pool, or painted on demand when the pool has none. `wyr_images.ComfyImageGenerator`
  drives ComfyUI (`/prompt` -> `/history` -> `/view`) with both options in one submission and then
  **cleans up after itself** (deletes its `/history` entry and its `wyr_*` output files, cancels any run that did not
  finish cleanly; `sweep_leftovers` at startup and every 10 min removes stale files/history of
  orphaned runs; `available()` verifies ComfyUI's reported `--output-directory` against
  `WIXY_COMFY_OUTPUT_DIR`). `wyr_game.generate_round_images` stages the PNGs
  and attaches them as ordinary photo attachments in ONE transaction (ordinal 0 = option A,
  1 = B). Picture jobs are **single-flight** (`CapacityLimiter(1)`; a waiting job is a parked
  coroutine, not a held worker thread) and re-check that the round is still live (exists, not
  skipped) before any GPU work and before attaching, so a superseded/deleted round costs nothing.
  Every exit ends the round's `images = pending` (to `done`/`failed`) and publishes, so a card
  never waits for pictures that are not coming. `create_app(image_generator=...)` is the test
  seam. No generator (unset `WIXY_COMFY_URL`, no `WIXY_COMFY_OUTPUT_DIR`, standalone edition,
  ComfyUI down or failing) means text-only.
- **The picture pool** (schema-free, `wyr_pool.py` + `wyr_game.py`): `server/wyr-pool/<question_id>/{a,b}.png`
  holds pictures painted AHEAD of time for upcoming questions (target `WIXY_WYR_POOL_SIZE`, default 100,
  about 2.7 MB each). A supervised loop (`livechat-wyr-pool`, only with a generator and a non-zero size)
  runs `pool_step` repeatedly: while the pool is below target it paints one pair for a random question
  that is neither played nor already pooled, under the SAME single-flight gate (`wyr_image_limiter`) as
  on-demand rounds. It **yields** to any waiting on-demand job (`WyrDemand` counter), stops when free
  disk is within 1 GiB of `server_min_free_bytes`, and waits (5 min) for a generator that is down or
  misconfigured; failures back off 30 s doubling to 5 min (`PoolPacing`); full pool = 60 s idle. A
  pair appears only by an atomic directory rename out of `<id>.tmp`; a consumer reserves it by
  renaming it to `<id>.taken-<token>`, so it can be taken once, and `restore`/`discard` finish the
  reservation. `POST /wyr` calls `pick_round`: it takes a pooled pair for an unplayed question
  when one exists, MOVES its PNGs into `uploads/<id>/assembled` and attaches both in one transaction
  (`attach_pooled_images`) BEFORE answering, so the response already carries the two photo
  attachments; a replayed `clientId` puts its reservation back; any staging failure falls back to the
  on-demand job. Startup (`WyrPool.cleanup`) removes `*.tmp`/`*.taken-*` older than 15 minutes (younger
  ones may belong to the older process of a blue/green overlap) and pooled pairs for questions played
  since — but when the whole bank has been played the repeat guard restarts and nothing is pruned.
  Pooled pictures are NOT chat content (bank-derived, tied to no conversation), so a wipe does not
  clear them; a consumed picture is an ordinary attachment and is erased with its message (Inv 54).
- **The game chat** (schema v16, `wyr_chat`): a message sent from inside a round's game tab is an
  ordinary message — it stays in the main chat, in order — plus one `wyr_chat(message_seq, anchor_seq)`
  row. `POST /messages` takes an optional `wyrSeq` (a missing round is 404, nothing created) and the
  `Message` wire shape carries `wyrRef` (the anchor seq, else `null`). `LiveChatStore.create_message(...,
  wyr_anchor_seq=)` validates the round and writes the association in the SAME transaction. Both foreign
  keys cascade: deleting a message removes its row, deleting the round's anchor removes the rows (the
  messages stay in the main chat), and a wipe deletes `wyr_chat` explicitly. No dates are stored.
  A per-round history view is future work; the association is what it will read.
- **Client**: `admin-ui/src/server/api/wyr.ts` (defensive parsers), `wyrModel.ts` (per-round
  viewer-filtered view + unsent picks; the summary only triggers a fetch), `wyrCard.ts` (the
  in-bubble card), `wyrGame.ts` (WYR tab, including the native modal maximize-pictures comparison
  view), wired in `thread.ts` (menu item `.wx-srv-more-wyr`, `.wx-srv-bubble-wyr`). The maximize
  view shows both ready pictures and their option labels; native `showModal()` contains keyboard
  focus and makes the covered page inert. Close it to return to the choices.
- **Fleet ops** (not in this repo): the Devfleet child `ComfyUi` (127.0.0.1:8199, pinned to the
  RTX 5060 Ti by UUID, `--output-directory E:\ImageGenLab\out-wyr`) and `WIXY_COMFY_URL` +
  `WIXY_COMFY_OUTPUT_DIR` (the same folder) in `D:\Servers\Wixy\.env`.

Honest limits: with a full pool a round's pictures are there at once; with an empty one (just after a deploy, or a long play session that outruns the ~25-45 s per pair the GPU needs) they take roughly 25-60 s to appear (the card shows a placeholder);
the answers filter keeps the game fun but the chat has no per-person secrecy (Inv 40).

## 20. The would-you-rather game tab and the full-screen chat (client; workspace 00045, decisions/00184)

- **Full screen.** While the chat is unlocked (`panel.ts` state `chat`/`fading`) it reports `onFullscreenChange(true)`;
  `shell.ts` adds `wx-shell-srv-full` to the shell root and `style.css` hides the top bar, nav row, side nav
  and edit-bar host; the version badge moves into the chat header's left, replacing the "Server" title and name chip (`wx-shell-srv-version-in-header`; workspace 00046; it returns to the status bar on exit, and if no header exists the status bar stays as a slim badge-only strip). Locking, or leaving `/admin/server`, removes it. The header's panic ✕ is the exit.
- **The shared game frame** (spec `spec/server-chat/08-adventure-time.md` §5.1). Every game — would-you-rather today,
  Adventure Time next — plugs into the same two modules, so an improvement to the per-item chat reaches every game:
  - `gameTabs.ts` (`createGameTabs`) is the **tab bar** (`.wx-srv-tabs`, under the composer): "Chat" plus one tab per OPEN
    registered game (`.wx-srv-tab.wx-srv-tab-game.wx-srv-tab-<key>`, `data-game="<key>"`, in registration order, each with
    its own dot); with no game open there is one tab and the bar is hidden. A game registers a `GameRegistration` (`key`,
    `tabLabel`, `tabAriaLabel`, its `pane`, `exists(seq)`, `refresh(seq)`, optional `onShow`/`onHide`, `reset()`); the frame
    shows only the active game's pane and calls `refresh(seq)` only for it. API: `register`, `open(key, seq)` (starter /
    tapping a card's Play: shows the tab and clears that game's dismissal), `offer(key, seq)` (an item someone else
    started, or the newest unfinished one at load: adds the tab with a dot without switching; a `seq` the person closed is
    not offered again), `close(key)` (removes the tab, remembers the dismissal per game and `seq`, shows Chat if it was
    active, closes the pop-up if it belonged to that game, resets the game's view), `showTab`, `activeTab`, `seqOf(key)`,
    `chatTarget()` (the active game's item while a game tab shows, else the pop-up's item while the pop-up is open, else
    `null` = the main chat), `noteChatActivity()` (dots Chat while a game tab shows), `refresh()` (closes any game whose item
    vanished, refreshes the active pane, then the item chat), `reset()` (lock/wipe: forgets everything AND runs
    `onLayoutChange` so a hidden thread comes back). **One game at a time** (operator, 2026-10-28: "there's only ever two tabs at
    the bottom"): `open(key, seq)` and `offer(key, seq)` first RETIRE every other open game (`replaceOthers`): its pop-up chat
    closes, its pane hides, its `reset()` runs (so a spin animation, a live relay or an idle-lock suspension it holds stops), its
    tab goes and the screen falls back to Chat if it was showing — and, unlike `close`, **no dismissal is recorded** (the person
    did not turn it away; a newer game took its place, and its card in the chat still opens it again). `onHide` is not called on
    a retired game (`reset` stands for it). The bar therefore only ever holds Chat plus one game tab. `thread.ts`'s `syncGames`
    offers a game tab once per NEW anchor (`seenAnchor`, reset by a lock/wipe), choosing the newer anchor when a first load has an
    unfinished round of both games, so an older unfinished round of one game never keeps pushing the other game's tab out on every
    redraw.
  - **Full-screen game mode** (decisions/00194). While a game tab is active the thread view carries `.wx-srv-in-game` and the
    chat header, reply bar and a composer that is at home (a direct child of the view) are `display: none`: the game runs from
    the top of the chat view to the tab bar. The Chat tab restores them. **Exception (Inv 55):** the call controller's
    `onLive` (state ≠ idle, an invite pending, the call dialog open, or a failure notice) puts `.wx-srv-call-live` on the view,
    which keeps the header (where Answer / Mute / End live). R3 multi-tap and Escape are unchanged.
  - `itemChat.ts` (`createItemChat`) is the **per-item chat**: `openPopup(seq, title)` / `closePopup()` / `isPopupOpen()` /
    `popupSeq()` drive the ONE pop-up (`.wx-srv-gamepop`) all games share — the "chat per destination" view; `refresh()`
    redraws the pop-up, `reset()` closes it. (The fixed 60 px mini chat strip is gone.) It takes the thread's data and
    the composer through its deps (`gameMessages`, `gameEchoes`, `renderBubble`, `disposeBubble`,
    `mountComposer`, `onLayoutChange`, `afterChange`).
  - `gameFloat.ts` (`createGameFloat`; unseen-message rules in the pure `gameFloatModel.ts`) is the **chat FAB, floating message
    and quick reply**. Each pane embeds an overlay (`createOverlay({fabLabel, popupTitle, item})`) in a positioned slot above its
    own pinned dock (Adventure: the body over the scrolling column; WYR: a reserved 64 px chat row): the FAB (`.wx-srv-float-fab`,
    a dot + "— new message" in its name while the other person has unseen messages in the item's chat) opens the pop-up; the
    newest unseen message floats left of it (`.wx-srv-float-bubble`: two-line clamp, "+N", "Chat" label for main-chat messages);
    tapping it opens the ONE quick-reply box (`.wx-srv-quick`, above the tab bar / the on-screen keyboard via `visualViewport`)
    with the ONE composer re-parented in; `quickTarget()` (an item's seq, or `null` for the main chat) overrides
    `gameTabs.chatTarget()` in `chatTargetNow()` while it is open, and `noteSent(source)` (called after a confirmed send) closes it —
    never while recording. `thread.ts` feeds it every arrival from the OTHER person (`gameFloat.note`) and prunes deleted messages
    (`reconcile`). Cleared by `resetGames()` (lock, wipe, teardown) and when the Chat tab shows.
  - `thread.ts` creates `itemChat`, `gameTabs` and `gameFloat` once after the composer and implements their callbacks
    (`applyGameLayout` hides/restores the thread wrapper whenever ANY game tab is active, toggles `.wx-srv-in-game`, saves its
    scroll, abandons the pen); `resetGames()` (`gameFloat.reset()`, `itemChat.reset()`, then `gameTabs.reset()`) runs on lock,
    wipe and teardown. `gameLabelFor(anchorSeq)`
    names the game an anchor message belongs to for the main-chat tag (a new game adds its branch there).
  - `wyrGame.ts` (`createWyrGame`) is now ONLY the would-you-rather pane (header, picture stage, controls host, the
    maximize-pictures dialog and its own chat overlay); it registers itself as `"wyr"` (tab "WYR", aria "Would you rather
    game") and exposes `pane`, `open/offer/close/gameSeq` for its own round. A new game copies that shape: build a pane,
    `float.createOverlay(...)`, `tabs.register(...)`.
- **The game pane**, top to bottom: header (title, Topics, Next ▸ once a round is revealed/skipped, ✕), the picture stage (tap
  flips A/B; both images are preloaded; a text-only round shows the option as large text, a `pending` job shows
  "Painting…"), the controls (`wyrControls.ts`: Play/Skip, a pick row and a guess row, Reveal, results) and a reserved 64 px **chat row**
  (`.wx-srv-game-chatrow`) holding the shared chat FAB (right) and the floating message (left), so they never cover the controls —
  pinned by the "stays tidy on a phone" e2e. The pane is full screen: no chat header and no composer while it shows (the FAB's pop-up
  and the quick reply borrow the one composer, which sends into the card).
- **Game chat routing.** Messages are ordinary; `gameTabs.chatTarget()` (the open item's seq while a game tab or the
  pop-up is in use; overridden by the quick reply's source chat while it is open — `chatTargetNow()`) is spread into every text `sendMessage` as `wyrSeq` (`wyrSendFields()` in `thread.ts`), and optimistic
  echoes carry it so the pop-up shows them at once. A voice note captures its target when recording stops. View-once
  is main-chat only: its button is disabled in the game chat and a view-once draft is refused there. A message carrying
  `wyrRef` gets a small tag naming its game in the main chat (`.wx-srv-bubble-gametag`; the WYR one also keeps the
  original `.wx-srv-bubble-wyrtag`; the label comes from `gameLabelFor(anchorSeq)`: "WYR" when the anchor message has
  `wyr`, and also for an anchor outside the loaded history, since would-you-rather was the only game when the tag began)
  and is the item's chat in the tab and pop-up.
- **The pop-up** (`itemChat.ts`) is the same chat larger: the item's whole history (the thread's embedded bubble renderer,
  updated incrementally so an unchanged bubble keeps its node and a playing voice note is never cut off) with the ONE
  composer re-parented into it (`mountComposer(host)`), so voice notes, attachments and the
  draft all work and survive the move. Its ✕ or the backdrop closes it and returns the composer (not Escape: Escape is the chat's panic key and locks everything).
  It closes when the person leaves its game's tab, when its game closes or points at another item, and on lock/wipe.
- **The main-chat card** (`wyrCard.ts`) is now a preview: the question, both pictures side by side, one status line and
  a Play/Open button that opens the tab. It has no answer controls.
- **Files.** `admin-ui/src/server/{gameTabs,itemChat,wyrGame,wyrControls,wyrCard,wyrModel}.ts`, `api/wyr.ts`; tests
  `admin-ui/tests/{serverGameTabs,serverItemChat,serverWyr,serverWyrGame,serverChatCss}.test.ts`, panel/shell tests for full screen, and
  `e2e/tests/server-wyr.spec.ts` (two people, tabs, picture flip, full screen, 360 px phone).

## 21. The gallery (workspace 00046, decisions/00185)

The ⋯ menu's first entry, **Gallery**, opens a full-height screen over the thread (under the header, so the
panic ✕ stays reachable; `thread.ts` creates it next to the unread-voice-notes view) showing every photo and
video ever sent as a grid of small thumbnails.

- **Server.** `GET /api/admin/server/gallery?before=<seq>.<ordinal>&limit=1..200` (token-gated, in
  `routes_livechat_media.py`) returns `{items, hasMore}` newest first via `LiveChatStore.list_gallery`: `ready`
  photos and videos on sent messages, **never** view-once media (Inv 52: `view_once_renditions IS NULL`, message
  `view_once_s IS NULL`) and never the would-you-rather round's generated pictures (`wyr_rounds` anchors — game
  furniture, not sent media). Each item is the ordinary attachment wire shape plus `seq`, `ordinal`, `createdAt`,
  `downloadUrl` (the photo's `full` / video's `play`, with `&dl=1`) and `filename`.
- **Thumbnails.** Every photo has had a 480px `thumb`; every video now gets one too (`thumb.jpg` from the poster).
  `thumbnails.backfill_thumbnails` runs once at start-up from the janitor task (idempotent, pure Pillow): it adds
  `thumb` to every kept, ready photo/video lacking it, via `LiveChatStore.add_thumb_rendition` — a compare-and-set
  on the exact rendition list read, so an attachment that went view-once or was deleted mid-write is untouched
  (the orphan file is removed) — and adds the file's size to `bytes_on_disk` (quota).
- **Client** (`admin-ui/src/server/`): `gallery.ts` (`createGallery`), `api/gallery.ts` (typed, defensive page
  parser), `galleryMark.ts` (the per-device memory). The first 60 items render at once; the rest of the history is
  paged in behind (metadata only; thumbnails are `loading="lazy"`), so the button can count what is new.
  Tapping a tile opens a pop-up viewer — the full photo, or a `<video controls>` (idle auto-lock suspended while it
  plays, like any chat video) — with previous/next and a save link. Every tile has its own **Download** link.
- **Download Any Undownloaded.** Saves, oldest first and strictly one file at a time, everything after this
  device's mark (`localStorage` key `wixy.server.gallery.downloaded` = `{seq, ordinal, at}`): each file is
  fetched in full, handed to the browser through a blob link, and only THEN does the mark move — so an
  interrupted or failed run resumes at the first file not fully saved, and a visit days later fetches only what
  was sent since. The idle auto-lock is suspended for the run (`suspend("mediaPlaying")`); panic, backgrounding
  or any other lock stops it (`close()` aborts the fetch). Browsers may ask once to allow multiple downloads.
- **Gesture boundaries.** Every gallery control carries `data-srv-gesture-boundary`, so flicking through photos
  or tapping a run of Download links can't read as the lock double-tap (a boundary chain needs a third rapid tap).
  `Escape` is NOT intercepted: it still locks the chat, as everywhere in Server chat.
- **Honest limits.** The mark is per browser (clearing site data re-offers everything); individual Download
  links never move it; a video playing while its signed URL expires (12 h token) will stop — a renewed session
  re-mints every link in place (`gallery.refreshSession()`), but never reloads the playing media.
- **Tests.** `test_livechat_gallery.py` (query, thumbnails, backfill, route, disposition),
  `admin-ui/tests/server/gallery.test.ts`, `admin-ui/tests/serverGallery.test.ts` (menu/lock wiring),
  `e2e/tests/server-gallery.spec.ts` (real photo + video, desktop and 360 px phone, real downloads).

**Full-width thread.** The message area is a full-width band, not a card: `.wx-srv-thread-wrap` cancels `.wx-main`'s
side padding with `--wx-srv-gutter` (20px desktop, 12px at ≤720px, set on `.wx-srv-thread-view`) and `.wx-srv-thread`
pads its own messages by the same amount, so bubbles line up with the header and composer buttons (only a top and
bottom rule separate it). Pinned by `e2e/tests/server-layout.spec.ts`.

### Would-you-rather topics (workspace 00052)

"Game topics" in the ⋯ menu, and **Topics** on the game tab's header, open `wyrTopics.ts`: a tick-list of the
question bank's categories (25 today, each with its question count), **Select all** / **Unselect all**, and **Save**
(disabled until at least one topic is ticked). Rounds then draw only from the ticked topics, for BOTH players.

- **Stored choice** (schema v19): `wyr_topics(category)` — one row per chosen category, NO rows = every topic. It is a
  shared preference naming bank categories only (never chat content), so a wipe leaves it alone.
- **Routes.** `GET /api/admin/server/wyr/topics` → `{topics:[{id,label,count,selected}], all}`; `PUT` with
  `{topics:[ids]|null}` (422 `invalid` for an empty list or an unknown id; choosing every topic stores "all"). They are
  declared before `/wyr/{seq}` so the literal path wins. Labels come from `wyr_questions.TOPIC_LABELS`.
- **Picking.** `create_wyr_round` filters the bank with `questions_in_topics` (a choice matching nothing in the bank
  — a retired topic — means the whole bank, never an empty game) before `pick_round`; once every question of the
  chosen topics is played the repeat guard restarts WITHIN them.
- **Picture pool.** `pool_step` paints the chosen topics' questions first and judges "full" by the pairs held FOR those
  topics (the whole pool capped at 3x target), so an hour of one topic is not left painting on demand.
- **Tests.** `test_livechat_wyr_topics.py`, `admin-ui/tests/serverWyrTopics.test.ts`, `e2e/tests/server-wyr.spec.ts`
  (topics at 360 px).

### Search, the date strip and Message info (workspace 00061, decisions/00208)

**Search** (`searchView.ts`, `searchMarks.ts`, `api/search.ts`, server `livechat/search.py`). The ⋯ menu's
**Search** entry (straight after Gallery) opens a full-height screen with a box to type in, closed and forgotten by
every lock, wipe and teardown (`reset()`; nothing is written to storage). A pause of 250 ms or Enter runs
`POST /messages/search`: messages holding every word in any order, matching inside longer words, ignoring case,
accents and curly punctuation, from the message's text or a voice note's finished transcript ("Voice note:"), never a
view-once message. Newest first, a page of 30, with a short excerpt and the words marked. Tapping one closes the list
and shows it in the chat (`revealSearchResult`). It is centred and highlighted like a quote's original, and its words are
marked with the CSS Custom Highlight API (`wx-srv-search-match`; no DOM change, nothing where unsupported).
A result not on screen is shown in its own neighbourhood: ONE `GET /messages?around=`, 50 messages, however old it is. If
those don't reach what is already loaded, the thread enters a **detached view** (`detachedView`, `{high, mainFloor}`):
it renders only messages up to `high`, while the newest messages from `mainFloor` up stay held and keep arriving, off
screen, with a gap between that neither side has loaded. The game models still observe every held message. Scrolling up
pages older as usual; reaching `.wx-srv-thread-sentinel-newer` pages newer (`GET /messages?after=`) until the two meet and
the chat is simply the chat again. `.wx-srv-jump-pill` reads "↓ Latest messages" throughout, and it, sending anything, or
going to a result or an unheard note in the newest messages leaves the view (`goToLatest`/`leaveDetachedView`), forgetting
the old stretch. So does every lock and token renewal (`attach`), because attaching refreshes everything held back to the
oldest and must never page across the gap. `threadScroll.unstick()` keeps the end of the view from being followed like the
end of the chat. Rules that keep the gap honest: a stream event for a message `belongsInHeldRange` rejects (older than
anything held, or in the gap) is not taken in, because its page brings it; a page for a view since left is dropped; only
the newest jump may change the chat (`revealToken`), and closing the search, sending or locking cancels one; a deleted
target's quote is cleared from every held copy and pending echo, not only the bubbles (`removeQuotesTargeting`); the drawing layer gets every held
message, since a missing anchor means "deleted" to it. Sending from a game's tab doesn't leave the view, because a game
opened from the old stretch needs it. A stroke not yet stored survives its message going off screen (`anchorHasPending`,
for the chat and the canvas). Quote jumps use the same neighbourhood (`showMessage`), so an old original is one request away
too. *Honest limits:* leaving from the chat closes a tab opened from the old stretch, and jumping stops a voice note playing
in a bubble that goes off screen. Opening an old banked trip (`ensureMessageLoaded`) still pages older 100 at a time.
`.wx-srv-search-nav`, in the same place as the unread voice notes bar, which it replaces (each closes the other), offers
`‹ Older` · `3 of 57` (back to the list as it was) · `Newer ›` · ✕, is `data-srv-gesture-exempt`, and Older loads the
next page when it runs out. A delete leaves the results at once; an arrival or a finished transcript is asked about with
`only:<seq>`, one at a time. A result found gone when going to it is dropped and the steps still work from where it was.

A jump of more than `REVEAL_SMOOTH_MAX_SCREENS` goes straight there instead of scrolling smoothly (`revealMessage`, so
quote jumps too). There is no search index, on purpose: see decisions/00208 and Inv 58.

**The date strip** (`.wx-srv-day-strip`, `syncDayStrip` in `thread.ts`). Once the top of the chat is on a day before
today, a small label stays at the top saying which: "Yesterday", or the weekday and date as the day separators word it
(`formatDaySeparator`). Hidden on today, and while that day's own separator is at the top. It runs on each scroll and
render, bisecting `daysInOrder`, and takes no taps.

**Message info** (`messageInfo.ts`, `messageActions.ts`). An item in a message's ⋯ menu that swaps the menu's list for a
pane: the exact send time to the second with weekday, date and timezone, the sender, the kind of message, its length in
words and characters, each attachment's size, duration and whether it was transcribed, who it replies to, who reacted,
drawings, and its message number. A view-once message gets its time and timer only. Built from the `Message` already held,
so nothing new leaves the server, and live if a reaction lands while it is open. The chat records no delivered or read
state, so none is shown.

*Tests:* `wixy_server/tests/test_livechat_search.py`, `admin-ui/tests/serverSearch.test.ts`,
`admin-ui/tests/serverMessageInfo.test.ts`, `e2e/tests/server-search.spec.ts` (320 and 390 px).

### Links view (workspace 00052)

The ⋯ menu's **Links** entry opens a full-height screen (`linksView.ts`, created next to the gallery in
`thread.ts`, closed by every lock/wipe) listing ONLY the messages whose text holds a web link, newest first, older
ones loaded as it scrolls (and by a "Show earlier ones" button). The bubbles are the thread's own (embedded form).

- **Detection** is one rule shared by both ends: an `http://`/`https://` run (`links.text_has_link` ⇄ `textHasLink`
  in `linkify.ts`), i.e. exactly what the thread draws as a clickable link.
- **Index** (schema v18): `messages.has_link INTEGER` — `1`/`0` set in the `create_message` INSERT, `NULL` = not indexed
  yet. Partial indexes `idx_messages_has_link (seq) WHERE has_link = 1` and `idx_messages_link_pending (seq) WHERE
  has_link IS NULL` keep listing and settling proportional to what they touch however long the chat grows. The v18
  migration adds the column and **backfills every existing message** (`_index_pending_links`, batches of 500, inside the
  migration transaction). A process older than v18 (blue/green overlap) inserts rows with `NULL`;
  `list_link_messages` settles those first (`index_pending_links`: one indexed probe, no write when clean), so a
  message is never missed. The flag lives on the message row only, so a delete or wipe leaves no trace (Inv 46).
- **Server.** `GET /api/admin/server/messages/links?before=<seq>&limit=1..100` (token-gated) → `{messages, hasMore}`;
  `messages` is one page ascending (like history), pages walk backwards with `before` = the lowest seq held.
- **Live.** While open, a link message arriving/changing over the stream is slotted in (an arrival older than the
  oldest shown, with more still to load, waits for its page); a delete drops it. Closing drops everything.
- **Tests.** `test_livechat_links.py` (detector, insert, v17→v18 backfill, overlap settle, paging, delete, route),
  `admin-ui/tests/serverLinks.test.ts` (view + menu wiring).

## 22. The good-night scene (workspace 00053; spec `spec/server-chat/goodnight-scene.md`)

A purely local effect: when Bubble says good night, the chat fades to a pixel-art night (stars, moon,
an owl on a branch, a bubble that carries the owl away), then keeps the twinkling stars as its background — on her
screen as she sends it and on the other person's as it arrives. Nothing is sent or stored.

- **Trigger.** Two live paths only: `thread.ts` `handleStreamEvent`, `message` case (never `message_updated`,
  never history load, never a system row `sender === ""`), and `send()`'s confirmed result. Both call
  `goodnight/index.ts` `createGoodnightController().noteMessage`, which requires the sender to be in
  `GOODNIGHT_SENDERS` (`["bubble"]`, trimmed, case-insensitive — operator decision #1919: never when Cupcake says
  it), `isGoodNight(text)` (`goodnight/match.ts`), `createdAt` no
  more than 120 s old, no scene or starfield already up, and at most one scene per 10 minutes per tab (module scope).
- **Rendering.** `goodnight/scene.ts`: one `<canvas>` (viewport, `position: fixed`, on `document.body`) drawn at
  `scale = max(2, floor(min(innerWidth / 120, innerHeight / 200)))` scene pixels, `image-rendering: pixelated`, smoothing off. Sprites are
  pre-rendered once per frame to offscreen canvases and blitted with `drawImage(canvas, x, y)` at whole pixels only.
  Fades are a Bayer 4x4 dither (`goodnight/dither.ts`, the rule in `pixelart/FORMAT.md` "Scenes"), never alpha; the
  chat UI behind fades with CSS opacity (`wx-srv-gn-*` classes on the thread view, `chat.css`).
- **Timeline.** `goodnight/timeline.ts` is pure and deterministic: `sceneAt(elapsedMs, size, seed)` returns the sky
  dither level and the draw ops. It ports `pixelart/examples/goodnight/make_scene.py` (a test compares every
  non-star layer with `scene.json` tick by tick). The timing and anim names live in ONE table, `TIMELINE`; the
  intro length is derived from the generated `intro` anim. Stars use a seeded generator and the reference density.
- **Art.** `goodnight/sprites.gen.ts` is generated: `python -m pixelart export-ts <the five .pxl files> -o ...`
  (the exact command is in its header; `pixelart/tests/test_export.py` fails when it drifts). Edit the `.pxl`
  files, regenerate, update `TIMELINE` if `make_scene.py` changed.
- **Lifecycle.** `playing` (idle lock suspended via `hooks.suspend("goodnight")`; click/tap or Escape skips) ->
  `background` (the canvas moves into `.wx-srv-goodnight-bg`, first child of `.wx-srv-thread-wrap`, under the
  thread, `pointer-events: none`, thread background transparent; stars only, ~15 fps, redrawn only when a frame
  changes) -> closed. `detach()` (lock), `teardown()` and a wipe call `goodnight.stop()`: canvas, layer, classes,
  rAF, listeners and the suspension are all removed. Escape is also the chat's panic key; the scene does not
  swallow it, so the lock still happens. `prefers-reduced-motion: reduce` skips the scene for a static starfield.
- **Tests.** `admin-ui/tests/server/goodnight{Match,Dither,Timeline,Scene}.test.ts`, `threadGoodnight.test.ts`.

### Christmas gift (workspace 72)

See [the gift brief](../../spec/server-chat/gifty.md). In the private thread, a new text-only
`giftygifty` or `gifty-gifty` message from Cupcake shows the gift for Cupcake and Bubble.
`server/gift/index.ts` checks the display names, full text and two-minute freshness window.
History offers a button without starting the scene. The ordinary message remains in the store.
The scene uses a hand-drawn SVG gift with soft red wrapping, a yellow bow,
a canvas winter backdrop and a reduced-motion option. Normal idle lock stays
active. Lock, teardown, wipe and deletion remove the scene.

The newest live gift takes precedence. Manual openings stay local, and retry responses
with HTTP 200 cannot start a scene. Silent renewal preserves the scene, uses the new
token for a live tap and closes the scene if the refreshed history drops its message.
For a gift opened from an older stretch of history, renewal checks that message directly.
A delayed confirmation cannot restore a deleted message or open a gift older than the
newest one already seen in history.
Gift confirmations that overlap renewal wait for all the history pages and anchor checks.
If the gift is missing, the thread checks its sequence with the current token before
showing it. A superseded refresh cannot apply its old rows. If verification fails, the
confirmation stays hidden until history or live delivery can recover the message.
A missing older anchor also clears any pending reply and blocks stale quotes.
If a reply is still sending, renewal removes its deleted quote while preserving the
reply text. Before each older lookup, renewal checks that the composer, an open
gift or a still-visible, unconfirmed reply needs the target.
Once the gift is verified, the thread prefers the message it already holds so an
older response cannot undo a live reaction or restore a removed quote.

Bubble’s first tap on a live gift opens the scene locally and sends the message number to `POST server/gift/open`.
Cupcake’s matching scene listens for the temporary `gift_open` signal. Display names are UI
conventions. Any unlocked participant can submit a cue, which cannot launch a scene or change
a message. A lost cue leaves Cupcake able to close the scene and use the message button.
Replay is local. See [contracts](contracts.md) and `e2e/tests/server-gift.spec.ts`.

## 23. Adventure Time: the globe holiday game, server half (workspace 00056; spec `spec/server-chat/08-adventure-time.md`, decisions/00192, Inv 56)

The header's ... menu has **Adventure Time**: one person spins a globe sideways, the other sees the finger as a
fading trail, the globe lands (the second spin is up/down), the camera zooms 30 % inland and countries light up at
random until someone presses **Stop**, then the same over that country's top places; Stop zooms to the place and an
AI researches a **holiday pack**. **Let's go there** banks it; **No** puts it on a never-again list. This section is the
SERVER half (the client half — world map, geometry, renderer, pane, card, Holiday bank — is the spec's §3/§5). The
server's job is consistency, not anti-cheating: the client that makes a move computes its consequence and posts it, the
server validates the SHAPE and BOUNDS and stores it once, and every other client replays the stored values (one
geometry implementation, in TypeScript; the pair are trusted, Inv 40).

- **Modules.** `livechat/adventure_bank.py` (the static destination bank: strict loader, exclusion, top-five
  spacing), `livechat/adventure_destinations.json` (the bank), `livechat/adventure_game.py` (validation of a move +
  the wire shapes), `livechat/adventure_pack.py` (the holiday-pack job and its prompt/parse/sanitise),
  `routes_livechat_adventure.py` (the routes), the store methods in `livechat/store.py`, the chat-spawn run calls
  in `cmdchat.py` (the ONE chokepoint to cmd, Inv 13), and for the pack's pictures `livechat/adventure_pictures.py`
  (the plan, the sources, the image check, the job) over `livechat/safe_fetch.py` (the SSRF-safe GET).
- **Storage** (schema v20, additive; v19 is deployed and untouched): `adv_rounds` (one row per anchor message,
  `ON DELETE CASCADE`, explicit `DELETE` in wipe — the Inv 54 pattern) holds `state`, both spins
  (`{by, from, delta, durationMs, at}` JSON), the landing (`{point, sea, land, centre, landUnit}`), each roulette's
  candidates / `seed` / `roulette_at`, the chosen country and place with who chose them, the pack
  (`pack` state, `pack_run_id`, `pack_json`, `pack_error`), `decided_by`, `rev`; `adv_rejected(destination_id)` is the
  never-again list (ids only, no FK, survives a message delete, cleared by a wipe); `adv_settings(id=1,
  include_advised)` is the shared "include places the UK says not to travel to" preference (default off, no row =
  default, a wipe leaves it alone). Banked trips are derived from `state = 'banked'`. The game chat reuses `wyr_chat`
  (`create_message(wyr_anchor_seq=)` accepts an adventure anchor; `WyrRoundNotFoundError` is the one not-found error);
  the wire keeps `wyrSeq`/`wyrRef` ("the game-chat anchor of ANY game") and adds `wyrRefKind` (`"wyr"`/`"adventure"`,
  resolved at read time in the same query). `Message.adventure = {state, pack, rev}` is joined at read time like `wyr`.
- **State machine.** `spin_lng -spin(lng)-> spin_lat -spin(lat, result)-> country -stop(country)-> destination
  -stop(destination)-> chosen -decide-> banked | rejected`; a country with exactly one place left goes straight to
  `chosen`; a new adventure abandons every round in `spin_lng|spin_lat|country|destination` (never `chosen`). Anyone
  unlocked may make any move; `by` records who. Every mutation runs under `BEGIN IMMEDIATE`, samples the clock only
  AFTER the write lock (decisions/00186), bumps `rev`/`updated_at` and appends one `message_updated` event. **Every
  mutation is idempotent**: the SAME move replayed (same axis+from+delta, same stage+choice, same decision) answers
  200 with the unchanged view and appends nothing; a DIFFERENT move after the state advanced is 409 `bad_state`; of two
  racing writers the first wins.
- **Spin validation** (`adventure_game.parse_spin`): `|from| <= 1e6`, `720 <= |delta| <= 3960` (the flick's own `clamp(1.5·speed, 720, 3600)` plus a client-drawn extra of under one turn),
  `3500 <= durationMs <= 7000`, all finite; the `lat` spin REQUIRES `result` (`point`, `land`, `centre` as `[lng, lat]`
  in degrees, `sea`, `landUnit`, 1-10 unique `candidates`), the `lng` spin REFUSES it; `landUnit` and every candidate
  must be playable bank units (a whole-country-advised unit only while the preference is on). The `lat` spin stores the
  landing and candidates, draws `country_seed` (a random uint32) and sets `country_roulette_at = now + durationMs/1000
  + 5 s`. Wire details and error codes: [contracts.md](contracts.md).
- **Roulettes.** Stop posts the id the presser SAW lit; it must be one of the stage's candidates (422) and the roulette
  must have started (`409 too_early`, 1 s tolerance). The country stop reads the exclusion state INSIDE the
  transaction (`remaining = bank - rejected - banked`) and takes the unit's **top five** with
  `AdventureBank.top_destinations`: walk the remaining places in rank order, take one only if it is at least 40 km
  (great-circle) from every one already taken (so the dots never overlap — Peru's Machu Picchu, Cusco and the Sacred
  Valley sit within ~75 km), then fill any shortfall from the skipped ones in rank order; skipped places are held
  back, never consumed. None left (or an advised unit while the preference is off) is `409 exhausted` and the round
  stays on `country`; exactly one left skips to `chosen`; otherwise `destination` with a fresh seed and
  `dest_roulette_at = now + 3.5 s`.
- **Decide.** Only from `chosen`. Reject inserts the place into `adv_rejected` in the same transaction and, if the
  research is still running, ends it (`pack -> failed`, so the job's compare-and-set finds nothing waiting and cancels its
  run). Bank keeps the trip and removes the place from later draws; a pack still `pending` when banked still lands.
- **The view** (`GET /adventure/{seq}`, `adventure_view_json`) carries `serverNow` (the client keeps the smallest-
  round-trip offset and drives every animation from server time), `eligible` only while spinning (computed at READ time,
  so the preference reaches open rounds), names resolved from the bank, and `pack: {state, data, error, canRetry}`.
- **The live trail.** `POST /adventure/live` validates a frame (ids 8-64 chars, `anchorSeq` 1..2^53-1, a bounded frame
  counter, finite rotation, at most 32 `[x, y, t]` points with `|x|,|y| <= 3` and `0 <= t <= 600000`, axis enum),
  rate-limits it at 30 a second with its OWN `SlidingWindowRateLimiter` on the same authenticated identity key as drawing
  live, and relays it as the id-less SSE event `adventure_live` through the generalised `DrawingBroker`
  (`publish(frame, event)`; a frame carries its event name, drawing frames default to `drawing_live`, unchanged).
  Never stored, never logged (Inv 56).
- **The holiday pack** (`adventure_pack.py`). Entering `chosen` sets `pack = pending` (or `unavailable` when no
  researcher is configured) in the same transaction; the route then spawns `AdventurePackRunner.run_job` on the contained
  group (Inv 47). The job starts a hidden, unparented cmd chat-spawn run
  (`POST /api/chat-spawn/runs`: `caller: wixy-adventure-pack`, `claude-sonnet-5-5`, `effort: medium`, `bucket:
  subscription`, `timeout_secs: 1200`, `build_space: primary`, no `tag`, every file/shell/agent tool disallowed, `cwd` the
  empty non-git folder `<server storage dir>/adventure-research`, forward slashes), polls it every 10 s (the response
  NESTS the row under `run`; statuses `queued|running|completed|error|timeout|cancelled`) and reads `run.response_text`.
  The prompt names ONLY the bank destination (name, region, unit, coordinates) and demands one final JSON object in
  the pinned shape, in a warm friend-to-the-couple voice that never mentions its searches, with `travelAdvice` taken
  from the country's gov.uk page. `parse_pack` takes the last usable JSON object in the text and `sanitise_pack` validates
  and clips every string, keeps only `http(s)` URLs with a dotted host (at most 500 characters, no credentials), drops unknown
  keys and fails a pack with no sections; the canonical JSON is stored in `pack_json`. Limits: `CapacityLimiter(2)` runs
  in flight, spawns at least 5 s apart (cmd's parallel-spawn gotcha), give up after 25 minutes (cancelling the run), one
  retry for a cmd `error` in the first 150 s of a run; a spawn is never repeated once its answer might have been lost
  (`cmdchat._request(connect_errors_only=True)`). Failure text is short and generic ("The research didn't finish -
  try again"); cmd unreachable at the start is `unavailable`. Writes are compare-and-set on
  `(pack = 'pending' AND pack_run_id = <this run>)`, so a blue/green overlap stores a result once and a rejected or deleted
  round is left alone. **At startup** `AdventurePackRunner.resume` restarts the job for every `pending` round: with a run
  id it resumes polling that run, without one it starts a new run; with no researcher those rounds become `unavailable`.
- **Pictures in the pack** (spec §4.3a, decisions/00191). The research NAMES things and supplies no image
  link: every item keeps `url` (the venue's own site where it has one) and gains an optional `wikipedia`
  (an English Wikipedia article title, `clean_wikipedia_title`), and the pack gains `wikipedia` for the
  destination. Once the text pack lands `ready` (published at once), the SERVER finds and fetches the
  pictures — a viewer's device never contacts a third-party image host from a private chat. In the same
  write that stores a `ready` pack `finish_adventure_pack(pictures_pending=True)` sets `images = pending`;
  `AdventurePackRunner.run_job` then runs `AdventurePictureJob.run` (still a contained task, Inv 47,
  OUTSIDE the research slot), which plans the slots from the pack (`plan_pictures`: round-robin across
  dishes, sights, food, stay, culture, do by item position, the local dishes first; at most 6 dishes and
  20 other items), hunts through the finder
  (`WebPictureFinder`; `create_app(adventure_picture_finder=...)` is the seam), stages each JPEG at
  `uploads/<id>/assembled` and attaches them all in ONE transaction
  (`create_adventure_picture_attachments`, modelled on `create_wyr_image_attachments`) as ordinary private
  `photo` attachments on the ANCHOR message (ordinal = slot order), so renditions, signed URLs, quota and
  delete/wipe erasure (Inv 46) are the attachment machinery's. The attach is a compare-and-set on the
  round still being `chosen`/`banked` with its pack `ready` and `images = pending`: a rejected, deleted or
  already-finished round attaches nothing (the ids are journaled for cleanup, the staged files removed).
  `list_gallery` leaves them out like the would-you-rather pictures. `adv_rounds.images`
  (`none|pending|done|failed`) and `adv_rounds.pictures` (the slot map JSON) are part of the v20 DDL (amended
  in place — v20 was never deployed — and added by `_ensure_adventure_picture_columns` to a database that ran
  the earlier text). Sources per slot, in order: (1) the Wikipedia REST summary's lead image taken as its
  Commons file — the name is parsed from the thumb URL's path AFTER the two hash directories (never the last
  segment; a local enwiki upload is skipped) — and fetched as the Commons API's 1600 px THUMBNAIL (never an
  `upload.wikimedia.org` original: a file smaller than the thumbnail step is asked for again at the next
  standard step down), credited from `extmetadata` (Artist HTML stripped + licence); (2) the venue page's
  `og:image` / `twitter:image` (HTML <= 1 MB, 403/429 skipped quietly), credited to `og:site_name` or the host;
  (3) hero and sights only: a Commons file-namespace search (`filemime:image/jpeg`, short side >= 900, no
  map/flag/logo titles, landscape first). The hero is the destination article's lead plus search photos up to
  5 (cap 6); at most 22 pictures per pack — hero 6, local dishes 6, every other item 10; a file found twice (Commons title or content digest) is kept once —
  the destination's lead first, then the items in plan order — and a slot that lost it tries its own
  fallbacks. Every picture is checked (`prepare_picture`: `image/*` content type before the body is read,
  JPEG/PNG/WebP magic bytes, then the size the FILE'S OWN HEADER declares — PNG IHDR, the JPEG start-of-frame
  (two refused), the WebP VP8X canvas / VP8 / VP8L frame header — is read from the bytes and checked BEFORE
  `Image.open` (<= 16 MP, short side >= 480, aspect <= 3:1; libwebp allocates canvas buffers inside `open`),
  Pillow must agree with the header, one frame) and rebuilt, shrink-first, as a metadata-free sRGB JPEG of
  <= 1600 px (`processing.reencode_still_as_jpeg`: a JPEG decodes at reduced scale, everything is resized
  before the orientation / colour / flatten / metadata copies; the chat-upload `process_photo` is untouched).
  Decodes run ONE at a time; the measured worst case is ~280 MB transient (decisions/00191, Inv 44).
  The whole hunt gives up after 240 s and keeps what it has. **Fetching** is `livechat/safe_fetch.py`
  (`SafeFetcher`, Inv 56's SSRF rules) — nothing else fetches a URL the engine did not build. The view's
  `pack.images` is `"pending"` while the hunt runs or a stored picture is still processing, else `"done"`;
  `pack.pictures` is `{hero, items}` of `{thumbUrl, fullUrl, credit, page, caption}` built from the anchor's
  READY attachments (contracts.md). The round's `rev` moves as each picture becomes ready
  (`finish_attachment`), and the view reads the round and its attachments in one transaction. **Restarts and
  self-healing**: `AdventurePackRunner.resume` redoes the hunt for every round still `images = pending` (the
  attach is all-or-nothing); a shutdown mid-hunt leaves it pending; rejecting ends the wait (`failed`). A
  pending wait is never startup-only: `adv_rounds.images_started_at` / `images_tries` record the current hunt
  and a supervised loop (`livechat-adventure-pictures-watch`, Inv 47) re-claims, by compare-and-set
  (`claim_adventure_pictures`), any wait older than `JOB_BUDGET_S + 120 s` and hunts it again — the old side of
  a blue/green hand-off being stopped mid-hunt, or `fail_adventure_pictures` itself failing — and ends a round
  whose hunts keep dying after three tries. Third-party text (page `<meta>`, JSON, credits) is parsed in a
  thread, the page's bytes cut to 200 KB and decoded only with a web charset (`punycode`, `idna`, ... are read
  as UTF-8). A venue image tag on Wikimedia goes through the Commons thumbnail or is skipped.
- **Local food to try** (spec §4.3b, decisions/00191 addendum). The first section of a pack is `dishes` ("Local
  food to try": 4-6 signature dishes and drinks, each with `wikipedia` = the English article title OF THE DISH and
  no link); `food` is "Where to eat"; the sanitiser puts `dishes` first and a pack without it is valid. A dish's
  picture (`WebPictureFinder.wikipedia_picture(require_food=True)`, `dish_search_picture`, rules in
  `livechat/adventure_dishes.py`) is its article's lead image ONLY when the summary's description or first
  sentence reads as food, else a Commons search for `"<dish>"` then `<dish> <unit>` accepted ONLY when the file's
  title contains a significant accent-folded token of the dish (>= 4 letters) AND its Commons categories or
  description mention food (JPEG, short side >= 480, <= 3 downloads per dish); never an article's other images —
  "Buzara" is a genus of moths on English Wikipedia, and both checks reject its photos. A dish with no
  qualifying photo stays text-only. Keyed `dishes:<i>` in `pack.pictures.items`. Measured (Kotor, real services):
  9 of 12 dishes pictured, all correct.
  No picture finder (standalone, no researcher, no media pipeline, or a test that injected a researcher
  without a finder) means a pack has no pictures and `images` stays `none`.
- **Edition.** `create_app(adventure_researcher=...)` is the seam (plus `adventure_bank=`, `adventure_pack_timing=`
  and `adventure_picture_finder=`).
  The default is a `CmdAdventureResearcher` over the app's `CmdChatClient` on the fleet edition when the AI backend is
  cmd; otherwise none (standalone: `pack = unavailable` at once, Bank/Reject still work). The e2e fixture server wires
  one at the fake cmd, which answers every run with `fake_cmd.CANNED_ADVENTURE_PACK` after ~2 s.
- **Honest limits.** cmd keeps its own copy of each research run (the prompt — the bank destination — and the final
  answer) in its hidden ledger and transcript, which delete/wipe cannot reach (Inv 56, operator decision #2113). Live
  frames reach only streams on the same blue/green process (like live drawing). A pack still researching when its
  message is deleted costs the research it already spent (the job notices and cancels the run on its next poll).
### 23.1 The client half (`admin-ui/src/server/adventure/`; spec §3, §4.4, §5)

The pane, the card and the Holiday bank sit on the globe ENGINE (`world/land/physics/roulette/trail/camera/fastmap/imagery/
basemap/globe.ts`, spec §3) and the shared game frame (§20).

- **Modules.** `api.ts` (every call and every parser: nothing in the game trusts a shape; a pack link is kept only when it is
  http(s), a PICTURE only when its URL is on THIS origin), `model.ts` (the per-round view cache and the server clock), `live.ts`
  (the finger-trail sender and receiver), `scene.ts` (the picture and the words, derived from the view and the clock),
  `packView.ts` (the holiday-pack panel and the photo viewer), `adventureGame.ts` (the pane: DOM, frame loop, pointer input,
  calls), `adventureCard.ts` (the main-chat card), `holidayBank.ts` (the Holiday bank screen). `stream.ts` maps the
  `adventure_live` SSE event; `types.ts` gained the idle-lock reason `"adventureAnimating"`.
- **The model** (`createAdventureModel`). A message's `adventure` summary (`{state, pack, rev}`) only TRIGGERS a read of
  `GET /adventure/{seq}`; a mutation answers with the fresh view (`model.run` times it and applies it). A view is never replaced
  by an older one. A server that answers with something OLDER than its own summary is asked again on the retry ladder (2, 5, 15,
  30 s), never in a tight loop (a regression test pins it). A renewed unlock token re-reads every held view (the pack's picture
  URLs are signed). **The clock** (spec §4.4): every view carries `serverNow`; the model keeps `offset = serverNow − localNow`
  from the response with the SMALLEST round trip (a round trip over 5 s says nothing; an old best sample is let go after 10
  minutes so drift is followed) and `serverNowS()` is local time plus that offset.
- **The scene** (`AdventureScene`: no DOM, no timers; `update(nowMs)` returns the `GlobeFrame` and the `Hud`). Everything timed
  comes from stored SERVER timestamps, so two screens agree and a screen that opens the tab late jumps to the right point: a spin
  is `from + delta · easeOutCubic((now − at) / duration)`; the ripple, the dotted glide ("Nearest land: X") and the zoom to the
  candidate countries run from the end of the second spin; the country roulette from `country.rouletteAt`; the Stop that picked
  the country happened at `destination.rouletteAt − 3.5 s`, so the settle pulse and the flight to the places are timed from there.
  The one thing the server never stores is when the LAST Stop happened: the zoom to the place starts when this screen sees
  `chosen` (or when the person pressed Stop); a screen that opens later shows the place at once. Local state: the finger (the
  globe follows it, axis-locked), the spin THIS screen just made (it animates from the release, before the server answers; the
  lat spin's POST carries the landing `computeLanding` made at release), the Stop just pressed (the settle shows at once and the
  roulette freezes on the choice until the server answers), and the explorable map (drag, pinch/wheel, "Back to the place"; zoom-in
  floor `MIN_VIEW_RADIUS_DEG`, or `MIN_VIEW_RADIUS_TEXTURED_DEG` while imagery shows). Where a local timeline hands over to the
  server's (a watcher's live drag becoming the committed spin; a spin that lost a race) the displayed angle is BLENDED over
  `CATCHUP_MS` (400 ms), never jumped; the first sight of a round is not blended. Reduced motion: a spin shows at its end at once,
  camera moves cut, no ripple/glide, no trail. Whose turn: the starter spins sideways, then the other person than whoever moved
  last ("Your turn" / "<Name>'s turn"); nothing is ever refused for being the "wrong" person.
- **The pane** (`createAdventureGame`; tab "Adventure", `data-game="adventure"`, registered as `"adventure"`). Full screen. Title row (NO title text): **Yay** · **Nay** on the left while a place can be decided (Yay banks, aria "Yay: bank this trip"; Nay asks once, "Never show <name> again?" with *Never show again* / *Keep it* in the dock; contrast ≥ 4.5:1, ≥ 44 px, one line at 360 px with Options as a gear on a phone), then Options · Bank · New · ✕ on the right;
  one scrolling column (`.wx-srv-adv-scroll`) holding the stage (canvas, hint pill, toast, "Nearest land", the big lit name, "Back to the place") and the
  pack area — the column scrolls only once the pack is pending-with-panel (the map is a `clamp(220px, 42dvh, 460px)` block that scrolls away; `touch-action: pan-y` on the globe; "Preparing holiday pack…" with an elapsed timer and the
  stage at full size while it is pending; the Explore map toggle fills the column with the map and hands drags to it); the pinned action dock (the big coral **Stop**, the "Never show again?" question, Play again); the shared
  chat overlay (FAB + floating message) over the column's bottom corners. **Stop fires on the press** (what you saw lit is what you get; a click that follows a press within 700 ms is
  ignored). A spin POST is retried up to 3 times on a network failure (the same move is idempotent on the server), then taken back
  with a message and a re-read; a 409 says "Somebody else got there first." and re-reads; `exhausted` names the country; a 401 locks
  the chat. The Options sheet holds the shared "Include places the UK says not to travel to" switch (`GET/PUT /adventure/settings`,
  off by default, lists the units it governs) and the per-DEVICE **Map style** (Satellite / Atlas / Classic, `imagery.ts`, default
  Satellite; disabled with a plain note where there is no WebGL 2) with the imagery credit line. The sheet closes by Done or its
  backdrop, NEVER by Escape (the panic key; nothing in the game listens for it).
- **Where the pane lives.** `thread.ts` inserts the pane into the chat only while the game is open and removes it when it closes
  (`syncAdventurePane`, called from `applyGameLayout`): a chat that is not playing carries no canvas, WebGL layer or hidden
  controls (and `.wx-srv-game` stays one element, which the would-you-rather specs rely on). The canvas joins the stage when the
  pane is first shown; `reset()` (the game closing, a lock, a wipe) DESTROYS the renderer (its WebGL context and imagery texture)
  and the next opening builds a new one over the cached world.
- **The idle lock** (R7). `hooks.suspend("adventureAnimating")` is held ONLY while something moves on screen (a finger on the
  globe, a spin, the landing, a roulette, a settle, the arrival zoom) — never during the pack wait, which is minutes long — and a
  roulette left flickering holds it for at most `ROULETTE_SUSPEND_CAP_MS` (90 s): the lock is a privacy feature, a phone put down
  mid-roulette must still lock. It is released on another tab, on close, and on every lock/wipe. Every control and the stage carry
  `data-srv-gesture-boundary`.
- **The live trail** (`live.ts`, spec §3.5). The sender is `drawingLive.ts`'s pacing: one request in flight, at most one frame
  every 50 ms (20/s), at most 32 points a frame (each point travels with the rotation it was made at), a 429's Retry-After is
  waited out, a still finger re-sends every 2 s, every drag has its OWN id (`clientId`) and frame counter, and a drag ends with an
  `end` frame (a cancel sends one only if something already went out; a lock posts the owed `end` before the session goes). The
  receiver ignores its own ids, frames for another round or axis, frames for a spin the round no longer waits for
  (`waitingForSpin`), and stale frames; it keeps a 160 ms JITTER BUFFER (it shows the dragger's state as it was 160 ms ago,
  interpolating the rotation between frames and moving each finger point onto the fading stroke when the buffer reaches it,
  back-dated), so ~20 Hz unevenly arriving frames drive a smooth globe and a stroke that keeps the finger's own pace. A finished
  drag's last rotation is held (8 s) for the committed spin to take over; a silent finger is dropped after 5 s.
- **Local food to try** (spec §4.3b, operator 2026-10-28: "food is essential"; `packView.ts`). The pack's `dishes` section (items
  `{name, detail, wikipedia}`; pictures `pack.pictures.items["dishes:0".."dishes:5"]`) is drawn straight after the hero carousel and
  the summary as a photo-forward grid, wherever the section sits in the list and exactly once: two columns on a phone, three from
  720 px; each dish is a square photo (the `thumbUrl`), its name and one line of detail. A dish with no photo — the server leaves a
  dish text-only when nothing qualifies, a wrong photo being worse than none — is a text tile in the same grid (🍽 and its description
  on the pane's own gradient); while `images` is `pending` a dish without a photo shimmers instead; a photo that will not load
  becomes the text tile. A tap opens the SAME full-screen viewer as the other photos, on that dish: the photo (the `fullUrl`) or, for a
  dish with none, a tile, then the dish's name, its WHOLE description and the photo's credit + source link, with Next/Previous/swipe
  walking every dish of the pack (photo or not) and wrapping. The viewer's layout is a column (photo above, words below in a
  scrolling area), so a 400-character description never pushes the controls off a 360 px phone. The `food` section is now "Where to
  eat" (the client retitles it whatever the pack calls it). A pack with no `dishes` section is still valid and shows none of this.
  `api.ts`'s `firstDishPicture(pack)` (the lowest-indexed dish with a photo — never a hero or another section's picture) feeds the
  card.
- **The card** (`adventureCard.ts`): a column of pictures beside the words — the first dish photo (96×72, once the pack has one; the
  food is the first thing to see), then a 96×72 map of the country (d3 orthographic over the unit's `detail` shape, widened to hold a
  far destination) with the destination dot once known — one line of status per state (text first; the pictures appear when
  they have loaded; a dish photo that will not load simply disappears), and Play / Open. **The Holiday bank** (`holidayBank.ts`, `GET /adventure/bank`): a full-height screen like Links/Gallery
  (under the header, closed by every lock and wipe), newest first; a tap closes it and opens that trip — `thread.ts`
  `openAdventureTrip` first pages older history in until the trip's message is loaded (a trip may be months back), so its card and
  its whole chat are there.
- **Wiring** (`thread.ts`): the ⋯ menu's *Adventure Time — Spin the globe, find your next holiday* (after Would you rather?) and
  *Holiday bank — Places you've saved*; `addAdventure` (the starter lands in the tab; `syncGames` OFFERS the other person a dot);
  `message_updated` with `adventure` patches the card in place and re-reads the view; `adventure_live` frames go to the pane;
  `gameLabelFor(anchorSeq, wyrRefKind)` tags a game-chat message "Adventure" or "WYR" in the main chat (`.wx-srv-bubble-gametag`,
  `data-game`; the server's `wyrRefKind` wins, the loaded anchor is the fallback, "WYR" the last resort); every send path still
  spreads `gameTabs.chatTarget()` as `wyrSeq`. Facts the pane keeps in step with what it draws (a canvas has no DOM to assert on, so
  e2e reads them): `data-state`, `data-phase`, `data-lit`, `data-landing-unit`, `data-country`, `data-place`, `data-pack-state`,
  `data-remote`, `data-map`.
- **Files.** `admin-ui/src/server/adventure/{api,model,live,scene,packView,adventureGame,adventureCard,holidayBank}.ts`; tests
  `admin-ui/tests/adventure/{api,model,live,scene,packView,card,bank,pane}.test.ts` (+ `adventureFixtures.ts`),
  `admin-ui/tests/serverAdventureThread.test.ts`, `serverGameTabs.test.ts` (the one-game rule) and
  `e2e/tests/server-adventure.spec.ts`.

### 23.2 The server half's tests

- **Tests.** `test_livechat_adventure.py`, `test_routes_livechat_adventure.py`, `test_livechat_adventure_live.py`,
  `test_livechat_adventure_pack.py`, `test_adventure_bank_loader.py` + `test_adventure_bank.py` (+ the shared helpers in `adventure_testkit.py` and the
  chat-spawn endpoints in `fake_cmd.py`), and for the pictures `test_livechat_safe_fetch.py`,
  `test_livechat_adventure_pictures.py`, `test_livechat_adventure_pictures_job.py` (+ `fake_web.py`,
  `fake_open_web.py`) — see [testing.md](testing.md).
- **The PUBLIC version of this game** (an open URL, single player, browser-only bank, a shared per-destination pack cache
  in its own database) is [adventure-public.md](adventure-public.md) (Inv 61). It reuses this section's prompt, parser,
  sanitiser, picture finder and job discipline unchanged and touches none of the private game's data or behaviour.

### 23.3 The public client (workspace 00065; spec `spec/adventure-public/README.md` §2.4, Inv 61)

The same production pane, played alone on `adventure.cinnamons.uk`. Source `admin-ui/src/public/`, a second esbuild entry
(`main.ts` -> `wixy_server/static/adventure-public/app.js`, `app.css` -> `app.css`, with maps; committed like the admin bundle and under
the same CI drift check). It talks to nothing private: the only requests are `GET /api/bank`, `GET|POST /api/pack/{code}` and static assets.

- **The page shell** (the server's, not this repo's client): `<div id="adventure-public-root">` and
  `<script type="application/json" id="adventure-public-boot">{"code": string|null, "origin": "https://adventure.cinnamons.uk",
  "assets": {"world": url, "satellite": url, "atlas": url}}</script>`, loading `app.css` and `app.js`. `code` is the place a `/d/<code>` page was
  served for; `origin` is what short links are made on; the three asset URLs must be a path or on `origin` (`boot.ts` refuses others). The world
  map and the two map pictures are the SAME files the admin build copies into `static/admin/` (`adventure-world.json`,
  `adventure-satellite.webp`, `adventure-atlas.webp`); the shell serves them under whatever fingerprinted URLs it puts in the boot JSON
  (`imagery.setTextureUrls` and `loadWorld({url})` are the seams).
- **The pane's optional dependencies** (`adventureGame.ts`): `tabs`, `float`, `hooks`, `roundMessage`, `partner` and the api's `postLive`
  are optional. Without `tabs` the pane is STANDALONE: `open(seq)` shows it, `refresh()` redraws it (the host calls it when the model
  changes), there is no close button and no chat overlay, `data-solo="1"`, the scene says no "Your turn" / "Their turn" (`SceneDeps.solo`), and
  the live trail is a quiet no-op. New optional deps: `shareLink(view)` (a Copy link action, and Share where `navigator.share` exists, in the
  title row once a place is chosen: `shareLink.ts`) and `forgetEverything()` (Options gains an inline-confirm "Forget everything on this device").
  `PackView.notice` replaces the pending line ("Lots of people are exploring right now..."). The private Server chat passes every dependency as
  before and `tests/adventure/*` run unedited. The Holiday bank has a data-source seam (`source`, `openPlace`, `shareLink`) beside the
  default `GET /adventure/bank`.
- **`localBackend.ts`** is the server's round state machine (`spin_lng -> spin_lat -> country -> destination -> chosen -> banked|rejected`;
  idempotent repeated moves, `bad_state`, `too_early` with the 1 s tolerance, `invalid` bounds, `exhausted`, one-place-left skips to `chosen`,
  `eligible` recomputed at read time) over one round in memory, answering the pane's calls with `AdventureView`s (`serverNow` = the local clock,
  seeds = random uint32, `country.rouletteAt = at + duration + 5`, `destination.rouletteAt = now + 3.5`). Its model is the pane's real
  `createAdventureModel`. The pack: `GET /api/pack/{code}` on `chosen`; `none` or a retryable `failed` -> one `POST`; poll every 5 s while the
  pack or its pictures are pending; a 429 shows the wait line and keeps polling the GET (asking again after `Retry-After`); Try again is a POST;
  Nay stops the wait. A **deep link** (`openPlace(code)`) builds the round directly in `chosen` (landing = the place's point in its own
  unit, no spins or roulettes; the scene's "late joiner sees the place at once" path draws it).
- **`bank.ts`** parses `GET /api/bank` and is the TS port of `AdventureBank` (`top_destinations` with the 40 km spacing and shortfall fill,
  `remaining`, `is_playable`, `eligible_units`, `advised_units`). `tests/public/topDestinations.golden.json` is generated from the REAL Python
  bank by `tests/public/gen_golden.py` (`PYTHONPATH=. python admin-ui/tests/public/gen_golden.py`) and `bank.test.ts` pins the port to it exactly
  (it also fails, saying so, when the committed file was made from a different `adventure_destinations.json`). Regenerate it whenever the bank file
  or `adventure_bank.py` changes.
- **`memory.ts`**: `localStorage` `advPublic.v1.banked` (`[{code, destinationId, unitId, at}]`), `advPublic.v1.rejected` (destination ids),
  `advPublic.v1.settings` (`{includeAdvised}`); blocked, full or corrupt storage degrades to this visit without throwing. Names are never stored (resolved
  from the public bank at read time; a banked id no longer in the bank shows greyed "No longer on the map"). Banking a place that is already banked changes nothing (its date and its place in the list stay). The map style stays the game's own
  per-device `wixy.adventure.mapStyle`.
- **`app.ts`**: `/` starts a game; `/d/<code>` shows the place at once; choosing a place puts its link in the address bar (`replaceState`), a
  Holiday bank tap opens a place in-page (`pushState`), New / Play again / Spin the globe go to `/` (`pushState`), Back and Forward replay the History
  API; an unknown code shows "That place isn't on the map any more" with Spin the globe. `route.ts` mirrors the server's `codes.is_code` exactly (lower case, the 32-character alphabet, 6 to 40 long, no trailing slash): any `/d/...` address that is not exactly a code (upper case, trailing slash, too short) is that same "not on the map" page, never a fresh game started at that address. `app.css` imports the private chat's stylesheet (so the pane,
  the pack and the bank screen can never look different) and adds the page frame and the public-only parts.
- **Tests** `admin-ui/tests/public/*.test.ts` (+ `publicFixtures.ts`, the golden file and its generator).

## 24. Cookout: the two-player cooking game (workspace 00058; spec `spec/server-chat/09-cookout.md`, decisions/00199, Inv 57)

The header's ... menu has **Cookout**: the two of them take turns picking ingredients into one shared basket — five
picks each, ten in all. Every turn the server shows **two contrasting ingredients** from a static bank of about 3,500;
the player picks one, or says "neither" and is dealt a fresh pair, twice at most (three pairs, then a pick is forced).
When the tenth pick lands an AI invents **three dishes** that use as many of the ten as it can plus a few cupboard
staples, a picture of each is drawn on the hub's ComfyUI, and either player can tap **Bank this** on a dish to have its
full recipe written and kept in the shared **Recipe book**. A game starts **Open** (both see everything) or **Blind**
(neither sees the other's offers or picks until the end). Like Adventure Time, the round is anchored to a message, so
it streams as ordinary `message_updated` events and dies with its message. The panel's reasoning and the minority
positions taken are in [decisions/00199](../../decisions/00199-server-chat-cookout/decision.md); the panel's ruling is
`triad/cookout/ruling.md`.

- **Modules.** `livechat/cookout_bank.py` (strict loader, the draw, the contraband scanner),
  `livechat/cookout_ingredients.json` (the bank), `tooling/cookout/validate_bank.py` (the offline validator;
  `build_bank.py`, `normalise_names.py` and `src/*.txt` are the authoring tools that produced the bank),
  `livechat/cookout_game.py` (the wire shapes, `slot_of`, the blind redaction, `NullCookoutRunner`),
  `routes_livechat_cookout.py` (the routes), the store methods in `livechat/store.py`, `livechat/cookout_ai.py` (the
  concepts and recipe jobs: prompts, parse and validation, the runner), `livechat/cookout_images.py` (the picture
  job and scratch folder) over `ComfyImageGenerator.generate_many` in `livechat/wyr_images.py`, and the chat-spawn
  calls in `cmdchat.py` (the ONE chokepoint to cmd, Inv 13).
- **Game modes (schema v22, decisions/00203).** `cookout_rounds.mode` (default `'classic'`, no CHECK) selects a plan from
  `livechat/cookout_modes.py`; `toastie` places starters by kind (bread turn 1, filling turn 2) and draws fillings with
  `candidates`/`facet="family"`. Creation of a non-Classic round needs `WIXY_COOKOUT_MODES` (else 503 `game_unavailable`);
  `tooling/cookout/activate_modes.py` enables it only when every spec 09c 5.6 check passes. Unknown-mode rounds are read-only (409
  `bad_state`), skipped by background SQL, and never block a new game.
- **Storage** (schema v21, additive; v20 is deployed and never edited — `test_livechat_cookout.py` migrates a genuine v20
  database, `fixtures/livechat_v20.db`). Three tables, all keyed to the anchor message with `ON DELETE CASCADE`
  (a wipe also deletes them explicitly, the Inv 54 pattern):
  - `cookout_rounds` — one row per round: `state` (`picking|finished|abandoned`), `blind`, the two seats
    (`player{1,2}_{key,name,email}`), `role_schedule` (the shuffled five-role order, below), the concepts job
    (`concepts` = `none|pending|ready|failed|unavailable`, `concepts_run_id`, `concepts_json`, `concepts_error`,
    `concepts_started_at`, `concepts_tries`, `concepts_deadline_at`), the pictures (`images` =
    `none|pending|done|failed`, `pictures` = slot map `{"a"|"b"|"c": attachment id}`, `images_started_at`,
    `images_tries`, `images_deadline_at`, `images_generation`) and `rev`.
  - `cookout_turns` — one row per turn drawn: `offers` (every pair the turn has been dealt, each ingredient an
    **immutable snapshot** `{id,name,category,emoji,family,blurb}` so a later bank edit never rewrites history),
    `choice_id`, `skip_move_ids`, `pick_move_id`.
  - `cookout_recipes` — one row per concept the players have tapped **Bank this** on (`concept_id` `a|b|c`): `state`
    (`pending|banked|failed|unavailable`), `run_id`, `recipe_json`, `error`, `requested_by`, `bank_move_id`,
    `started_at`, `tries`, `deadline_at`, `banked_at`. The Recipe book is DERIVED from `state = 'banked'` (index
    `idx_cookout_recipes_banked`); there is no second "saved recipes" table, so deleting the round's message
    removes its recipes from the book.

  The game chat reuses `wyr_chat` (`create_message(wyr_anchor_seq=)` accepts a Cookout anchor; `wyrRefKind =
  "cookout"`); `Message.cookout = {state, blind, pickedCount, concepts, bankedCount, rev}` is joined at read time and
  carries **no ingredient or recipe data**.
- **State machine.** `picking` (turns 1..10) `-turn-10 pick->` `finished`; `picking -new game | End game->
  abandoned`; a `finished` round is never abandoned. Creating a round binds the starter to slot 1, shuffles the
  role schedule and deals **turn 1's first pair at once** (no lobby). Slot 2 is bound only by an explicit **Join**
  (`POST /join`; the pane shows it to anyone who is not slot 1) — **a seat is never bound by a first move**. Turn 2's
  pair is not dealt until slot 2 exists: if slot 1 finishes turn 1 first, the round waits at `turn = 2`
  (`current.waitingForJoin`, `options = null`) and the Join transaction deals the pair. Odd turns are slot 1's, even
  turns slot 2's; any other caller gets 409 `not_your_turn` (a bound player) or `not_player`. Each turn starts at
  `offer = 0` with two skips; `skip` appends a freshly dealt pair to `offers` (`offer` 1, then 2); the third pair
  allows no skip (409 `skip_exhausted`); unused skips never carry. `pick` stores `choice_id` (it must be one of the
  two ids in `offers[offer]`) and deals the next turn, or on turn 10 sets `state = finished` and `concepts = pending`
  (`unavailable` when no runner), stamping `concepts_started_at/tries/deadline_at`, and the route then starts the
  concepts job. Every mutation runs in ONE `store._write_txn()` (`BEGIN IMMEDIATE`) with the clock sampled after the
  lock (decisions/00186) and `notifier.publish()` after the commit, so two phones racing resolve at the database
  lock: the first applicable move wins, the loser gets 409 `bad_state`.
- **Idempotency** (no global expected-revision). `POST /cookout` is idempotent on `clientId`; `skip`/`pick` carry
  `{moveId, turn, offer}` — the SAME `moveId` replayed is 200 with the unchanged view and no event, a DIFFERENT move
  whose `turn`/`offer` is no longer current is 409 `bad_state`; `join` by the already-bound slot 2 is 200; `bank`
  carries a `moveId` and is a 200 no-op while that concept is already `pending` or `banked`; the three retries are 200
  no-ops while their target is already `pending`.
- **Seat identity** is the would-you-rather rule (`cookout_game.slot_of` over `reactor_key(name)` + the verified
  Access email when BOTH sides have one; mismatched emails read as nobody), NOT a new cookie. Honest limit: under a
  shared sign-in (or no email, local dev) someone who types the partner's name can read the partner's blind state.
  Blind mode is a no-peeking party feature between two people who share a private chat, not a security boundary
  (Inv 57, the same limit as Inv 54). Every route calls `require_server_token` FIRST; the `sender`/`?as=` name is never
  a credential.
- **The draw** (`CookoutBank.draw_pair`). The round stores a shuffled order of `[base, protein, produce, produce,
  accent]` (`secrets.SystemRandom`); turn `t` uses `role_schedule[(t-1)//2]`, so the two players get the same five roles
  and a skip keeps its turn's role. A pair is two ingredients of that role with **different categories and different
  families**, **at least one `everyday`**, never repeating an id already offered in the round and never offering a
  family already *picked* by either player; other already-offered families are avoided when possible (relaxed before
  anything hard is). Within the constraints the category least shown to THIS player is preferred; the guaranteed-
  everyday side is chosen among everyday entries, the other by rarity weights `everyday 8 : uncommon 3 : exotic 1`,
  and the two are coin-swapped so position tells nothing. No pair possible at all is 409 `exhausted` (nothing charged).
  No memory across rounds.
- **The bank** (`cookout_ingredients.json`, 3,491 ingredients, 15 categories with an emoji each). Each entry has a
  permanent id, name, up to four aliases, category, role, family, rarity and a one-line blurb; no dietary or
  allergen claims. `tooling/cookout/validate_bank.py` (run by `test_cookout_bank.py`) checks size 2,500–4,000,
  schema and slug rules, unique normalised names/aliases, no category over 25 %, per-role depth, the operator's
  named examples, the staples contract and 500 simulated maximum-skip rounds asserting every emitted pair obeys the
  draw's hard rules. The **eight cupboard staples** are `water`, `salt`, `black-pepper` (free, never offered) and
  `butter`, `plain-flour`, `cooking-oil`, `granulated-sugar`, `milk` (also ordinary pickable entries); a concept
  may add at most four unpicked non-seasoning staples. Eggs, garlic, onion, lemon, stock, soy, vinegar, cream and
  cheese are deliberately NOT staples. `stopWords` (generic cooking words such as `bread`, `sauce`, `pan`) never
  contains a staple food name. `culinaryWords` (round 2: ordinary cooking language such as `crisp`, `juices`,
  `gravy`, `starch`, `stock`, `broth`) are never read as a food at all; the validator refuses a staple word, a stop
  word or any ingredient's own exact name there.
  Deliberate allowances of the prose scan (round 2): a picked generic pasta (a name ending in `pasta`, e.g. lentil
  pasta) also allows the shapes in `PASTA_SHAPE_FAMILIES` (penne, fusilli, ...); an ingredient whose FAMILY is that of a
  used pick is allowed (so "omelette" passes when an egg custard, family egg dish, is picked - the long-standing
  family exemption); and `BARE_ONLY_WORDS` (`fish` for a fish pick, `sage`/`onion` for stuffing mix) are allowed only as
  a lone word, never inside a longer food span such as "fish sauce" or "onion rings".
  **The one rule for a multi-word bank product the chef names (round 2 audit F4, decisions/00204).** No word of a
  span is ever dropped before it is judged. A multi-word bank product that is not a used pick passes only as (A) the
  pick's own name written short: an order-preserving run of ONE pick or declared-staple name that may skip only
  modifier words, holds the name's head noun (`_name_heads`: its last word, looking through pack words like
  `pot`/`pouch` and cut words like `powder`/`breast`/`dough`; names led by sea/bone/water/chocolate have none) and may
  end in `ring(s)`; (B) an entry of the curated `byproducts` list in the bank JSON, every source of which the dish
  supplies (`{"mushroom sauce": ["mushroom"], "garlic butter": ["garlic", "butter"]}`; a source is a pick-run, or the
  first word of a used meat/fish pick); (C) the same-family exemption (e.g. "omelette" with an egg custard picked); or
  (D) a shape of a generic picked pasta. A one-word span passes if it is a head noun of a pick or a declared staple.
  `byproducts` is validated at load (`CookoutBankError` naming the entry): at most 250 entries; the key resolves to a
  bank ingredient that is not a staple and ends in a `BYPRODUCT_HEADS` word (sauce, stock, broth, gravy, jus, juice,
  fat, glaze, puree, coulis, compote, salsa, pesto, syrup, jam, jelly, curd, dressing, marinade, paste, butter, oil,
  sugar, mayonnaise, yoghurt - never cream, water, wrap, bake, pie, mix, granules, flour, milk, salt, vinegar, spread,
  crisps, soup, starch, meal); each source is a contiguous phrase of the key (or one of sugar/butter/egg/milk/oil, the
  kitchen co-ingredients) with a non-modifier word that some bank name supplies; a carrier head (butter, oil, sugar,
  mayonnaise, yoghurt) must be among the sources. Curation rule: a cook makes it in the kitchen from its sources (plus
  water, salt, pepper, pan liquids) by cooking, juicing, rendering, puréeing, reducing, infusing or mixing; sauces
  named after what they are served with, bottled/fermented/branded condiments, pressed or milled products (nut oils,
  nut butters, flours, starches, date/palm/icing sugar) and bottled blends are NOT listed. The list lives in
  `tooling/cookout/src/byproducts.json` (copied into the bank by `build_bank.py`); `tooling/cookout/byproducts.py`
  prints the generator's candidates and the diff against it. `find_contraband_ingredients(..., reasons=[...])` records
  why each span passed (`pick`, `covered-word`, `pick-run(N)`, `byproduct(key, by)`, `family`, `pasta-shape`,
  `ring-shape`); `tooling/cookout/f4_differential.py` classes a differential by those reasons and runs the full
  invariant sweep (every multi-word bank name x every pick of another family must be flagged unless one of A-D).
  Reports: `triad/cookout/r2/f4-differential.md`, `f4-trial.md`.
- **Blind redaction** (`cookout_view_json`, in Python before serialisation). In Blind mode while `picking`: the
  partner's `picks` are `null` (only `pickCount`); `current.role/options/offerIndex/skipsRemaining` are filled only
  for the viewer whose turn it is (everyone else, a non-player included, sees only `turn`, `player`,
  `waitingForJoin`); `history` holds only the viewer's OWN turns. `revealed` is true for Open rounds and for a Blind
  round exactly when `state == 'finished'` — then all ten picks are shown to both, but the partner's skipped and
  unchosen pairs **stay hidden forever** (`history` keeps filtering to the viewer's turns). An `abandoned` Blind round
  never reveals (the predicate is `== 'finished'`, never `!= 'picking'`). EVERY response that carries a view — a
  mutation's included — is filtered for its caller and sent `Cache-Control: no-store`; `Message.cookout` and SSE
  events carry no ingredient data, so a client learns only that the round changed and re-fetches its own view.
- **The three dishes** (`cookout_ai.py`, `CmdCookoutRunner`). When the tenth pick lands the route calls
  `runner.start_concepts` on the contained group (Inv 47). ONE hidden cmd chat-spawn run
  (`caller: wixy-cookout-concepts`, `claude-sonnet-5-5`, `effort: medium`, `bucket: subscription`, `timeout_secs: 300`,
  every tool disallowed including web search/fetch, `cwd` the empty non-git folder `<server storage dir>/cookout-jobs`)
  gets the ten picked records **sorted by id** (so pick order and who picked what are stripped) and the eight
  staples — `id`, `name`, `category`, `blurb` only, never a player name, email, message or any chat detail
  (Inv 57). It answers with exact ids; the server resolves names. `parse_concepts` is deterministic Python:
  exactly three concepts `a|b|c` with distinct titles; every picked/staple id legal (an unknown id rejects the whole
  candidate); `omitted` is the exact complement of `pickedIngredientIds` with a reason each; at most four
  non-seasoning staples; **each concept uses ≥ 7 of the ten, at least one ≥ 8, and the union covers all ten**; three
  distinct `(dishType, technique)` pairs and at least two dish types. Then the **lexical contraband scan** reads
  every prose field against the bank's names and aliases: *pass 1* rejects any bank food that is not one of the
  concept's used picks (or their family), a free seasoning, a declared staple, a stop word or a culinary word. The scan
  is **high-precision** (round 2): a span built only from words of the used picks'/declared staples' names and aliases
  plus stop/culinary words is a cook's shorthand and passes (`oil` for vegetable oil, `onion` for dried onion granules,
  `mushroom sauce` from dried mushrooms), while a distinct unpicked food (mango, salmon, cheese, `mango chutney`)
  still fails. `omitted[].reason` is an explanation, never scanned as consumption (only the forbidden-id check
  applies); *pass 2* is never softened by stop words or families and rejects any
  mention of an omitted basket item or of an undeclared non-seasoning staple in the consumption prose. Both passes
  tokenise once and judge the **longest whole-token span first**, so "peanut butter" is not read as "butter" when
  peanut butter is a pick — but "peanut butter with extra butter" fails. A violation triggers up to `MAX_REPAIRS` (3)
  repair runs (same deadline), each fed the exact violations; the last failure ends the round's `concepts` as `failed`
  (retryable). There is NO second LLM checker — the bank is the food dictionary, which makes the scan reproducible
  and testable. **Honest limit:** a food that is not in the bank can slip through prose.
- **Pictures** (`cookout_images.py`, `CookoutPictureJob`). Text first: when `concepts` goes `ready` it is published at
  once, and in the same write `images` becomes `pending` (`images_generation` +1, `images_tries = 1`,
  `images_deadline_at = now + 600`) when ComfyUI is configured; otherwise `images` stays `none`. The job builds a
  deterministic server-side prompt (`IMAGE_PROMPT_TEMPLATE`: a photorealistic photograph of the dish's title made
  from its resolved ingredient names, no people, no text), takes `wyr_image_limiter` (`CapacityLimiter(1)`) and
  raises `WyrDemand.count` so the would-you-rather background fill yields, then calls
  `ComfyImageGenerator.generate_many(prompts)` — **one ComfyUI graph with one to three sampling chains sharing one
  model load** (`generate_pair` is a thin wrapper, would-you-rather unchanged; the `wyr_` file prefix is reused, so the
  existing sweeper owns Cookout's ComfyUI leftovers too, Inv 54). Each attempt downloads into its own random
  directory `<server dir>/cookout-tmp/<token>/` removed in `finally` (success, partial or total failure, a lost claim,
  deletion, cancellation). `clear_cookout_scratch(paths, max_age_s=900)` also runs at startup and on the supervised 60 s
  sweep, removing entries older than 900 s (a younger one may belong to the older side of a blue/green overlap).
  **Fencing**: `claim_cookout_pictures` bumps the monotonic `images_generation`; `store_cookout_pictures` and
  `fail_cookout_pictures` take `expected_generation` and require the live row at `finished` + `concepts = ready` +
  `images = pending` + that generation, so a late or superseded attempt returns `False`, attaches nothing and cannot
  overwrite a newer one's slots. **Partial success is kept**: each finished image becomes an ordinary private `photo`
  attachment on the anchor (excluded from the Gallery, bumping `rev` as it becomes `ready`), merged into `pictures`
  without disturbing slots already there; all three present is `done`, a missing slot leaves `images = failed` and
  `POST /pictures/retry` regenerates only the missing slots. A wait whose process died self-heals: the supervised
  sweep re-claims any `pending` wait older than 660 s (`MAX_PICTURE_TRIES = 3`, then `failed`).
- **Bank this** (`caller: wixy-cookout-recipe`, same model/effort, all tools disallowed). `POST …/concepts/{id}/bank`
  writes/updates the `cookout_recipes` row `pending` (`unavailable` when no runner) and starts a run whose prompt is the
  concept (title, vibe, dish type, technique, description) and its **frozen manifest** — the concept's ingredient and
  staple ids, plus water, salt and pepper. `parse_recipe` requires `serves = 2`, `prepMinutes 0..240`,
  `cookMinutes 0..480` (the server computes `totalMinutes`, 1..720), 1..24 unique ingredient lines covering the whole
  manifest and adding nothing but free seasonings, each with a quantity (≤ 80 chars) and note (≤ 120), 2..20 steps
  (≤ 600 chars, optional minutes, `uses` ⊆ the recipe's ingredients, every ingredient used by some step) and ≤ 4 tips,
  then both contraband passes over quantity, note, steps and tips; up to three repair runs. **The row becomes `banked` only
  when a valid full recipe is stored** (compare-and-set on `state = 'pending' AND run_id = ?`), and only banked
  rows appear in `GET /cookout/bank`. Each concept is independently bankable by either player; a failed or
  unavailable save is retried on its card (`…/recipe/retry`).
- **Job mechanics** (shared by both runs; modelled on `adventure_pack.py`). The run id is persisted immediately after
  the spawn; a restart resumes polling a known run id (`CmdCookoutRunner.resume`) or starts afresh; every completion is
  a compare-and-set on `(state = 'pending' AND run_id = <this run>)`, so a blue/green overlap stores a result once
  and a deleted or retried round is left alone. `CookoutTiming` defaults: poll 10 s, `CapacityLimiter(2)` runs in
  flight, spawns ≥ 5 s apart (cmd's parallel-spawn gotcha), give up after 900 s (cancelling the run), one early retry
  for a cmd `error` in the first 150 s, supervised sweep every 60 s that also restarts orphaned `pending` rows
  (contained tasks, Inv 47). Failure text is short and generic ("The chef couldn't come up with
  dishes this time. Try again.", "The recipe didn't finish. Try again."). **Manual retries** are one `_write_txn`
  each: concepts retry needs `finished` + `concepts in (failed, unavailable-with-a-runner)` and resets the concepts job
  AND the image fields (`images_generation` +1, pictures cleared); pictures retry needs `concepts = ready`, a missing
  slot and `images != pending` and keeps existing pictures; recipe retry needs `concepts = ready` and that recipe
  `failed|unavailable`. A retry while already `pending` is a 200 no-op.
- **Standalone edition** (`WIXY_EDITION=standalone`, spec/independence/05): the game is fully playable — drafting,
  the reveal — but `concepts` and any bank request are `unavailable` immediately, `images` stays `none`, and there is
  no fallback; the cmd path is never contacted. A server created without a runner (`create_app(cookout_runner=None)`)
  gets `NullCookoutRunner`, with the same behaviour. A missing or empty bank makes `POST /cookout` and every move 503
  `game_unavailable`. There are **no Cookout-specific environment variables**: the AI runner uses the existing cmd
  settings and the pictures use the existing ComfyUI settings shared with would-you-rather (see
  [runbook.md](runbook.md)). `build_cookout_runner(...)` in `cookout_ai.py` builds the runner `create_app` is given
  (`cookout_runner=`), cmd-backed when a cmd client exists, with a picture job only when ComfyUI is configured.
- **Restarts.** `resume` + `supervise` are started from the app lifespan beside the Adventure pack runner: pending
  concepts and recipes resume, pending picture waits are redone, stale scratch is cleared. Deleting a message or a
  wipe cancels nothing explicitly; the compare-and-set finds no pending row and the job drops its work and its scratch.
- **The client** (spec §5; `admin-ui/src/server/cookout/`). `gameTabs.ts` `GameKey` gains `"cookout"` — the bottom bar
  holds **Chat** plus the ONE open game tab, and opening or offering Cookout replaces an open would-you-rather or
  Adventure tab (and vice versa); the shared `itemChat.ts` mini chat strip and pop-up (tagged "Cookout" by
  `gameLabelFor` in `thread.ts`) reuse the `wyrSeq`/`wyrRef`/`wyrRefKind = "cookout"` contract. The `...` menu in
  `thread.ts` gains **Cookout** (a small start sheet: Open mode / Blind mode) and **Recipe book**. Modules: `api.ts`
  (defensive parsers + REST), `model.ts` (per-round view cache, monotonic-`rev` guard, exponential poll backoff while
  `concepts`, `images` or any `recipes[id]` is `pending`), `cookoutGame.ts` (the pane), `startSheet.ts` (the Open / Blind start sheet), `cookoutCard.ts`
  (the main-chat card on the anchor message), `recipeBook.ts` (the full-height Recipe book, the Holiday-bank pattern,
  closed on lock/wipe; tapping an entry opens that round at that dish). The pane, top to bottom: a basket of ten slot
  pills and a turn banner (and **Join Cookout** for a non-player), the two ingredient cards with **Pick this** and the
  skip button ("Neither — deal 2 new options (2 skips left)" … "Final pair — pick one of the two above"), a covered
  "secret turn" card with zero ingredient strings in the DOM when Blind hides the partner's turn, the basket tray (the
  partner's picks as locked cards until the reveal), then once finished the three dish cards — picture header
  (shimmering plate while pending, **Retry picture** when missing), title, vibe, ingredient chips, omitted notes — each
  with **Bank this** → "Writing recipe…" → "Banked ✓ — View full recipe" (serves, times, quantities, numbered steps,
  tips). **End game** is in the header. Gesture boundaries, Escape as the panic key and no idle-lock suspension during
  the AI/ComfyUI waits are unchanged (Inv 43/55).
- **Tests.** `test_cookout_bank.py`, `test_livechat_cookout.py`, `test_routes_livechat_cookout.py`,
  `test_livechat_cookout_ai.py`, `test_livechat_cookout_images.py` (+ the Cookout answers in `fake_cmd.py`), the
  vitest suites under `admin-ui/tests/cookout/`, and `e2e/tests/server-cookout.spec.ts` — see [testing.md](testing.md).

### 24.1 Cookout twists (spec `spec/server-chat/09a-cookout-twists.md`, decisions/00200, Inv 57)

Twelve optional twists sit on top of the core game. **A round that uses none of them behaves exactly like §24**: same
states, same draws, same prompts (the prompt builders emit no twist text at all), new view fields at their "off"
values. The twist columns were folded into the then-undeployed `_SCHEMA_V21_COOKOUT`, so the single v20 → v21 migration
builds the final twist shape. v21 is now deployed and never edited: the game modes of §24.2/§24.4 are the separate, additive
schema v24 (`cookout_rounds.mode`).

| # | Twist | Where it lives |
|---|---|---|
| T1 | **Rescue swap** — once per round, after the dishes appear, one player sends a basket ingredient back, the partner picks its replacement from two, the chef makes three new dishes | in-game, chef stage |
| T2 | **Dinner vote** — each secretly taps the dish they would eat tonight; both are revealed together | in-game, chef stage |
| T3 | **Chef's style** — one of eight fixed styles, or a server-side spin | start sheet |
| T4 | **We cooked it!** — mark a banked recipe cooked, two 1-5 ratings, link a real photo from the round's mini chat | banked recipe |
| T5 | **Wildcard cloche** — after the tenth pick, optionally lift a lid for a surprise eleventh ingredient | start sheet + gate |
| T6 | **Fridge raid** — start with one ingredient found by search as Turn 1 | start sheet |
| T7 | **Kitchen challenge** — `one-pan`, `no-oven`, `thirty-minutes`, `six-steps`, checked by deterministic Python | start sheet |
| T8 | **Partner veto** — Open mode only, once per player, sweep one option off the active player's table | in-game, drafting |
| T9 | **Leftover encore** — start a new round seeded with a previous dish's omitted ingredients, or remix a banked dish | new-round entry point |
| T10 | **Lucky dip** — the server flips a coin between the two live options and commits it as a pick | in-game, drafting |
| T11 | **Secret stars** — each player secretly stars one of their own picks; the chef must make both the heroes | start sheet + gate |
| T12 | **Chaos shelf** — once per player, replace both live options with two exotic ones | in-game, drafting |

- **Start-sheet options are immutable for the round** (`style`, `challenge`, `wildcard`, `stars`, `fridgeSeedId`,
  `encore`): both players see the same rules from the first pick and nobody can pull a covert lever mid-game. `New`
  re-opens the sheet preselected from the current round. `style: "spin"` is resolved **by the server**
  (`secrets.SystemRandom`) and stored as a concrete id with `style_spun = 1`; the client only animates the landing.
  Style, challenge, wildcard and stars exist only to change what the chef makes, so with no runner (standalone) the
  server answers `422 invalid` and `GET /cookout/options` reports `chef: false`; fridge raid and the drafting twists
  stay available. Style and challenge ids are static enums in `livechat/cookout_twists.py`; their directive and
  picture-phrase text never leaves the server and a test proves it contains no bank food.
- **Drafting twists replace in place, never as a hidden skip.** Veto, chaos and lucky dip act on the live offer
  (`offers[offerIndex]`, `choice_id IS NULL`) and each request names `{turn, offer, optionIds | ingredientId}`; a
  stale request is `409 bad_state`. `offerIndex` and `skipsRemaining` are unchanged; every replaced snapshot is kept in
  `cookout_turns.replaced` so it still counts as offered for the draw's exclusions. The core `skip` body gained an
  optional `optionIds` so a skip cannot land on a pair a veto or chaos replaced. The "token used" flags are derived,
  not stored (chaos: a turn of the player has `chaos_offer`; veto: a turn of the partner has `veto_offer`). Lucky dip
  shares `pick_move_id` with `pick` and sets `cookout_turns.lucky`; chaos and veto record `{id, slot, kind}` in
  `twist_move_ids`. No feasible replacement is `409 exhausted` and spends nothing; a second use is `409 token_used`.
- **Starters.** A fridge seed (Turn 1) and an encore seed (one or two, one when combined with fridge raid) are placed
  into the basket at creation as seeded `cookout_turns` rows (`seed`, `seed_source`, `offers = []`). They are **public in
  both modes** from the start and count towards the player's five. At most two exist per round, so both players still
  draft the same number of turns; `shuffle_role_schedule(first_role=…)` aligns the first role pair with the first
  starter, and the core rule generalises to "a turn belonging to Player 2 is not drawn until Player 2 is bound".
  An encore stores only a nulling link (`encore_from_seq … ON DELETE SET NULL`, generation, concept, kind); the source's
  snapshots are copied, the source round is never mutated and its title is resolved at read time.
- **The chef gate (T5, T11).** With the cloche armed or stars on, Turn 10 still sets `state = 'finished'` (the Big
  Reveal happens at once) but the concepts job starts only when the gate is clear (`_cx_maybe_start_concepts`):
  `concepts` stays `none` and `view.gate.waitingFor` lists `stars` and/or `wildcard`. The gate has no timeout. Stars
  **reveal and lock in one transition** (`stars_locked` = finished and both set), so a revealed star can never change;
  the cloche may still be unanswered then. The wildcard is an eleventh ingredient drawn from non-everyday entries
  (`409 exhausted` leaves the cloche offered and *No thanks* still works); the chef must use it in at least two
  dishes, and the effective basket (`cookout_game.basket_snaps`) then has eleven items.
- **Generations (T1).** `cookout_rounds.generation` starts at 1. `swap/propose` (either player, `finished` +
  `concepts = ready`, one swap per round, no pending current-generation recipe → else `409 recipe_pending`, not a star)
  deals a replacement pair with the normal draw; `swap/choose` (only the other player — choosing *is* consent) archives
  the current generation into `cookout_generations` (basket, concepts, picture map, raw votes), drops unfinished
  (`failed`/`unavailable`) recipes of the old dishes, keeps `banked` ones tied to generation 1, bumps the generation and
  restarts Stage 1 and the pictures (`images_generation + 1`, so a late picture write of the old dishes is fenced out);
  `swap/cancel` returns to `none` without using the swap up. While a swap is `proposed`, Bank and recipe retry are
  `409 bad_state`. The swapped-out ingredient is **forbidden in every later generation** — including as a declared
  cupboard staple, because five staples are pickable — via `forbidden_ids` in the AI read. Archived generations are
  read-only (the **Earlier dishes** section); generation-2 pictures use attachment ordinals `(generation − 1) × 3 + slot`.
- **Generation identity.** Concept ids `a|b|c` repeat in generation 2, so "whatever is current when the write runs"
  is never a stale-request guard. Current-generation actions (Bank, vote, concepts/pictures/recipe retry) carry
  `generation`; a mismatch, or a missing one on a generation-2 round, is `409 bad_state` with no write, event or job. Bank
  replays are recognised across generations through the never-pruned round-level `bank_move_ids` ledger, by `moveId`
  alone. T4 actions name `(generation, conceptId)` in the path and act on that exact **banked** row of **any**
  generation. Background jobs capture `expected_generation` when they start and present it to every claim and completion
  (`set_cookout_concepts_run`, `finish_cookout_concepts`, `set_cookout_recipe_run`, `finish_cookout_recipe`); a spawn
  whose claim returns `False` is cancelled, and the runner's in-process `_running` key includes the generation. The
  picture job keeps its own `images_generation` fence.
- **Votes and We cooked it!** A vote (`POST /vote`) is state-idempotent and changeable until both have voted; the reveal
  and lock are one transition, a match shows "Tonight's dinner!", and a vote never banks or starts anything. Archived
  votes keep their secrecy forever: `votes`/`match` of an archived generation are non-null only when **both** archived
  votes exist (a one-sided archived vote is serialised as `null` to every viewer). `cooked`/`rating`/`photo` live on the
  `cookout_recipes` row (`cooked_at`, `cooked_by`, `rating1`, `rating2`, `photo_message_seq`, `photo_attachment_id`); a
  rating is the caller's own slot only and needs cooked. The photo is **not a new upload path**: it is an ordinary
  non-view-once mini-chat photo. `GET /cookout/{seq}/photos` lists one entry per message (its lowest-ordinal ready photo at
  GET time) and the POST sends back that exact `attachmentId`, which the server validates in the write transaction and
  stores without re-selecting. Deleting the linked message unlinks it and bumps the round's `rev`.
- **AI and checks (`cookout_ai.py`).** Style and challenge add fixed catalogue lines to the concepts and recipe prompts;
  stars are required heroes (in every concept's `pickedIngredientIds` and named in its title or description); the
  wildcard must appear in at least two concepts; the challenge is validated deterministically (`one-pan`: the recipe's
  declared `cookware` has exactly one item and no other vessel word in the prose; `no-oven`: no roast/bake technique, no
  oven word; `thirty-minutes`: concept total 5-30 and prep + cook ≤ 30; `six-steps`: 2-6 steps). The lexical contraband
  scan also rejects the `forbidden_ids` everywhere (names, aliases, bare short forms, `omitted[].reason`, recipe prose).
  Pictures regenerate after a swap inside the existing `images_generation` fence, and the style supplies the picture
  phrase. The fake cmd (`wixy_server/tests/fake_cmd.py`) answers a valid eleven-item, star- and challenge-aware answer
  for every twist combination.
- **Privacy.** Votes and stars stay hidden from the partner in **both** modes until their own reveal; chaos pairs and the
  partner's chaos flag follow Blind redaction; the veto exists only in Open mode; starters are public. `Message.cookout`
  and the SSE stream gain only counts and flags (`generation`, `waiting`, `swap`, `dinnerDecided`, `cookedCount`).
  Prompts carry only food records and server constants chosen by an enum id: **votes, ratings, cooked marks, photos,
  player names and encore links never reach cmd**. cmd's hidden ledger keeps the twist text (directives, star and wildcard
  ids, swap baskets, repair feedback) exactly as Inv 57 states for the core. Standalone: the draft twists work; style,
  challenge, wildcard and stars are refused and hidden; vote, swap, We cooked it! and encore need ready concepts or
  banked recipes, which standalone never produces.
- **Client (spec 09a §9, `admin-ui/src/server/cookout/`).** The start sheet gains a collapsed **Add twists (optional)**
  disclosure (style chips and a spin, challenge chips, cloche and stars toggles, a debounced fridge search, an encore
  banner); the pane gains the lucky-dip, chaos and sweep buttons, starter pills, star toggles and a gate banner, the
  cloche card, the vote buttons, the rescue-swap flow and the **Earlier dishes** section; a banked recipe gains **We cooked
  it!** (hearts, the photo chooser, unmark); the Recipe book gains the cooked badge, ratings, the real photo and the
  Remix / Leftovers buttons; every vote, Bank and retry sends the `generation` of the view it was rendered from.
  Button labels (checked against the merged UI): **🪙 Lucky dip**, **🌋 Chaos shelf (once)**, **🧹 Sweep it (once)**, **🍽️ I'd eat this tonight**, **🔄 Rescue swap (once)**, **Keep these dishes**, **Lift it!** / **No thanks — start cooking**, **We cooked it!**, **Add our photo**, **🔁 Encore with the leftovers**.
- **Tests.** In addition to §24: `test_livechat_cookout_twists.py` (every twist's store behaviour, Blind redaction on every
  response, two-connection races, generation fencing, the swap archive, T4), `test_cookout_twists_catalogue.py` (the
  static catalogues and the no-food-in-directives scan), the twist cases in `test_cookout_bank.py`,
  `test_livechat_cookout_ai.py` and `test_livechat_cookout_images.py`, and `e2e/tests/server-cookout-twists.spec.ts`.

### 24.2 Cookout game modes: the chef and the pictures (spec `spec/server-chat/09c-cookout-modes.md` §3, §8.3)

The chef and picture code is mode-aware; a mode is data (`cookout_modes.json`, `CookoutMode`), Classic is byte-identical.

- **Call sites state the mode.** `build_concepts_prompt`, `parse_concepts`, `build_recipe_prompt` and `parse_recipe` take `mode: CookoutMode` with no default (Classic call sites pass `default_modes().default`); `parse_concepts` also takes `bread_id`. `concept_manifest(..., mode=)` lists the mode's free staples (butter in Toasted sandwich). The runner resolves `row["mode"]` (a row with none is `classic`), checks the basket size against `mode.basket_sizes`, and for a mode it does not know **aborts without writing** (also on the `unavailable` path).
- **Single-dish prompt** (`chef.format == "single-dish"`): the mode's `conceptText` (bread name and id, coverage numbers, build list, butter, cap of two) plus `_single_dish_rules` in `cookout_ai.py` (the Classic steering: never name an unpicked food, including what a sauce is made of, side words and comparison dishes; the exact `omitted` rule). The real-run trial showed the mode text alone under-steers (22 baskets: 7 first-try, 4 failed).
- **Validation.** Bread in every idea (never omitted), each idea uses ≥ F−2 fillings, one uses ≥ F−1, the union is all of them, three different known builds (no `oven-baked` under no-oven), staples within the mode's free/capped sets (cap 2). `dishType` is stored `sandwich` and `technique` comes from the build; both are ignored if the model sends them. The bread's name is never required in prose (a starred bread is exempt from the naming check). Dish words in `reviewDishWords` are **signals** only (`Parsed.signals`, counted in the log, never a violation or a repair).
- **Pictures.** `build_image_prompt(..., mode=, bread_name=, build=)` uses the mode's template; fillings only (no bread, no staples) and the style's picture phrase becomes the setting. `concept_prompts` reads `mode`, `bread_id` and each concept's `build`; an unknown mode has no prompts.
- **Tests.** `test_livechat_cookout_ai.py` (`TestClassicIsByteIdentical` against `fixtures/cookout_chef_classic_golden.json`, recorded before modes; `TestToastie*`), `test_livechat_cookout_images.py` (`TestToastiePictures`), `fake_cmd.py` (canned Toasted sandwich answers). The real-run trial is `tooling/cookout/chef_trial.py --mode toastie` (report `triad/cookout/modes/toastie-trial.md`).

### 24.3 Cookout pictures, catalogue and the picture-first table (spec `spec/server-chat/09b-cookout-visual.md`, decisions/00202, Inv 60)

Round 2 of Cookout. Every ingredient on screen gets a studio photograph and a plain "what it is" line; the pick screen is
rebuilt around two big picture cards that fit a phone without scrolling; the chef's waiting time shows each chosen
ingredient with fun facts. All of it is **engine catalogue data**, not chat content (Inv 60): it is generated offline from
ingredient names alone, the same for every player, and message delete / chat wipe have nothing of it to erase. The
rules, drawing and Blind redaction of §24 and §24.1 (Inv 57) are untouched; this section is presentation plus read-only
wire fields.

**What ships in git, and what does not.** Two small files are committed next to the bank:

- `livechat/cookout_catalogue.json` — per ingredient (the bank's pickable ingredients plus the three free seasonings
  `water`, `salt`, `black-pepper`): `what` (10-60 chars, plain British English), `visual` (30-260 chars, the subject
  sentence for the picture prompt), `presentation` (`whole|cut|heap|bunch|bowl|jar|bottle|glass|plate|portion`), `facts`
  (at most three, 25-150 chars each), `nameKey` (first 16 hex of sha256 of `name + "\x1f" + category`, so a rename or
  recategorisation makes the entry stale; aliases are deliberately not in it) and `source` (`author`, `factCheck`, `at` as
  epoch seconds, plus `visualBy`/`visualAt` once the image tooling rewrote a `visual`). Top level
  `{version: 1, bankVersion, generated, items}`.
- `livechat/cookout_ingredient_images.json` — the **manifest**: `{packVersion, pack, renditions:{card:512, thumb:160},
  items:{<id>:{card:<sha256>, thumb:<sha256>, attempt, acceptedBy}}}` and `pack` = `{url, sha256, bytes, objects,
  installedBytes}` of ONE immutable tar published as a GitHub Release asset. The pictures themselves live **outside
  git** (decisions/00202). The first manifest is `{"packVersion": 0, "pack": null, "items": {}}`: valid, and every
  ingredient falls back to its emoji tile. (At the time of writing the committed catalogue holds no entries and the
  committed manifest is that empty one; the generation run described in the [runbook](runbook.md) fills them. With either
  empty the game plays exactly as before, with `what: null` / `image: null`.)

**Modules** (all under `wixy_server/livechat/`).

| Module | Responsibility |
|---|---|
| `cookout_catalogue.py` | the strict loader. `CatalogueSubject` + `subjects(bank)` is the ONE way anything enumerates catalogue entries (3,491 ingredients, then the three seasonings, whose category/role/blurb are frozen constants because the bank holds them only as `{id, name}` staples). `entry_problems()` holds every per-entry rule (length bounds, no HTML/URL/emoji, the forbidden picture words such as `brand`, `logo`, `label` except "without a label", `packet`, `tin of`, `hand`, `person`, `fork`, `knife`, `spoon`, `garnish`; the fun-fact rules: no `cure`/`prevent`/`boost`/`immune`/`detox`/`cancer`/`heal`/`superfood`/`antioxidant`/`calorie`/`vitamin`, at most one number that is not a year, no repeats) and is shared with the offline validator so the two cannot drift. `load_cookout_catalogue()` raises `CatalogueError`; `load_cookout_catalogue_or_empty()` logs and returns an empty `Catalogue`, so a damaged file can never stop the game |
| `cookout_pack.py` | **stdlib only**, runnable as a script (the Dockerfile runs it before `pip install`). The manifest loader with its hard bounds (`MAX_PACK_BYTES` / `MAX_INSTALLED_BYTES` 400 MiB, `MAX_OBJECTS` 10,000, `MAX_ITEMS` 5,000, `MAX_OBJECT_BYTES` 2 MiB; `pack.objects` must equal the number of distinct card + thumb shas; a violation is a `PackError`, never a clamp), `PackStore` (object store, registry, pins, the one lock, install, admitted fetch, GC, status), `fetch_to_dir` (Docker build), `verify_dir`, `write_placeholders` and the CLI (`fetch`, `install`, `cancel`, `gc`, `status`, `verify`, `placeholders`) |
| `cookout_visuals.py` | `IngredientVisuals` joins catalogue + manifest + the object search path into `snap_extras(id)` (`what`, `image`), `facts(id)` and `resolve_object(sha)`; there is NO process-wide default (decisions/00205): `create_app` keeps its visuals in `app.state.livechat_cookout_visuals`, the routes pass them to `cookout_view_json` / `bank_entry_json` / `bank_ingredient_json` (a required `visuals=` argument), and `visuals_from_environment()` builds one from the environment for a caller with no app (the image-boot proof). `CookoutVisualsService` owns the process-lifetime store work: the slot pin, its 300 s lease refresh, the self-heal fetch (retried every 6 h), the daily GC and the clean-shutdown retire; it runs as the supervised task `cookout-visuals` |
| `cookout_game.py` | `_snap_json` (the one place every ingredient snapshot passes through on its way to the wire) adds `what` and `image`; `_pick_json` / `_with_facts` add `facts`; `_staple_json` adds a staple's `image` |
| `app.py` | the route `GET /admin/cookout-img/{sha}.webp` (registered before the `/admin/static` mounts), the visuals / service construction and the `cookout-visuals` supervised task |

**Read-time enrichment (no new JSON route).** A snapshot stored in `cookout_turns` never changes. When a view is
serialised, `_snap_json` looks the id up in the catalogue and manifest and adds `what` (catalogue line or `null`) and
`image` (`{card, thumb}` URLs or `null`). `image` is non-null only when the manifest names the id **and both** renditions
exist somewhere on this server's object search path (checked at load and again after a self-heal, kept in memory), so a
card never shows one rendition and falls back on the other. `facts` ride only on `players[].picks` (and the revealed
wildcard) once the round has left `picking`, as `string[] | null`; they are not sent while picking, which keeps the polled
view small. `staples[]` gain `image`. Fridge-raid search (`GET server/cookout/ingredients`) and the resolver fallback go
through `bank_ingredient_json`, so they carry `what` / `image` too. Because the enrichment only decorates snapshots the
redacted view already contains, it can never add a partner's ingredient in Blind (a regression test covers id, name and
picture hash). `Message.cookout` is unchanged: counts and flags only. Wire details: [contracts.md](contracts.md).

**Object search path** (first hit wins; `cookout_visuals.search_path`): (1) `WIXY_COOKOUT_IMAGES_DIR`
(`Settings.cookout_images_dir`; tests and the e2e fixture server), (2) `<WIXY_STORAGE_ROOT>/cookout-images/objects`,
(3) `WIXY_COOKOUT_IMAGES_BAKED_DIR` (`Settings.cookout_images_baked_dir`; the Docker image sets it to
`/app/cookout-pack/objects`). Objects are `<2 hex>/<sha256>.webp`.

**Storage registry, pins and the one lock** (`<storage>/cookout-images/`; operations in [runbook.md](runbook.md)).
`objects/` is shared by both blue/green slots; `registry/manifests/<digest>.json` keeps a copy of every manifest ever
registered (digest = sha256 of the manifest file's bytes, so two manifests with the same `packVersion` but different
content differ); `registry/pins/<pin-id>.json` says who still needs which manifest; `incoming/` holds in-flight downloads;
`.lock` is the single cross-process OS file lock (blocking acquire; the tooling waits up to 120 s, the app only 5 s so a
busy store never delays boot, and nobody ever proceeds unlocked). A **slot pin** (`slot-<16 hex>`) is written at startup
with a 900 s lease that the supervised task refreshes every 300 s, and is retired on clean shutdown; a crashed process's
pin counts as retired when its lease ends. A **pending pin** (`pending-<digest>`) is written by the tooling's `install`
before the manifest PR merges and never expires (it is removed when a slot pin for the same digest is written, or by
`cancel`). GC keeps the objects of every manifest with a live slot pin, a pending pin, or a slot pin retired less than 72
hours ago, never deletes an object younger than one hour, fails closed (deletes nothing) if a pin or registry copy it needs
is unreadable, and is the only deletion path. The baked Docker directory is read-only and never collected.

**Serving.** `GET /admin/cookout-img/{sha}.webp` sits under `/admin` (behind Cloudflare Access on the fleet like
`/admin/static`) and deliberately **not** behind the chat unlock token: these are catalogue pictures, the same for every
user. `sha` must be 64 lowercase hex **and** be a card or thumb sha of the loaded manifest **and** its file must exist,
else `404`, so arbitrary files cannot be probed. Responses are immutable (`Cache-Control: private, max-age=31536000,
immutable`, `ETag: "<sha>"`, `If-None-Match` gives `304`). Exact headers: [contracts.md](contracts.md).

**Standalone Docker image.** `deploy/standalone/Dockerfile` copies only `cookout_pack.py` and the manifest and runs
`cookout_pack.py fetch` at build time (before `pip install`, so the ~150 MB layer stays cached until either file
changes), baking the pack into `/app/cookout-pack`. The fetch fails the build on any size or sha256 mismatch; `pack: null`
makes it a no-op; the build arg `COOKOUT_PACK_URL` overrides only the URL (the sha256 still pins the content). Pictures,
`what` and facts therefore work fully on the standalone edition with no AI at runtime. CI proves it:
`deploy/standalone/ci/cookout_image_proof.sh` (see [testing.md](testing.md) and `deploy/standalone/README.md`).

**Offline tooling** (`tooling/cookout/visual/`, [tooling/README.md](../../tooling/README.md)). Nothing in it ever sees chat
content; it reads only the bank and the catalogue.

- *Catalogue* (`catalogue.py`, `validate_catalogue.py`, `facts_waivers.json`): Haiku authors `what` / `visual` /
  `presentation` / facts in cmd chat-spawn runs (`cmdruns.py`: at most 3 runs in flight per provider, 5 s between spawns,
  every `run_id` journalled before polling), a second Haiku pass fact-checks every fact (doubtful or false ones are
  dropped; an entry left with fewer than two goes back to authoring), and Sol audits a seeded sample of 150 facts (bar 146
  upheld). The validator checks the whole file against the bank (all ids present exactly once, current `nameKey`, the vessel
  rule for oils / sauces / drinks, no other ingredient's name after "with", no fact repeated across entries, waivers only
  for listed ids).
- *Pictures* (`images.py`, `prompts.py`): the fixed photographic prompt (`IMAGE_PROMPT_TEMPLATE`; only `{visual}` varies),
  ComfyUI on the hub through the unchanged `wyr_images.ComfyImageGenerator` (one 1024x1024 picture at a time, Krea 2 Turbo
  NVFP4), renditions `card` 512 px (WebP q82) and `thumb` 160 px (q78), an **empty-queue gate** (a picture is submitted
  only after ComfyUI's `/queue` shows nothing running or pending on three consecutive polls one second apart, so a live
  game's dish picture waits behind at most one batch picture), the attempt ladder (1: catalogue `visual`; 2: new seed; 3:
  `visual` rewritten by Haiku; 4: new seed; then an Opus review queue recorded in `image_review.json` with up to two more
  attempts, else the ingredient stays picture-less and the game shows its emoji), a resumable journal, and the
  deterministic pack + manifest build and release (`publish`).
- *Checking* (`check.py`, `calibrate.py`, `review.py`): batches of 10 real card renditions plus 1 decoy (a picture of an
  ingredient from another category labelled as a third), copied under neutral names `01.webp` .. `11.webp` so the file name
  never reveals the answer; a strict verdict schema (`correct|wrong|unclear` with problem codes); `unclear` goes to a Sol
  tie-break; a per-model vision proof (2 right + 2 decoys) must pass before a model may check anything. **Calibration rule**
  (stated before the run, applied mechanically): 100 random first-attempt pilot pictures (seed recorded), 50 each for Luna
  and Haiku; Sol and Opus judge all 100 blind, then review each checker's verdict, then reconcile only where they still
  disagree; a checker qualifies if it has at most 2 errors over its 50 (every unresolved image counts as an error), zero
  `wrong_food` false accepts, and catches every decoy. Haiku checks the full run if it qualifies, else Luna; if neither
  does, full-run checking pauses for the operator.

**The picture-first table** (`admin-ui/src/server/cookout/`). All ingredient art goes through `pictures.ts`:
`ingredientPicture()` builds a `.wx-srv-ck-pic` tile on the warm off-white `#F5F2EC` (the photographs' own background, so
their edge vanishes in light and dark themes) holding an `<img>` with the ingredient name as `alt`, `width` / `height` of
the rendition (512 / 160, no layout shift), `decoding="async"`, and `loading` eager only for the pair on the table and the
carousel's current and next slide. `image: null` and an `<img>` `error` event both render the **same-size** tile with the
category emoji centred (`fallbackEmoji`; the seasonings have their own), so a missing picture never changes the screen's
fit. `decodeAll()` decodes a new pair before it swaps in (waiting at most `DECODE_WAIT_MS` = 400 ms). `api.ts` parses the
new fields defensively: `image.card` and `image.thumb` must both match `^/admin/cookout-img/[0-9a-f]{64}\.webp$` or `image`
becomes `null`; `what` is a non-blank string of at most 120 characters or `null`; `facts` an array of at most three strings
of at most 200 characters or `null`; a pre-round-2 server parses to `null`s and the emoji UI.

- *Intro* (`intro.ts`): a light card over the pane the first time **this device** opens **this round** while it is
  `picking` (`localStorage` key `wx-srv-ck-intro:<seq>`, every access in try/catch, an in-memory set when storage is
  unavailable); reopened by the title row's `?`; dismissed by **Let's cook** or the backdrop. The words differ for Open and
  Blind, and a "Twists on:" line lists the start-sheet twists (`twistPhrases`).
- *Picking table* (`cookoutGame.ts` and the Cookout block of `chat.css`): rows title, optional twists strip, turn banner,
  one 44 px "Basket so far" progress button (passive thumbnails, 🔒 tiles for the Blind partner), the stage with **two
  picture cards side by side**, the actions row (the skip button, and a **🎲 Twists** button only when a drafting twist is
  usable) and the reserved chat row. **One tap on a card picks** (no separate "Pick this"); the tapped card shows a pressed
  outline and "Picking…" and both are disabled until the answer. The watcher's cards are not tappable (except while
  sweeping). A Blind partner's turn shows the cloche from counts alone, so no partner ingredient text or URL is ever in the
  DOM. The layout budget is on the pane's own height (a container query on `container-name: ck`), not the viewport: the
  compact table starts below `max-height: 505.98px` (no twists strip, a one-line banner, no what-line on the card) and
  below roughly 409 px only the stage scrolls while every other row stays fixed and tappable. The basket tray and the
  staples footer are gone from the picking view (the staples moved to the reveal).
- *Reveal and dishes*: the reveal is a 5x2 grid of `thumb` tiles grouped by player with the staples' thumbs on a "Plus
  cupboard staples" line; dish cards show 28 px ingredient thumbs; the full recipe shows a 24 px thumb per basket
  ingredient; fridge-raid results and the chosen chip show the `thumb`.
- *Chef carousel* (`carousel.ts`): while `concepts.state == "pending"`, a slide per basket ingredient (card picture, name,
  `what`, the facts). It advances every `CAROUSEL_ADVANCE_MS` = 7 s and loops, pauses while a finger or pointer is on it
  and for `CAROUSEL_RESUME_MS` = 10 s after, has tappable dots and desktop arrows, swipes through CSS scroll-snap with an
  `IntersectionObserver` tracking the slide, and under reduced motion never advances or animates. Its only long-lived
  resource is one timer, released by `stop` / `destroy`.
- *Chat card* (`cookoutCard.ts`) is unchanged apart from sharing the status words.

**Honest limits.** A picture is a photograph-style rendering of a name, not a photograph of that ingredient; ambiguous
items (white powders, oils) can look like their lookalikes, which is why the checker accepts "consistent with" and the
unclear tie-break exists. The catalogue's fun facts are model-written and fact-checked by a second model plus a seeded
audit, not by a person. Pictures depend on the pack being present on the server: until it is (self-heal downloads it when
the manifest names a `pack.url`), the game shows emoji tiles.

**Tests.** `test_cookout_catalogue.py`, `test_cookout_catalogue_data.py`, `test_cookout_catalogue_tooling.py`,
`test_cookout_pack.py`, `test_cookout_visuals.py`, `test_cookout_image_route.py`, `test_cookout_visual_tooling.py`, the
vitest suites `apiVisual`, `intro`, `pickTable`, `carousel` and `fallback` under `admin-ui/tests/cookout/`,
`e2e/tests/server-cookout-visual.spec.ts` and the CI image proof — see [testing.md](testing.md).

### 24.4 Cookout game modes: the framework, the Toasted sandwich draft and the UI (spec `spec/server-chat/09c-cookout-modes.md` §1-§2, §4, §6)

A game mode is **data** (`livechat/cookout_modes.json`, loaded and resolved against the bank once per process by
`livechat/cookout_modes.py`; `default_modes()` like `default_bank()`), never a code path sprinkled through the game. Classic is the
`{"plan":{"type":"classic"}}` entry and routes to the original paths unchanged (golden-tested). Adding Pizza later is one JSON entry,
its tile picture and its tests; the only code a mode may need is a new `facet` or plan rule.

- **Plan grammar.** A `sequence` plan is `opening` (kinds of the first turns, in order) + `pairs` (kinds shuffled with
  `secrets.SystemRandom`, each serving two consecutive turns) + `closing`. Turns must be even (`picksPerPlayer = turns / 2`);
  turn ownership is the core rule (odd = slot 1). The resolved per-turn list of kind ids is stored in `cookout_rounds.role_schedule`.
  Toasted sandwich: `bread` | three of `cheese`, `main`, `produce` (shuffled pairs) | `finish` = 8 turns, 4 picks each; the starter
  picks the bread + 3 fillings and the partner 4 fillings (the finishing touch last).
- **Kinds and pools.** Each kind has a label, a banner `prompt`, a `facet`, a `chaos` flag and a `select` (ids / categories /
  families / roles). `kind_of` classifies every bank ingredient once: bread ids first, then `fillingRules` exclusions (categories,
  families, role+category, ids; `includeIds` re-includes `dulce-de-leche` and `garlic-butter`), then the first matching kind in
  `kindOrder`. Excluded items are never offered, swapped in, drawn as the wildcard or used as a starter. The eight staples are in no
  kind. `tooling/cookout/validate_modes.py` (run by `test_cookout_modes.py`) keeps every pool honest against the bank, including a
  2,000-round maximum-skip simulation that proves no pool can be exhausted.
- **The draw.** One engine: `CookoutBank.draw_pair`/`draw_replacement`/`draw_wildcard` take keyword-only `candidates` (replaces the
  role pool) and `facet`. `facet="family"` needs two different families and counts families, not categories, in the least-shown
  tie-break; everything else (hard exclusions, one everyday option, `8:3:1` rarity, immutable snapshots) is the core's. The game reads
  `mode.kind_for_turn(role_schedule, turn)` and passes the kind's pool and facet to every draw (skip, veto, chaos, swap, wildcard).
- **Starters by kind.** At most one bread starter (turn 1) and one filling starter (turn 2). Fridge raid = a bread you have at home
  (`422 invalid` for a non-bread; `GET /cookout/ingredients?mode=toastie` searches breads only). Encore is offered only from a round of
  the same game mode. A turn-2 pair-kind starter moves that pair to the front; a `finish` starter moves the finishing touch to turn 2.
  Turn 2 is never drawn until Slot 2 is bound.
- **Twists.** All twelve work. Rescue swap redraws from the target's kind; the wildcard comes from the filling pools only; the chaos
  shelf is absent on the bread turn (`canChaos=false`, `409 bad_state`); veto, lucky dip and secret star work on the bread too.
- **Wire and view.** See contracts.md ("Cookout game modes"). `current.role` is the kind id; `PickSnap.kind` rides with the pick (so
  Blind hides the bread's kind with it); `concepts.data[].build` is `{id,label}` or `null`.
- **UI** (`admin-ui/src/server/cookout/modes.ts` plus the start sheet, game, card and recipe book). The start sheet's "What are we
  making?" section shows one picture tile per mode the options list (`.wx-srv-ck-mtile`, a radio group; Classic selected by default;
  hidden when only Classic is listed, so the sheet looks as before) and Open/Blind follows under "How do we play?". The intro's first
  line is the mode's; the banner is `"Your turn — " + kind.prompt` ("Your turn — pick the bread"; watchers see "Cupcake is picking the
  bread…" / "…is adding a filling…", Blind only "is choosing…"); line 2 is "Bread · then 7 fillings · 2 new pairs left", then "Filling 3
  of 7". The progress row has 4 + 4 slots, the starter's first slot being the bread slot (🍞 mark; 🔒 when hidden; label "Secret
  bread"). The reveal gives the bread its own first row and lists butter first, marked free. Dish cards show the build pill, "On
  <bread>" with its thumbnail and "Uses n/7 fillings"; the chef stage header reads "🥪 Toasted sandwich"; the main-chat card has a mode
  badge and the mode's numbers ("Picking ingredients (3/8)…", "3 toasted sandwich ideas ready"); the Recipe book shows a 🥪 badge.
- **Activation.** The mode ships switched off (runbook: "Cookout game modes"). The e2e fixture enables it with
  `WIXY_COOKOUT_MODES=toastie`; `e2e/tests/server-cookout-toastie.spec.ts` is the end-to-end proof.

## 25. Live voice notes (spec `spec/server-chat/07-live-voice-notes.md`, decisions/00211 + 00212, Inv 59)

A voice note recorded in live mode is heard while it is made. The sender uses spec 06's live upload with a 1 s
timeslice and `listen:true`; the other people listen over `/api/admin/server/live-voice/ws`.

**Rows.** `POST /uploads {live, listen}` creates the `uploads` row AND the `attachments` row in one transaction
(`LiveChatStore.create_live_upload`, at most `uploads.MAX_LIVE_PER_CHAT` = 2 live at once, else `TooManyLiveError`
-> 409 `too_many_live`). Schema v23 adds `attachments.live_state` (`recording`/`paused`). The `status` column stays
`processing` while live (its `CHECK` cannot be widened, and every `status IN ('processing','ready')` rule and an
older blue/green process keep working); `_row_to_attachment` presents it as `status:"live"` and
`attachment_json` adds `liveState`. `claim_processing` and the orphan sweep skip `live_state IS NOT NULL`.
`POST /messages` accepts the live attachment unchanged. `durationS` is 0 and `peaks` `[]` on the wire while live:
growth travels only on the socket (the stored peaks stay 0..1 floats, 64 buckets, set by the finished note).
`message_updated` fires only for a status / `liveState` change and a transcript pass.

**End of the live phase** (`LiveVoiceHub.finish`, used by `complete`, auto-end and startup recovery):
`uploads.assemble` joins the slices and calls `store.end_live` (`live -> processing`, `message_updated`), holding
the media queue off with a lease (`uploads.LIVE_DRAIN_LEASE_OWNER`) while the decoder drains the last slices from
the assembled file; `_drain` then releases it, flushes the last partial peak bucket, marks the note `ended` and
the listeners get `state ended` and (streams) `eof`. A note with no stored slice is `failed`
(`empty_recording`). A late slice is 409 `not_live` (`uploads.LiveEndedError`); a `complete` for a note this
process ended itself is 409 `not_live` (`hub.server_ended`), the sender's own repeat stays 202.

**Auto-end** (`hub.tick`, once a second, injected `clock`): no slice for 60 s while recording, or paused for
30 min, ends the note exactly like `complete` with every contiguous slice. Startup (`hub.recover`, before the
media queue starts) ends every note still `live` the same way: nothing is lost, nothing hangs. A DB backstop
every 5 ticks notices a note deleted by a process this hub never heard from.

**Decoder** (`live_voice.Decoder`): one long-lived ffmpeg per note (and one per catch-up listener or live
transcription), stdin <- slices (chunk files, or `assembled` once joined), stdout -> 24 kHz mono s16le in 960-byte
frames, below-normal priority. decisions/00209's rules: killed only when no decoded output follows pending input for
`STALL_S` (120 s; the clock is frozen while paused or while a consumer holds output back) or past the 6 h voice
ceiling (`StallClock`), then restarted from slice 0 (deterministic, frames already delivered are skipped) up to 3
times, after which the note is `decoder_dead` (its listeners get `error not_live`; the upload and the finished
note are unaffected). `LiveNote` keeps per-second peaks (0..255), the decoded duration and a 1500-frame ring.

**Listeners.** `Listener` (one per socket) has a bounded control queue (16; overflow drops the socket), lazily
built coalesced `state` messages and credit-limited audio. A stream reads the ring; one behind it (or `from:"start"`
on a long note) gets its own catch-up decode over the stored slices through a 16-frame bounded buffer, so its
credit holds ffmpeg back, and hands over to the ring when it reaches it (and back if it falls behind). At most 4
streams per note. Auth, close codes, capacity (8 sockets, 4 pending) and the grant refresh are the call socket's
(`routes_livechat_live_voice.py` reuses `access_identity` / `upgrade_allowed`).

**Live transcription** (`livechat/live_transcription.py`, started by `POST /attachments/{id}/transcribe` on a
`live` note): see Inv 50 and 59. A bounded in-memory PCM window (<= 300 s; best effort, the final pass is
authoritative), a pass every ~8 s of new audio over `[last finalised point, edge)` capped at 90 s, sent as a
private temp WAV (`transcribe-tmp/<uuid>/live.wav`, deleted after) through `TranscriptionRuntime.transcribe_audio`
(the same one-at-a-time limiter, cmd asked afresh first). Split at the last sentence end; the engine gives no
timestamps, so the finalised point is placed by character proportion and settled on the quietest 20 ms within 3 s.
A window of 90 s with no sentence end is finalised whole. The finalised text goes in the transcript row (status
stays `pending`; `record_live_transcript`), the tail only in `models.live_tail` memory; the wire shape is
`{"status":"live","text","tail"}`. Three consecutive failed passes fail the transcript (text kept). After Stop one
full-note pass (`run_job`, spec 06 stretches) runs once the finished file is `ready` and replaces the live text.

Tests: `test_livechat_live_voice.py` (wire shapes, store, upload and state routes, real-ffmpeg sockets, end,
delete, auto-end, recovery, client contract), `test_livechat_live_voice_auth.py` (real JWTs),
`test_livechat_live_transcription.py`.

### Microphone dropouts: detection, repair and the red gap (workspace #68, schema v25)

A phone can lose the microphone mid-note (the OS takes it for a call, a Bluetooth headset drops, the
capture thread stalls). The note must keep recording, say plainly where audio was lost, and never
fake continuity.

- **Recorder (`admin-ui/src/server/recorder.ts`).** The `AudioContext` is built inside the start tap
  (before `getUserMedia`); once the context is `running` the microphone goes
  `MediaStreamSource -> AnalyserNode -> MediaStreamDestination` and the `MediaRecorder` records the
  destination's stream, so the microphone behind it can be replaced without ending the recording. If resume
  leaves the context suspended or stays pending for one second, the context closes and the recorder uses
  the bare microphone stream. The fallback marks dropouts and closes them when the track unmutes,
  including when polling detects an unmute. A 250 ms tick reads raw samples when the bridge is active.
  A peak above `1e-5` counts as sound, and a peak of zero counts as a flatline.
- **What opens a gap:** track `ended`; track `mute` (then `muteGraceMs` 1.2 s for the same track to
  come back, else replace it); a capture stall (context not running / audio clock frozen 2 s / no slice
  3 s after it was due and still none after `requestData()`). **Seven seconds of exact zero is only a
  silent microphone refresh**: stop the old track, `getUserMedia` again; a live track means NO gap,
  a refusal or a dead track opens the gap (dated from when the refresh began) and starts the retry loop
  (`reconnectRetryMs` 1.5 s).
- **Old track is stopped BEFORE `getUserMedia`** (one microphone, one holder). **A swap is not a
  reconnect until the new track delivers sound**: the analyser is replaced with the track, and the gap
  closes (`[start, max(start+1, now)]`) only when it hears `peak > 1e-5`. A swapped-in track silent for 4 s
  of recording time is replaced again. The user's own Pause pauses the recorder and freezes the sound
  timeout. On resume, a track that unmuted during the pause can confirm recovery with sound before
  replacement. A terminal recorder error preserves the final audio slice delivered before `stop`.
  The wake lock is re-requested on
  `visibilitychange -> visible` when the browser released it.
- **Background app switching (`document.visibilityState === "hidden"`).** While recording through the
  bridge, a sub-audible (`1e-6` gain, 20 Hz) keep-alive oscillator drives `ctx.destination` (never the
  recorded `MediaStreamDestination`), muted while paused and torn down on stop, so mobile Chromium keeps
  the `AudioContext` and tab timers running when the user switches to another app. While hidden, the
  recorder never stops the foreground microphone track or calls `getUserMedia` (which mobile browsers
  refuse in the background, forfeiting the foreground lease); if Android zeroes out the signal while hidden for 2 s
  (`hiddenFlatlineMs`) or the track ends/mutes while hidden, the recorder opens a backdated gap, plays a
  single gentle two-tone warning pip (`660 Hz -> 440 Hz`), and preserves the track so returning to Chrome
  either auto-recovers on sound or runs the deferred foreground `getUserMedia` swap.
- **Wire.** `gaps` ride `POST /uploads`, `PUT .../chunks/{i}?gaps=`, and `POST .../complete`
  (body cap 16 KiB). They are integer ms, sanitised by `models.sanitize_voice_gaps` (never raises, never
  a 422; sorted, merged, at most 64). The recorder keeps its 64 most recent distinct gaps.
  `uploads.voice_gaps` follows the recording, so an interrupted
  "Unsent voice note" keeps them. An explicit empty list at completion clears any provisional ranges.
  `attachments.voice_gaps` is written ONLY at promotion
  (`create_attachment_from_upload`, `end_live`) and survives `finish_attachment`. `attachment_json` clamps
  them to `duration_s * 1000` and emits `"gaps"` beside `"peaks"`. While live, the hub holds them in memory
  (`LiveNote.gaps`, `LiveVoiceHub.set_gaps`) and pushes them in `state.gaps` on the socket.
- **Timeline.** `process_voice` and the live decoder use `-af aresample=async=1:first_pts=0:min_hard_comp=0.020`
  to fill timestamp holes with silence while allowing small packet timing variations. Playback,
  duration, peaks and dropout ranges share that timeline while the note is live and after it finishes.
- **UI.** The composer shows a persistent `.wx-srv-mic-gap-banner` and a small input level meter. The
  banner reports recovery during recording and summarizes lost audio after stop. It clears on a new
  recording, cancel, or when the note is sent or discarded. A finished note draws one opaque red
  `.wx-srv-voice-gap-block` per gap over the waveform (at
  least one bar wide) and names the gaps in the `role="img"` waveform's `aria-label`; the live bubble paints
  each second a gap touches as a solid red bar (`.wx-srv-voice-waveform-bar--gap`). `differOnlyInLiveOrTranscript`
  strips `gaps` with the other patchable fields, so `end_live` writing them never tears down a playing live bubble.

Tests: `test_livechat_voice_gaps.py`, `admin-ui/tests/serverRecorderDropout.test.ts`,
`serverVoiceGaps.test.ts`, `serverThreadMicGaps.test.ts`.

### Voice note timing and crackle

The microphone can deliver continuous audio even when WebM packet timestamps vary by a few
milliseconds. At a 2 ms threshold FFmpeg dropped samples for early packets and inserted silence
when the timestamps caught up. On a steady tone this produced repeated interruptions in both
playback paths. FFmpeg corrects against its running sample timeline, anchored to the initial
timestamp. Offsets between −7 ms and +7 ms can therefore accumulate a 14 ms discrepancy even
when consecutive packets are within 7 ms of their expected spacing. A 20 ms tolerance covers
that range with room for container timestamp rounding. Larger stalls still move the timeline
forward, keeping gap markers and waveform peaks aligned.

Keep the filter shared. Test both the live PCM and the finished AAC rendition with a continuous
tone in 60 ms Opus packets with alternating 4 ms timestamp offsets and with offsets moving
between −7 ms and +7 ms. Check that the tone stays audible throughout and that 80 ms and
multi-second holes still produce silence, including when mixed with the larger jitter pattern.
Existing AAC files retain any cuts or padding already encoded into them.

## Sender hues

Other members' bubbles carry a muted hue keyed on the sender name (`admin-ui/src/server/senderHue.ts`, 8 hues, FNV-1a over the trimmed lower-cased name; applied via `--wx-sender-hue` and `.wx-srv-bubble-hued` in `chat.css`, light and dark). Pure and stateless: the same name gets the same colour on every device. Own bubbles are unchanged.

## Message Markdown

Message and echo bubble text (`thread.ts` `renderBubble`/`renderEchoBubble`, `itemChat.ts` echoes) renders through `admin-ui/src/server/markdown.ts` `renderServerMarkdownInto`. The renderer has zero dependencies and uses pure DOM nodes, fixed element types and classes, and case-insensitive HTTP(S) links with `rel="noopener noreferrer"` and `target="_blank"`. It supports fenced code (3+ backticks or tildes), ATX headings (demoted to h4–h6), rules, nested quotes (depth 8), nested lists (depth 6) with task checkboxes, GFM tables, inline code, emphasis, strikethrough and links.

Tables and code blocks scroll inside the bubble. Tables wider than 1,000 columns stay literal to respect the browser's cell span limit. Ragged rows use one spanning cell for trailing empty fields. Inline text preserves `snake_case` and drive-letter or UNC Windows paths, including quoted paths with spaces. Plain-text bubbles retain literal line breaks and whitespace through `.wx-srv-bubble-text` and `white-space: pre-wrap`. Search marks still walk the rendered text nodes. `linkify.ts` supplies `textHasLink` for Links indexing. See [renderer tests](../../admin-ui/tests/serverMarkdown.test.ts) and [browser tests](../../e2e/tests/server-markdown.spec.ts).
