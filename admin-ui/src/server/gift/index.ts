import { serverFetch, ServerLockedError } from "../api/http";
import type { Message } from "../api/messages";
import type { ServerSession } from "../types";
import { showGift, type GiftScene } from "./scene";

export function isGift(message: Message): boolean {
  return (
    message.sender.trim().toLowerCase() === "cupcake" &&
    /^gifty-?gifty$/i.test(message.text?.trim() ?? "") &&
    message.attachments.length === 0 &&
    !message.canvas &&
    !message.viewOnce &&
    !message.wyr &&
    message.wyrRef == null &&
    !message.mutual &&
    !message.cookout &&
    !message.adventure
  );
}

export function createGiftController(
  doc: Document,
  viewer: () => string | null,
  session: () => ServerSession | null,
  lock: () => void,
) {
  let active: { seq: number; scene: GiftScene; watching: boolean } | null = null;
  let lastArrival = 0;

  function participant(): string | null {
    const name = viewer()?.trim().toLowerCase();
    return name === "cupcake" || name === "bubble" ? name : null;
  }

  async function relay(seq: number, current: ServerSession): Promise<void> {
    try {
      await serverFetch(
        "/gift/open",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ seq }),
        },
        current,
        4000,
      );
    } catch (error) {
      // Loss of this cue never prevents the recipient's local reveal.
      if (error instanceof ServerLockedError && session() === current) lock();
    }
  }

  function show(seq: number, live: boolean): void {
    const name = participant();
    if (!session() || !name || (active && !live)) return;
    // A new live delivery takes precedence. The earlier gift stays on its message.
    active?.scene.close();
    const watching = live && name === "cupcake";
    const scene = showGift(
      doc,
      watching,
      () => {
        // Detach closes the scene. A silent renewal keeps it open with a new token.
        const current = session();
        if (live && name === "bubble" && current) void relay(seq, current);
      },
      () => {
        active = null;
      },
    );
    active = { seq, scene, watching };
  }

  return {
    noteMessage(message: Message): void {
      if (!isGift(message) || message.seq <= lastArrival || !session()) return;
      lastArrival = message.seq;
      if (Date.now() / 1000 - message.createdAt <= 120) show(message.seq, true);
    },
    button(message: Message): HTMLButtonElement | null {
      if (!participant() || !isGift(message)) return null;
      const button = doc.createElement("button");
      button.type = "button";
      button.className = "wx-srv-gift-button";
      button.textContent = "🎁  A gift for Bubble";
      button.onclick = () => show(message.seq, false);
      return button;
    },
    received(seq: number): void {
      if (active?.seq === seq && active.watching && participant() === "cupcake") active.scene.reveal();
    },
    close(seq?: number): void {
      if (seq === undefined || seq === active?.seq) active?.scene.close();
    },
  };
}
