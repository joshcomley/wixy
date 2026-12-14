// Typed fetch wrapper for `/api/admin/*` (spec/04-server.md §8's M6 subset, plus
// this slice's small `lastModified` extension to `pages`, spec/05-editor.md §5.1's
// pages-panel column). spec/05 §7: "Every fetch has a 10s timeout + retry-with-
// backoff (3x)."

import type { FontSpec } from "./googleFonts";
import type { DraftOp, JsonValue, PageBindings } from "./protocol";

export interface PageSummary {
  slug: string;
  meta: Record<string, JsonValue>;
  /** Newest `ts` among this page's draft overlay ops, or `null` if the page has
   * no draft edits — there's no other "last modified" signal until milestone 9's
   * publish ledger exists. */
  lastModified: string | null;
  /** `false` for a page just staged via `pages/duplicate` (milestone 9 slice
   * 4) — no template exists on disk until publish materializes it, so Edit
   * would 404 a live preview; the pages panel disables Edit until then. */
  editable: boolean;
  /** `true` once staged via `pages/delete` — takes effect at the next
   * publish (spec/04 §5), not immediately. */
  pendingDelete: boolean;
}

/** `PublishStage` mirrors `wixy_server.publisher.PublishStage` exactly (spec/04
 * §5's `pulling -> merging -> committing -> building -> verifying -> swapping
 * -> done`, plus `failed`). */
export type PublishStage =
  | "pulling"
  | "merging"
  | "committing"
  | "building"
  | "verifying"
  | "swapping"
  | "done"
  | "failed";

/** `wixy_server.routes_admin_api._publish_job_to_dict`'s exact shape — surfaced
 * both on `GET /api/admin/state`'s `publishJob` field and every `GET
 * /api/admin/publish/stream` SSE event. */
export interface PublishJobData {
  id: string;
  stage: PublishStage;
  log: string[];
  version: number | null;
  error: string | null;
  isRunning: boolean;
}

export interface UpstreamCommit {
  sha: string;
  subject: string;
  author: string;
  when: string;
}

/** `wixy_server.routes_engine.get_engine_status`'s `updateRun` field — the
 * most recent `sync-upstream.yml` run, however it was triggered (button or
 * schedule). `conclusion` is `null` until the run finishes. */
export interface EngineUpdateRun {
  status: string;
  conclusion: string | null;
  htmlUrl: string;
  createdAt: string;
}

/** `GET /api/admin/engine/status`'s exact shape (spec/independence/04 §2) —
 * standalone-edition only; a fleet deployment 404s this route entirely. */
export interface EngineStatus {
  engineRepo: string;
  currentSha: string | null;
  commitsBehind: number | null;
  changelog: UpstreamCommit[];
  checkedAt: number | null;
  stale: boolean;
  checkError: string | null;
  updateRun: EngineUpdateRun | null;
}

/** `GET /api/admin/ai/budget`'s exact shape (spec/independence/05 §2) —
 * anthropic-backend-only; a `cmd`-backend deployment 404s this route entirely
 * (mirrors `EngineStatus`'s own standalone-only precedent). */
export interface AiBudgetStatus {
  monthToDateUsd: number;
  monthlyBudgetUsd: number;
}

/** `GET /api/admin/system/status`'s `backup` field (spec/independence/06 §3)
 * — `stale` is computed server-side (no backup has ever run, the last run
 * failed/wasn't verified, or it's more than 48h old), never derived from
 * `lastAttemptAt` client-side. */
export interface BackupStatusSummary {
  lastAttemptAt: string | null;
  ok: boolean | null;
  verified: boolean | null;
  error: string | null;
  stale: boolean;
}

/** `GET /api/admin/system/status`'s exact shape (spec/independence/06 §3) —
 * NOT edition-gated (unlike `EngineStatus`/`AiBudgetStatus` above): a
 * system-health summary is meaningful on both editions. */
export interface SystemStatus {
  backup: BackupStatusSummary;
  diskUsage: { totalBytes: number; usedBytes: number; freeBytes: number };
  lastPublish: { version: number; when: string } | null;
  engine: { currentSha: string | null; edition: string };
  /** spec/server-chat/00-brief.md §5.10 — the "Server" panel's decoy reads
   * this for its Uptime/Media processing rows. Optional because it's only
   * populated once P1's backend parcel lands the field (this frontend type
   * is ahead of that landing so `server/decoy.ts` can build against it now);
   * `undefined` on an older server, which `decoy.ts` renders as "—". */
  server?: { startedAt: number; mediaProcessing: "ok" | "degraded" | "unavailable" };
}

/** `wixy_server.chats.conversation_summary`'s exact shape (spec/06 §1) — the
 * shared wire type both `GET/POST /api/admin/chat/conversations` and
 * `GET /api/admin/state`'s `chats` field return.
 *
 * `working` (decisions/00097) is a live "is the assistant actively working
 * on this conversation right now" flag, distinct from `status` (which is
 * about PROVISIONING — pending/ready/failed, not the ongoing back-and-forth
 * on an already-ready conversation). Server-computed and TTL-cached
 * (`chat_working.WorkingCache`) from the same cmd `activity` freshness rule
 * the open conversation's own status strip uses client-side. */
