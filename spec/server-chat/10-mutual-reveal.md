# Mutual reveal

## Interaction and preview

Use the private thread's existing More menu, marked +, alongside the games. Keep the attachment shortcut. Choosing Mutual reveal opens a dedicated answer field separate from the normal message draft. Accept 1–200 trimmed characters. Show the first sealed answer immediately and offer the other participant a field. Allow a pending pair to be cancelled. A single active pair stays by the composer as chat scrolls, including on a fresh unlock after more than a page of conversation. Publish an interactive two-person simulation to the operator before release.

## State and storage

Use a single open round in server.db linked to an empty chat message. Preserve chat deletion and wipe guarantees by foreign-key cascade. Bind each answer once to a distinct normalized chat identity and check authenticated identity where available. Use transactional server time for a ten-second window after both answers exist. The same player cannot extend it or complete it. At or after expiry, discard the old consent and let either start again. No worker or client clock determines consent.

## Transport and presentation

Require the existing unlocked session for every operation. No answer or length in any pending response, notification, quote, event or rendered element. Use ordinary stream notifications and recover the current round independently of history pagination. On success show both names and plain text answers together as one timeline item. Equal black ink bars scrub away once on live completion, respecting reduced motion. No animation on history replay. Tear down on lock and wipe.

## Verification and delivery

Exercise secrecy, seat binding, races, deadline boundary, reconnect, deletion and wipe. Check both narrow and wide layouts and keyboard controls. Update contracts, rebuild committed assets and run focused checks. The workspace lead owns the delivery merge, required checks, release verification and post-release review and audit follow-up. Record the confirmed merge SHA before closing the workspace task.

## Theme

The pinned controls and completed pair follow the admin shell's Light, Dark
or System choice on each device. Keep the ink bars black in both themes.
A live theme change preserves the draft, countdown and reveal state.

## Optional title

The starter sees “What is it?” above the answer field, marked optional and
visible to both. Keep the answer field focused so a title can be skipped
without an extra tap. Seal submits both fields together. A missing or blank
title leaves the existing wire shape and timeline entry unchanged.

Only the first seal sets the title. Display it as plain text above the
sealed pair, throughout the countdown and above the combined result in
history. If both users start typing, keep the answer draft and show the
winning title. Trim the title and allow up to 80 Unicode code points.
The title shares the pair's delete and wipe lifecycle.
