import type { ServerIdentity } from "./identity";
import type { ServerSession } from "./types";
import { serverFetch, ServerLockedError } from "./api/http";
import { deleteMessage, type Message } from "./api/messages";
import { makeSlip, paintPair } from "./mutualView";

// Python str.strip() trims Unicode White_Space plus four ASCII separators.
// Unlike JS trim(), it keeps U+FEFF. All of these whitespace characters fit
// in one UTF-16 code unit. Scan each edge once, even for long pasted text.
function trimField(value: string): string {
  const space = /[\p{White_Space}\u001c-\u001f]/u;
  let start = 0;
  let end = value.length;
  while (start < end && space.test(value.charAt(start))) start++;
  while (end > start && space.test(value.charAt(end - 1))) end--;
  return value.slice(start, end);
}

/** Independent of the normal composer draft and of the history window. */
export function createMutualReveal(
  doc: Document, identity: ServerIdentity,
  session: () => ServerSession | null, lock: () => void,
  isDeleted: (seq: number) => boolean,
) {
  const host = doc.createElement("div");
  host.className = "wx-mutual-host";
  host.hidden = true;
  host.dataset["srvGestureBoundary"] = "";
  let current: Message | null = null;
  let timer: number | undefined;
  let version = 0;
  let until = 0;
  let draft = "";

  function reset(): void {
    version++;
    window.clearInterval(timer);
    host.hidden = true;
    host.replaceChildren();
    current = null;
    draft = "";
    until = 0;
  }

  function receive(message: Message | null): void {
    if (!message?.mutual || message.mutual.answers !== null) {
      reset();
      return;
    }
    // The first seal's POST can arrive after its anchor's deletion event,
    // even when this view has never learned the anchor's seq before.
    if (isDeleted(message.seq)) {
      if (current === null) reset();
      return;
    }
    if (current && message.seq < current.seq) return;
    current = message;
    until = Date.now() + message.mutual.remainingMs;
    if (message.mutual.names.some(n => identity.isMine(n))) draft = "";
    draw();
  }

  async function submit(answer: string | null, cancel = false, title?: string): Promise<void> {
    const owner = session();
    if (!owner) return;
    const start = version;
    const seq = current?.seq ?? null;
    const error = host.querySelector<HTMLElement>('[role="alert"]')!;
    error.textContent = "";
    const controls = host.querySelectorAll("button,input");
    controls.forEach(c => c.setAttribute("disabled", ""));
    try {
      if (cancel && seq !== null) {
        await deleteMessage(owner, seq);
        if (owner === session() && start === version) reset();
        return;
      }
      const response = await serverFetch("/mutual", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ seq, sender: identity.getName(), deviceId: identity.getDeviceId(), answer, title }),
      }, owner);
      if (response.status === 409) {
        const fresh = await serverFetch("/mutual", { method: "GET" }, owner);
        if (fresh.ok) {
          const data = await fresh.json() as { message: Message | null };
          if (owner === session() && start === version) {
            receive(data.message);
            const line = host.querySelector('[role="alert"]');
            if (line) line.textContent = "Use the name and device that sealed your answer.";
          }
        } else throw new Error();
        return;
      }
      if (!response.ok) throw new Error();
      const data = await response.json() as { message: Message | null };
      // A newer stream update, wipe or lock always wins over an older POST.
      if (owner === session() && start === version) receive(data.message);
    } catch (e) {
      if (owner !== session()) return;
      if (e instanceof ServerLockedError) lock();
      else if (start === version) {
        controls.forEach(c => c.removeAttribute("disabled"));
        error.textContent = "Couldn’t confirm that. Try again.";
      }
    }
  }

  function button(label: string, action: () => void): HTMLButtonElement {
    const b = doc.createElement("button");
    b.type = "button";
    b.textContent = label;
    b.onclick = action;
    return b;
  }

  function draw(): void {
    version++;
    window.clearInterval(timer);
    const pair = current?.mutual;
    const names = pair?.names ?? [];
    const mine = names.some(n => identity.isMine(n));
    const root = makeSlip(doc);
    const header = root.querySelector("header")!;
    const close = button("Cancel", () => {
      if (!current) reset();
      else header.replaceChildren(button("Keep", draw), button("Delete pair", () => void submit(null, true)));
    });
    header.append(close);
    if (pair) paintPair(root, pair);
    if (!mine && names.length < 2) {
      const existingInput = host.querySelector<HTMLInputElement>(".wx-mutual-answer");
      const existingForm = existingInput?.form;
      if (existingInput && !existingInput.disabled && existingForm && doc.activeElement === existingInput) {
        // Update the slip around the live input so a partner's seal does not
        // interrupt typing, selection or the mobile keyboard.
        const previousRoot = existingForm.parentElement!;
        previousRoot.querySelector("header")!.replaceWith(header);
        previousRoot.querySelector(".wx-mutual-content")?.remove();
        const content = root.querySelector(".wx-mutual-content");
        if (content) {
          // The first seal determines the public title, never the other person's draft.
          existingForm.querySelector(".wx-mutual-prompt")?.remove();
          existingForm.before(content);
        }
        previousRoot.querySelector('[role="alert"]')!.textContent = "";
        return;
      }
      const form = doc.createElement("form");
      const input = doc.createElement("input");
      if (!pair) {
        const label = doc.createElement("label");
        label.className = "wx-mutual-prompt";
        label.append("What is it?");
        const hint = doc.createElement("small");
        hint.textContent = "Optional · visible to both";
        const topic = doc.createElement("input");
        topic.className = "wx-mutual-title-input";
        topic.placeholder = "e.g. Dinner tonight";
        topic.autocomplete = "off";
        topic.enterKeyHint = "next";
        topic.onkeydown = (event) => {
          if (event.key !== "Enter" || event.isComposing) return;
          event.preventDefault();
          input.focus();
        };
        topic.oninput = () => topic.setCustomValidity("");
        label.append(hint, topic);
        form.append(label);
      }
      input.className = "wx-mutual-answer";
      input.placeholder = "Your answer…";
      input.setAttribute("aria-label", "Secret answer");
      input.autocomplete = "off";
      input.required = true;
      input.value = draft;
      input.oninput = () => {
        draft = input.value;
        input.setCustomValidity("");
      };
      const seal = doc.createElement("button");
      seal.textContent = "Seal";
      form.onsubmit = (e) => {
        e.preventDefault();
        const topic = form.querySelector<HTMLInputElement>(".wx-mutual-title-input");
        const title = topic ? trimField(topic.value) : "";
        if (topic && (Array.from(title).length > 80 || /[\x00-\x1f\x7f]/.test(title))) {
          topic.setCustomValidity("Use up to 80 characters without control characters.");
          topic.reportValidity();
          return;
        }
        const answer = trimField(input.value);
        // Count Unicode code points, as the server does. HTML maxlength counts
        // UTF-16 code units and would truncate valid answers containing emoji.
        if (!answer || Array.from(answer).length > 200) {
          input.setCustomValidity("Use 1–200 characters.");
          input.reportValidity();
          return;
        }
        void submit(answer, false, title || undefined);
      };
      form.append(input, seal);
      root.append(form);
    } else {
      const footer = doc.createElement("footer");
      const status = doc.createElement("span");
      status.setAttribute("role", "status");
      footer.append(status);
      if (!mine) status.textContent = "Waiting for both players";
      else if (names.length < 2) status.textContent = "Waiting for the other answer";
      else {
        const time = doc.createElement("time");
        const reveal = button("Reveal", () => void submit(null));
        footer.append(time, reveal);
        const tick = () => {
          const seconds = Math.ceil((until - Date.now()) / 1000);
          const starter = pair?.starter;
          if (!starter || seconds <= 0) {
            window.clearInterval(timer);
            time.hidden = true;
            status.textContent = starter ? "Time’s up. Try again" : "Both sealed";
            reveal.disabled = false;
            reveal.textContent = "Reveal";
          } else {
            const ready = identity.isMine(starter);
            if (!status.textContent) {
              status.textContent = ready ? "Waiting for them" : starter + " tapped";
              reveal.disabled = ready;
              reveal.textContent = ready ? "Ready ✓" : "Reveal";
            }
            if (time.textContent !== seconds + "s") time.textContent = seconds + "s";
          }
        };
        timer = window.setInterval(tick, 100);
        tick();
      }
      root.append(footer);
    }
    const error = doc.createElement("div");
    error.setAttribute("role", "alert");
    root.append(error);
    host.hidden = false;
    host.replaceChildren(root);
  }

  return {
    host, reset, receive,
    open() {
      if (host.hidden) draw();
      host.querySelector<HTMLElement>(".wx-mutual-answer,footer button")?.focus();
    },
    deleted(seq: number) { if (seq === current?.seq) reset(); },
  };
}
