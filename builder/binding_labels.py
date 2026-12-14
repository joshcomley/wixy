"""Human labels for a page's bindings (decisions/00219).

`builder.bindings_map` says WHAT is bound (key + kind); this module says what a
non-technical person would call it: "Heading", "Paragraph 2", "Button text", "Note
for you (never shown on your website)". It walks the same pre-render template
(`prepare_page_body`, so partials are in) and, per bound key, records:

- `label` — from the element's tag/class (h2 → "Heading", p → "Paragraph", a.btn →
  "Button text", an element carrying a `previewOnlyClasses` class → the note label);
  repeated labels inside one section are numbered ("Paragraph 2").
- `context_key` — the key of the enclosing section's own heading, so a consumer can
  look the heading's CURRENT TEXT up in the content and say where the field sits
  ("Section “Quality from within”"). The template's placeholder text is never used:
  it may be stale. `landmark` ("Header"/"Footer") covers fields outside any section.

Purely structural, never fails, no value resolution — same contract as
`bindings_map`. Keys are normalised like `binding_kind_lookup` does (a leading `@`
global-scope marker is stripped).
"""

from __future__ import annotations

from dataclasses import dataclass, field

from bs4 import Tag

from builder.bindings import (
    ATTR_ATTR,
    ATTR_BG,
    ATTR_HREF,
    ATTR_IF,
    ATTR_IMG,
    ATTR_LIST,
    ATTR_LIST_ITEM,
    ATTR_TEXT,
    parse_attr_spec,
)
from builder.render import SiteSource, prepare_page_body

PREVIEW_ONLY_LABEL = "Note for you (never shown on your website)"

_SECTION_TAGS = frozenset({"section", "footer", "header", "nav", "aside", "article"})
_LANDMARKS = {"footer": "Footer", "header": "Header", "nav": "Menu"}
_HEADING_TAGS = frozenset({"h1", "h2", "h3"})


@dataclass(frozen=True, slots=True)
class FieldLabel:
    label: str
    context_key: str | None = None
    landmark: str | None = None
    preview_only: bool = False


@dataclass(slots=True)
class _Raw:
    key: str
    kind: str
    base: str
    section: int
    context_key: str | None
    landmark: str | None
    preview_only: bool
    numbered: bool = False


@dataclass(slots=True)
class _Walk:
    preview_classes: frozenset[str]
    raws: list[_Raw] = field(default_factory=list)
    next_section: int = 0


def _classes(el: Tag) -> list[str]:
    raw = el.get("class")
    if isinstance(raw, list):
        return [str(c) for c in raw]
    return [raw] if isinstance(raw, str) else []


def _norm(key: str) -> str:
    return key[1:] if key.startswith("@") else key


def _text_label(el: Tag) -> tuple[str, bool]:
    """`(label, numbered)` for a `data-wx` text element."""
    name = el.name or ""
    classes = _classes(el)
    if any("eyebrow" in c for c in classes):
        return "Small heading", False
    if name in _HEADING_TAGS or name in {"h4", "h5", "h6"}:
        return ("Main heading" if name == "h1" else "Heading"), False
    if name == "button" or (name == "a" and any(c.startswith("btn") for c in classes)):
        return "Button text", True
    if name == "a":
        return "Link text", True
    if name == "summary":
        return "Question", True
    if name == "p":
        return "Paragraph", True
    if name == "li":
        return "List item", True
    return "Text", True


def _section_heading_key(section: Tag) -> str | None:
    """The first top-level (non-list-item) bound heading in a section; else its first
    eyebrow; else `None`."""
    fallback: str | None = None
    for el in section.find_all(attrs={ATTR_TEXT: True}):
        if not isinstance(el, Tag):
            continue
        key = el.get(ATTR_TEXT)
        if not isinstance(key, str) or key.startswith("."):
            continue
        if el.name in _HEADING_TAGS:
            return _norm(key)
        if fallback is None and any("eyebrow" in c for c in _classes(el)):
            fallback = _norm(key)
    return fallback


def _walk(
    el: Tag, walk: _Walk, section: int, context_key: str | None, landmark: str | None
) -> None:
    if el.name in _SECTION_TAGS:
        walk.next_section += 1
        section = walk.next_section
        context_key = _section_heading_key(el)
        landmark = _LANDMARKS.get(el.name or "", landmark)

    preview_only = any(c in walk.preview_classes for c in _classes(el))

    def add(key: str, kind: str, base: str, numbered: bool = False) -> None:
        if key.startswith("."):
            return
        walk.raws.append(
            _Raw(
                key=_norm(key),
                kind=kind,
                base=PREVIEW_ONLY_LABEL if preview_only and kind == "text" else base,
                section=section,
                context_key=context_key,
                landmark=landmark,
                preview_only=preview_only and kind == "text",
                numbered=numbered and not preview_only,
            )
        )

    if_spec = el.get(ATTR_IF)
    if isinstance(if_spec, str):
        add(if_spec[1:] if if_spec.startswith("!") else if_spec, "if", "Show or hide this part")

    list_key = el.get(ATTR_LIST)
    if isinstance(list_key, str):
        if list_key != "@nav":
            add(list_key, "list", "List")
        return  # an item template's own bindings are per-item, not top-level

    text_key = el.get(ATTR_TEXT)
    if isinstance(text_key, str):
        base, numbered = _text_label(el)
        add(text_key, "text", base, numbered)
    img_key = el.get(ATTR_IMG)
    if isinstance(img_key, str):
        add(img_key, "img", "Picture", True)
    href_key = el.get(ATTR_HREF)
    if isinstance(href_key, str):
        is_button = el.name == "button" or any(c.startswith("btn") for c in _classes(el))
        add(href_key, "href", "Button link" if is_button else "Link address", True)
    bg_key = el.get(ATTR_BG)
    if isinstance(bg_key, str):
        add(bg_key, "bg", "Background picture", True)
    attr_spec = el.get(ATTR_ATTR)
    if isinstance(attr_spec, str):
        for parsed in parse_attr_spec(attr_spec):
            if parsed is not None:
                add(parsed[1], "attr", "Setting")

    for child in el.find_all(recursive=False):
        if isinstance(child, Tag) and child.get(ATTR_LIST_ITEM) is None:
            _walk(child, walk, section, context_key, landmark)


def extract_field_labels(source: SiteSource, slug: str) -> dict[tuple[str, str], FieldLabel]:
    """`{(normalised_key, kind): FieldLabel}` for one page, first DOM occurrence wins
    (the same dedupe rule as the bindings map)."""
    _soup, body, _file_label = prepare_page_body(source, slug)
    walk = _Walk(preview_classes=frozenset(source.project.preview_only_classes))
    _walk(body, walk, 0, None, None)

    totals: dict[tuple[int, str], int] = {}
    for raw in walk.raws:
        if raw.numbered:
            totals[(raw.section, raw.base)] = totals.get((raw.section, raw.base), 0) + 1
    seen: dict[tuple[int, str], int] = {}
    out: dict[tuple[str, str], FieldLabel] = {}
    for raw in walk.raws:
        label = raw.base
        if raw.numbered:
            ident = (raw.section, raw.base)
            seen[ident] = seen.get(ident, 0) + 1
            if totals[ident] > 1:
                label = f"{raw.base} {seen[ident]}"
        out.setdefault(
            (raw.key, raw.kind),
            FieldLabel(
                label=label,
                context_key=None if raw.context_key == raw.key else raw.context_key,
                landmark=raw.landmark,
                preview_only=raw.preview_only,
            ),
        )
    return out