export interface ConversationSummary {
  convId: string;
  title: string;
  createdAt: string;
  status: "pending" | "ready" | "failed";
  failureReason: string | null;
  failureMessage: string | null;
  working: boolean;
}

/** A `choice`-kind `AdminField`'s one selectable value — mirrors
 * `builder.config.AdminFieldOption` exactly (decisions/00098). */
export interface AdminFieldOption {
  value: string;
  label: string;
}

/** One editable property of a collection item — mirrors
 * `builder.config.AdminField`. `kind` picks the panel control: `image` opens
 * the media picker, `text` renders an inline input, `choice` renders a
 * `<select>` from `options`, `toggle` renders an on/off switch, `url`
 * renders an inline input with an "Open" link alongside it once a value is
 * present (`options` empty for every kind but `choice`).
 *
 * A `choice` field's select options come from EITHER the static `options`
 * array OR, when `optionsFrom` names another collection's dotted path
 * (decisions/00124), that collection's OWN current items — each item's
 * `value`/`label` fields become one option, kept live as she edits that
 * collection (staged changes included, not just what's saved). `optionsFrom`
 * takes priority over `options` when both are present.
 *
 * `required` gates the add-new-item wizard's "Save" button
 * (`isNewItemComplete`) — blank while true and the field is empty. */
export interface AdminField {
  key: string;
  kind: "image" | "text" | "choice" | "toggle" | "url";
  label: string;
  options: AdminFieldOption[];
  optionsFrom: string | null;
  required: boolean;
}

/** A single array in the section's page content the panel manages as a
 * whole — mirrors `builder.config.AdminCollection`. `path` is its dotted
 * content path (e.g. `gallery.sliders`); `schema` names the
 * `builder/schemas/<schema>.schema.json` a new item must satisfy.
 * `alignAspect` is the frame a two-image item is displayed in (from the
 * registry's `alignAspect` "W:H", `null` when unset) — when present and the
 * collection has ≥2 `image` fields, the panel offers the before/after
 * aligner on its cards (decisions/00111). */
export interface AdminCollection {
  path: string;
  label: string;
  itemNoun: string;
  schema: string;
  alignAspect: { w: number; h: number } | null;
  /** Groups this collection under a named tab within its section's panel
   * (decisions/00125) — collections sharing the same text render together,
   * switchable via a tab strip. `null` joins the section's default group. */
  tab: string | null;
  fields: AdminField[];
}

/** One registry-configured admin nav entry + management screen (Inv 1 — no
 * site literals in engine code; mirrors `builder.config.AdminSection`
 * exactly, decisions/00098). The engine renders whatever sections
 * `state.adminSections` lists; `id` is opaque to the router/shell. */
export interface AdminSection {
  id: string;
  navLabel: string;
  title: string;
  description: string;
  page: string;
  collections: AdminCollection[];
}

export interface StateResponse {
  project: { slug: string; name: string; domain: string };
  pages: PageSummary[];
  draft: { rev: number; opCount: number };
  live: { version: number; sha: string } | null;
  upstream: {
    aheadOfPublished: UpstreamCommit[];
    fetchedAt: string | null;
  };
  publishJob: PublishJobData | null;
  chats: ConversationSummary[];
  adminSections: AdminSection[];
  /** Whether the active AI backend supports image attachments (decisions/
   * 00103) — the chat composer's attach affordance is hidden entirely when
   * this is false rather than letting the owner attach something that will
   * 422 on send. `CmdAIBackend` (fleet, the default) is true; the standalone/
   * anthropic backend is false until its own milestone-6-gated work lands. */
  chatAttachmentsSupported: boolean;
}

/** One changed overlay key (`GET /api/admin/publish/preview`'s per-entry
 * shape) — `kind` is a binding kind (text/img/href/bg/attr/list/if) or the
 * synthetic `"theme"` for a `theme.json` key (spec/05 §5's "theme token
 * chips"; theme keys have no `data-wx-*` binding of their own). */
export interface PublishDiffEntry {
  key: string;
  kind: string;
  old: JsonValue;
  new: JsonValue;
  /** Human wording from the server (decisions/00219): "Paragraph 2", "Button
   * text"… Absent on an older server — the UI de-camel-cases `key` instead. */
  label?: string;
  /** Where on the page it sits ("Section “Quality from within”"). */
  hint?: string;
  /** An owner note (a `previewOnlyClasses` element) — never website text. */
  previewOnly?: boolean;
}

/** The publish preview's in-context facts (decisions/00220): which pages have
 * changes to show in a frame, plus the plain-line cases. */
export interface ReviewSummary {
  pages: Array<{ slug: string; title: string; count: number; notes: number }>;
  pagesAdded: Array<{ slug: string; title: string }>;
  pagesDeleted: Array<{ slug: string; title: string }>;
  themeChanged: boolean;
  /** A page to show a theme-only draft on. */
  anyPage: string | null;
}

