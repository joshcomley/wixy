import { afterEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../src/server/api/messages";
import type { ServerIdentity } from "../src/server/identity";
import { createMutualReveal } from "../src/server/mutualReveal";

const identity: ServerIdentity = {
  getName: () => "Sam",
  getDeviceId: () => "device-two",
  setName: () => {},
  isMine: (name) => name === "Sam",
};
const session = { token: "tok", expiresAt: 9_999_999_999 };

function pending(seq: number, name: string): Message {
  return {
    seq, clientId: `client-${seq}`, sender: name, createdAt: 1,
    text: null, attachments: [], reactions: [], replyTo: null,
    mutual: { names: [name], answers: null, starter: null, remainingMs: 0 },
  };
}

describe("mutual reveal lifecycle", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("ignores a first seal response after its anchor has been deleted", async () => {
    let resolvePost!: (response: Response) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(resolve => { resolvePost = resolve; })));
    const deleted = new Set<number>();
    const view = createMutualReveal(document, identity, () => session, vi.fn(), seq => deleted.has(seq));
    try {
      view.open();
      const input = view.host.querySelector<HTMLInputElement>('[aria-label="Secret answer"]')!;
      input.value = "answer";
      view.host.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));

      // The deletion arrives via the stream before the creation POST's reply.
      deleted.add(7);
      view.deleted(7);
      resolvePost(new Response(JSON.stringify({ message: pending(7, "Sam") })));
      await vi.waitFor(() => expect(view.host.hidden).toBe(true));
      expect(view.host.textContent).toBe("");
    } finally {
      view.reset();
    }
  });

  it("lets the other participant cancel without submitting an answer", async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    const view = createMutualReveal(document, identity, () => session, vi.fn(), () => false);
    try {
      view.receive(pending(7, "Josh"));
      expect(view.host.querySelector("input")).not.toBeNull();
      const cancel = Array.from(view.host.querySelectorAll("button")).find(b => b.textContent === "Cancel");
      expect(cancel).toBeDefined();
      cancel!.click();
      const confirm = Array.from(view.host.querySelectorAll("button")).find(b => b.textContent === "Delete pair");
      expect(confirm).toBeDefined();
      confirm!.click();
      await vi.waitFor(() => expect(view.host.hidden).toBe(true));
      expect(fetchMock).toHaveBeenCalledWith("/api/admin/server/messages/7", expect.objectContaining({ method: "DELETE" }));
    } finally {
      view.reset();
    }
  });

  it("validates the trimmed Unicode character count before sealing", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ message: pending(7, "Sam") })));
    vi.stubGlobal("fetch", fetchMock);
    const view = createMutualReveal(document, identity, () => session, vi.fn(), () => false);
    try {
      view.open();
      const input = view.host.querySelector<HTMLInputElement>('[aria-label="Secret answer"]')!;
      const form = view.host.querySelector("form")!;
      const answer = "👩‍🍳" + "🙂".repeat(197);
      input.value = answer + "🙂";
      input.dispatchEvent(new Event("input"));
      form.dispatchEvent(new Event("submit", { cancelable: true }));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(input.validity.customError).toBe(true);
      expect(input.hasAttribute("maxlength")).toBe(false);

      input.value = " " + answer + " ";
      input.dispatchEvent(new Event("input"));
      form.dispatchEvent(new Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(view.host.querySelector("input")).toBeNull());
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith("/api/admin/server/mutual", expect.objectContaining({
        body: JSON.stringify({ seq: null, sender: "Sam", deviceId: "device-two", answer }),
      }));
    } finally {
      view.reset();
    }
  });

  it.each([
    { edge: "next line", padding: "\u0085", answer: "👩‍🍳" + "🙂".repeat(197) },
    { edge: "separators", padding: "\u001c\u001d\u001e\u001f", answer: "x".repeat(200) },
    { edge: "non-whitespace BOM", padding: " ", answer: "\ufeff" + "x".repeat(199) },
    { edge: "inside text", padding: "\u2003", answer: "x\u0085" + "y".repeat(198) },
  ])("uses the server's Unicode whitespace trimming at the character limit ($edge)", async ({ padding, answer }) => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ message: pending(7, "Sam") })));
    vi.stubGlobal("fetch", fetchMock);
    const view = createMutualReveal(document, identity, () => session, vi.fn(), () => false);
    try {
      view.open();
      const input = view.host.querySelector<HTMLInputElement>('[aria-label="Secret answer"]')!;
      const form = view.host.querySelector("form")!;
      input.value = padding + answer + padding;
      input.dispatchEvent(new Event("input"));
      form.dispatchEvent(new Event("submit", { cancelable: true }));
      expect(fetchMock).toHaveBeenCalledWith("/api/admin/server/mutual", expect.objectContaining({
        body: JSON.stringify({ seq: null, sender: "Sam", deviceId: "device-two", answer }),
      }));
      await vi.waitFor(() => expect(view.host.querySelector("input")).toBeNull());
    } finally {
      view.reset();
    }
  });

  it("keeps the answer field focused when the other participant seals first", () => {
    const view = createMutualReveal(document, identity, () => session, vi.fn(), () => false);
    document.body.append(view.host);
    try {
      view.open();
      const input = view.host.querySelector<HTMLInputElement>('[aria-label="Secret answer"]')!;
      input.value = "dinner";
      input.dispatchEvent(new Event("input"));
      input.setSelectionRange(2, 2);
      expect(document.activeElement).toBe(input);

      const local = view.host.querySelector<HTMLInputElement>(".wx-mutual-title-input")!;
      local.value = "My draft";
      const incoming = pending(7, "Josh");
      view.receive({ ...incoming, mutual: { ...incoming.mutual!, title: "<b>Dinner?</b>" } });
      expect(view.host.querySelector(".wx-mutual-title-input")).toBeNull();
      expect(view.host.querySelector(".wx-mutual-title")!.textContent).toBe("<b>Dinner?</b>");
      expect(view.host.querySelector(".wx-mutual-title b")).toBeNull();
      expect(view.host.textContent).not.toContain("My draft");
      const updated = view.host.querySelector<HTMLInputElement>('[aria-label="Secret answer"]')!;
      expect(updated).toBe(input);
      expect(view.host.querySelector("dt")!.textContent).toBe("Josh");
      expect(view.host.querySelectorAll(".wx-mutual-sealed")).toHaveLength(1);
      expect(updated.value).toBe("dinner");
      expect(document.activeElement).toBe(updated);
      expect(updated.selectionStart).toBe(2);
    } finally {
      view.reset();
      view.host.remove();
    }
  });
});

