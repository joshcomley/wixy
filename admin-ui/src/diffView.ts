// Shared "old → new" diff rendering (decisions/00070): the publish review
// drawer (draft vs live) and the history panel's per-version Changes view
// (version vs its predecessor) both render the same
// `{file_key: PublishDiffEntry[]}` shape — one component, one stylesheet
// block (`.wx-diff-*` in style.css). Extracted from publishDrawer.ts, whose
// own DOM/classes are preserved exactly so its rendering is unchanged.
//
// List entries (whole-array ops — opening hours, footer links, treatment
// cards) render as per-item human lines rather than a raw JSON dump or an
// uninformative "7 item(s)" count (decisions/00081): aligned by index, each
// changed item shows its identity label (day/title/label/name, else its first
// string value) and the fields that changed — "Wednesday: value: By phone
// enquiry → Closed" — with added/removed items summarised on one line each.

// Readable layout (decisions/00219): each change is a stacked, full-width card — a
// human label (the server's `label`/`hint`, else the de-camel-cased key), then a
// "Before" block and an "After" block with the removed/added WORDS highlighted. An
// owner note (`previewOnly`) reads "Marked as done" when cleared and is always
// labelled as a note, never as website text.

import type { PublishDiffEntry } from "./api";

export interface DiffGroupsOptions {
  /** Shown (as `.wx-diff-empty`) when there are no changes at all. */
  emptyText: string;
  /** `{file_key: "Skin Boosters"}` from the server's `titles` — a group heading
   * shows the page's own name; absent keys fall back to a de-slugged file key. */
  titles?: Record<string, string> | undefined;
  /** Optional trailing action per change row (the history panel's Reinstate
   * button); return `null` for rows that should get none. */
  renderRowAction?: (fileKey: string, entry: PublishDiffEntry) => HTMLElement | null;
}

/** Beyond this many changed-item lines a list row truncates to "…and N more"
 * (a 7-day hours edit is typical; a 60-card gallery reorder shouldn't bury
 * the rest of the review). */
const MAX_LIST_LINES = 10;

/** Keys that usually NAME an item (checked first for the per-item label, in
 * order) before falling back to the item's first string value. */
const IDENTITY_KEYS = ["day", "title", "label", "name", "heading"];

const MAX_SCALAR_CHARS = 80;