export interface ValidateError {
  code: string;
  message: string;
  file?: string;
  key?: string;
}

export interface PublishPreview {
  /** Keyed by page slug, `"_global"`, or `"theme"` — same grouping the ledger's
   * own `changed` summary uses. */
  changes: Record<string, PublishDiffEntry[]>;
  /** `{file_key: "Skin Boosters"}` — each group's human name (decisions/00219). */
  titles?: Record<string, string>;
  review?: ReviewSummary;
  /** Staged media changes (decisions/00080): filenames with a replacement or
   * deletion pending at this publish. */
  mediaChanges: { replaced: string[]; deleted: string[] };
  /** Total staged draft changes: content ops + staged page adds/deletes (a
   * staged page deletion produces no `changes` entries, so the drawer's
   * nothing-to-publish rule — decisions/00071 — counts this, not the groups)
   * + staged media replacements/deletions. */
  opCount: number;
  validate: { ok: boolean; errors: ValidateError[] };
}

export type PublishOutcome =
  | { kind: "ok"; version: number; sha: string }
  | { kind: "conflict"; message: string }
  | { kind: "failed"; message: string };

/** `POST /api/admin/draft/repair`'s outcome (decisions/00095) — the review
 * drawer's "Fix it for me" button. `actions` are the plain-English lines of
 * what was actually changed (empty if nothing needed fixing); `validate` is
 * the SAME full-check result `PublishPreview.validate` carries, so the
 * drawer can tell in one response whether the repair fully unblocked
 * publishing or the owner still needs to send a report. */
export type RepairOutcome =
  | { kind: "ok"; rev: number; actions: string[]; validate: { ok: boolean; errors: ValidateError[] } }
  | { kind: "conflict"; message: string }
  | { kind: "failed"; message: string };

/** `POST /api/admin/report`'s outcome (decisions/00095) — a report is always
 * SAVED server-side regardless (never a failure outcome to show the owner);
 * `emailed` only distinguishes which confirmation toast the drawer shows. */
export interface SendReportOutcome {
  emailed: boolean;
}

/** `GET /api/admin/publishes`'s per-entry shape (spec/04 §6, `wixy_server.
 * ledger.LedgerEntry.to_dict()`) — a publish entry carries `message`/`source`/
 * `changed`; a restore entry carries `action`/`of` instead (never both). */
export interface PublishesEntry {
  version: number;
  sha: string;
  when: string;
  live: boolean;
  message?: string;
  source?: "editor" | "upstream" | "mixed";
  changed?: Record<string, string[]>;
  action?: "restore";
  of?: number;
}

/** `GET /api/admin/publishes/{version}/diff`'s shape (decisions/00070) — what
 * that version actually changed on the live site, computed server-side as the
 * content diff between its own SHA and the previous ledger entry's SHA (so
 * upstream/AI-lane merges and restore entries are covered, not just the
 * editor-lane keys the ledger's `changed` summary names). `changes` reuses
 * the publish preview's exact per-entry shape so both render with the same
 * component; `of` is the baseline version (null for the first entry ever
 * recorded). */
export interface VersionDiff {
  version: number;
  of: number | null;
  changes: Record<string, PublishDiffEntry[]>;
  titles?: Record<string, string>;
}

export type RestoreOutcome =
  | { kind: "ok"; version: number; sha: string; of: number }
  | { kind: "conflict"; message: string }
  | { kind: "failed"; message: string };

/** `pages/duplicate` and `pages/delete`'s outcome (milestone 9 slice 4) — a
 * single ok/failed shape rather than `PublishOutcome`'s 3-way kind: neither
 * caller (`pagesPanel.ts`) needs to distinguish a 404/409/422 from each
 * other, only whether it worked and, if not, why (the server's own detail
 * message, shown verbatim). */
export type PageOpOutcome = { ok: true } | { ok: false; message: string };

export interface ContentResponse {
  content: Record<string, JsonValue>;
  bindings: PageBindings;
}

/** `GET /api/admin/media`'s per-item shape (milestone 8 slice 1's extension —
 * `wixy_server/routes_admin_api.py`'s `_media_item`): dimensions/size are always
 * present for a real file on disk; `references` lists the content keys (outermost
 * granularity, decisions/00020 decision 3) using this file, empty if unused. */
/** A media item from `GET /api/admin/media` (spec/02 §9): `width`/`height` are
 * present for a real file on disk; `references` lists the content keys (outermost
 * granularity) using it; `stagedReplace`/`stagedDelete` mark publish-pending
 * changes (decisions/00080) — a staged replacement's `url` already serves the
 * new bytes from the staging area.
 *
 * `url` and `contentSrc` are deliberately different fields (decisions/00095):
 * `url` is a DISPLAY path — always safe to drop into an `<img src>` on an admin-ui
 * page or (thanks to preview.py's `<base href="/">`) inside the live-preview
 * iframe. `contentSrc` is the form a picked image must be STORED as in content
 * JSON — `images/<name>` for a repo image (what every hand-authored content value
 * and `builder/validate.py`'s existence check expect), `/admin/draft-media/<name>`
 * for a draft upload (already the form the publish pipeline rewrites). Picking
 * `url` as a content value was root cause C of the 2026-07-28 gallery
 * publish-corruption incident. */
