/** Microphone-dropout ranges of a voice note (integer ms), shared by the finished and the live
 * waveform and by the composer's warning. */

import { formatVoiceTime } from "./voiceTime";

export type GapRange = readonly [startMs: number, endMs: number];

/** Valid, clamped to `[0, limitMs]` (when a limit is known), sorted and merged ranges. Bad items
 * are dropped, never thrown on. */
export function normalizeGaps(
  gaps: readonly (readonly [number, number])[] | null | undefined,
  limitMs: number | null = null,
): GapRange[] {
  if (!Array.isArray(gaps)) return [];
  const cleaned: [number, number][] = [];
  for (const item of gaps as readonly unknown[]) {
    if (!Array.isArray(item) || item.length !== 2) continue;
    const [rawStart, rawEnd] = item as unknown[];
    if (typeof rawStart !== "number" || typeof rawEnd !== "number") continue;
    if (!Number.isFinite(rawStart) || !Number.isFinite(rawEnd)) continue;
    const start = Math.max(0, rawStart);
    const end = limitMs === null ? rawEnd : Math.min(limitMs, rawEnd);
    if (end > start) cleaned.push([start, end]);
  }
  cleaned.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: [number, number][] = [];
  for (const [start, end] of cleaned) {
    const last = merged[merged.length - 1];
    if (last !== undefined && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}

/** The accessible name of a waveform: name each gap within the limit, or give the count. */
export function waveformLabel(base: string, gaps: readonly GapRange[], maxNamedGaps = 3): string {
  if (gaps.length === 0) return base;
  if (gaps.length > maxNamedGaps) return `${base} — ${gaps.length} audio gaps`;
  const ranges = gaps.map(([start, end]) => `${formatVoiceTime(start)} to ${formatVoiceTime(end)}`);
  return `${base} — audio ${gaps.length === 1 ? "gap" : "gaps"} ${ranges.join(", ")}`;
}
