# One private unread list for the listener

Each tab used to cache a copy of the same browser preference. Two unlocked
tabs could forget one another's progress, even writing old state over newer
state. The owner wants listening, reading a transcript and dismissing to
stick, plus a way to clear the list in one tap.

## Storage and transport

Scope heard attachment IDs to the authenticated Access identity, independently
of display names and device IDs. Store only a marker, never audio, transcript,
reason or timestamp. Insertions are additive and idempotent. Only ordinary
sent voice attachments qualify. Deleting an attachment removes its markers.
History supplies a private snapshot. Each authenticated event stream can catch
up from its own private cursor, including on reconnect, without writing to
shared events, changing message order or telling senders who has listened.

## Browser

Keep the device's first-use cutoff and existing heard IDs on upgrade. Merge
changes into the active listener's cache. Make the tab, open list and in-chat
navigation use the same state. Keep the 90% natural playback rule. Count an
explicit transcription request or reading the words, never another person's
request alone. Dismiss all acts on the current list in batches and does not
clear later arrivals, delete messages or interrupt a playing note.

## Verification

Exercise two writers, separate accounts, reconnect, lock, delete and wipe.
Check the phone controls and run a real two-tab conversation against a local
server. Keep the public release note generic.