export interface MediaItem {
  name: string;
  url: string;
  contentSrc: string;
  source: "repo" | "draft";
  sizeBytes: number;
  width: number | null;
  height: number | null;
  references: string[];
  stagedReplace?: boolean;
  stagedDelete?: boolean;
}

/** `theme/theme.json`'s shape (spec/02 §4), as returned by `GET /api/admin/theme` —
 * already draft-overlay-merged server-side, same as `ContentResponse.content`. */
export interface ThemeData {
  colors: Record<string, string>;
  shadow: string;
  fonts: Record<string, FontSpec>;
}

/** `content/_global.json`'s current (overlay-merged) shape — read loosely
 * (decisions/00127), same as `ContentResponse.content`, since it carries many
 * keys (`brand`, `footer`, `hours`, `nav`, `social`, …) beyond the three
 * (`phone`, `email`, `address`) Settings > Contact reads/writes; callers read
 * defensively (`typeof value === "string"`) rather than trusting a strict
 * shape for the whole file. */
export type GlobalSettings = Record<string, JsonValue>;

/** `"rejected"` is the draft-write gate's 422 (decisions/00095) — a batch the
 * server can never accept as-is, distinct from `"conflict"`'s 409 (a stale
 * rev, fixed by refetching and retrying the SAME ops). */
export type PatchResult =
  | { kind: "ok"; rev: number }
  | { kind: "conflict" }
  | { kind: "rejected"; message: string };

/** `POST .../messages`'s response — `buffered: true` while the conversation
 * is still provisioning (spec/06 §1: cmd buffers the send itself; the
 * composer shows "queued"). */
export interface SendMessageResult {
  accepted: boolean;
  buffered: boolean;
}

/** `POST .../attachments`'s response (decisions/00103) — `width`/`height` are
 * cmd's OWN converted-image dimensions (after its resize-to-1568/WEBP
 * pipeline), the right numbers for a composer preview caption, not the
 * original upload's. Staged for a later `sendMessage(..., attachmentIds)`
 * call; not itself part of a send. */
export interface ChatAttachment {
  attachmentId: string;
  width: number | null;
  height: number | null;
}

/** One image attached to a transcript message (decisions/00110) — recovered
 * server-side either from cmd's driver-path `Attachments:` footer or from
 * wixy's own send log (for stream-json sends, whose image blocks cmd's
 * decoder drops on read-back). Bytes come from wixy's own proxy route
 * (`chatUploadBytesUrl`), never from cmd's localhost surface directly. */
export interface ChatAttachmentRefData {
  uploadId: string;
  name: string | null;
  width: number | null;
  height: number | null;
}

/** The URL a transcript attachment's bytes are served from (decisions/00110)
 * — wixy's own admin-origin proxy of cmd's `/api/uploads/{id}/bytes`, so the
 * browser never sees cmd's localhost-only surface. The bytes are immutable
 * (converted once, at upload), so the URL needs no cache-busting. */
export function chatUploadBytesUrl(uploadId: string): string {
  return `/api/admin/chat/uploads/${encodeURIComponent(uploadId)}/bytes`;
}

/** `GET .../stream`'s per-event `message` payload (spec/06 §1's decoded
 * `/messages` shape, camelCased). `attachments` is present only when the
 * message carries images (decisions/00110) — a plain text message's envelope
 * is byte-identical to before that feature. */
export interface ChatMessageData {
  index: number;
  role: string;
  kind: string;
  text: string | null;
  timestamp: string;
  toolName: string | null;
  truncated: boolean;
  attachments?: ChatAttachmentRefData[];
}

/** `GET .../stream`'s per-event `status` payload — `processKind`/
 * `handoverState` are surfaced for completeness even though the status dot
 * (spec/06 §1) is driven primarily by `activity` freshness, not process
 * liveness. */
export interface ChatStatusData {
  activity: string | null;
  processKind: string | null;
  handoverState: string | null;
}

/** One task in a `tasks` stream event (decisions/00097 — the `wixy-tasks`
 * fenced-block protocol, `wixy_server/chat_tasks.py:TaskItem`). */
export interface ChatTaskData {
  label: string;
  status: "pending" | "doing" | "done";
}

/** `GET .../stream`'s SSE envelope (spec/06 §1: "server-sent message, status,
 * error events") — a plain `data:` event carrying a `type` discriminator
 * (matches `publishDrawer.ts`'s existing convention on this codebase's one
 * other SSE endpoint; also sidesteps `EventSource`'s special-cased `error`
 * event NAME, which would otherwise collide with the connection-level
 * `onerror` callback).
 *
 * `tasks` (decisions/00097) carries the LATEST `wixy-tasks` block an
 * assistant text message embedded, already stripped out of that message's
 * own `text` server-side — `messageIndex` is which message it came from,
 * for reference only (the panel keeps just the latest tasks array, not a
 * per-message history of them). */
