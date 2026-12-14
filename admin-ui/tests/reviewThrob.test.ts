// The throbbing ring around the current change (decisions/00221).

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearThrob,
  currentThrobTarget,
  injectThrobStyle,
  THROB_ACTIVE_MS,
  THROB_RING_CLASS,
  THROB_STYLE_ID,
  throbElement,
} from "../src/reviewThrob";

function doc(): { doc: Document; el: HTMLElement } {
  const d = document.implementation.createHTMLDocument("x");
  const el = d.createElement("p");
  el.getBoundingClientRect = () => ({ left: 10, top: 40, width: 200, height: 60 }) as DOMRect;
  d.body.appendChild(el);
  return { doc: d, el };
}

afterEach(() => vi.useRealTimers());

describe("throbElement", () => {
  it("injects the style once and places one ring around the element (padded)", () => {
    const { doc: d, el } = doc();
    injectThrobStyle(d);
    throbElement(el);
    expect(d.querySelectorAll(`#${THROB_STYLE_ID}`)).toHaveLength(1);
    const ring = d.querySelector<HTMLElement>(`.${THROB_RING_CLASS}`)!;
    expect(ring.style.left).toBe("4px");
    expect(ring.style.top).toBe("34px");
    expect(ring.style.width).toBe("212px");
    expect(ring.style.height).toBe("72px");
    expect(currentThrobTarget(d)).toBe(el);
  });

  it("a new throb replaces the old ring", () => {
    const { doc: d, el } = doc();
    throbElement(el);
    throbElement(el);
    expect(d.querySelectorAll(`.${THROB_RING_CLASS}`)).toHaveLength(1);
  });

  it("animates opacity/transform only, then fades out and removes itself", () => {
    vi.useFakeTimers();
    const { doc: d, el } = doc();
    throbElement(el);
    const css = d.getElementById(THROB_STYLE_ID)!.textContent!;
    expect(css).toContain("opacity");
    expect(css).toContain("transform");
    expect(css).not.toMatch(/@keyframes[^}]*(box-shadow|outline|width|height)/);
    const ring = d.querySelector(`.${THROB_RING_CLASS}`)!;
    vi.advanceTimersByTime(THROB_ACTIVE_MS + 10);
    expect(ring.classList.contains("is-out")).toBe(true);
    vi.advanceTimersByTime(600);
    expect(d.querySelector(`.${THROB_RING_CLASS}`)).toBeNull();
    expect(currentThrobTarget(d)).toBeNull();
  });

  it("clearThrob removes it at once", () => {
    const { doc: d, el } = doc();
    throbElement(el);
    clearThrob(d);
    expect(d.querySelector(`.${THROB_RING_CLASS}`)).toBeNull();
  });
});
