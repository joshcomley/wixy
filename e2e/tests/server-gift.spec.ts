import { expect, test } from "../fixtures";
import { unlockServer } from "./server-helpers";
import { unlockTogether } from "./two-devices";

test("Bubble unwraps Cupcake's gift on both screens, then replays locally", async ({ browser }) => {
  const phone = await browser.newContext({ viewport: { width: 360, height: 700 }, hasTouch: true });
  const desktop = await browser.newContext({ reducedMotion: "reduce" });
  try {
    const bubble = await phone.newPage();
    const cupcake = await desktop.newPage();
    await unlockTogether(unlockServer, [[bubble, "Bubble"], [cupcake, "Cupcake"]]);
    await cupcake.locator(".wx-srv-thread-view textarea").fill("giftygifty");
    await cupcake.locator(".wx-srv-thread-view .wx-chat-send-button").click();
    const receiving = bubble.locator("dialog.wx-srv-gift");
    const sending = cupcake.locator("dialog.wx-srv-gift");
    await expect(sending.getByText("Waiting for Bubble", { exact: false })).toBeVisible();
    await expect(receiving.locator("#note")).toBeEmpty();
    await receiving.getByRole("button", { name: "Unwrap the gift from Cupcake" }).tap();
    for (const scene of [receiving, sending]) {
      await expect(scene.locator("#note")).toHaveText("You are amazing, #CasualChristmasReminder");
      await expect(scene.locator("#replay")).toBeVisible();
    }
    await receiving.locator("#replay").tap();
    await expect(receiving.locator("#note")).toBeEmpty();
    await expect(sending.locator("#replay")).toBeVisible();
    await receiving.getByRole("button", { name: "Close gift" }).tap();
    await expect(receiving).toHaveCount(0);
    await bubble.locator(".wx-srv-gift-button").last().tap();
    await expect(receiving).toBeVisible();
    await bubble.keyboard.press("Escape");
    await expect(receiving).toHaveCount(0);
    await expect(bubble.locator(".wx-srv-thread-view")).toBeHidden();
  } finally {
    await phone.close();
    await desktop.close();
  }
});
