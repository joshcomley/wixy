# Review notes show only in the editor preview, never on the published site

## Symptom (2026-12-14, cmd workspace 01304)

A visitor to cottageaesthetics.co.uk/skin-boosters saw a dashed box reading "New treatment page —
Purdi to review and approve the full wording (including the FAQ answers) before this goes live."
Seven public pages carried such a box (aftercare, faq, policies and the four treatment pages).

## Root cause

The site repo models these notes as an ordinary content field (`draftFlag`) rendered into a
`<div class="draft-flag">`. Nothing in the engine knew they were notes, so every build — public
GitHub Pages and `ca.cinnamons.uk` alike — published them like any other content. They were
expected to be deleted before a Publish, but the editor offers no way to remove an element, only
to change its text: the owner had been editing the note text (one pending draft today changes it
to "Skin Boosters"), which kept the box on the site.

## Decision

A project may declare `previewOnlyClasses` in `projects/<slug>.json`: a list of class names
marking an element as a note for the owner. `render_page` removes every such element (after
bindings, so validation is identical in both modes) when `mode == "publish"`; preview mode keeps
it, so the owner still sees the note in the editor. `projects/ca.json` declares `draft-flag`.

The rule lives in the project registry, not the site repo, on purpose: the GitHub Pages workflow
builds the `wixy-live` ref with the engine's `main`, so the fix takes effect on the next Pages run
without a Publish — which would otherwise also publish the owner's unrelated pending draft.
Removal, not CSS hiding: hidden text would still be in the page source and search snippets.

## Consequences

- One owner-written sentence is lost from the public aftercare page until it moves into normal
  content: she had reworded that page's note to "Your personalised aftercare is always given in
  clinic." That needs a site-repo change and her next Publish.
- The parity baseline (aftercare, faq, policies) is recaptured without the notes.
- `ca.cinnamons.uk`'s own build changes at the next Publish/Restore (decisions/00143).