function isImageKind(kind: string): boolean {
  return kind === "img" || kind === "bg";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatScalar(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") {
    return value.length > MAX_SCALAR_CHARS ? `${value.slice(0, MAX_SCALAR_CHARS - 1)}…` : value;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  const json = JSON.stringify(value);
  return json.length > MAX_SCALAR_CHARS ? `${json.slice(0, MAX_SCALAR_CHARS - 1)}…` : json;
}

/** The per-item label ("Wednesday", "Privacy") — identity-ish keys first,
 * then the item's first non-empty string, then its first primitive, then a
 * positional fallback. */
function itemLabel(item: unknown, index: number): string {
  if (isRecord(item)) {
    for (const key of IDENTITY_KEYS) {
      const value = item[key];
      if (typeof value === "string" && value.trim() !== "") return value;
    }
    for (const value of Object.values(item)) {
      if (typeof value === "string" && value.trim() !== "") return value;
    }
    for (const value of Object.values(item)) {
      if (typeof value === "number" || typeof value === "boolean") return String(value);
    }
    return `Item ${index + 1}`;
  }
  return formatScalar(item);
}

/** The one-line summary for an added/removed item: its string values in key
 * order ("Monday, 10:00 – 19:00"), falling back to primitives/JSON. */
function summarizeItem(item: unknown): string {
  if (isRecord(item)) {
    const strings = Object.values(item).filter(
      (v): v is string => typeof v === "string" && v.trim() !== "",
    );
    if (strings.length > 0) return strings.slice(0, 3).join(", ");
    const primitives = Object.values(item)
      .filter((v) => typeof v === "number" || typeof v === "boolean")
      .map(String);
    if (primitives.length > 0) return primitives.slice(0, 3).join(", ");
    return "entry";
  }
  return formatScalar(item);
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Field-level change lines for one aligned item pair ("value: Closed → By
 * phone enquiry"); empty when the items are equal. */
function diffItemFields(oldItem: unknown, newItem: unknown): string[] {
  if (isRecord(oldItem) && isRecord(newItem)) {
    const keys = [...new Set([...Object.keys(oldItem), ...Object.keys(newItem)])].sort();
    const lines: string[] = [];
    for (const key of keys) {
      const oldValue = oldItem[key];
      const newValue = newItem[key];
      if (deepEqual(oldValue, newValue)) continue;
      lines.push(`${key}: ${formatScalar(oldValue)} → ${formatScalar(newValue)}`);
    }
    return lines;
  }
  return deepEqual(oldItem, newItem) ? [] : [`${formatScalar(oldItem)} → ${formatScalar(newItem)}`];
}

/** The per-item change lines for a whole-array op, aligned by index. */
function diffLists(oldValue: unknown[], newValue: unknown[]): Array<{ label: string; detail: string }> {
  const changes: Array<{ label: string; detail: string }> = [];
  const length = Math.max(oldValue.length, newValue.length);
  for (let i = 0; i < length; i += 1) {
    const oldItem: unknown = i < oldValue.length ? oldValue[i] : undefined;
    const newItem: unknown = i < newValue.length ? newValue[i] : undefined;
    if (oldItem === undefined) {
      changes.push({ label: itemLabel(newItem, i), detail: `Added: ${summarizeItem(newItem)}` });
    } else if (newItem === undefined) {
      changes.push({ label: itemLabel(oldItem, i), detail: `Removed: ${summarizeItem(oldItem)}` });
    } else {
      for (const line of diffItemFields(oldItem, newItem)) {
        changes.push({ label: itemLabel(newItem, i), detail: line });
      }
    }
  }
  return changes;
}

interface Segment {
  text: string;
  changed: boolean;
}

/** Beyond this many words per side the O(n·m) alignment is skipped (the plain text
 * shows with no highlighting rather than freezing a phone on a huge paragraph). */
const MAX_DIFF_WORDS = 500;

function tokenize(text: string): string[] {
  // A word (or one punctuation mark) with the whitespace around it, so a changed run
  // highlights as one block ("New treatment") and a trailing comma is its own token.
  // Must match wixy_server/review_marks.py `_tokens`.
  return text.match(/\s*(?:[\p{L}\p{N}_'\u2019-]+|[^\p{L}\p{N}_\s])\s*/gu) ?? [];
}

function pushSegment(out: Segment[], text: string, changed: boolean): void {
  const last = out[out.length - 1];
  if (last !== undefined && last.changed === changed) last.text += text;
  else out.push({ text, changed });
}

/** Word-level before/after highlighting: longest-common-subsequence over words
 * (compared without their surrounding whitespace). Returns
 * `null` when there is nothing useful to highlight (no shared words at all, or too
 * big) so the caller shows plain text. */
export function wordDiff(
  before: string,
  after: string,
): { before: Segment[]; after: Segment[] } | null {
  const a = tokenize(before);
  const b = tokenize(after);
  if (a.length === 0 || b.length === 0) return null;
  if (a.length > MAX_DIFF_WORDS || b.length > MAX_DIFF_WORDS) return null;
  const width = b.length + 1;
  const table = new Uint16Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        (a[i] ?? "").trim() === (b[j] ?? "").trim()
          ? (table[(i + 1) * width + j + 1] ?? 0) + 1
          : Math.max(table[(i + 1) * width + j] ?? 0, table[i * width + j + 1] ?? 0);
    }
  }
  const outBefore: Segment[] = [];
  const outAfter: Segment[] = [];
  let shared = 0;
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const left = a[i] ?? "";
    const right = b[j] ?? "";
    if (left.trim() === right.trim()) {
      pushSegment(outBefore, left, false);
      pushSegment(outAfter, right, false);
      if (left.trim() !== "") shared += 1;
      i += 1;
      j += 1;
    } else if ((table[(i + 1) * width + j] ?? 0) >= (table[i * width + j + 1] ?? 0)) {
      pushSegment(outBefore, left, true);
      i += 1;
    } else {
      pushSegment(outAfter, right, true);
      j += 1;
    }
  }
  for (; i < a.length; i += 1) pushSegment(outBefore, a[i] ?? "", true);
  for (; j < b.length; j += 1) pushSegment(outAfter, b[j] ?? "", true);
  return shared === 0 ? null : { before: outBefore, after: outAfter };
}

function valueText(kind: string, value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (kind === "list") return `${Array.isArray(value) ? value.length : 0} item(s)`;
  return JSON.stringify(value);
}

function renderDiffValue(
  kind: string,
  value: unknown,
  segments: Segment[] | null,
  highlightClass: string,
): HTMLElement {
  if (isImageKind(kind) && value !== null && typeof value === "object") {
    const src = (value as Record<string, unknown>)["src"];
    if (typeof src === "string" && src.length > 0) {
      const img = document.createElement("img");
      img.className = "wx-diff-thumb";
      img.src = src;
      img.alt = "";
      return img;
    }
  }
  const span = document.createElement("span");
  span.className = "wx-diff-value";
  const text = valueText(kind, value);
  if (text === "") {
    span.classList.add("wx-diff-nothing");
    span.textContent = "(nothing)";
    return span;
  }
  if (segments === null) {
    span.textContent = text;
    return span;
  }
  for (const segment of segments) {
    if (!segment.changed) {
      span.appendChild(document.createTextNode(segment.text));
      continue;
    }
    const mark = document.createElement(highlightClass === "wx-diff-removed" ? "del" : "ins");
    mark.className = highlightClass;
    mark.textContent = segment.text;
    span.appendChild(mark);
  }
  return span;
}

function humanizeKey(key: string): string {
  const last = (key.split(".").pop() ?? key).replace(/^@/, "");
  const words = last
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_]+/g, " ")
    .trim()
    .toLowerCase();
  return words === "" ? key : words.charAt(0).toUpperCase() + words.slice(1);
}

const NOTE_LABEL = "Note for you (never shown on your website)";

/** The label line: the label itself (`.wx-diff-key`, kept for the row's identity) and
 * an optional muted hint saying where on the page it sits. */
function renderHead(entry: PublishDiffEntry): HTMLElement {
  const head = document.createElement("div");
  head.className = "wx-diff-head";
  const label = document.createElement("span");
  label.className = "wx-diff-key";
  label.textContent = entry.label ?? (entry.previewOnly === true ? NOTE_LABEL : humanizeKey(entry.key));
  head.appendChild(label);
  if (entry.hint !== undefined && entry.hint !== "") {
    const hint = document.createElement("span");
    hint.className = "wx-diff-hint";
    hint.textContent = entry.hint;
    head.appendChild(hint);
  }
  return head;
}

function renderSide(title: string, side: "before" | "after", value: HTMLElement): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = `wx-diff-side wx-diff-${side}`;
  const heading = document.createElement("span");
  heading.className = "wx-diff-side-title";
  heading.textContent = title;
  wrap.append(heading, value);
  return wrap;
}

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || (typeof value === "string" && value.trim() === "");
}

