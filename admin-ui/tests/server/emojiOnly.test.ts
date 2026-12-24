import { describe, expect, it } from "vitest";
import { emojiOnlyCount } from "../../src/server/emojiOnly";

describe("emojiOnlyCount", () => {
  it.each([
    ["❤️", 1],
    ["❤", 1],
    ["👍🏽", 1],
    ["👨‍👩‍👧‍👦", 1],
    ["🇬🇧", 1],
    ["🏴󠁧󠁢󠁳󠁣󠁴󠁿", 1],
    ["3️⃣", 1],
    ["❤️‍🔥", 1],
    ["  😂\n", 1],
    ["❤️❤️", 2],
    ["❤️ ❤️ ❤️", 3],
    ["❤️❤️❤️❤️", 0],
    ["love you ❤️", 0],
    ["❤️!", 0],
    ["3", 0],
    ["123", 0],
    ["#", 0],
    ["©", 0],
    ["", 0],
    ["   ", 0],
  ])("%j is %i", (text, count) => {
    expect(emojiOnlyCount(text)).toBe(count);
  });
});
