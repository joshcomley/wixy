// A message that is nothing but one, two or three emoji is drawn larger than emoji inside text.

/** One emoji as a reader sees it: a flag, a keycap, or a pictograph with its skin tone, hair and
 * joined parts (a family is one emoji). */
const FLAG = "\\p{RI}\\p{RI}";
const KEYCAP = "[0-9#*]\\uFE0F?\\u20E3";
const PERSON = "\\p{Extended_Pictographic}(?:\\uFE0F|\\p{EMod})?";
const TAGS = "(?:[\\u{E0020}-\\u{E007E}]+\\u{E007F})?";
const EMOJI = new RegExp(`(?:${FLAG}|${KEYCAP}|${PERSON}${TAGS}(?:\\u200D${PERSON})*)`, "uy");

/** Characters Unicode lists as pictographs although people type them as plain text signs. */
const TEXT_SIGNS = new Set(["\u00A9", "\u00AE", "\u2122"]);

const MAX_LARGE_EMOJI = 3;
/** No three emoji are longer than this, so a long message is never scanned. */
const MAX_CHARS = 120;

/** How many emoji `text` is made of when it is one to three emoji and nothing else (spaces and line
 * breaks aside), else 0. */
export function emojiOnlyCount(text: string): number {
  const trimmed = text.trim();
  if (trimmed === "" || trimmed.length > MAX_CHARS) return 0;
  let count = 0;
  let at = 0;
  while (at < trimmed.length) {
    if (/\s/.test(trimmed.charAt(at))) {
      at += 1;
      continue;
    }
    EMOJI.lastIndex = at;
    const found = EMOJI.exec(trimmed);
    if (found === null || TEXT_SIGNS.has(found[0])) return 0;
    count += 1;
    if (count > MAX_LARGE_EMOJI) return 0;
    at = EMOJI.lastIndex;
  }
  return count;
}
