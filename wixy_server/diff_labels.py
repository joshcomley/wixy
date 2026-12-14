"""Human wording for the review drawer / History "Changes" payloads (decisions/00219).

Both diff producers (`routes_admin_api._build_publish_preview` and
`version_diff.build_version_diff`) emit `{changes: {file_key: [{key, kind, old, new}]}}`.
This module adds, without changing that shape for older readers:

- a top-level `titles: {file_key: "Skin Boosters"}` — the page's own name (its nav
  label, else the part of its meta title before the site name, else the de-slugged
  file key); `_global` → "Whole site", `theme` → "Theme";
- per entry `label` ("Paragraph 2", "Button text", "Note for you (never shown on
  your website)"), optional `hint` ("Section “Quality from within”") and, for an
  owner note, `previewOnly: true`.

Everything is derived from the (new/merged) source's templates + content; nothing
here can fail a diff — a lookup miss degrades to the de-camel-cased key.
"""

from __future__ import annotations

import html
import re
from dataclasses import dataclass, field

from builder.binding_labels import PREVIEW_ONLY_LABEL, FieldLabel, extract_field_labels
from builder.content import GLOBAL_CONTENT_NAME, dotted_get
from builder.jsontypes import JsonObject, JsonValue
from builder.render import SiteSource

_TAG_RE = re.compile(r"<[^>]*>")
_CAMEL_RE = re.compile(r"(?<=[a-z0-9])(?=[A-Z])")
_TITLE_SPLIT_RE = re.compile(r"\s+[—–|·-]\s+")
_MAX_HINT_CHARS = 48
_THEME_GROUPS = {"colors": "Colour", "fonts": "Font", "radii": "Corner", "spacing": "Spacing"}


def humanize_key(dotted_key: str) -> str:
    """`pageHero.draftFlag` → "Draft flag" (last segment, de-camel-cased)."""
    last = dotted_key.rsplit(".", 1)[-1].lstrip("@")
    words = _CAMEL_RE.sub(" ", last.replace("-", " ").replace("_", " ")).strip().lower()
    return words[:1].upper() + words[1:] if words else dotted_key


def _plain(value: JsonValue) -> str:
    if not isinstance(value, str):
        return ""
    text = " ".join(html.unescape(_TAG_RE.sub("", value)).split())
    return text if len(text) <= _MAX_HINT_CHARS else text[: _MAX_HINT_CHARS - 1].rstrip() + "…"


def page_title(source: SiteSource, slug: str) -> str:
    content = source.page_contents.get(slug)
    meta = content.get("meta") if isinstance(content, dict) else None
    if isinstance(meta, dict):
        nav = _plain(meta.get("navLabel"))
        if nav:
            return nav
        title = meta.get("title")
        if isinstance(title, str) and title.strip():
            head = _TITLE_SPLIT_RE.split(title.strip())[0]
            if _plain(head):
                return _plain(head)
    return slug.replace("-", " ").replace("_", " ").title()


@dataclass(slots=True)
class DiffLabeler:
    """Built once per diff from the NEWER/merged source. Build it where templates are
    still readable (a scratch worktree in `version_diff` is gone after its `with`)."""

    source: SiteSource
    titles: dict[str, str] = field(default_factory=dict)
    _labels: dict[str, dict[tuple[str, str], FieldLabel]] = field(default_factory=dict)

    @classmethod
    def build(cls, source: SiteSource) -> DiffLabeler:
        labeler = cls(source=source)
        global_labels: dict[tuple[str, str], FieldLabel] = {}
        for slug in source.page_contents:
            labeler.titles[slug] = page_title(source, slug)
            labels = extract_field_labels(source, slug)
            labeler._labels[slug] = labels
            for key, lbl in labels.items():
                global_labels.setdefault(key, lbl)
        labeler._labels[GLOBAL_CONTENT_NAME] = global_labels
        labeler.titles[GLOBAL_CONTENT_NAME] = "Whole site"
        labeler.titles["theme"] = "Theme"
        return labeler

    def _hint(self, file_key: str, lbl: FieldLabel) -> str | None:
        if lbl.context_key is not None:
            container = (
                self.source.global_content
                if file_key == GLOBAL_CONTENT_NAME
                else self.source.page_contents.get(file_key)
            )
            found, value = dotted_get(container, lbl.context_key)
            heading = _plain(value) if found else ""
            if heading:
                return f"Section “{heading}”"
        return f"In the {lbl.landmark.lower()}" if lbl.landmark else None

    def binds(self, file_key: str, key: str, kind: str) -> bool:
        """Does `file_key`'s template bind `key` as `kind`?"""
        return (key, kind) in self._labels.get(file_key, {})

    def titles_payload(self, file_keys: list[str]) -> JsonObject:
        out: JsonObject = {}
        for key in file_keys:
            out[key] = self.titles.get(key, key.replace("-", " ").replace("_", " ").title())
        return out

    def annotate(self, file_key: str, entry: JsonObject) -> JsonObject:
        """`entry` with `label` / `hint` / `previewOnly` added (a copy)."""
        key = entry.get("key")
        kind = entry.get("kind")
        out: JsonObject = dict(entry)
        if not isinstance(key, str) or not isinstance(kind, str):
            return out
        lbl = self._labels.get(file_key, {}).get((key, kind))
        if lbl is None:
            group = key.split(".", 1)[0]
            prefix = _THEME_GROUPS.get(group) if file_key == "theme" and "." in key else None
            out["label"] = f"{prefix}: {humanize_key(key)}" if prefix else humanize_key(key)
            return out
        out["label"] = lbl.label
        hint = None if lbl.preview_only else self._hint(file_key, lbl)
        if hint is not None:
            out["hint"] = hint
        if lbl.preview_only:
            out["previewOnly"] = True
            out["label"] = PREVIEW_ONLY_LABEL
        return out
