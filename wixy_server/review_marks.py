"""The Review & publish drawer's "in context" renders (decisions/00220).

Three pure pieces, no I/O:

- `build_change_entries` — the draft's overlay ops as the diff entries the review
  drawer lists (shared with `routes_admin_api._build_publish_preview`);
- `page_attribution` / `review_summary` — which page each change is shown on (a
  `_global` change goes to the first page that binds it) and the per-page chip data;
- `mark_page` / `with_review_assets` — take a PUBLISH-mode render of a page (which
  keeps its `data-wx-*` attributes) and mark every changed binding in it: removed
  words struck, added words highlighted, changed pictures/lists outlined.

Owner notes (`previewOnly` entries) are never marked: they are not on the website.
"""

from __future__ import annotations

import re

from bs4 import BeautifulSoup, NavigableString, Tag

from builder.content import GLOBAL_CONTENT_NAME, dotted_get
from builder.jsontypes import JsonObject, JsonValue
from builder.render import SiteSource
from builder.theme import generate_theme_css
from wixy_server.diff_labels import DiffLabeler
from wixy_server.overlay import Overlay
from wixy_server.version_diff import binding_kind_lookup, container_for

MAX_DIFF_WORDS = 500
_ATTR_CHANGE = "data-wx-change"


def build_change_entries(
    old_source: SiteSource, merged: SiteSource, overlay: Overlay
) -> tuple[dict[str, list[JsonValue]], DiffLabeler]:
    """`{file_key: [labelled {key, kind, old, new}]}` for every overlay op."""
    kinds = binding_kind_lookup(merged)
    labeler = DiffLabeler.build(merged)
    changes: dict[str, list[JsonValue]] = {}
    for key in sorted(overlay.ops):
        op = overlay.ops[key]
        file_key, sep, dotted_path = key.partition(":")
        if not sep:
            continue
        _, old_value = dotted_get(container_for(old_source, file_key), dotted_path)
        kind = "theme" if file_key == "theme" else kinds.get(file_key, {}).get(dotted_path, "text")
        entry: JsonObject = {"key": dotted_path, "kind": kind, "old": old_value, "new": op.value}
        changes.setdefault(file_key, []).append(labeler.annotate(file_key, entry))
    return changes, labeler


def _page_order(merged: SiteSource) -> list[str]:
    slugs = sorted(merged.page_contents)
    return (["index"] if "index" in slugs else []) + [s for s in slugs if s != "index"]


def page_attribution(
    merged: SiteSource,
    changes: dict[str, list[JsonValue]],
    labeler: DiffLabeler,
    skip_pages: frozenset[str] = frozenset(),
) -> dict[str, list[JsonObject]]:
    """`{page_slug: [entry...]}` — page changes on their own page, `_global` changes
    on the first page (index first) that binds the key. Entries nobody binds stay
    out (they remain in the List view)."""
    out: dict[str, list[JsonObject]] = {}
    order = [s for s in _page_order(merged) if s not in skip_pages]
    for file_key, entries in changes.items():
        for entry in entries:
            if not isinstance(entry, dict):
                continue
            if file_key == "theme":
                continue
            if file_key != GLOBAL_CONTENT_NAME:
                if file_key in order:
                    out.setdefault(file_key, []).append({**entry, "file": file_key})
                continue
            key, kind = entry.get("key"), entry.get("kind")
            if not isinstance(key, str) or not isinstance(kind, str):
                continue
            home = next((s for s in order if labeler.binds(s, key, kind)), None)
            if home is not None:
                out.setdefault(home, []).append({**entry, "file": GLOBAL_CONTENT_NAME})
    return out


def review_summary(
    merged: SiteSource,
    overlay: Overlay,
    changes: dict[str, list[JsonValue]],
    labeler: DiffLabeler,
) -> JsonObject:
    """The `review` block of the publish preview: chips + plain-line facts."""
    added = {p.slug for p in overlay.pages_added}
    deleted = set(overlay.pages_deleted)
    attributed = page_attribution(merged, changes, labeler, frozenset(added | deleted))
    pages: list[JsonValue] = []
    for slug in _page_order(merged):
        entries = attributed.get(slug)
        if not entries:
            continue
        notes = sum(1 for e in entries if e.get("previewOnly") is True)
        pages.append(
            {
                "slug": slug,
                "title": labeler.titles.get(slug, slug),
                "count": len(entries) - notes,
                "notes": notes,
            }
        )
    return {
        "pages": pages,
        "pagesAdded": [{"slug": s, "title": labeler.titles.get(s, s)} for s in sorted(added)],
        "pagesDeleted": [{"slug": s, "title": labeler.titles.get(s, s)} for s in sorted(deleted)],
        "themeChanged": bool(changes.get("theme")),
        # The page a theme-only draft is shown on (Before / After needs SOME page).
        "anyPage": next(iter(_page_order(merged)), None),
    }


