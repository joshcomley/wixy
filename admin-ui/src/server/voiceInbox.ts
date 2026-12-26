import { ServerLockedError } from "./api/http";
import { markVoiceHeard, type HistoryPage, type Message } from "./api/messages";
import { createHeardStore } from "./heardStore";
import type { ServerSession } from "./types";

// One owner per unlock. A late response must never lock, write for, or update
// a replacement session. Reconcile old local-only reads as history pages arrive.
export function createVoiceInbox(
  win: Window,
  changed: () => void,
  lock: () => void,
  received: (message: Message) => boolean,
) {
  let heard = createHeardStore(win);
  let scope: string | undefined;
  let session: ServerSession | null = null;
  let renewing = false;
  let cursor: number | null = null;
  let unlisten: (() => void) | undefined;
  let retry: number | undefined;
  const pending = new Set<string>();
  let sending = false;
  let generation = 0;

  function detach(): void {
    generation++;
    unlisten?.();
    unlisten = undefined;
    if (retry !== undefined) win.clearTimeout(retry);
    retry = undefined;
    sending = false;
    session = null;
    renewing = false;
    cursor = null;
  }

  async function flush(): Promise<void> {
    if (session === null || scope === undefined || sending || retry !== undefined || !pending.size) return;
    const owner = generation;
    const batch = Array.from(pending).slice(0, 256);
    sending = true;
    try {
      await markVoiceHeard(session, batch);
      if (owner !== generation) return;
      for (const id of batch) pending.delete(id);
    } catch (error) {
      if (owner !== generation) return;
      if (error instanceof ServerLockedError) {
        lock();
        return;
      }
      retry = win.setTimeout(() => {
        retry = undefined;
        void flush();
      }, 5000);
    } finally {
      if (owner === generation) sending = false;
    }
    void flush();
  }

  function receive(ids: readonly string[]): void {
    if (session === null) return;
    for (const id of ids) pending.delete(id);
    heard.markMany(ids);
  }

  function include(page: HistoryPage): void {
    if (!page.voiceHeard || page.voiceHeard.scope !== scope || session === null) return;
    receive(page.voiceHeard.ids);
    // A local read made before the upgrade or while offline might never have
    // reached the server. Only replay IDs actually present on this page.
    const saved = new Set(page.voiceHeard.ids);
    for (const message of page.messages) {
      if (!received(message)) continue;
      for (const a of message.attachments) {
        if (a.kind === "voice" && !saved.has(a.id) && heard.isHeard(a.id)) pending.add(a.id);
      }
    }
    void flush();
  }

  return {
    get cursor() { return cursor; },
    since: () => heard.since(),
    isHeard: (id: string) => heard.isHeard(id),
    beginRefresh(): void {
      if (session === null) return;
      // Keep local progress while the player is running through a token
      // renewal, but wait for the new snapshot to confirm the same account.
      detach();
      renewing = true;
    },
    attach(next: ServerSession, page: HistoryPage): void {
      detach();
      session = next;
      const nextScope = page.voiceHeard?.scope;
      if (scope !== nextScope) {
        pending.clear();
        scope = nextScope;
        heard = createHeardStore(win, Date.now, scope);
      }
      cursor = page.voiceHeard?.cursor ?? null;
      unlisten = heard.listen(changed);
      heard.since();
      include(page);
    },
    include,
    receive,
    mark(ids: readonly string[]): void {
      if (session === null && !renewing) return;
      const fresh = ids.filter((id) => !heard.isHeard(id));
      if (!fresh.length) return;
      heard.markMany(fresh);
      if (scope !== undefined) for (const id of fresh) pending.add(id);
      changed();
      void flush();
    },
    detach,
  };
}