export type ConversationStreamEvent =
  | { type: "message"; message: ChatMessageData }
  | { type: "status"; status: ChatStatusData }
  | { type: "tasks"; tasks: ChatTaskData[]; messageIndex: number }
  | { type: "error"; detail: string };

const TIMEOUT_MS = 10_000;
const MAX_ATTEMPTS = 3;
const RETRY_BASE_MS = 500;
// decisions/00114 — publish and restore are LONG-RUNNING and NOT idempotent:
// each one fetches from GitHub, commits, pushes, rebuilds the site and swaps
// the live pointer, which routinely outruns the 10s budget above on a phone
// connection. Aborting one at 10s and blindly re-POSTing it is what made a
// SUCCESSFUL publish report itself as a failure (2026-08-03, version 29): the
// retry hit the server's 409 guard and the drawer read that as the outcome.
// So these two get exactly ONE attempt and a backstop timeout far beyond any
// real run — their true outcome is resolved from the publish JOB, not here.
const LONG_TIMEOUT_MS = 600_000;

interface FetchPolicy {
  timeoutMs: number;
  maxAttempts: number;
}

const DEFAULT_POLICY: FetchPolicy = { timeoutMs: TIMEOUT_MS, maxAttempts: MAX_ATTEMPTS };
const LONG_RUNNING_POLICY: FetchPolicy = { timeoutMs: LONG_TIMEOUT_MS, maxAttempts: 1 };

export class ApiError extends Error {
  readonly status: number | undefined;

  constructor(message: string, status?: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** spec/05 §7's fetch discipline: a 10s timeout per attempt, up to 3 attempts
 * with a linear backoff. Retries network failures and 5xx only — a 4xx is the
 * server's considered answer (e.g. PATCH /draft's 409 is an expected outcome the
 * OpQueue itself handles, never something blind retrying would resolve).
 *
 * `policy` overrides that per call for the endpoints the discipline does NOT
 * fit (decisions/00114) — see `LONG_RUNNING_POLICY`. Blind retry is only ever
 * safe on an idempotent request; every caller left on the default is one. */
async function fetchWithRetry(
  input: string,
  init?: RequestInit,
  policy: FetchPolicy = DEFAULT_POLICY,
): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= policy.maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), policy.timeoutMs);
    try {
      const response = await fetch(input, { ...init, signal: controller.signal });
      if (response.status >= 500 && attempt < policy.maxAttempts) {
        lastError = new ApiError(`${input} -> ${response.status}`, response.status);
        continue;
      }
      return response;
    } catch (error) {
      lastError = error;
    } finally {
      clearTimeout(timer);
    }
    if (attempt < policy.maxAttempts) await delay(RETRY_BASE_MS * attempt);
  }
  throw lastError instanceof Error ? lastError : new ApiError("request failed");
}

function isDetailBody(value: unknown): value is { detail: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>)["detail"] === "string"
  );
}

async function parseJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    // FastAPI's HTTPException bodies are `{"detail": "<message>"}` — surfacing it
    // gives a real, specific error (e.g. DELETE /media's 409 "still referenced
    // by: …") instead of a generic "request failed with status 409" for every
    // endpoint alike.
    const detail = await response
      .json()
      .then((body: unknown) => (isDetailBody(body) ? body.detail : null))
      .catch(() => null);
    throw new ApiError(detail ?? `request failed with status ${response.status}`, response.status);
  }
  return (await response.json()) as T;
}

/** Same detail-extraction as `parseJson`, for a response the caller handles as
 * an expected (not thrown) outcome — `POST /publish`'s 409/502 both carry a
 * real, specific `detail` message worth showing verbatim (spec/05 §5: "a
 * failure state with the full error log inline"). */
async function extractDetail(response: Response, fallback: string): Promise<string> {
  const detail = await response
    .json()
    .then((body: unknown) => (isDetailBody(body) ? body.detail : null))
    .catch(() => null);
  return detail ?? fallback;
}

/** Version-pinned thumbnail URL for the Pages panel (decisions/00078): `?v=`
 * carries the caller's current draft rev so a capture uploaded after an edit
 * is refetched instead of served from heuristic cache. */
export function thumbnailUrl(slug: string, rev: number): string {
  return `/api/admin/pages/${encodeURIComponent(slug)}/thumbnail?v=${rev}`;
}

/** The engine's own version identity from `/api/version` (decisions/00109):
 * `shaFull` detects "a deploy landed since this page loaded"; `count` is the
 * human-facing `v N` number the status-bar badge shows (first-parent count of
 * HEAD, baked as `WIXY_ENGINE_VERSION` on image builds). Either can be null on
 * a gitless/pip-installed image. */
export interface ServerVersion {
  shaFull: string | null;
  count: number | null;
}

