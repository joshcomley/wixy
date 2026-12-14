"""`GET /admin/review/{page}.html?side=before|after|marked` — the Review & publish
drawer's in-context frames (decisions/00220). Admin-auth like every `/admin*` route,
`no-store`, and NO editor overlay: these are plain renders of the site.

- `before`: the checkout's content, no overlay (what is live now), publish mode.
- `after`: checkout + draft overlay, publish mode — exactly what visitors will see
  (owner notes stripped).
- `marked`: `after` with every changed binding visibly marked (`review_marks.mark_page`).
`before`/`after` carry invisible `data-wx-change` tags on the changed elements only,
so the drawer can scroll them to the first/next change.
"""

from __future__ import annotations

from typing import Literal

import anyio
from bs4 import BeautifulSoup
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import HTMLResponse

from builder.config import ProjectConfig
from builder.errors import BuildError
from builder.render import SiteSource, render_page
from wixy_server.checkout import CheckoutError, current_sha
from wixy_server.merged_content import merge_overlay
from wixy_server.overlay import load_overlay
from wixy_server.review_marks import (
    build_change_entries,
    mark_page,
    page_attribution,
    with_review_assets,
)
from wixy_server.site_source import build_site_source
from wixy_server.storage import ProjectPaths
from wixy_server.treelock import tree_lock

router = APIRouter()

Side = Literal["before", "after", "marked"]


def _render(source: SiteSource, slug: str) -> str:
    """Publish-mode render; a draft that does not build (so Publish is blocked
    anyway) falls back to the preview render minus owner notes rather than a 500."""
    try:
        return render_page(source, slug, mode="publish")
    except BuildError:
        soup = BeautifulSoup(render_page(source, slug, mode="preview"), "html5lib")
        for el in soup.find_all(attrs={"data-wx-preview-only": True}):
            el.decompose()
        return str(soup)


def build_review_html(project: ProjectConfig, paths: ProjectPaths, slug: str, side: Side) -> str:
    with tree_lock():
        old_source = build_site_source(project, paths.repo)
        base_sha = current_sha(paths.repo)
        overlay = load_overlay(paths.draft_overlay, default_base_sha=base_sha)
        merged = merge_overlay(old_source, overlay)
        if slug not in merged.page_contents:
            raise BuildError(f"no page '{slug}'", location=slug)
        if side == "before" and slug not in old_source.page_contents:
            raise BuildError(f"page '{slug}' is not live yet", location=slug)
        source = old_source if side == "before" else merged
        changes, labeler = build_change_entries(old_source, merged, overlay)
        entries = page_attribution(merged, changes, labeler).get(slug, [])
        html = mark_page(_render(source, slug), entries, side)
        return with_review_assets(html, source, marked=side == "marked")


@router.get("/admin/review/{page}.html", response_class=HTMLResponse)
async def get_review_page(page: str, request: Request, side: Side = "marked") -> HTMLResponse:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    try:
        html = await anyio.to_thread.run_sync(build_review_html, project, paths, page, side)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except BuildError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return HTMLResponse(content=html, headers={"Cache-Control": "no-store"})