/** One plain (non-list) change as a stacked card. */
function renderChangeRow(entry: PublishDiffEntry): HTMLElement {
  const row = document.createElement("div");
  row.className = "wx-diff-row";
  row.appendChild(renderHead(entry));

  if (entry.previewOnly === true) {
    row.classList.add("wx-diff-row-note");
    if (isBlank(entry.new)) {
      const done = document.createElement("div");
      done.className = "wx-diff-done";
      done.textContent = "Marked as done";
      row.appendChild(done);
      return row;
    }
  }

  const bothText = typeof entry.old === "string" && typeof entry.new === "string";
  const words = bothText ? wordDiff(entry.old as string, entry.new as string) : null;
  const pair = document.createElement("div");
  pair.className = "wx-diff-pair";
  pair.append(
    renderSide(
      "Before",
      "before",
      renderDiffValue(entry.kind, entry.old, words?.before ?? null, "wx-diff-removed"),
    ),
    renderSide(
      "After",
      "after",
      renderDiffValue(entry.kind, entry.new, words?.after ?? null, "wx-diff-added"),
    ),
  );
  row.appendChild(pair);
  if (entry.previewOnly === true) {
    const note = document.createElement("div");
    note.className = "wx-diff-note-hint";
    note.textContent = "This is a note for you, not text for your website. It is never published.";
    row.appendChild(note);
  }
  return row;
}

