// E2E for going to each unheard voice note IN the chat: "Go to message" in the unread voice notes
// list closes it and scrolls the chat to that note (so you see what it answers), and a bar at the
// bottom of the thread, just above the composer, steps Previous / Next through the rest. Real layout
// only proves this: the note really is on screen after each step, and the bar really sits above the
// composer, inside a phone's width, with real 44 px targets. Two quick taps on Next never lock (R3).

import { expect, test } from "../fixtures";
import { unlockServer } from "./server-helpers";
import type { Locator, Page } from "@playwright/test";
import { trackConsoleErrors } from "./helpers";

test.describe.configure({ timeout: 120_000 });

/** Mirrors `MULTI_TAP_INTERVAL_MS` in admin-ui/src/server/constants.ts. */
const MULTI_TAP_INTERVAL_MS = 400;

async function seedText(page: Page, label: string, count: number): Promise<void> {
  const response = await page.request.post("/test/server/seed-messages", {
    data: { count, spreadS: 1, startAgoS: 0, label, sender: "Purdy" },
  });
  expect(response.ok()).toBe(true);
}

async function seedVoice(page: Page): Promise<string> {
  const response = await page.request.post("/test/server/seed-voice", { data: { sender: "Purdy", seconds: 3 } });
  expect(response.ok()).toBe(true);
  return String(((await response.json()) as { seq: number }).seq);
}

async function humanPause(page: Page): Promise<void> {
  await page.waitForTimeout(MULTI_TAP_INTERVAL_MS + 100);
}

function noteBubble(page: Page, seq: string): Locator {
  return page.locator(`.wx-srv-message-list .wx-srv-bubble[data-message-seq="${seq}"]`);
}

/** The bubble sits within the thread's visible box (allowing the smooth scroll to finish). */
async function expectInView(page: Page, seq: string): Promise<void> {
  await expect
    .poll(async () => {
      const b = await noteBubble(page, seq).boundingBox();
      const t = await page.locator(".wx-srv-thread").boundingBox();
      if (b === null || t === null) return false;
      return b.y >= t.y - 1 && b.y + b.height <= t.y + t.height + 1;
    }, { message: `voice note ${seq} on screen` })
    .toBe(true);
}

async function expectRealTarget(page: Page, locator: Locator, what: string): Promise<void> {
  await expect(locator, what).toBeVisible();
  const box = (await locator.boundingBox())!;
  const view = page.viewportSize()!;
  expect(box.height, `${what} height`).toBeGreaterThanOrEqual(43.5);
  expect(box.x, `${what} left`).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width, `${what} right`).toBeLessThanOrEqual(view.width + 0.5);
  const hit = await locator.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return at !== null && (at === el || el.contains(at));
  });
  expect(hit, `${what} is what a tap at its centre hits`).toBe(true);
}

test("reading a transcript in the unread list syncs with browser storage disabled", async ({ browser }) => {
  const options = { viewport: { width: 360, height: 780 }, hasTouch: true };
  const reader = await browser.newContext(options);
  const observer = await browser.newContext(options);
  try {
    await reader.addInitScript(() => {
      Object.defineProperty(window, "localStorage", {
        get() { throw new DOMException("Storage denied", "SecurityError"); },
      });
    });
    const [page, other] = await Promise.all([reader.newPage(), observer.newPage()]);
    await Promise.all([unlockServer(page, "Josh"), unlockServer(other, "Josh")]);
    const words = "Here are the words to read in the list.";
    const config = await page.request.post("/test/server/transcribe-config", { data: { private: true, text: words } });
    expect(config.ok()).toBe(true);
    const seeded = await page.request.post("/test/server/seed-voice", { data: { sender: "Purdy", seconds: 2 } });
    const { seq, attachmentId } = await seeded.json();
    await seedText(page, "leave the note above both viewports", 30);
    const tab = page.locator(".wx-srv-unheard-tab");
    const remote = other.locator(".wx-srv-unheard-tab");
    await expect(tab).toBeVisible();
    await expect(remote).toBeVisible();
    // Generate words without either reader asking for them through their own UI.
    const { pin } = await (await page.request.post("/test/server/config")).json();
    const unlock = await page.request.post("/api/admin/server/unlock", {
      headers: { "X-Wixy-Server-Unlock": "1" }, data: { pin },
    });
    const { token } = await unlock.json();
    const request = await page.request.post(`/api/admin/server/attachments/${attachmentId}/transcribe`, {
      headers: { "X-Wixy-Server-Token": token },
    });
    expect(request.ok()).toBe(true);
    await expect(noteBubble(page, String(seq)).locator(".wx-srv-transcript-text")).toHaveText(words);
    await page.bringToFront();
    await tab.click();
    const paragraph = page.locator(".wx-srv-unheard-item .wx-srv-transcript-text");
    await expect(paragraph).toHaveText(words);
    await expect(remote).toBeHidden({ timeout: 15_000 });
    await expect(other.locator(".wx-srv-thread")).toBeVisible();
    await expect(paragraph).toBeVisible();
    await page.getByRole("button", { name: "Dismiss all", exact: true }).click();
    await expect(page.locator(".wx-srv-unheard-empty")).toBeVisible();
  } finally {
    await Promise.all([reader.close(), observer.close()]);
  }
});