export interface AdminApi {  getState(): Promise<StateResponse>;
  getServerVersion(): Promise<ServerVersion | null>;
  getVersionNotes(since: string | null): Promise<string[] | null>;
  getContent(page: string): Promise<ContentResponse>;
  patchDraft(expectedRev: number, ops: DraftOp[]): Promise<PatchResult>;
  discardDraft(): Promise<{ rev: number }>;
  getMedia(): Promise<MediaItem[]>;
  uploadMedia(file: File): Promise<MediaItem>;
  deleteMedia(name: string): Promise<{ deleted?: boolean; stagedDelete?: boolean }>;
  replaceMedia(name: string, blob: Blob): Promise<MediaItem>;
  unstageReplaceMedia(name: string): Promise<{ deleted: boolean }>;
  unstageDeleteMedia(name: string): Promise<{ deleted: boolean }>;
  putThumbnail(slug: string, blob: Blob): Promise<{ ok: boolean }>;
  getTheme(): Promise<ThemeData>;
  getGlobalSettings(): Promise<GlobalSettings>;
  getPublishPreview(): Promise<PublishPreview>;
  publish(message: string, expectedRev: number): Promise<PublishOutcome>;
  repairDraft(expectedRev: number): Promise<RepairOutcome>;
  sendReport(context: string, note?: string): Promise<SendReportOutcome>;
  getPublishes(limit?: number): Promise<PublishesEntry[]>;
  getVersionDiff(version: number): Promise<VersionDiff>;
  restore(version: number): Promise<RestoreOutcome>;
  duplicatePage(fromSlug: string, slug: string, navLabel: string, expectedRev: number): Promise<PageOpOutcome>;
  deletePage(slug: string, expectedRev: number): Promise<PageOpOutcome>;
  createConversation(
    firstMessage?: string,
    attachmentIds?: string[],
  ): Promise<ConversationSummary>;
  getConversations(): Promise<ConversationSummary[]>;
  sendMessage(
    convId: string,
    text: string,
    idempotencyKey: string,
    attachmentIds?: string[],
  ): Promise<SendMessageResult>;
  uploadChatAttachment(convId: string, file: File): Promise<ChatAttachment>;
  /** Session-less variant for the "New conversation" compose (decisions/
   * 00110) — no conversation exists to scope the upload to yet; cmd treats
   * the session id as an optional janitor hint only. */
  stageChatUpload(file: File): Promise<ChatAttachment>;
  renameConversation(convId: string, title: string): Promise<ConversationSummary>;
  getEngineStatus(): Promise<EngineStatus>;
  triggerEngineUpdate(): Promise<{ triggered: true }>;
  triggerEngineRollback(): Promise<{ triggered: true }>;
  getAiBudgetStatus(): Promise<AiBudgetStatus>;
  getSystemStatus(): Promise<SystemStatus>;
}

