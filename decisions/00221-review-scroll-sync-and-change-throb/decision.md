# 00221 - Review drawer: scroll sync, throbbing current change, floating controls

Status: accepted. Builds on 00220 (tabs, Full screen).

## Why

Purdi could not see the differences: Before and After started at different places, and
stepping to a change only scrolled. She also lost the frame height to a stepper row.

## Decisions

1. **Scroll sync on Before <-> After** (`admin-ui/src/reviewScrollSync.ts`). Computed once, on the
   switch, no listeners. In the frame being left we take an ANCHOR: the first element at or
   spanning the viewport top that has a stable identity (a `data-wx*` key qualified by the list
   item it sits in, `list#index` for items, `data-wx-change`, else a `tag:nth` path from body, max
   depth 12). Fixed/sticky elements (the site header) are never anchors; very tall wrappers are
   skipped. The other frame is scrolled so the anchor sits at the same offset (same fraction when
   the viewport top is inside it). Fallback: the same fraction of scrollable height. The target is
   revealed and scrolled in the same task (no paint between, so no jump); a frame still loading
   applies it on load; one re-apply at 400ms covers images/fonts settling. This replaces "land on the
   same numbered change" (the two sides can number changes differently, e.g. an added item).
2. **Throb** (`reviewThrob.ts`). Stepping scrolls the change to the centre (smooth) and the parent
   injects one style block per frame document plus one overlay ring in page coordinates (so it
   rides the scroll). 3px green ring with a white halo, opacity + scale only, 1.1s period for ~4s,
   then a fade. Reduced-motion: steady ring. Change 1 throbs when a frame first opens. All three
   sides use it. A change whose element does not exist on a side (an added item in Before) is
   already tagged on its list container by the server, so the container is highlighted.
3. **Floating controls.** The stepper row is gone. One round button (Full screen / Show menus, SVG
   icons on a 24 viewBox: outward corners vs inward corners) floats top-right under the site's
   header in both modes. A bottom dock holds the Before | After pills (left) and the
   "< 2 / 5 >" stepper (right; 44px arrows). Judgement: side by side in one wrapping row rather than
   stacked, because it costs one row of page height not two, and `flex-wrap: wrap-reverse` drops the
   stepper above the pills if a very narrow phone cannot fit both, so they can never overlap.
   Stepper hidden when the page has no changes in context. Keys: left/right or K/J step (not while
   typing), Esc leaves Full screen.

## Not done

Number-matching of change n across sides; per-change amber for added/removed items.