# -- word diff (port of admin-ui/src/diffView.ts `wordDiff`) ---------------------------------


def _tokens(text: str) -> list[str]:
    # Words and single punctuation marks, each with its surrounding whitespace, so a
    # trailing comma is its own token ("Purdi" -> "Purdi, your nurse" adds ", your nurse").
    return re.findall(r"\s*(?:[\w'\u2019-]+|[^\w\s])\s*", text)


def word_diff(before: str, after: str) -> list[tuple[str, str]] | None:
    """`[(op, text)]` with op in `"=" | "-" | "+"`, or `None` when the two sides share
    no words (or are too long) and a plain old-then-new rendering is better."""
    a, b = _tokens(before), _tokens(after)
    if not a or not b or len(a) > MAX_DIFF_WORDS or len(b) > MAX_DIFF_WORDS:
        return None
    n, m = len(a), len(b)
    table = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n - 1, -1, -1):
        for j in range(m - 1, -1, -1):
            if a[i].strip() == b[j].strip():
                table[i][j] = table[i + 1][j + 1] + 1
            else:
                table[i][j] = max(table[i + 1][j], table[i][j + 1])
    out: list[tuple[str, str]] = []
    shared = 0

    def push(op: str, text: str) -> None:
        if out and out[-1][0] == op:
            out[-1] = (op, out[-1][1] + text)
        else:
            out.append((op, text))

    i = j = 0
    while i < n and j < m:
        if a[i].strip() == b[j].strip():
            push("=", b[j])
            shared += 1
            i += 1
            j += 1
        elif table[i + 1][j] >= table[i][j + 1]:
            push("-", a[i])
            i += 1
        else:
            push("+", b[j])
            j += 1
    for k in range(i, n):
        push("-", a[k])
    for k in range(j, m):
        push("+", b[k])
    return out if shared else None


def _diff_nodes(soup: BeautifulSoup, old: JsonValue, new: JsonValue) -> list[Tag | NavigableString]:
    old_s = old if isinstance(old, str) else ""
    new_s = new if isinstance(new, str) else ""
    ops = word_diff(old_s, new_s)
    if ops is None:
        ops = ([("-", old_s)] if old_s.strip() else []) + ([("+", new_s)] if new_s.strip() else [])
    nodes: list[Tag | NavigableString] = []
    for op, text in ops:
        if op == "=":
            nodes.append(NavigableString(text))
            continue
        tag = soup.new_tag("del" if op == "-" else "ins")
        tag["class"] = "wx-del" if op == "-" else "wx-ins"
        tag.string = text
        nodes.append(tag)
    return nodes


# -- marking ----------------------------------------------------------------------------------


def _badge(soup: BeautifulSoup, text: str) -> Tag:
    badge = soup.new_tag("span")
    badge["class"] = "wx-chg-badge"
    badge.string = text
    return badge


def _visible(items: JsonValue) -> list[JsonValue]:
    if not isinstance(items, list):
        return []
    return [i for i in items if not (isinstance(i, dict) and i.get("visible") is False)]


def _mark(el: Tag) -> None:
    el[_ATTR_CHANGE] = ""


def _mark_list(
    soup: BeautifulSoup, container: Tag, old: JsonValue, new: JsonValue, side: str
) -> None:
    """Outline changed/added items (marked, after) or the items that were changed
    or removed (before). A count mismatch falls back to the whole list."""
    visual = side == "marked"
    items = [c for c in container.find_all(recursive=False) if c.has_attr("data-wx-list-item")]
    new_v, old_v = _visible(new), _visible(old)
    if side == "before":
        shown, other = old_v, new_v
    else:
        shown, other = new_v, old_v
    changed = [i for i, item in enumerate(shown) if i >= len(other) or other[i] != item]
    if len(items) == len(shown) and changed:
        for i in changed:
            _mark(items[i])
        if visual and len(old_v) > len(new_v):
            container.insert(0, _badge(soup, "Something was removed - see List"))
        return
    _mark(container)
    if visual:
        container.insert(0, _badge(soup, "List changed - see List"))


