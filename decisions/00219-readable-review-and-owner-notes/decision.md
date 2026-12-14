# Owner notes can be marked done, and Review & publish reads in plain English

## Symptom (2026-12-14, cmd workspace 01304, follow-up to decisions/00218)

Even with notes for the owner stripped from published builds (00218), two things were still wrong
for Purdi, who edits on her phone:

1. In the editor nothing said the dashed "Purdi to review..." box was a note for her, and she had
   no way to remove it, so she retyped it (her draft turned it into "Skin Boosters").
2. **Review & publish** was close to unreadable on a phone: the page heading was the raw slug
   (`Skin-Boosters`), each change was a three-column row of raw key (`draftFlag`), old text squashed
   into a narrow column, and `→ Skin Boosters`.

## Decision

**Owner notes.** In `mode == "preview"`, `builder/render.py:mark_preview_only` tags every
`previewOnlyClasses` element `data-wx-preview-only="1"`; a note whose text is empty after bindings
also gets `data-wx-hidden="1"` (so a cleared note vanishes on reload; publish already removes it).
The editor overlay inserts a `.wx-note-bar` as a *sibling* just before each note (never a child, so
text read-back and `innerHTML` rewrites cannot touch it; the selector is in
`OVERLAY_CHROME_SELECTOR` for list items): a label "Note for you — never shown on your website" and
a 44px **Mark as done** button. Mark as done calls the same `commitEdit` an inline text edit uses,
with value `""`; no new route. An empty string needed no validation change (checked: it is a legal
text value in `draft_validate` and the builder; pinned by a route test). Editing the note's text to
nothing by hand hides it the same way.

**Review & publish.** The server adds, to both diff producers (`publish/preview` and
`publishes/{n}/diff`), a top-level `titles: {fileKey: "Skin Boosters"}` (nav label, else the meta
title before the site name, else the de-slugged key; `_global` is "Whole site") and per entry
`label` / optional `hint` / `previewOnly`. Labels come from `builder/binding_labels.py`, a template
walk beside `bindings_map` (element kind: Main heading, Heading, Small heading, Paragraph,
Button text, Link text, Question, Picture, ...; repeats in one section are numbered "Paragraph 2";
the hint is the enclosing section's own heading text read from CURRENT content, never the
template's placeholder). `wixy_server/diff_labels.py:DiffLabeler` joins those to entries; a miss
falls back to the de-camel-cased key. The new fields are additive, so an older admin bundle still
works. `diffView.ts` renders each change as a stacked card: label, hint, a "Before" block, an
"After" block, with removed/added words struck/highlighted (word-level LCS, capped at 500 words a
side; skipped when the two texts share no words). A cleared note reads "Marked as done"; a retyped
note stays amber, labelled "Note for you (never shown on your website)", with a line saying it is
never published. Image and list entries keep their 00070/00081 rendering inside the new layout.

## Consequences

- Rows no longer expose the raw key; the key is still the fallback and is unchanged in the payload.
- `labels` cost one extra template walk per page per preview request (the same pages
  `binding_kind_lookup` already walks).
- In the History Changes view of an old version the label comes from that version's own templates.
- Browse mode hides the note bar (the preview is then closest to the real site; the note itself
  still shows, as before).
