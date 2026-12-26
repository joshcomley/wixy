// An unlocked listener's optimistic cache. The account snapshot and live stream
// remain authoritative even with browser storage blocked or two simultaneous writers.
const KEY = "wx-srv-voice-heard";
export const HEARD_MAX_IDS = 1000;
export const HEARD_THRESHOLD = 0.9;

interface Persisted {
  since: number;
  ids: string[];
}

function parse(raw: string | null): Persisted | null {
  try {
    const value = raw === null ? null : JSON.parse(raw);
    if (!Number.isFinite(value?.since) || !Array.isArray(value.ids)) return null;
    return {
      since: value.since,
      ids: value.ids.filter((id: unknown) => typeof id === "string").slice(-HEARD_MAX_IDS),
    };
  } catch {
    return null;
  }
}

export function createHeardStore(win: Window, nowMs: () => number = Date.now, scope?: string) {
  const key = scope === undefined ? KEY : `${KEY}:${scope}`;
  const heard = new Set<string>();
  let since: number | undefined;

  function merge(saved: Persisted): void {
    since = Math.min(since ?? saved.since, saved.since);
    for (const id of saved.ids) heard.add(id);
  }

  function save(): void {
    try {
      win.localStorage.setItem(key, JSON.stringify({ since, ids: Array.from(heard).slice(-HEARD_MAX_IDS) }));
    } catch {
      // Blocked storage still leaves this page and the account sync working.
    }
  }

  function load(): number {
    if (since !== undefined) return since;
    since = Math.floor(nowMs() / 1000);
    try {
      const stored = parse(win.localStorage.getItem(key));
      if (stored) {
        merge(stored);
      } else {
        // Only the first account to upgrade inherits this browser's old unscoped cache.
        const legacy = scope === undefined ? null : parse(win.localStorage.getItem(KEY));
        if (legacy) merge(legacy);
        save();
        if (legacy && win.localStorage.getItem(key) !== null) win.localStorage.removeItem(KEY);
      }
    } catch {
      // Storage unavailable.
    }
    return since;
  }

  function markMany(ids: readonly string[]): void {
    load();
    if (ids.every((id) => heard.has(id))) return;
    // A second tab may have saved before we received its storage event.
    try {
      const latest = parse(win.localStorage.getItem(key));
      if (latest) merge(latest);
    } catch {
      // Storage unavailable.
    }
    for (const id of ids) heard.add(id);
    save();
  }

  return {
    since: load,
    isHeard(id: string) { load(); return heard.has(id); },
    markHeard(id: string) { markMany([id]); },
    markMany,
    listen(changed: () => void) {
      const receive = (event: StorageEvent): void => {
        if (event.key !== key) return;
        const saved = parse(event.newValue);
        if (saved) {
          merge(saved);
          changed();
        }
      };
      win.addEventListener?.("storage", receive);
      return () => win.removeEventListener?.("storage", receive);
    },
  };
}