test("listening, transcribing and Dismiss all sync in two tabs and an independent browser", async ({ browser }) => {
  const options = { viewport: { width: 360, height: 780 }, hasTouch: true };
  const local = await browser.newContext(options);
  const remote = await browser.newContext(options);
  try {
    for (const context of [local, remote]) {
      await context.addInitScript(() => {
        localStorage.setItem("wx-srv-voice-heard", JSON.stringify({ since: 0, ids: [] }));
      });
    }
    const [first, second, other] = await Promise.all([local.newPage(), local.newPage(), remote.newPage()]);
    const config = await first.request.post("/test/server/transcribe-config", {
      data: { private: true, text: "The words from the second note." },
    });
    expect(config.ok()).toBe(true);
    const played = await seedVoice(first);
    const transcribed = await seedVoice(first);
    await seedVoice(first);
    await seedVoice(first);
    await seedText(first, "push notes above the viewport", 30);
    await unlockServer(first, "Josh");
    await Promise.all([unlockServer(second, "Josh"), unlockServer(other, "Josh")]);
    const tab = (p: Page) => p.locator(".wx-srv-unheard-tab");
    const list = (p: Page) => p.locator(".wx-srv-unheard-item");
    for (const page of [first, second, other]) await expect(tab(page)).toHaveText("4 unread voice notes");
    await second.bringToFront();
    await tab(second).click();
    await expect(list(second)).toHaveCount(4);
    await first.bringToFront();
    await tab(first).click();
    await humanPause(first);
    await first.locator(`.wx-srv-unheard-item[data-message-seq="${played}"] .wx-srv-voice-play`).click();
    await expect(list(second)).toHaveCount(3, { timeout: 15_000 });
    await expect(tab(other)).toHaveText("3 unread voice notes");
    await first.locator(`.wx-srv-unheard-item[data-message-seq="${transcribed}"]`)
      .getByRole("button", { name: "Transcribe this voice note" }).click();
    await expect(noteBubble(first, transcribed).locator(".wx-srv-transcript-text")).toHaveText("The words from the second note.");
    await expect(list(second)).toHaveCount(2);
    await expect(tab(other)).toHaveText("2 unread voice notes");
    await second.bringToFront();
    const all = second.getByRole("button", { name: "Dismiss all", exact: true });
    await expectRealTarget(second, all, "Dismiss all");
    await expectRealTarget(second, second.locator(".wx-srv-unheard-close"), "Back to chat");
    await all.click();
    await expect(list(first)).toHaveCount(0);
    await expect(second.locator(".wx-srv-unheard-empty")).toBeVisible();
    await expect(tab(other)).toBeHidden();
    // A clean cache forces the third window to restore all four reads from history.
    await other.evaluate(() => localStorage.clear());
    await unlockServer(other, "Josh");
    await expect(noteBubble(other, played)).toHaveCount(1);
    await expect(tab(other)).toBeHidden();
    await seedVoice(first);
    await expect(list(second)).toHaveCount(1);
  } finally {
    await Promise.all([local.close(), remote.close()]);
  }
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 360, height: 780 },
] as const) {
  test(`${viewport.width}px: Go to message shows an unheard note in the chat; Previous / Next step through the rest`, async ({ browser }) => {
    const context = await browser.newContext({ viewport, hasTouch: true });
    // This device has been counting unheard notes for a while (heardStore.ts): without it, a fresh
    // device starts counting at the first message it sees from the other person, which races the
    // seeding below and can drop the first note as "from before".
    await context.addInitScript(() => {
      window.localStorage.setItem("wx-srv-voice-heard", JSON.stringify({ since: 0, ids: [] }));
    });
    const page = await context.newPage();
    const errors = trackConsoleErrors(page);
    const label = `unheard-nav-${viewport.width}-${Date.now()}`;
    await unlockServer(page, "Josh");

    // After this device first ran the feature: three voice notes from Purdy, each after some chat,
    // then enough chat to push them all off the top.
    await seedText(page, `${label} before-1`, 2);
    const first = await seedVoice(page);
    await seedText(page, `${label} before-2`, 2);
    const second = await seedVoice(page);
    await seedText(page, `${label} before-3`, 2);
    const third = await seedVoice(page);
    await seedText(page, `${label} after`, 30);

    const tab = page.locator(".wx-srv-unheard-tab");
    await expect(tab).toHaveText("3 unread voice notes", { timeout: 15_000 });
    await humanPause(page);
    await tab.click();
    await expect(page.locator(".wx-srv-unheard-view")).toBeVisible();

    // Go to the middle one.
    const goto = page.locator(`.wx-srv-unheard-item[data-message-seq="${second}"] .wx-srv-unheard-goto`);
    await expectRealTarget(page, goto, "Go to message");
    await humanPause(page);
    await goto.click();
    await expect(page.locator(".wx-srv-unheard-view")).toBeHidden();
    await expectInView(page, second);
    await expect(noteBubble(page, second)).toHaveClass(/wx-srv-bubble-highlighted/);
    // A message arriving now must not pull the chat back to the bottom, away from the note.
    await seedText(page, `${label} meanwhile`, 1);
    await expect(page.locator(".wx-srv-bubble-text", { hasText: `${label} meanwhile #1` })).toHaveCount(1);
    await expectInView(page, second);

    const nav = page.locator(".wx-srv-unheard-nav");
    await expect(nav).toBeVisible();
    await expect(nav.locator(".wx-srv-unheard-pos")).toHaveText("2 of 3 unread voice notes");
    await expect(tab).toBeHidden();
    // The bar sits above the composer, never over it, and fits the phone.
    const navBox = (await nav.boundingBox())!;
    const composerBox = (await page.locator(".wx-chat-composer").boundingBox())!;
    expect(navBox.y + navBox.height).toBeLessThanOrEqual(composerBox.y + 0.5);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    for (const button of [".wx-srv-unheard-prev", ".wx-srv-unheard-next", ".wx-srv-unheard-nav-close"]) {
      await expectRealTarget(page, nav.locator(button), button);
    }

    // Next: the newest. No Next beyond it.
    await humanPause(page);
    await nav.locator(".wx-srv-unheard-next").click();
    await expectInView(page, third);
    await expect(nav.locator(".wx-srv-unheard-pos")).toHaveText("3 of 3 unread voice notes");
    await expect(nav.locator(".wx-srv-unheard-next")).toBeHidden();

    // Previous twice, quickly (well inside the double-tap window): never a lock.
    await nav.locator(".wx-srv-unheard-prev").click();
    await page.waitForTimeout(120);
    await nav.locator(".wx-srv-unheard-prev").click();
    await expect(page.locator(".wx-srv-thread")).toBeVisible();
    await expectInView(page, first);
    await expect(nav.locator(".wx-srv-unheard-pos")).toHaveText("1 of 3 unread voice notes");
    await expect(nav.locator(".wx-srv-unheard-prev")).toBeHidden();

    // ✕ closes the bar; the count tab is back (the notes are still unheard).
    await humanPause(page);
    await nav.locator(".wx-srv-unheard-nav-close").click();
    await expect(nav).toBeHidden();

    expect(errors).toEqual([]);
    await context.close();
  });
}
