import { describe, expect, it } from "vitest";
import { placeMenu, type MenuPlacementInput } from "../../src/server/menuPlacement";

const PHONE = { left: 0, top: 100, right: 390, bottom: 800 };
const MENU = { width: 280, height: 260 };

function place(top: number, bottom: number, extra: Partial<MenuPlacementInput> = {}) {
  const input: MenuPlacementInput = {
    area: PHONE,
    message: { left: 20, right: 300, top, bottom },
    press: { x: 100, y: (top + bottom) / 2 },
    menu: MENU,
    align: "left",
    ...extra,
  };
  const placed = placeMenu(input);
  const height = placed.maxHeight ?? input.menu.height;
  return { ...placed, bottom: placed.top + height, height };
}

describe("placeMenu", () => {
  it("uses the room beside a tall narrow message without covering it or the press", () => {
    const placement = placeMenu({
      area: { left: 0, top: 48, right: 1024, bottom: 600 },
      message: { left: 300, top: 55, right: 570, bottom: 593 },
      press: { x: 400, y: 120 },
      menu: { width: 280, height: 200 },
      align: "left",
    });
    expect(placement.left + 280).toBeLessThan(300);
    expect(placement.top).toBeGreaterThanOrEqual(56);
    expect(placement.top + 200).toBeLessThanOrEqual(592);
    expect(placement.maxHeight).toBeNull();
  });

  it("scrolls beside a tall message when the side fits a shorter menu", () => {
    const placed = place(50, 270, {
      area: { left: 0, top: 40, right: 1024, bottom: 280 },
      message: { left: 300, top: 50, right: 570, bottom: 270 },
      press: { x: 400, y: 150 },
    });
    expect(placed.left + MENU.width <= 300 || placed.left >= 570).toBe(true);
    expect(placed.top).toBeGreaterThanOrEqual(48);
    expect(placed.bottom).toBeLessThanOrEqual(272);
    expect(placed.maxHeight).toBe(224);
  });
  it("goes under a message that has room below it", () => {
    expect(place(150, 190)).toMatchObject({ top: 198, maxHeight: null });
  });

  it("goes above the newest message, whose room is all above", () => {
    expect(place(740, 780)).toMatchObject({ bottom: 732, maxHeight: null });
  });

  it("stays on screen when the visual viewport moves entirely away from the message", () => {
    for (const [top, bottom] of [[-350, -300], [1100, 1150]] as const) {
      const placed = place(top, bottom);
      expect(placed.top).toBeGreaterThanOrEqual(PHONE.top + 8);
      expect(placed.bottom).toBeLessThanOrEqual(PHONE.bottom - 8);
    }
  });

  it("never covers a message anywhere on the screen, nor leaves the area", () => {
    for (let top = 100; top <= 760; top += 5) {
      const placed = place(top, top + 40);
      expect(placed.bottom <= top || placed.top >= top + 40, `message at ${top}`).toBe(true);
      expect(placed.top).toBeGreaterThanOrEqual(PHONE.top);
      expect(placed.bottom).toBeLessThanOrEqual(PHONE.bottom);
    }
  });

  it("scrolls inside itself rather than cover the message when the room is short", () => {
    const placed = place(300, 340, { area: { ...PHONE, bottom: 550 } });
    expect(placed.maxHeight).not.toBeNull();
    expect(placed.bottom <= 300 || placed.top >= 340).toBe(true);
  });

  it("keeps off the thumb when the message fills the screen", () => {
    for (const y of [120, 300, 450, 600, 780]) {
      const placed = place(0, 2_000, { press: { x: 100, y } });
      expect(placed.bottom < y - 20 || placed.top > y + 20, `pressed at ${y}`).toBe(true);
    }
  });

  it("lines up with the message's own edge and stays on screen", () => {
    expect(place(150, 190, { align: "right" }).left).toBe(20);
    expect(place(150, 190, { message: { left: 340, right: 382, top: 150, bottom: 190 }, align: "right" }).left).toBe(102);
    expect(place(150, 190, { message: { left: 20, right: 60, top: 150, bottom: 190 }, align: "right" }).left).toBe(8);
  });
});
