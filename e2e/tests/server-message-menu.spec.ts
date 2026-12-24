// E2E for a message's action menu (workspace 00071): opening it never moves the chat, never covers
// the message it belongs to and never puts an option under the thumb that opened it; replying to
// selected words quotes only those; a message of one to three emoji is drawn larger.

import { expect, test } from "../fixtures";
import type { CDPSession, Locator, Page } from "@playwright/test";
import { MULTI_TAP_INTERVAL_MS, unlockServer } from "./server-helpers";

const PHONE = { viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true } as const;

async function send(page: Page, text: string): Promise<Locator> {
  await page.locator(".wx-srv-thread-view textarea").fill(text);
  await page.locator(".wx-srv-thread-view .wx-chat-send-button").click();
  const bubble = page.locator(".wx-srv-bubble[data-message-seq]").last();
  await expect(bubble.locator(".wx-srv-bubble-text")).toHaveText(text);
  await page.waitForTimeout(MULTI_TAP_INTERVAL_MS + 50); // Send plus another quick tap locks the chat
  return bubble;
}

interface Snapshot {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly tops: readonly number[];
}

/** Where every message is on screen. */
function snapshot(page: Page): Promise<Snapshot> {
  return page.evaluate(() => {
    const thread = document.querySelector(".wx-srv-thread")!;
    return {
      scrollTop: thread.scrollTop,
      scrollHeight: thread.scrollHeight,
      tops: [...thread.querySelectorAll(".wx-srv-bubble")].map((el) => Math.round(el.getBoundingClientRect().top)),
    };
  });
}

interface Edges {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

function edges(locator: Locator): Promise<Edges> {
  return locator.evaluate((el) => {
    const { left, top, right, bottom } = el.getBoundingClientRect();
    return { left, top, right, bottom };
  });
}

async function finger(cdp: CDPSession, type: "touchStart" | "touchEnd", x = 0, y = 0): Promise<void> {
  await cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchStart" ? [{ x, y }] : [] });
}

/** The middle of `word` in the message, on screen. */
function wordSpot(bubble: Locator, word: string): Promise<{ x: number; y: number }> {
  return bubble.locator(".wx-srv-bubble-text").evaluate((el, wanted) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const at = (node.nodeValue ?? "").indexOf(wanted);
      if (at === -1) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + wanted.length);
      const box = range.getBoundingClientRect();
      return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
    }
    throw new Error(`no "${wanted}" in the message`);
  }, word);
}