def mark_page(html: str, entries: list[JsonObject], side: str = "marked") -> str:
    """`html`: the publish-mode render of one page. `side="marked"` returns it with
    every changed binding visibly marked (module docstring); `"before"`/`"after"`
    only tag the changed elements with `data-wx-change` (no visible change) so the
    drawer can scroll the plain frames to them."""
    visual = side == "marked"
    soup = BeautifulSoup(html, "html5lib")
    for entry in entries:
        if entry.get("previewOnly") is True:
            continue
        key, kind = entry.get("key"), entry.get("kind")
        if not isinstance(key, str):
            continue
        dkey = "@" + key if entry.get("file") == GLOBAL_CONTENT_NAME else key
        old, new = entry.get("old"), entry.get("new")
        if kind == "text":
            for el in soup.find_all(attrs={"data-wx": dkey}):
                if isinstance(el, Tag):
                    if visual:
                        el.clear()
                        for node in _diff_nodes(soup, old, new):
                            el.append(node)
                    _mark(el)
        elif kind in ("img", "bg", "href"):
            attr = {"img": "data-wx-img", "bg": "data-wx-bg", "href": "data-wx-href"}[kind]
            for el in soup.find_all(attrs={attr: dkey}):
                if not isinstance(el, Tag):
                    continue
                _mark(el)
                if kind == "href" or not visual:
                    continue
                if kind == "bg":
                    el["class"] = [*(el.get("class") or []), "wx-chg-bg"]
                    el.insert(0, _badge(soup, "New picture"))
                else:
                    el.insert_before(_badge(soup, "New picture"))
        elif kind == "list":
            for el in soup.find_all(attrs={"data-wx-list": dkey}):
                if isinstance(el, Tag):
                    _mark_list(soup, el, old, new, side)
    n = 0
    for el in soup.find_all(attrs={_ATTR_CHANGE: True}):
        if isinstance(el, Tag):
            n += 1
            el[_ATTR_CHANGE] = str(n)
    return str(soup)


_REVIEW_CSS = """
.reveal,.reveal.reveal-pending{opacity:1!important;transform:none!important;transition:none!important}
"""
_MARK_CSS = """
[data-wx-change]{outline:3px solid #1f7a3d;outline-offset:3px;scroll-margin:96px 0}
[data-wx-change].wx-pulse{animation:wx-pulse .9s ease-in-out 2}
@keyframes wx-pulse{50%{outline-color:#f5a300;outline-width:7px}}
del.wx-del{background:#fde2e2;color:#8a1c1c;text-decoration:line-through;font-weight:inherit}
ins.wx-ins{background:#c3ecd1;color:#0f5a2a;text-decoration:none;font-weight:inherit}
.wx-chg-badge{display:inline-block;margin:4px;padding:3px 10px;border-radius:999px;
background:#1f7a3d;
color:#fff;font:600 13px/1.3 system-ui,sans-serif;position:relative;z-index:5}
.wx-chg-bg{position:relative}
.wx-chg-bg>.wx-chg-badge{position:absolute;top:8px;left:8px}
"""
_NO_NAV_JS = (
    "document.addEventListener('click',function(e){var a=e.target.closest&&"
    "e.target.closest('a');if(a){e.preventDefault();}},true);"
)


def with_review_assets(html: str, source: SiteSource, *, marked: bool) -> str:
    """The review frame's own wrapper: draft theme colours (the frame shows the page
    as the draft/live theme would paint it), `.reveal` forced visible, links inert,
    and — marked render only — the marking styles."""
    soup = BeautifulSoup(html, "html5lib")
    head, body = soup.head, soup.body
    if head is None or body is None:
        return html
    css = _REVIEW_CSS + (_MARK_CSS if marked else "")
    if source.theme is not None:
        css = generate_theme_css(source.theme) + "\n" + css
    style = soup.new_tag("style", id="wx-review-style")
    style.string = css
    head.append(style)
    script = soup.new_tag("script")
    script.string = _NO_NAV_JS
    body.append(script)
    if soup.find("base") is None:
        head.insert(0, soup.new_tag("base", href="/"))
    return str(soup)
