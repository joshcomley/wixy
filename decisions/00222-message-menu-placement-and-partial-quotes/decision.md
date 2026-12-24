# Message menu beside the message, partial quotes stored as positions

## Why

Operator report (workspace 00071): opening a message's menu scrolled the chat and covered the message,
so it was unclear which one had been chosen, and an option ended up under the thumb that was holding it.
He also asked to reply to a selected part of a message, and for emoji sent alone to be larger.

## Decision

- **Menu.** `position: fixed`, placed beside the message by a pure function (`menuPlacement.ts`), the
  chat held still while it is open. It is never over the message or the pressed spot and ignores presses
  until the opening finger lifts. Two items to a row, so it fits above or below on a phone.
- **Partial quotes are positions, not words.** `messages.reply_quote_start`/`_end` (schema v27) are code
  point positions in the target's text; the quote is still cut from the live row on every read.
  Storing the chosen words was rejected: they would outlive the original's deletion (Inv 46, Inv 51).
  Message text is never edited, so positions cannot drift. A range that does not fit quotes the whole
  message, and an older server ignores the field with the same result.
- **Selecting by touch is a mode.** Holding already means "open the menu", so on touch screens message
  text is not selectable until "Select text" is chosen for one message.
- **Emoji alone.** One is 3rem, two or three 2rem, nothing larger once there is text or an attachment.