test.describe("on a phone", () => {
  test.use(PHONE);

  test("holding any message on screen moves nothing, covers neither it nor the thumb", async ({ page }) => {
    const label = `menu-${Date.now()}`;
    await page.request.post("/test/server/seed-messages", {
      data: { count: 30, label, sender: "Purdy", startAgoS: 600, spreadS: 5 },
    });
    await unlockServer(page, "Josh");
    await expect(page.locator(".wx-srv-bubble", { hasText: `${label} #30` })).toBeVisible();
    await page.evaluate(() => (document.querySelector(".wx-srv-thread")!.scrollTop -= 200));
    await page.waitForTimeout(200);
    const cdp = await page.context().newCDPSession(page);
    const before = await snapshot(page);
    const area = await edges(page.locator(".wx-srv-thread"));

    const seqs = await page.locator(".wx-srv-thread .wx-srv-bubble").evaluateAll(
      (els, { top, bottom }) =>
        els
          .filter((el) => el.getBoundingClientRect().top >= top && el.getBoundingClientRect().bottom <= bottom)
          .map((el) => (el as HTMLElement).dataset["messageSeq"]!),
      area,
    );
    expect(seqs.length).toBeGreaterThan(4);
    const picks = [seqs[0]!, seqs[Math.floor(seqs.length / 2)]!, seqs[seqs.length - 1]!];
    for (const seq of picks) {
      const bubble = page.locator(`.wx-srv-thread .wx-srv-bubble[data-message-seq="${seq}"]`);
      const box = await edges(bubble);
      const x = box.left + 30;
      const y = (box.top + box.bottom) / 2;
      await finger(cdp, "touchStart", x, y);
      const menu = bubble.locator(".wx-srv-message-actions");
      await expect(menu).toBeVisible();
      await page.waitForTimeout(200);

      expect(await snapshot(page), "the chat did not move").toEqual(before);
      const placed = await edges(menu);
      expect(placed.bottom <= box.top || placed.top >= box.bottom, "the message is in full view").toBe(true);
      expect(placed.top).toBeGreaterThanOrEqual(area.top);
      expect(placed.bottom).toBeLessThanOrEqual(760);
      expect(placed.left).toBeGreaterThanOrEqual(0);
      expect(placed.right).toBeLessThanOrEqual(390);
      expect(await menu.evaluate((el, at) => el.contains(document.elementFromPoint(at.x, at.y)), { x, y })).toBe(false);
      await expect(bubble).toHaveCSS("outline-style", "solid");
      expect(await page.evaluate(() => getSelection()!.toString()), "nothing was half selected").toBe("");
      for (const item of await menu.locator('[role="menuitem"]').all()) await expect(item).toBeInViewport({ ratio: 1 });

      await finger(cdp, "touchEnd");
      await page.waitForTimeout(150);
      await expect(menu, "lifting the thumb chooses nothing and keeps the menu").toBeVisible();
      expect(await snapshot(page)).toEqual(before);
      await menu.getByRole("menuitem", { name: "Cancel" }).tap();
      await expect(menu).toBeHidden();
      expect(await snapshot(page)).toEqual(before);
      await page.waitForTimeout(MULTI_TAP_INTERVAL_MS + 50);
    }
  });

  test("Select text: tapping two words and Reply quotes just that part", async ({ page }) => {
    await unlockServer(page, "Josh");
    const bubble = await send(page, "We could meet at noon by the old pier and then walk along the beach to lunch");
    const cdp = await page.context().newCDPSession(page);
    const hold = await wordSpot(bubble, "meet");
    await finger(cdp, "touchStart", hold.x, hold.y);
    const menu = bubble.locator(".wx-srv-message-actions");
    await expect(menu).toBeVisible();
    await finger(cdp, "touchEnd");
    await page.waitForTimeout(150);
    await menu.getByRole("menuitem", { name: "Select text" }).tap();
    const bar = page.locator(".wx-srv-quote-select");
    await expect(bar.locator(".wx-srv-quote-select-hint")).toBeVisible();

    const first = await wordSpot(bubble, "noon");
    const last = await wordSpot(bubble, "pier");
    await page.touchscreen.tap(first.x, first.y); // quick taps: two words, not the double-tap lock
    await page.touchscreen.tap(last.x, last.y);
    await expect.poll(() => page.evaluate(() => getSelection()!.toString())).toBe("noon by the old pier");
    await bar.locator(".wx-srv-quote-select-reply").tap();
    await expect(bar).toBeHidden();
    await expect(page.locator(".wx-srv-reply-bar .wx-srv-quote-text")).toHaveText("noon by the old pier");

    const reply = await send(page, "yes please");
    await expect(reply.locator(".wx-srv-quote .wx-srv-quote-text")).toHaveText("noon by the old pier");
    await page.reload();
    await unlockServer(page, "Josh");
    await expect(page.locator(".wx-srv-bubble", { hasText: "yes please" }).locator(".wx-srv-quote-text")).toHaveText(
      "noon by the old pier",
    );
  });
});

test("with a mouse: drag over words, then the dots and Reply, or the bar beside them", async ({ page }) => {
  await unlockServer(page, "Josh");
  const bubble = await send(page, "The train leaves at seven so we should be there early");
  const start = await wordSpot(bubble, "leaves");
  const end = await wordSpot(bubble, "seven");
  const drag = async (): Promise<void> => {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps: 5 });
    await page.mouse.up();
  };
  const words = page.locator(".wx-srv-reply-bar .wx-srv-quote-text");

  await drag();
  const selected = await page.evaluate(() => getSelection()!.toString());
  expect(selected).toContain("at");
  const bar = page.locator(".wx-srv-quote-select");
  await expect(bar).toBeVisible();
  await bubble.locator(".wx-srv-message-actions-trigger").click();
  await bubble.getByRole("menuitem", { name: "Reply to selection" }).click();
  await expect(words).toHaveText(selected.trim());
  await expect(bar).toBeHidden();

  await page.locator(".wx-srv-reply-bar-cancel").click();
  await page.waitForTimeout(MULTI_TAP_INTERVAL_MS + 50);
  await drag();
  await bar.locator(".wx-srv-quote-select-reply").click();
  await expect(words).toHaveText(selected.trim());
});

test("one emoji is large, three are medium, one beside words is the size of the words", async ({ page }) => {
  await unlockServer(page, "Josh");
  const size = async (text: string): Promise<number> =>
    (await send(page, text)).locator(".wx-srv-bubble-text").evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const words = await size("love you ❤️");
  const three = await size("❤️❤️❤️");
  const one = await size("❤️");
  expect(words).toBe(14);
  expect(three).toBeGreaterThan(words * 1.8);
  expect(one).toBeGreaterThan(three * 1.3);
});
