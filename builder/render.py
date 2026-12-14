"""Per-page render orchestration — ties content + theme + nav + templates + bindings
together into one page's HTML (spec/02, spec/04 §3-4). Used identically by `build`
(publish mode) and the server's live preview (preview mode, once milestone 6 lands).
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from bs4 import BeautifulSoup, Doctype, Tag

from builder.bindings import ATTR_HIDDEN, Mode, ResolveContext, apply_bindings
from builder.config import ProjectConfig
from builder.content import GLOBAL_CONTENT_NAME, content_path, load_json_object
from builder.errors import BuildError, ValidationResult
from builder.jsontypes import JsonObject
from builder.nav import build_nav, page_url
from builder.structureddata import build_structured_data, inject_structured_data
from builder.templates import (
    apply_head,
    inject_partials,
    load_partials,
    load_template,
    require_partial_markers,
)
from builder.theme import Theme, generate_fonts_url


@dataclass(frozen=True, slots=True)
class SiteSource:
    """Everything on disk the builder needs, pre-loaded once per build/serve session.

    `theme` is `None` before migration step 4 (spec/03 §3.4) creates `theme/theme.json`;
    a page's content is `{}` before step 3 creates its `content/<slug>.json` (03 §3.3).
    The builder must still produce a parity-faithful passthrough build in that
    partially-migrated state (03 §3.1: "no other change" at step 1) — see decisions/00004.
    `content_dir` (where each page's content file would live) lets `validate.py`
    distinguish "not migrated yet" (file absent) from "migrated but malformed" (file
    present but e.g. missing `meta`).
    """

    project: ProjectConfig
    root: Path
    pages_dir: Path
    partials_dir: Path
    theme: Theme | None
    page_contents: dict[str, JsonObject]
    global_content: JsonObject
    content_dir: Path


def _load_content_or_empty(path: Path) -> JsonObject:
    return load_json_object(path) if path.exists() else {}


def load_site_source(root: Path, project: ProjectConfig, theme: Theme | None) -> SiteSource:
    pages_dir = root / "pages"
    content_dir = root / "content"
    partials_dir = root / "partials"

    page_contents: dict[str, JsonObject] = {}
    for page_path in sorted(pages_dir.glob("*.html")):
        slug = page_path.stem
        page_contents[slug] = _load_content_or_empty(content_path(content_dir, slug))

    global_content = _load_content_or_empty(content_path(content_dir, GLOBAL_CONTENT_NAME))

    return SiteSource(
        project=project,
        root=root,
        pages_dir=pages_dir,
        partials_dir=partials_dir,
        theme=theme,
        page_contents=page_contents,
        global_content=global_content,
        content_dir=content_dir,
    )


def resolved_global_content(source: SiteSource) -> JsonObject:
    """`_global.json` content with the builder-computed `nav` array injected (02 §3)."""
    merged: JsonObject = dict(source.global_content)
    merged["nav"] = build_nav(source.page_contents, source.global_content)
    return merged


def _ensure_doctype(soup: BeautifulSoup) -> None:
    if not any(isinstance(node, Doctype) for node in soup.contents):
        soup.insert(0, Doctype("html"))


def _mark_nav_active(body: Tag, current_url: str) -> None:
    """Add `class="active"` to the rendered nav link matching the page being built
    (static, replaces the old client-side `data-page` comparison) — spec/03 §2.

    A page can render `@nav` more than once (e.g. a desktop nav-links bar AND a
    separate mobile-menu panel, each its own `data-wx-list="@nav"` container) — every
    such container gets its matching link marked, not just the first found.
    """
    for nav_container in body.find_all(attrs={"data-wx-list": "@nav"}):
        if not isinstance(nav_container, Tag):
            continue
        for link in nav_container.find_all(attrs={"data-wx-href": True}):
            if not isinstance(link, Tag) or link.get("href") != current_url:
                continue
            classes = link.get("class") or []
            if not isinstance(classes, list):
                classes = [classes]
            if "active" not in classes:
                link["class"] = [*classes, "active"]


def strip_preview_only(body: Tag, classes: tuple[str, ...]) -> None:
    """Remove every element carrying one of the project's `previewOnlyClasses`.

    These are notes for the site owner (e.g. "review this wording before it goes
    live") that the editor preview must show but the public site must never carry —
    not even hidden by CSS, since the text would still be in the page source and in
    search-engine snippets. Runs after bindings so a note's bound content is validated
    identically in both modes.
    """
    for class_name in classes:
        for el in body.find_all(class_=class_name):
            if isinstance(el, Tag) and not el.decomposed:
                el.decompose()


ATTR_PREVIEW_ONLY = "data-wx-preview-only"


def mark_preview_only(body: Tag, classes: tuple[str, ...]) -> None:
    """Preview mode: tag every `previewOnlyClasses` element with
    `data-wx-preview-only="1"` so the editor overlay can label it as a note for the
    owner and offer "Mark as done". A note whose text has been cleared (the owner
    marked it done) also gets `data-wx-hidden="1"` — it disappears from the preview,
    while publish removes it outright either way (decisions/00219).
    """
    seen: set[int] = set()
    for class_name in classes:
        for el in body.find_all(class_=class_name):
            if not isinstance(el, Tag) or el.decomposed or id(el) in seen:
                continue
            seen.add(id(el))
            el[ATTR_PREVIEW_ONLY] = "1"
            if not el.get_text(strip=True):
                el[ATTR_HIDDEN] = "1"


def prepare_page_body(source: SiteSource, slug: str) -> tuple[BeautifulSoup, Tag, str]:
    """Load a page's template, verify + inject its partials, return `(soup, body,
    file_label)`.

    Split out of `render_page` so `builder.bindings_map.extract_bindings_map` (which
    walks the same template structurally, without applying any bindings) shares this
    exact "load + inject partials" logic rather than a second, driftable copy of it
    (decisions/00012). No behavior change to `render_page` itself.
    """
    template_path = source.pages_dir / f"{slug}.html"
    if not template_path.exists():
        raise BuildError(f"no template for page '{slug}'", location=slug)

    file_label = f"pages/{slug}.html"
    soup = load_template(template_path)
    require_partial_markers(soup, file_label=file_label)

    partials = load_partials(source.partials_dir)
    inject_partials(soup, partials, file_label=file_label)

    body = soup.body
    if not isinstance(body, Tag):
        raise BuildError("template has no <body>", location=file_label)

    return soup, body, file_label


def render_page(
    source: SiteSource, slug: str, *, mode: Mode, sink: ValidationResult | None = None
) -> str:
    """Render one page to a full HTML document string."""
    page_content = source.page_contents.get(slug)
    if page_content is None:
        raise BuildError(f"no content file for page '{slug}'", location=slug)

    soup, body, file_label = prepare_page_body(source, slug)

    ctx = ResolveContext(page=page_content, glob=resolved_global_content(source))
    apply_bindings(body, ctx, mode=mode, file_label=file_label, sink=sink, site_root=source.root)
    if mode == "publish":
        strip_preview_only(body, source.project.preview_only_classes)
    else:
        mark_preview_only(body, source.project.preview_only_classes)
    _mark_nav_active(body, page_url(slug))

    meta_raw = page_content.get("meta")
    meta: JsonObject = meta_raw if isinstance(meta_raw, dict) else {}
    fonts_url = generate_fonts_url(source.theme) if source.theme is not None else None

    apply_head(
        soup,
        meta=meta,
        fonts_url=fonts_url,
        page_url_path=page_url(slug),
        domain=source.project.domain,
        indexable=source.project.indexable,
        file_label=file_label,
        site_name=source.project.name,
        site_root=source.root,
    )

    if slug == "index":
        graph, _warnings = build_structured_data(source.project, ctx.glob)
        if graph is not None:
            inject_structured_data(soup, graph, file_label=file_label)

    _ensure_doctype(soup)
    return str(soup)
