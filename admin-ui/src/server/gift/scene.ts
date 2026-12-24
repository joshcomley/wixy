import { artwork } from "./art";
import { createParcel } from "./parcel";
import { createSky } from "./sky";

export interface GiftScene {
  reveal(): void;
  close(): void;
}

export function showGift(
  doc: Document,
  watching: boolean,
  onTap: () => void,
  onClose: () => void,
): GiftScene {
  const dialog = doc.createElement("dialog");
  dialog.className = "wx-srv-gift";
  dialog.setAttribute("aria-label", "A gift for Bubble from Cupcake");
  dialog.style.cssText =
    "width:100%;height:100dvh;max-width:none;max-height:none;border:0;padding:0;margin:0;overflow:hidden;background:#031326";
  // Scope the illustration's SVG references, controls and styles to this dialog.
  const host = doc.createElement("div");
  dialog.append(host);
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = artwork;
  const stage = root.querySelector<HTMLElement>(".stage")!;
  const open = root.querySelector<HTMLButtonElement>("#open")!;
  const replay = root.querySelector<HTMLButtonElement>("#replay")!;
  const closeButton = root.querySelector<HTMLButtonElement>("#close")!;
  const note = root.getElementById("note")!;
  const prompt = root.getElementById("prompt")!;
  const parcel = createParcel(root);
  const sky = createSky(root.querySelector("canvas")!, stage);
  const win = doc.defaultView!;
  const reduced = win.matchMedia?.("(prefers-reduced-motion: reduce)");
  let start: number | null = null;
  let raf = 0;
  let first = true;
  let closed = false;
  let lastFrame = -Infinity;
  let settled = false;

  if (watching) {
    open.hidden = true;
    prompt.textContent = "Waiting for Bubble to unwrap…";
  }

  function draw(now: number): void {
    if (closed) return;
    const still = reduced?.matches;
    const t = still ? 0 : now / 1000;
    const s = start === null ? 0 : still ? 3 : (now - start) / 1000;
    // The idle scene only needs 30 fps. Use every frame for the unwrapping.
    if (now - lastFrame >= 32 || (s > 0 && s < 2.4)) {
      if (!settled || lastFrame === -Infinity) parcel(t, s);
      settled = s >= 1.6;
      sky?.draw(t, s);
      lastFrame = now;
    }
    if (s >= 1.9 && !stage.classList.contains("opened")) {
      stage.classList.add("opened");
      if (!root.activeElement) replay.focus({ preventScroll: true });
    }
    if (!still) raf = win.requestAnimationFrame(draw);
  }

  function refresh(): void {
    win.cancelAnimationFrame(raf);
    lastFrame = -Infinity;
    sky?.resize();
    draw(win.performance.now());
  }

  function reveal(): void {
    if (closed || start !== null) return;
    start = win.performance.now();
    open.hidden = true;
    stage.classList.add("opening");
    note.innerHTML = "You are <i>amazing,</i> <span>#CasualChristmasReminder</span>";
    refresh();
  }

  function close(): void {
    if (closed) return;
    closed = true;
    win.cancelAnimationFrame(raf);
    win.removeEventListener("resize", refresh);
    reduced?.removeEventListener("change", refresh);
    dialog.close?.();
    dialog.remove();
    onClose();
  }

  open.onclick = () => {
    if (start !== null || closed) return;
    reveal();
    if (first) onTap();
  };
  replay.onclick = () => {
    first = false;
    start = null;
    stage.classList.remove("opening", "opened");
    open.hidden = false;
    prompt.textContent = "Tap to unwrap";
    note.replaceChildren();
    open.focus({ preventScroll: true });
    refresh();
  };
  closeButton.onclick = close;
  dialog.onclose = close;
  doc.body.append(dialog);
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.open = true;
  win.addEventListener("resize", refresh);
  reduced?.addEventListener("change", refresh);
  refresh();
  return {
    close,
    reveal: () => {
      if (first) reveal();
    },
  };
}