export function createApi(): AdminApi {
  return {
    async getState() {
      return parseJson<StateResponse>(await fetchWithRetry("/api/admin/state"));
    },

    /** The server's deployed engine version (unauthenticated `/api/version`) — used
     * by the status-bar version badge (decisions/00109) to pin what THIS page is
     * running and to flag when a Slots deploy has landed past it. */
    async getServerVersion(): Promise<ServerVersion | null> {
      try {
        const version = await parseJson<{
          commit?: { sha_full?: string | null; count?: number | null };
        }>(await fetchWithRetry("/api/version"));
        return {
          shaFull: version.commit?.sha_full ?? null,
          count: version.commit?.count ?? null,
        };
      } catch {
        return null;
      }
    },

    /** The user-facing "what's new" lines for the update popup (decisions/00112):
     * `Release-note:` trailers harvested from the commits between `since` and the
     * server's HEAD. The server dedupes, orders chronologically, and substitutes
     * the generic fallback line — null here only means "couldn't fetch at all". */
    async getVersionNotes(since: string | null): Promise<string[] | null> {
      try {
        const body = await parseJson<{ notes?: string[] }>(
          await fetchWithRetry(
            `/api/version/notes${since !== null ? `?since=${encodeURIComponent(since)}` : ""}`,
          ),
        );
        return Array.isArray(body.notes) ? body.notes : null;
      } catch {
        return null;
      }
    },
    async getContent(page) {
      return parseJson<ContentResponse>(
        await fetchWithRetry(`/api/admin/content/${encodeURIComponent(page)}`),
      );
    },
    async patchDraft(expectedRev, ops) {
      const response = await fetchWithRetry("/api/admin/draft", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRev, ops }),
      });
      if (response.status === 409) return { kind: "conflict" };
      if (response.status === 422) {
        // The draft-write gate rejected this batch (decisions/00095) — not
        // retryable, the opQueue drops it rather than looping forever.
        return {
          kind: "rejected",
          message: await extractDetail(response, "that change couldn't be saved"),
        };
      }
      const body = await parseJson<{ rev: number }>(response);
      return { kind: "ok", rev: body.rev };
    },
    async discardDraft() {
      return parseJson<{ rev: number }>(
        await fetchWithRetry("/api/admin/draft", { method: "DELETE" }),
      );
    },
    async getMedia() {
      const body = await parseJson<{ media: MediaItem[] }>(await fetchWithRetry("/api/admin/media"));
      return body.media;
    },
    async uploadMedia(file) {
      const formData = new FormData();
      formData.append("file", file);
      // fetchWithRetry re-sends the same FormData/File on a 5xx retry — safe
      // here specifically because the upload hash is of CONTENT, not a random id
      // (decisions/00020 decision 5): a retried identical upload resolves to the
      // SAME staged filename rather than creating a duplicate.
      const response = await fetchWithRetry("/api/admin/media", { method: "POST", body: formData });
      return parseJson<MediaItem>(response);
    },
    async deleteMedia(name) {
      const response = await fetchWithRetry(`/api/admin/media/${encodeURIComponent(name)}`, {
        method: "DELETE",
      });
      return parseJson<{ deleted?: boolean; stagedDelete?: boolean }>(response);
    },
    async replaceMedia(name, blob) {
      const response = await fetchWithRetry(`/api/admin/media/${encodeURIComponent(name)}`, {
        method: "PUT",
        headers: { "Content-Type": blob.type || "image/jpeg" },
        body: blob,
      });
      return parseJson<MediaItem>(response);
    },
    async unstageReplaceMedia(name) {
      const response = await fetchWithRetry(
        `/api/admin/media-replace/${encodeURIComponent(name)}`,
        { method: "DELETE" },
      );
      return parseJson<{ deleted: boolean }>(response);
    },
    async unstageDeleteMedia(name) {
      const response = await fetchWithRetry(
        `/api/admin/media-deletion/${encodeURIComponent(name)}`,
        { method: "DELETE" },
      );
      return parseJson<{ deleted: boolean }>(response);
    },
    async putThumbnail(slug, blob) {
      const response = await fetchWithRetry(
        `/api/admin/pages/${encodeURIComponent(slug)}/thumbnail`,
        { method: "PUT", headers: { "Content-Type": "image/jpeg" }, body: blob },
      );
      return parseJson<{ ok: boolean }>(response);
    },
    async getTheme() {
      const body = await parseJson<{ theme: ThemeData }>(await fetchWithRetry("/api/admin/theme"));
      return body.theme;
    },
    async getGlobalSettings() {
      const body = await parseJson<{ global: GlobalSettings }>(await fetchWithRetry("/api/admin/global"));
      return body.global;
    },
    async getPublishPreview() {
      return parseJson<PublishPreview>(await fetchWithRetry("/api/admin/publish/preview"));
    },
    async publish(message, expectedRev) {
      const response = await fetchWithRetry(
        "/api/admin/publish",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ message, expectedRev }),
        },
        LONG_RUNNING_POLICY,
      );
      if (response.status === 409) {
        return { kind: "conflict", message: await extractDetail(response, "publish conflict") };
      }
      if (response.status === 422) {
        // decisions/00071's nothing-to-publish refusal — not retryable, shown verbatim.
        return { kind: "failed", message: await extractDetail(response, "nothing to publish") };
      }
      if (response.status === 502) {
        return { kind: "failed", message: await extractDetail(response, "publish failed") };
      }
      const body = await parseJson<{ version: number; sha: string }>(response);
      return { kind: "ok", version: body.version, sha: body.sha };
    },
    async repairDraft(expectedRev) {
      const response = await fetchWithRetry("/api/admin/draft/repair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedRev }),
      });
      if (response.status === 409) {
        return { kind: "conflict", message: await extractDetail(response, "repair conflict") };
      }
      const body = await parseJson<{
        rev: number;
        actions: string[];
        validate: { ok: boolean; errors: ValidateError[] };
      }>(response);
      return { kind: "ok", rev: body.rev, actions: body.actions, validate: body.validate };
    },
    async sendReport(context, note) {
      const response = await fetchWithRetry("/api/admin/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(note !== undefined ? { context, note } : { context }),
      });
      return parseJson<SendReportOutcome>(response);
    },
    async getPublishes(limit) {
      const query = limit !== undefined ? `?limit=${limit}` : "";
      const body = await parseJson<{ publishes: PublishesEntry[] }>(
        await fetchWithRetry(`/api/admin/publishes${query}`),
      );
      return body.publishes;
    },
    async getVersionDiff(version) {
      return parseJson<VersionDiff>(
        await fetchWithRetry(`/api/admin/publishes/${version}/diff`),
      );
    },
    async restore(version) {
      const response = await fetchWithRetry(
        "/api/admin/restore",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ version }),
        },
        LONG_RUNNING_POLICY,
      );
      if (response.status === 409) {
        return { kind: "conflict", message: await extractDetail(response, "restore conflict") };
      }
      if (response.status === 422) {
        return { kind: "failed", message: await extractDetail(response, "restore failed") };
      }
      const body = await parseJson<{ version: number; sha: string; of: number }>(response);
      return { kind: "ok", version: body.version, sha: body.sha, of: body.of };
    },
    async duplicatePage(fromSlug, slug, navLabel, expectedRev) {
      const response = await fetchWithRetry("/api/admin/pages/duplicate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ from: fromSlug, slug, navLabel, expectedRev }),
      });
      if (!response.ok) {
        return { ok: false, message: await extractDetail(response, "duplicate failed") };
      }
      return { ok: true };
    },
    async deletePage(slug, expectedRev) {
      const response = await fetchWithRetry("/api/admin/pages/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slug, expectedRev }),
      });
      if (!response.ok) {
        return { ok: false, message: await extractDetail(response, "delete failed") };
      }
      return { ok: true };
    },
    async createConversation(firstMessage, attachmentIds) {
      const response = await fetchWithRetry("/api/admin/chat/conversations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(firstMessage !== undefined ? { firstMessage } : {}),
          // decisions/00110: images for the FIRST turn (staged via
          // stageChatUpload beforehand) — cmd's new-chat folds them into the
          // opening message as real image blocks.
          ...(attachmentIds !== undefined && attachmentIds.length > 0 ? { attachmentIds } : {}),
        }),
      });
      return parseJson<ConversationSummary>(response);
    },
    async getConversations() {
      const body = await parseJson<{ conversations: ConversationSummary[] }>(
        await fetchWithRetry("/api/admin/chat/conversations"),
      );
      return body.conversations;
    },
    async sendMessage(convId, text, idempotencyKey, attachmentIds) {
      const response = await fetchWithRetry(
        `/api/admin/chat/conversations/${encodeURIComponent(convId)}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text,
            idempotencyKey,
            ...(attachmentIds !== undefined ? { attachmentIds } : {}),
          }),
        },
      );
      return parseJson<SendMessageResult>(response);
    },
    async uploadChatAttachment(convId, file) {
      const formData = new FormData();
      formData.append("file", file);
      const response = await fetchWithRetry(
        `/api/admin/chat/conversations/${encodeURIComponent(convId)}/attachments`,
        { method: "POST", body: formData },
      );
      return parseJson<ChatAttachment>(response);
    },
    async stageChatUpload(file) {
      const formData = new FormData();
      formData.append("file", file);
      const response = await fetchWithRetry("/api/admin/chat/uploads", {
        method: "POST",
        body: formData,
      });
      return parseJson<ChatAttachment>(response);
    },
    async renameConversation(convId, title) {
      const response = await fetchWithRetry(
        `/api/admin/chat/conversations/${encodeURIComponent(convId)}/rename`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title }),
        },
      );
      return parseJson<ConversationSummary>(response);
    },
    async getEngineStatus() {
      return parseJson<EngineStatus>(await fetchWithRetry("/api/admin/engine/status"));
    },
    async triggerEngineUpdate() {
      // Content-Type is required even with no body (CSRF guard, Fable review
      // PR #74 R1) — a cross-site form POST can never send this header.
      return parseJson<{ triggered: true }>(
        await fetchWithRetry("/api/admin/engine/update", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
        }),
      );
    },
    async triggerEngineRollback() {
      return parseJson<{ triggered: true }>(
        await fetchWithRetry("/api/admin/engine/rollback", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
        }),
      );
    },
    async getAiBudgetStatus() {
      return parseJson<AiBudgetStatus>(await fetchWithRetry("/api/admin/ai/budget"));
    },
    async getSystemStatus() {
      return parseJson<SystemStatus>(await fetchWithRetry("/api/admin/system/status"));
    },
  };
}

export interface ConversationStreamHandle {
  close(): void;
}

/** Opens the SSE stream for one conversation (spec/06 §1's "Live updates").
 * A free function, not part of `AdminApi` — mirrors `publishDrawer.ts`'s own
 * `openStream` (there's exactly one active stream connection at a time, tied
 * to whichever conversation panel is open, not a general API call). Trusts
 * the event shape (same-origin, our own server) rather than runtime-validating
 * it, matching `publishDrawer.ts`'s precedent — only a genuinely malformed/
 * partial JSON parse is swallowed, never a wrong-shape object.
 *
 * `includeThinking` (spec/06 §1's "show reasoning" toggle, default off) has
 * no dedicated endpoint (spec/04 §8's admin API index lists none) — toggling
 * it means closing this connection and reopening with the flag set, which is
 * the caller's (`chatPanel.ts`) job, not this function's. */
export function openConversationStream(
  convId: string,
  onEvent: (event: ConversationStreamEvent) => void,
  includeThinking = false,
): ConversationStreamHandle {
  const query = includeThinking ? "?includeThinking=true" : "";
  const source = new EventSource(
    `/api/admin/chat/conversations/${encodeURIComponent(convId)}/stream${query}`,
  );
  source.onmessage = (event: MessageEvent<string>) => {
    try {
      onEvent(JSON.parse(event.data) as ConversationStreamEvent);
    } catch {
      // A malformed/partial event is never fatal — the next tick carries
      // current state again (routes_chat.py's own poll loop, like
      // publish_stream, re-derives from scratch each tick).
    }
  };
  return { close: () => source.close() };
}
