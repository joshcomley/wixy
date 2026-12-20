// Markdown in a Server chat message: renders as real elements and never overflows the bubble
// (a wide table or code block scrolls inside it) on desktop and a 360px phone.

import { expect, test } from "../fixtures";
import type { Page } from "@playwright/test";
import { unlockServer } from "./server-helpers";

const VIEWPORTS = [
  { label: "desktop", width: 1280, height: 900 },
  { label: "phone", width: 360, height: 800 },
] as const;

async function send(page: Page, text: string): Promise<void> {
  await page.locator(".wx-srv-thread-view textarea").fill(text);
  await page.locator(".wx-srv-thread-view .wx-chat-send-button").click();
}

for (const viewport of VIEWPORTS) {
  test.describe(`markdown in a message bubble (${viewport.label})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test("renders formatting and keeps wide blocks inside the bubble", async ({ page }) => {
      await unlockServer(page, "Markdown");
      const stamp = `md-${viewport.label}-${Date.now()}`;
      const wide = "x".repeat(300);
      const text = `# Title ${stamp}\n\n**bold** and snake_case_words\n\n| a | b |\n|---|---|\n| ${wide} | 2 |\n\n\`\`\`\n${wide}\n\`\`\``;
      await send(page, text);
      const bubbleText = page.locator(".wx-srv-bubble-mine:not(.wx-srv-echo) .wx-srv-bubble-text", {
        hasText: `Title ${stamp}`,
      });
      await expect(bubbleText).toHaveCount(1);
      await expect(bubbleText.locator("strong")).toHaveText("bold");
      await expect(bubbleText.locator("table")).toHaveCount(1);
      await expect(bubbleText.locator("pre")).toHaveCount(1);
      await expect(bubbleText).toContainText("snake_case_words");
      const fits = await bubbleText.evaluate((el) => {
        const bubble = el.closest(".wx-srv-bubble") as HTMLElement;
        const b = bubble.getBoundingClientRect();
        return [...el.querySelectorAll<HTMLElement>(".wx-srv-md-table-wrap, pre")].every((n) => {
          const r = n.getBoundingClientRect();
          return r.right <= b.right + 1;
        });
      });
      expect(fits).toBe(true);
    });
  });
}
