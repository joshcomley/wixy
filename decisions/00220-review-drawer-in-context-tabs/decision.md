# Review & publish: Changes, Before / After and List tabs

## Why

decisions/00219 made the stacked list readable, but a non-technical owner still cannot see WHERE an
edit sits on the page. The operator asked for the same review in context: edits marked on the real
page, a plain before/after of the page, and the 00219 list as a third view.

## Decision

- **Drawer.** A one-row segmented control `Changes | Before / After | List` (default Changes, last
  choice kept in `localStorage` `wixy.review.tab`). `admin-ui/src/reviewTabs.ts` builds it; List is
  `renderDiffGroups`, unchanged. The History panel keeps the List rendering only. Without a
  `review` block (older server) or with nothing to show in context the drawer is the plain list.
  Message box + Publish sit in a footer under the tab content.
- **Page chooser.** With more than one changed page, a one-row strip of chips (page title + change
  count). `_global` changes belong to the first page (index first) whose template binds the key.
  Theme-only drafts show a one-line "Colour and font changes: see Before / After." in Changes and
  a frame in Before / After; added/deleted pages are plain lines, never frames. Owner-note changes
  are never shown in context; Changes says "N change(s) are notes for you. See List."
- **Stepper.** "‹ Change 1 of N ›" lives in its own slim row between the chip row and the frame
  (never over the site), scrolls the same-origin frame to the next `[data-wx-change]` element
  and pulses it. Before / After keeps the stepper, pins Before | After pills at the bottom of the
  frame (After default), holds both frames loaded and lands on the same change when switching.
- **Route.** `GET /admin/review/{page}.html?side=before|after|marked` (`routes_review.py`):
  admin-auth like every `/admin*` path, `Cache-Control: no-store`, NO editor overlay.
  `before` = checkout content, publish mode; `after` = checkout + draft overlay, publish mode
  (owner notes stripped, exactly what visitors get); `marked` = `after` with changes marked
  server-side (`review_marks.mark_page`): changed text gets a word diff (`<del>`/`<ins>`; no
  shared words = old struck then new), pictures get an outline + "New picture" badge, changed or
  added list items are outlined (a removal or a count mismatch outlines the list with a "see List"
  badge). Every marked element carries `data-wx-change="<n>"`; `before`/`after` carry the same
  attribute, invisibly. Styles are an inline `<style>` in the marked render only; every review
  render also forces `.reveal` visible, makes links inert and paints the matching theme CSS.
  A draft that does not build falls back to the preview render minus notes, never a 500.
- **Payload.** `publish/preview` gains `review: {pages:[{slug,title,count,notes}], pagesAdded,
  pagesDeleted, themeChanged, anyPage}`; `build_change_entries` is now shared by it and the route.
- **Word diff.** Tokens are words or single punctuation marks plus surrounding whitespace, in both
  `review_marks.py` and `diffView.ts` (so "Meet Purdi" -> "Meet Purdi, your nurse" highlights only
  ", your nurse"). Capped at 500 tokens a side.

## Full screen (round 3)

Changes and Before / After carry a Full screen button (the right end of the stepper row). It
adds `wx-review-max` to the `.wx-drawer` (and `is-max` on the review root), which CSS-hides all
chrome: drawer title bar, tab row, page chips, note line, stepper row and the Message/Publish
footer; the drawer goes full viewport width and the frame fills the height. The only chrome left
is one floating round "Show menus" button (44px, top-right, 12px inset, safe-area aware; dark
fill about 78% opaque with a blur, white four-corner-arrows icon, thin white ring, so the site's
own menu icon cannot muddle it) and, in Before / After, the Before | After pills (dark track about
86% opaque with a blur, labels always at full strength; no whole-control fade).
The stepper does NOT collapse into the floating control: simple wins. Nothing is re-rendered, so
tab, page, change number and scroll survive; Escape also restores; closing the drawer removes it;
the state is never stored, so every open starts normal.

## Limits

Removed list items are not drawn struck in the page (the list is outlined and points to List);
markdown formatting inside a marked text diff shows as plain text; theme changes are visible only
in Before / After.
