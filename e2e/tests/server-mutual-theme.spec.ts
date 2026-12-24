import type { Locator } from "@playwright/test";
import { expect, test } from "../fixtures";
import { unlockServer } from "./server-helpers";
import { unlockTogether } from "./two-devices";

async function brightness(target: Locator): Promise<number> {
  return target.evaluate((el) => {
    const rgb = getComputedStyle(el).backgroundColor.match(/\d+/g)!.map(Number);
    return (rgb[0]! + rgb[1]! + rgb[2]!) / 3;
  });
}

test("mutual reveal follows each screen's theme from typing through the result", async ({ browser }) => {
  const a = await browser.newPage({ viewport: { width: 375, height: 740 }, colorScheme: "dark" });
  const b = await browser.newPage({ colorScheme: "dark" });
  await b.addInitScript(() => localStorage.setItem("wx-theme-mode", "light"));
  const stop = await unlockTogether(unlockServer, [[a, "Josh"], [b, "Sam"]]);
  try {
    await a.locator(".wx-srv-more-button").click();
    await a.locator(".wx-srv-more-mutual").click();
    const dark = a.locator(".wx-mutual-host .wx-mutual");
    const light = b.locator(".wx-mutual-host .wx-mutual");
    const title = dark.getByLabel(/What is it/);
    await title.fill("Dinner tonight?");
    const input = dark.getByLabel("Secret answer");
    await input.fill("Soup");
    // Returning to the title with a filled answer must not implicitly submit.
    const seals: string[] = [];
    a.on("request", request => {
      if (request.method() === "POST" && request.url().endsWith("/server/mutual")) seals.push(request.url());
    });
    await title.press("Enter");
    await expect(input).toBeFocused({ timeout: 1500 });
    await expect(input).toHaveValue("Soup");
    await expect(title).toHaveValue("Dinner tonight?");
    expect(seals).toHaveLength(0);
    expect(await brightness(dark)).toBeLessThan(80);
    expect(await brightness(input)).toBeLessThan(80);
    await a.emulateMedia({ colorScheme: "light" });
    await expect(a.locator("html")).toHaveAttribute("data-theme", "light");
    expect(await brightness(dark)).toBeGreaterThan(200);
    await expect(input).toHaveValue("Soup");
    await expect(title).toHaveValue("Dinner tonight?");
    await a.emulateMedia({ colorScheme: "dark" });
    await expect(a.locator("html")).toHaveAttribute("data-theme", "dark");
    // The third rapid tap after + and the menu item is the chat panic gesture.
    // Playwright fills the entire answer instantly, unlike a person typing.
    await a.waitForTimeout(500);
    await dark.getByText("Seal", { exact: true }).click();
    await expect(light.locator(".wx-mutual-title")).toHaveText("Dinner tonight?");
    await expect(light.locator(".wx-mutual-title-input")).toHaveCount(0);
    await expect(light).not.toContainText("Soup");
    await light.getByLabel("Secret answer").fill("Carbonara");
    expect(await brightness(light)).toBeGreaterThan(200);
    await light.getByText("Seal", { exact: true }).click();
    await dark.getByText("Reveal", { exact: true }).click();
    await expect(light.locator("time")).toBeVisible();
    expect(await brightness(dark)).toBeLessThan(80);
    await light.getByText("Reveal", { exact: true }).click();
    const result = ".wx-srv-bubble-mutual .wx-mutual";
    for (const page of [a, b]) {
      await expect(page.locator(result + " .wx-mutual-title")).toHaveText("Dinner tonight?");
    }
    await expect(a.locator(result + " dd")).toHaveText(["Soup", "Carbonara"]);
    expect(await brightness(a.locator(result))).toBeLessThan(80);
    expect(await brightness(b.locator(result))).toBeGreaterThan(200);
  } finally {
    stop();
    await Promise.all([a.close(), b.close()]);
  }
});