/** A whole-array op's row: the key as a subheading, then one line per changed
 * item (capped). Only used when each side is an array or null (null = the key
 * didn't exist on that side → every item reads Added/Removed) — anything else
 * keeps the plain old → new row (the "N item(s)" summary still covers the
 * array side there). */
function renderListRow(
  entry: PublishDiffEntry,
  oldValue: unknown[] | null,
  newValue: unknown[] | null,
): HTMLElement {
  const row = document.createElement("div");
  row.className = "wx-diff-row wx-diff-row-list";
  row.appendChild(renderHead(entry));

  const lines = diffLists(oldValue ?? [], newValue ?? []);
  const holder = document.createElement("div");
  holder.className = "wx-diff-list-lines";
  if (lines.length === 0) {
    const line = document.createElement("div");
    line.className = "wx-diff-list-line";
    line.textContent = "No visible change";
    holder.appendChild(line);
  }
  for (const change of lines.slice(0, MAX_LIST_LINES)) {
    const line = document.createElement("div");
    line.className = "wx-diff-list-line";
    const label = document.createElement("span");
    label.className = "wx-diff-list-label";
    label.textContent = `${change.label}: `;
    line.append(label, document.createTextNode(change.detail));
    holder.appendChild(line);
  }
  if (lines.length > MAX_LIST_LINES) {
    const more = document.createElement("div");
    more.className = "wx-diff-list-line wx-diff-list-more";
    more.textContent = `…and ${lines.length - MAX_LIST_LINES} more`;
    holder.appendChild(more);
  }
  row.appendChild(holder);
  return row;
}

function groupLabel(fileKey: string, titles: Record<string, string> | undefined): string {
  const given = titles?.[fileKey];
  if (given !== undefined && given !== "") return given;
  if (fileKey === "theme") return "Theme";
  if (fileKey === "_global") return "Whole site";
  return fileKey
    .replace(/[-_]+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Pages first (by their shown name), then the whole-site and theme groups. */
function sortedGroupKeys(
  changes: Record<string, PublishDiffEntry[]>,
  titles: Record<string, string> | undefined,
): string[] {
  const rank = (key: string): number => (key === "_global" ? 1 : key === "theme" ? 2 : 0);
  return Object.keys(changes).sort(
    (a, b) =>
      rank(a) - rank(b) || groupLabel(a, titles).localeCompare(groupLabel(b, titles)),
  );
}

export function renderDiffGroups(
  changes: Record<string, PublishDiffEntry[]>,
  options: DiffGroupsOptions,
): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "wx-diff-groups";
  const groupKeys = sortedGroupKeys(changes, options.titles);
  if (groupKeys.length === 0) {
    const empty = document.createElement("p");
    empty.className = "wx-diff-empty";
    empty.textContent = options.emptyText;
    wrap.appendChild(empty);
    return wrap;
  }
  for (const groupKey of groupKeys) {
    const group = document.createElement("div");
    group.className = "wx-diff-group";
    const title = document.createElement("h4");
    title.textContent = groupLabel(groupKey, options.titles);
    group.appendChild(title);
    for (const entry of changes[groupKey] ?? []) {
      if (
        entry.kind === "list" &&
        (entry.old === null || Array.isArray(entry.old)) &&
        (entry.new === null || Array.isArray(entry.new)) &&
        (entry.old !== null || entry.new !== null)
      ) {
        const listRow = renderListRow(entry, entry.old, entry.new);
        const action = options.renderRowAction?.(groupKey, entry) ?? null;
        if (action !== null) listRow.appendChild(action);
        group.appendChild(listRow);
        continue;
      }
      const row = renderChangeRow(entry);
      const action = options.renderRowAction?.(groupKey, entry) ?? null;
      if (action !== null) row.appendChild(action);
      group.appendChild(row);
    }
    wrap.appendChild(group);
  }
  return wrap;
}