describe("optional mutual title", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("moves from the title to the answer on Enter without sealing a filled answer", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const view = createMutualReveal(document, identity, () => session, vi.fn(), () => false);
    document.body.append(view.host);
    try {
      view.open();
      const answer = view.host.querySelector<HTMLInputElement>(".wx-mutual-answer")!;
      answer.value = "Soup";
      const title = view.host.querySelector<HTMLInputElement>(".wx-mutual-title-input")!;
      title.focus();
      title.value = "Dinner";
      const composing = new KeyboardEvent("keydown", {
        key: "Enter", bubbles: true, cancelable: true, isComposing: true,
      });
      expect(title.dispatchEvent(composing)).toBe(true);
      expect(document.activeElement).toBe(title);
      const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
      // jsdom does not perform the browser's implicit submit on Enter.
      if (title.dispatchEvent(enter)) title.form!.querySelector("button")!.click();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(answer);
      expect(answer.value).toBe("Soup");
      expect(title.value).toBe("Dinner");
    } finally {
      view.reset();
      view.host.remove();
    }
  });

  it.each(["   ", "  Dinner tonight?  "])("sends only a non-empty title on creation (%s)", async title => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ message: pending(7, "Sam") })));
    vi.stubGlobal("fetch", fetchMock);
    const view = createMutualReveal(document, identity, () => session, vi.fn(), () => false);
    try {
      view.open();
      const topic = view.host.querySelector<HTMLInputElement>(".wx-mutual-title-input");
      expect(topic).not.toBeNull();
      topic!.value = title;
      view.host.querySelector<HTMLInputElement>('[aria-label="Secret answer"]')!.value = "Soup";
      view.host.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
      expect(fetchMock).toHaveBeenCalledWith("/api/admin/server/mutual", expect.objectContaining({
        body: JSON.stringify({
          seq: null, sender: "Sam", deviceId: "device-two", answer: "Soup",
          ...(title.trim() ? { title: title.trim() } : {}),
        }),
      }));
      await vi.waitFor(() => expect(view.host.querySelector("input")).toBeNull());
    } finally {
      view.reset();
    }
  });
});
