"""`/api/admin/*` — the M6 subset (`state`, `content/{page}`, `draft` PATCH+DELETE)
plus milestone 8's media upload/delete, milestone 9's publish/restore, and
milestone 9 slice 4's page duplicate/delete (spec/09's own M7 line named this
as part of "the pages panel," but decisions/00015 deferred it — building the
routes needed the materialize-time semantics this milestone's publisher
designed; decisions/00029 records the explicit scope call). `GET state`'s
`chats` field is milestone 10 slice 2's conversation-list snapshot (spec/04
§8); the dedicated `/chat/*` routes (create/list, and slice 3's send/stream/
rename) live in `wixy_server/routes_chat.py`, not here.
"""

from __future__ import annotations

import json
import logging
import re
import uuid
from collections.abc import AsyncIterator
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any, cast

import anyio
from fastapi import APIRouter, File, HTTPException, Request, UploadFile
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, ConfigDict, Field
from starlette.responses import Response

from builder.bindings_map import bindings_map_to_dict, extract_bindings_map
from builder.config import ProjectConfig
from builder.content import dotted_get
from builder.errors import BuildError
from builder.jsontypes import JsonObject, JsonValue
from builder.render import SiteSource
from builder.theme import theme_to_dict
from wixy_server.ai.backend import AIBackend
from wixy_server.chat_working import WorkingCache
from wixy_server.chats import (
    ChatConversation,
    ChatRuntimeEntry,
    conversation_summary,
    load_chats,
)
from wixy_server.checkout import (
    CheckoutError,
    UpstreamCommit,
    commits_ahead,
    current_sha,
    ensure_checkout,
)
from wixy_server.diff_labels import DiffLabeler
from wixy_server.draft_repair import RepairResult, run_repair
from wixy_server.draft_sanitize import sanitize_set_ops
from wixy_server.draft_validate import (
    DraftValidationError,
    check_structural,
    normalize_set_ops,
    validate_merged_for_publish,
)
from wixy_server.ledger import read_ledger
from wixy_server.live_pointer import load_live_pointer
from wixy_server.media import (
    MediaNotFoundError,
    MediaReferencedError,
    MediaUploadError,
    delete_draft_media,
    image_dimensions,
    media_staging,
    process_upload,
    scan_media_references,
    stage_media_deletion,
    stage_media_replacement,
    unstage_media_deletion,
    unstage_media_replacement,
)
from wixy_server.merged_content import merge_overlay
from wixy_server.overlay import (
    DiscardOp,
    Overlay,
    PatchOp,
    RevConflictError,
    SetOp,
    add_page,
    apply_patch,
    delete_page,
    discard_all,
    load_overlay,
    save_overlay,
)
from wixy_server.publisher import PublishError, PublishJob, PublishResult, run_publish
from wixy_server.reports import ReportResult, submit_report
from wixy_server.restore import RestoreError, RestoreResult, run_restore
from wixy_server.settings import Settings
from wixy_server.site_source import build_site_source
from wixy_server.storage import ProjectPaths
from wixy_server.thumbnails import ThumbnailError, load_thumbnail, save_thumbnail
from wixy_server.treelock import tree_lock
from wixy_server.version_diff import binding_kind_lookup, build_version_diff, container_for
from wixy_server.watcher import WatcherStatus

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/admin")

_DEV_BYPASS_AUTHOR = "editor"
_SLUG_RE = re.compile(r"^[a-z][a-z0-9-]*$")


class PageOpError(Exception):
    """A page-duplicate/delete request can't be performed as given (an
    invalid slug, or a slug that already exists) — distinct from `BuildError`
    ("no such page," reusing the exact same 404 convention every other route
    already uses for a referenced-but-missing resource)."""


def _current_author(request: Request) -> str:
    """The CF Access-verified identity for this request (`wixy_server.auth` stashes
    it on `request.state` after a successful verify), or a fixed placeholder when
    `WIXY_DEV_NO_AUTH` bypassed verification entirely (there's no real identity to
    report then)."""
    email = getattr(request.state, "access_email", None)
    return email if isinstance(email, str) else _DEV_BYPASS_AUTHOR


def _load_overlay_for(paths: ProjectPaths) -> Overlay:
    base_sha = current_sha(paths.repo)
    return load_overlay(paths.draft_overlay, default_base_sha=base_sha)


# ---------------------------------------------------------------------------
# GET /api/admin/state
# ---------------------------------------------------------------------------


def _last_modified_for_page(overlay: Overlay, slug: str) -> str | None:
    """The newest draft-op timestamp touching this page (spec/05 §2's pages-panel
    "last-modified" column) — `None` if the page has no draft edits. There's no
    other last-modified signal until milestone 9's publish ledger exists; op
    timestamps are `datetime.now(UTC).isoformat()` (routes_admin_api.patch_draft),
    a consistently-offset ISO 8601 string, so plain max() sorts correctly."""
    prefix = f"{slug}:"
    timestamps = [op.ts for key, op in overlay.ops.items() if key.startswith(prefix)]
    return max(timestamps) if timestamps else None


def _publish_job_to_dict(job: PublishJob) -> JsonObject:
    return {
        "id": job.id,
        "stage": job.stage,
        "log": list(job.log),
        "version": job.version,
        "error": job.error,
        "isRunning": job.is_running,
    }


def _chats_snapshot(
    paths: ProjectPaths, chat_runtime: dict[str, ChatRuntimeEntry], working_cache: WorkingCache
) -> list[JsonValue]:
    conversations: list[ChatConversation] = load_chats(paths.chats_json)
    newest_first = list(reversed(conversations))
    # `cached_working_for` is read-only (never awaits, never touches cmd) —
    # deliberately, since this runs on the worker thread `_build_state`
    # dispatches to, and `/api/admin/state` must never trigger a live cmd
    # check itself (decisions/00097's `chat_working.py` docstring: a slow or
    # dead cmd must never slow down the one endpoint nearly every admin
    # panel depends on for its own instant render). The dedicated
    # conversation list is the only caller that refreshes this cache.
    working = working_cache.cached_working_for(newest_first)
    return [
        conversation_summary(c, chat_runtime.get(c.conv_id), working=working.get(c.conv_id, False))
        for c in newest_first
    ]


def _admin_sections_snapshot(project: ProjectConfig) -> list[JsonValue]:
    """Registry-driven admin nav + management screens (Inv 1, decisions/
    00098) — camelCase mirror of `builder.config.AdminSection` and its
    nested dataclasses, the same "plain dict literals off the config
    dataclass" shape as `pages` above, so the client never needs its own
    parallel copy of what a section/collection/field looks like."""
    return [
        {
            "id": section.id,
            "navLabel": section.nav_label,
            "title": section.title,
            "description": section.description,
            "page": section.page,
            "collections": [
                {
                    "path": collection.path,
                    "label": collection.label,
                    "itemNoun": collection.item_noun,
                    "schema": collection.schema,
                    "alignAspect": (
                        None
                        if collection.align_aspect is None
                        else {"w": collection.align_aspect[0], "h": collection.align_aspect[1]}
                    ),
                    "tab": collection.tab,
                    "fields": [
                        {
                            "key": field.key,
                            "kind": field.kind,
                            "label": field.label,
                            "options": [
                                {"value": option.value, "label": option.label}
                                for option in field.options
                            ],
                            "optionsFrom": field.options_source,
                            "required": field.required,
                        }
                        for field in collection.fields
                    ],
                }
                for collection in section.collections
            ],
        }
        for section in project.admin_sections
    ]


def _build_state(
    project: ProjectConfig,
    paths: ProjectPaths,
    watcher_status: WatcherStatus,
    publish_job: PublishJob | None,
    chat_runtime: dict[str, ChatRuntimeEntry],
    working_cache: WorkingCache,
    chat_attachments_supported: bool,
) -> JsonObject:
    # Tree READ under the process-wide tree lock: without it, a state snapshot
    # racing the watcher's fast-forward or a publish's materialize/reset can see
    # templates mid-replacement and report `editable: false` — which the admin
    # shell then caches (Edit-button latch incident, 2026-07-19; treelock.py).
    with tree_lock():
        return _build_state_locked(
            project,
            paths,
            watcher_status,
            publish_job,
            chat_runtime,
            working_cache,
            chat_attachments_supported,
        )


def _build_state_locked(
    project: ProjectConfig,
    paths: ProjectPaths,
    watcher_status: WatcherStatus,
    publish_job: PublishJob | None,
    chat_runtime: dict[str, ChatRuntimeEntry],
    working_cache: WorkingCache,
    chat_attachments_supported: bool,
) -> JsonObject:
    source = build_site_source(project, paths.repo)
    overlay = _load_overlay_for(paths)
    merged = merge_overlay(source, overlay)

    pages: list[JsonValue] = [
        {
            "slug": slug,
            "meta": content.get("meta", {}),
            "lastModified": _last_modified_for_page(overlay, slug),
            # A page just staged via `pages/duplicate` (milestone 9 slice 4)
            # has no template on disk until publish materializes it
            # (decisions/00024 decision 4) — the pages panel disables Edit
            # for it rather than linking to a preview that would 404.
            "editable": (source.pages_dir / f"{slug}.html").exists(),
            "pendingDelete": slug in overlay.pages_deleted,
        }
        for slug, content in sorted(merged.page_contents.items())
    ]

    live_pointer = load_live_pointer(paths)
    live: JsonValue = (
        {"version": live_pointer.version, "sha": live_pointer.sha}
        if live_pointer is not None
        else None
    )

    ahead: list[UpstreamCommit] = (
        commits_ahead(paths.repo, live_pointer.sha) if live_pointer is not None else []
    )
    upstream: JsonObject = {
        "aheadOfPublished": [
            {"sha": c.sha, "subject": c.subject, "author": c.author, "when": c.when} for c in ahead
        ],
        "fetchedAt": (
            watcher_status.fetched_at.isoformat() if watcher_status.fetched_at is not None else None
        ),
    }

    # opCount must cover EVERY publishable kind, not just content ops —
    # staged page adds/deletes and staged media replacements/deletions produce
    # no overlay.ops, and the status bar's chip + Publish-button visibility
    # (decisions/00108) read this count. Same formula as the publish preview's
    # opCount below (decisions/00071/00080).
    media_changes = media_staging(paths)

    return {
        "project": {"slug": project.slug, "name": project.name, "domain": project.domain},
        "pages": pages,
        "draft": {
            "rev": overlay.rev,
            "opCount": len(overlay.ops)
            + len(overlay.pages_added)
            + len(overlay.pages_deleted)
            + len(media_changes["replaced"])
            + len(media_changes["deleted"]),
        },
        "live": live,
        "upstream": upstream,
        "publishJob": _publish_job_to_dict(publish_job) if publish_job is not None else None,
        "chats": _chats_snapshot(paths, chat_runtime, working_cache),
        "adminSections": _admin_sections_snapshot(project),
        "chatAttachmentsSupported": chat_attachments_supported,
    }


@router.get("/state", response_model=None)
async def get_state(request: Request) -> JsonObject:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    watcher_status: WatcherStatus = request.app.state.watcher_status
    publish_job: PublishJob | None = request.app.state.publish_job
    chat_runtime: dict[str, ChatRuntimeEntry] = request.app.state.chat_runtime
    working_cache: WorkingCache = request.app.state.chat_working_cache
    ai_backend: AIBackend = request.app.state.ai_backend

    try:
        return await anyio.to_thread.run_sync(
            _build_state,
            project,
            paths,
            watcher_status,
            publish_job,
            chat_runtime,
            working_cache,
            ai_backend.supports_attachments,
        )
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# GET /api/admin/content/{page}
# ---------------------------------------------------------------------------


def _build_content(project: ProjectConfig, paths: ProjectPaths, slug: str) -> JsonObject:
    with tree_lock():  # same read-consistency rule as _build_state
        return _build_content_locked(project, paths, slug)


def _build_content_locked(project: ProjectConfig, paths: ProjectPaths, slug: str) -> JsonObject:
    source = build_site_source(project, paths.repo)
    overlay = _load_overlay_for(paths)
    merged = merge_overlay(source, overlay)
    content = merged.page_contents.get(slug)
    if content is None:
        raise BuildError(f"no content for page '{slug}'", location=slug)
    bindings = extract_bindings_map(merged, slug)
    return {"content": content, "bindings": bindings_map_to_dict(bindings)}


@router.get("/content/{page}", response_model=None)
async def get_content(page: str, request: Request) -> JsonObject:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    try:
        return await anyio.to_thread.run_sync(_build_content, project, paths, page)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except BuildError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# GET /api/admin/theme (milestone 8 slice 2)
# ---------------------------------------------------------------------------


def _build_theme(project: ProjectConfig, paths: ProjectPaths) -> JsonObject:
    # Tree+overlay READ under the process-wide lock — same read-consistency
    # rule as _build_state/_build_content (treelock.py); this route was
    # missing it (decisions/00144).
    with tree_lock():
        source = build_site_source(project, paths.repo)
        overlay = _load_overlay_for(paths)
        merged = merge_overlay(source, overlay)
    if merged.theme is None:
        # Pre-migration-step-4 checkouts have no theme/theme.json (decisions/00004) —
        # same "missing resource -> 404" treatment as an unknown page slug above,
        # not a crash (spec/04 §3's "never a crash" posture).
        raise BuildError("project has no theme configured", location="theme")
    return {"theme": theme_to_dict(merged.theme)}


@router.get("/theme", response_model=None)
async def get_theme(request: Request) -> JsonObject:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    try:
        return await anyio.to_thread.run_sync(_build_theme, project, paths)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except BuildError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# GET /api/admin/global (decisions/00127) — the site-wide `_global.json`
# scalars (phone/email/address, …), for the Settings > Contact panel. A
# sibling read to `/theme` above: same shape of thing (one non-page-slug
# content bucket), same reason it needs its OWN route rather than reusing
# `/content/{page}` — `_build_content_locked` looks up `merged.page_contents`
# (real page slugs only) and additionally returns a `bindings` map that has
# no equivalent concept for `_global` (a binding is "this page's template
# uses this key"; `_global` keys are referenced from ARBITRARY pages, not
# one). The draft-write side already treats `_global` as an ordinary `file`
# bucket (`opTargeting.directOpTarget`, spec/02 §8) — this route is the
# missing read-side counterpart, not a new concept.
# ---------------------------------------------------------------------------


def _build_global(project: ProjectConfig, paths: ProjectPaths) -> JsonObject:
    # Tree+overlay READ under the process-wide lock (decisions/00144) — same
    # rule as _build_state/_build_content/_build_theme.
    with tree_lock():
        source = build_site_source(project, paths.repo)
        overlay = _load_overlay_for(paths)
        merged = merge_overlay(source, overlay)
    return {"global": merged.global_content}


@router.get("/global", response_model=None)
async def get_global(request: Request) -> JsonObject:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    try:
        return await anyio.to_thread.run_sync(_build_global, project, paths)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# PATCH + DELETE /api/admin/draft
# ---------------------------------------------------------------------------


class DraftOpIn(BaseModel):
    file: str
    path: str
    value: Any = None
    discard: bool = False


class DraftPatchIn(BaseModel):
    expectedRev: int
    ops: list[DraftOpIn]


def _to_patch_op(op_in: DraftOpIn) -> PatchOp:
    if op_in.discard:
        return DiscardOp(file=op_in.file, path=op_in.path)
    return SetOp(file=op_in.file, path=op_in.path, value=op_in.value)


def _apply_draft_patch(
    project: ProjectConfig, paths: ProjectPaths, body: DraftPatchIn, *, by: str, now: str
) -> int:
    # The whole read-modify-write cycle under the process-wide lock
    # (treelock.py) — without it, this raced any concurrent overlay reader/
    # writer on the SAME thread-pool (every route here runs via
    # `anyio.to_thread.run_sync`): a lost-update between two overlapping
    # writers (each reads the same rev, the second write silently clobbers
    # the first — `apply_patch`'s own rev check can't catch this since both
    # reads were individually valid), and on Windows, a concurrent reader's
    # plain `open()` can hit `PermissionError: [Errno 13]` against this
    # file's `os.replace()` mid-rename. Found via a wixy e2e flake
    # (collection-edit.spec.ts): an un-awaited preview reload racing the
    # PATCH it followed (decisions/00144).
    with tree_lock():
        overlay = _load_overlay_for(paths)
        ops = [_to_patch_op(op_in) for op_in in body.ops]
        set_ops = [op for op in ops if isinstance(op, SetOp)]
        if set_ops:
            # spec/04 §9: draft writes are sanitized — kind-aware, so only text-kind
            # string leaves pass through sanitize_rich_lite (decisions/00074).
            source = build_site_source(project, paths.repo)
            sanitized = sanitize_set_ops(source, set_ops)
            # The draft-write gate (decisions/00095): normalize (silent, best-effort
            # corrections) THEN structurally validate (raises DraftValidationError,
            # caught by patch_draft below — the overlay must stay untouched on a
            # violation, so this runs BEFORE apply_patch, never after).
            normalized = normalize_set_ops(sanitized, paths)
            check_structural(normalized)
            ops = [normalized.pop(0) if isinstance(op, SetOp) else op for op in ops]
        new_overlay = apply_patch(overlay, body.expectedRev, ops, by=by, now=now)
        save_overlay(paths.draft_overlay, new_overlay)
        return new_overlay.rev


@router.patch("/draft")
async def patch_draft(body: DraftPatchIn, request: Request) -> dict[str, int]:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    by = _current_author(request)
    now = datetime.now(UTC).isoformat()

    def _apply() -> int:
        return _apply_draft_patch(project, paths, body, by=by, now=now)

    try:
        rev = await anyio.to_thread.run_sync(_apply)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except RevConflictError as exc:
        raise HTTPException(
            status_code=409,
            detail=f"expected rev {exc.expected}, overlay is at rev {exc.actual}",
        ) from exc
    except DraftValidationError as exc:
        logger.warning(
            "rejected draft PATCH (rev %d, %d ops) from %r: %s | %s",
            body.expectedRev,
            len(body.ops),
            by,
            exc.summary,
            "; ".join(exc.details),
        )
        raise HTTPException(status_code=422, detail=exc.summary) from exc
    return {"rev": rev}


def _discard_draft(paths: ProjectPaths) -> int:
    # Same read-modify-write locking as _apply_draft_patch (decisions/00144)
    # — a DELETE racing a concurrent PATCH/read on the same overlay.json is
    # the same class of bug either direction.
    with tree_lock():
        overlay = _load_overlay_for(paths)
        new_overlay = discard_all(overlay)
        save_overlay(paths.draft_overlay, new_overlay)
    if paths.draft_media.is_dir():
        for staged in paths.draft_media.iterdir():
            if staged.is_file():
                staged.unlink()
    # Staged media changes are draft state too (decisions/00080) — a discard
    # must take staged replacements/deletions with it, or they'd silently
    # apply at the next publish after the operator "started over".
    if paths.draft_media_replace.is_dir():
        for staged in paths.draft_media_replace.iterdir():
            if staged.is_file():
                staged.unlink()
    if paths.draft_media_deleted_list.exists():
        paths.draft_media_deleted_list.unlink()
    return new_overlay.rev


@router.delete("/draft")
async def delete_draft(request: Request) -> dict[str, int]:
    paths: ProjectPaths = request.app.state.paths
    try:
        rev = await anyio.to_thread.run_sync(_discard_draft, paths)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"rev": rev}


# ---------------------------------------------------------------------------
# GET/POST /api/admin/media, DELETE /api/admin/media/{name} (milestone 8)
# ---------------------------------------------------------------------------


def _merged_source(project: ProjectConfig, paths: ProjectPaths) -> SiteSource:
    # Tree+overlay READ under the process-wide lock (decisions/00144).
    with tree_lock():
        source = build_site_source(project, paths.repo)
        overlay = _load_overlay_for(paths)
        return merge_overlay(source, overlay)


def _content_src_for(name: str, source: str) -> str:
    """The form a picked image must be STORED as in content JSON — distinct from
    `url` (a display/thumbnail URL, always safe as-is for the admin UI's own pages
    and, thanks to preview.py's `<base href="/">`, for the live-preview iframe too).
    `images/<name>` (repo) matches every existing hand-authored content value
    (`builder/validate.py`'s image-existence check resolves it against the project
    root); `/admin/draft-media/<name>` (draft upload) is already the form the
    publish pipeline's `_rewrite_draft_media_refs` expects to find and rewrite.
    Root cause C of the 2026-07-28 gallery publish-corruption incident
    (decisions/00095): the picker previously handed back `url` itself, so a picked
    repo image was stored as `/images/<name>` (LEADING SLASH) — a form
    `builder/validate.py`'s `(project_root / src).exists()` reports as missing
    (pathlib discards `project_root` for an absolute-looking rhs) even though the
    file is right there."""
    return f"images/{name}" if source == "repo" else f"/admin/draft-media/{name}"


def _media_item(path: Path, url: str, source: str, references: dict[str, list[str]]) -> JsonObject:
    dims = image_dimensions(path)
    return {
        "name": path.name,
        "url": url,
        "contentSrc": _content_src_for(path.name, source),
        "source": source,
        "sizeBytes": path.stat().st_size,
        "width": dims[0] if dims is not None else None,
        "height": dims[1] if dims is not None else None,
        "references": [ref for ref in references.get(path.name, [])],
    }


def _list_media(project: ProjectConfig, paths: ProjectPaths) -> list[JsonValue]:
    references = scan_media_references(_merged_source(project, paths))
    staging = media_staging(paths)
    items: list[JsonValue] = []
    images_dir = paths.repo / "images"
    if images_dir.is_dir():
        for entry in sorted(images_dir.iterdir(), key=lambda p: p.name):
            if entry.is_file():
                item = _media_item(entry, f"/images/{entry.name}", "repo", references)
                # Staged states (decisions/00080): a replacement shows its new
                # bytes immediately (the grid previews the staged file, not the
                # published one); a staged deletion is dimmed client-side.
                if entry.name in staging["replaced"]:
                    staged_path = paths.draft_media_replace / entry.name
                    item = {
                        **item,
                        "url": f"/admin/draft-media-replace/{entry.name}",
                        "sizeBytes": staged_path.stat().st_size,
                    }
                    item["stagedReplace"] = True
                if entry.name in staging["deleted"]:
                    item["stagedDelete"] = True
                items.append(item)
    if paths.draft_media.is_dir():
        for entry in sorted(paths.draft_media.iterdir(), key=lambda p: p.name):
            if entry.is_file():
                item = _media_item(entry, f"/admin/draft-media/{entry.name}", "draft", references)
                if entry.name in staging["replaced"]:
                    staged_path = paths.draft_media_replace / entry.name
                    item = {
                        **item,
                        "url": f"/admin/draft-media-replace/{entry.name}",
                        "sizeBytes": staged_path.stat().st_size,
                    }
                    item["stagedReplace"] = True
                items.append(item)
    return items


@router.get("/media", response_model=None)
async def get_media(request: Request) -> JsonObject:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    try:
        items = await anyio.to_thread.run_sync(_list_media, project, paths)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    return {"media": items}


def _save_upload(
    project: ProjectConfig, paths: ProjectPaths, data: bytes, filename: str, content_type: str
) -> JsonObject:
    processed = process_upload(data, filename, content_type, project.media)
    paths.draft_media.mkdir(parents=True, exist_ok=True)
    (paths.draft_media / processed.filename).write_bytes(processed.content)
    return {
        "name": processed.filename,
        "url": f"/admin/draft-media/{processed.filename}",
        "contentSrc": _content_src_for(processed.filename, "draft"),
        "source": "draft",
        "sizeBytes": len(processed.content),
        "width": processed.width,
        "height": processed.height,
        "references": [],  # a just-uploaded file can't be referenced by anything yet
    }


@router.post("/media", response_model=None)
async def upload_media(request: Request, file: Annotated[UploadFile, File()]) -> JsonObject:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    data = await file.read()
    filename = file.filename or "upload"
    content_type = file.content_type or ""

    def _save() -> JsonObject:
        return _save_upload(project, paths, data, filename, content_type)

    try:
        return await anyio.to_thread.run_sync(_save)
    except MediaUploadError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


def _delete_media(project: ProjectConfig, paths: ProjectPaths, name: str) -> JsonObject:
    references = scan_media_references(_merged_source(project, paths))
    if (paths.draft_media / name).is_file():
        delete_draft_media(paths, name, references)
        return {"deleted": True}
    # A repo image stages for deletion at the next publish (decisions/00080);
    # unreferenced-only, exactly like the draft case.
    stage_media_deletion(paths, name, references)
    return {"stagedDelete": True}


@router.delete("/media/{name}", response_model=None)
async def delete_media(name: str, request: Request) -> JsonObject:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths

    def _delete() -> JsonObject:
        return _delete_media(project, paths, name)

    try:
        return await anyio.to_thread.run_sync(_delete)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except MediaNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaReferencedError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# Media replace + repo deletion staging (decisions/00080)
# ---------------------------------------------------------------------------


@router.put("/media/{name}", response_model=None)
async def replace_media(name: str, request: Request) -> JsonObject:
    """Stage new bytes for an existing image (in-place replacement at publish —
    every reference keeps working, decisions/00080)."""
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    data = await request.body()
    content_type = request.headers.get("content-type", "")

    def _stage() -> JsonObject:
        # The target predates this call (stage_media_replacement 404s otherwise) —
        # its OWN source (repo vs draft upload) decides the reference form, same
        # as _list_media/_media_item; a replacement never changes which one a name
        # is.
        source = "repo" if (paths.repo / "images" / name).is_file() else "draft"
        processed = stage_media_replacement(paths, name, data, content_type, project.media)
        return {
            "name": name,
            "url": f"/admin/draft-media-replace/{name}",
            "contentSrc": _content_src_for(name, source),
            "sizeBytes": len(processed.content),
            "width": processed.width,
            "height": processed.height,
            "stagedReplace": True,
        }

    try:
        return await anyio.to_thread.run_sync(_stage)
    except MediaNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except MediaUploadError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.delete("/media-replace/{name}", response_model=None)
async def unstage_replace_media(name: str, request: Request) -> dict[str, bool]:
    """Discard a staged replacement (change of mind before publish)."""
    paths: ProjectPaths = request.app.state.paths
    removed = await anyio.to_thread.run_sync(unstage_media_replacement, paths, name)
    if not removed:
        raise HTTPException(status_code=404, detail=f"no staged replacement for '{name}'")
    return {"deleted": True}


@router.delete("/media-deletion/{name}", response_model=None)
async def unstage_media_deletion_route(name: str, request: Request) -> dict[str, bool]:
    """Discard a staged repo-image deletion (change of mind before publish)."""
    paths: ProjectPaths = request.app.state.paths
    removed = await anyio.to_thread.run_sync(unstage_media_deletion, paths, name)
    if not removed:
        raise HTTPException(status_code=404, detail=f"no staged deletion for '{name}'")
    return {"deleted": True}


# ---------------------------------------------------------------------------
# GET + PUT /api/admin/pages/{slug}/thumbnail (decisions/00078)
# ---------------------------------------------------------------------------


@router.get("/pages/{slug}/thumbnail")
async def get_page_thumbnail(slug: str, request: Request) -> Response:
    paths: ProjectPaths = request.app.state.paths
    data = await anyio.to_thread.run_sync(load_thumbnail, paths.thumbnails_dir, slug)
    if data is None:
        raise HTTPException(status_code=404, detail=f"no thumbnail for '{slug}'")
    # no-cache (not no-store): the client version-pins with ?v=<draftRev>, so a
    # revalidation may revalidate cheaply — but a bare URL must never serve a
    # stale capture from a heuristic cache (same rule as /admin, Inv 22).
    return Response(content=data, media_type="image/jpeg", headers={"Cache-Control": "no-cache"})


@router.put("/pages/{slug}/thumbnail")
async def put_page_thumbnail(slug: str, request: Request) -> dict[str, bool]:
    paths: ProjectPaths = request.app.state.paths
    data = await request.body()
    try:
        await anyio.to_thread.run_sync(save_thumbnail, paths.thumbnails_dir, slug, data)
    except ThumbnailError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"ok": True}


# ---------------------------------------------------------------------------
# POST /api/admin/publish, GET /api/admin/publish/stream, GET /api/admin/publishes
# (milestone 9 slice 2 — restore is slice 3, not built here)
# ---------------------------------------------------------------------------


class PublishIn(BaseModel):
    message: str
    expectedRev: int


_PUBLISH_STREAM_POLL_S = 0.25


@router.post("/publish", response_model=None)
async def start_publish(body: PublishIn, request: Request) -> JsonObject:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    previous: PublishJob | None = request.app.state.publish_job
    if previous is not None and previous.is_running:
        raise HTTPException(
            status_code=409, detail=f"a publish is already running (job {previous.id})"
        )

    def _preflight() -> None:
        """decisions/00071's nothing-to-publish refusal, checked BEFORE a job
        exists: a publish with no staged changes and no upstream commits to
        merge records a version that changes nothing (same SHA re-ledgered —
        operator confusion, 2026-07-20). The rev check comes first so a stale
        rev keeps its 409 contract even on an empty draft; the fetch is the
        same one the pipeline's own pulling stage would do next anyway, so
        "upstream pending?" is answered from fresh origin state, not stale
        local refs. With no checkout yet (a never-published/broken install)
        the guard stays out of the pipeline's way entirely — its own pulling
        stage owns that failure mode (and its 502 contract)."""
        # The overlay load is guarded the same way run_publish's own is
        # (publisher.py): `current_sha` shells out with the checkout as cwd,
        # which may not exist at all on a never-published/broken install.
        # tree_lock (decisions/00144) covers the overlay read + the merge it
        # feeds — same read-consistency rule as every other overlay access.
        with tree_lock():
            base_sha = current_sha(paths.repo) if (paths.repo / ".git").exists() else ""
            overlay = load_overlay(paths.draft_overlay, default_base_sha=base_sha)
            if overlay.rev != body.expectedRev:
                raise RevConflictError(body.expectedRev, overlay.rev)

            # decisions/00095: never even START the pipeline against a draft the
            # owner's own review drawer would show as blocked — the exact same
            # check GET publish/preview runs (validate_merged_for_publish), so
            # "looked publishable" and "is publishable" can never drift. Before
            # this, a bad draft reached _materialize_locked's own validate_site
            # call deep inside the pipeline and surfaced as a raw PublishError/502
            # (the incident's own symptom) instead of this calm 422. Skipped
            # entirely with no checkout yet, same reasoning as the nothing-to-
            # publish guard below — deliberately NOT a fresh ensure_checkout
            # first: this must see exactly what the drawer showed the owner, not
            # a newer upstream state that might disagree with it.
            if (paths.repo / ".git").exists():
                source = build_site_source(project, paths.repo)
                merged = merge_overlay(source, overlay)
                if not validate_merged_for_publish(merged, paths).ok:
                    raise HTTPException(
                        status_code=422,
                        detail=(
                            "The site's content has a problem that needs fixing "
                            "before it can publish."
                        ),
                    )

            if overlay.ops or overlay.pages_added or overlay.pages_deleted:
                return  # something staged — always publishable
        staging = media_staging(paths)
        if staging["replaced"] or staging["deleted"]:
            return  # staged media changes are publishable too (decisions/00080)
        pointer = load_live_pointer(paths)
        if pointer is None or not (paths.repo / ".git").exists():
            return
        ensure_checkout(project.repo, project.default_branch, paths.repo)
        if not commits_ahead(paths.repo, pointer.sha):
            raise HTTPException(
                status_code=422,
                detail=(
                    "nothing to publish: no draft changes and no upstream commits "
                    "since the live version"
                ),
            )

    try:
        await anyio.to_thread.run_sync(_preflight)
    except RevConflictError as exc:
        # No job was ever created — the app-wide slot is untouched, so unlike
        # the run_publish path below there is nothing to roll back.
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except CheckoutError as exc:
        # The preflight fetch hit the same failure the pipeline's pulling
        # stage would have — same 502 contract.
        raise HTTPException(status_code=502, detail=f"fetch/merge failed: {exc}") from exc

    job = PublishJob(id=uuid.uuid4().hex)
    request.app.state.publish_job = job
    now = datetime.now(UTC).isoformat()

    def _run() -> PublishResult:
        return run_publish(
            project,
            paths,
            message=body.message,
            expected_rev=body.expectedRev,
            now=now,
            job=job,
        )

    try:
        result = await anyio.to_thread.run_sync(_run)
    except RevConflictError as exc:
        # `run_publish`'s own contract: this is raised before the job is considered
        # to have started at all (job.stage/error untouched) — roll the app-wide
        # slot back to whatever it was, or a stale "pulling"-forever job would
        # permanently read `is_running=True` and 409-lock every future attempt.
        request.app.state.publish_job = previous
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except (PublishError, CheckoutError, BuildError) as exc:
        # The pipeline ran and failed at some stage — `run_publish` has already
        # recorded `job.stage="failed"`/`job.error` before re-raising, so the job
        # object left on `app.state` already reflects this for the SSE stream /
        # `GET state`; nothing to roll back here.
        raise HTTPException(status_code=502, detail=str(exc)) from exc
    return {"version": result.version, "sha": result.sha}


@router.get("/publish/stream")
async def publish_stream(request: Request) -> StreamingResponse:
    app_state = request.app.state

    async def _events() -> AsyncIterator[str]:
        last_payload: str | None = None
        while True:
            job: PublishJob | None = app_state.publish_job
            if job is None:
                yield f"data: {json.dumps({'stage': None})}\n\n"
                return
            payload = json.dumps(_publish_job_to_dict(job))
            if payload != last_payload:
                yield f"data: {payload}\n\n"
                last_payload = payload
            if not job.is_running:
                return
            await anyio.sleep(_PUBLISH_STREAM_POLL_S)

    return StreamingResponse(_events(), media_type="text/event-stream")


@router.get("/publishes", response_model=None)
async def get_publishes(request: Request, limit: int | None = None) -> JsonObject:
    paths: ProjectPaths = request.app.state.paths
    try:
        entries = await anyio.to_thread.run_sync(read_ledger, paths)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    newest_first = list(reversed(entries))
    if limit is not None:
        newest_first = newest_first[:limit]
    live_pointer = load_live_pointer(paths)
    live_version = live_pointer.version if live_pointer is not None else None
    return {
        "publishes": [
            {**entry.to_dict(), "live": entry.version == live_version} for entry in newest_first
        ]
    }


# ---------------------------------------------------------------------------
# GET /api/admin/publishes/{version}/diff (decisions/00070 — the history
# panel's per-row "Changes" expander: what that version actually changed on
# the live site, old→new per content key, in the publish preview's own shape)
# ---------------------------------------------------------------------------


@router.get("/publishes/{version}/diff", response_model=None)
async def get_publish_version_diff(version: int, request: Request) -> JsonObject:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths

    def _build() -> JsonObject:
        result = build_version_diff(project, paths, version)
        if result is None:
            raise HTTPException(status_code=404, detail=f"no such version: {version}")
        return result

    try:
        return await anyio.to_thread.run_sync(_build)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except RestoreError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# GET /api/admin/publish/preview (milestone 9 slice 2 — the review drawer's
# draft diff + validate result, spec/05 §5's "review drawer")
# ---------------------------------------------------------------------------


def _build_publish_preview(
    project: ProjectConfig, paths: ProjectPaths, overlay: Overlay
) -> JsonObject:
    old_source = build_site_source(project, paths.repo)
    merged = merge_overlay(old_source, overlay)
    kinds = binding_kind_lookup(merged)
    labeler = DiffLabeler.build(merged)

    changes: dict[str, list[JsonValue]] = {}
    for key in sorted(overlay.ops):
        op = overlay.ops[key]
        file_key, sep, dotted_path = key.partition(":")
        if not sep:
            continue  # malformed key (no ':') — same defensive skip merge_overlay uses
        _, old_value = dotted_get(container_for(old_source, file_key), dotted_path)
        kind = "theme" if file_key == "theme" else kinds.get(file_key, {}).get(dotted_path, "text")
        entry: JsonObject = {"key": dotted_path, "kind": kind, "old": old_value, "new": op.value}
        changes.setdefault(file_key, []).append(labeler.annotate(file_key, entry))

    validate_result = validate_merged_for_publish(merged, paths)

    # Staged media changes are publishable changes too (decisions/00080) —
    # they produce no content ops, so without this a pure media-replacement
    # publish reads as "Nothing to publish" (found via E2E: the drawer's guard
    # disabled Publish over a staged replacement).
    media_changes = media_staging(paths)

    if not validate_result.ok:
        # decisions/00095: a blocked owner shows up in the log even if she
        # never presses Report — the operator shouldn't have to wait for a
        # bundle to know publishing is currently stuck.
        for error in validate_result.errors:
            logger.warning(
                "publish preview blocked: %s: %s (%s)",
                error.file or "?",
                error.message,
                error.code,
            )

    return {
        "changes": {
            file_key: [entry for entry in entries] for file_key, entries in changes.items()
        },
        "titles": labeler.titles_payload(list(changes)),
        "mediaChanges": cast(JsonObject, media_changes),
        # Total staged draft changes — content ops + staged page adds/deletes
        # (a staged page deletion produces no `changes` entries, so the review
        # drawer's nothing-to-publish rule can't count those, decisions/00071)
        # + staged media replacements/deletions (decisions/00080).
        "opCount": len(overlay.ops)
        + len(overlay.pages_added)
        + len(overlay.pages_deleted)
        + len(media_changes["replaced"])
        + len(media_changes["deleted"]),
        "validate": {
            "ok": validate_result.ok,
            "errors": [{k: v for k, v in e.to_dict().items()} for e in validate_result.errors],
        },
    }


@router.get("/publish/preview", response_model=None)
async def get_publish_preview(request: Request) -> JsonObject:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths

    def _build() -> JsonObject:
        # Tree+overlay READ under the process-wide lock (decisions/00144).
        with tree_lock():
            overlay = _load_overlay_for(paths)
            return _build_publish_preview(project, paths, overlay)

    try:
        return await anyio.to_thread.run_sync(_build)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc


# ---------------------------------------------------------------------------
# POST /api/admin/draft/repair (decisions/00095) — the review drawer's
# "Fix it for me" button when the blocked state shows.
# ---------------------------------------------------------------------------


class DraftRepairIn(BaseModel):
    expectedRev: int


@router.post("/draft/repair", response_model=None)
async def post_draft_repair(body: DraftRepairIn, request: Request) -> JsonObject:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    by = _current_author(request)
    publish_job: PublishJob | None = request.app.state.publish_job
    if publish_job is not None and publish_job.is_running:
        raise HTTPException(status_code=409, detail="a publish is currently running")

    now = datetime.now(UTC).isoformat()

    def _run() -> RepairResult:
        return run_repair(project, paths, expected_rev=body.expectedRev, by=by, now=now)

    try:
        result = await anyio.to_thread.run_sync(_run)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except RevConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    return {
        "rev": result.rev,
        "actions": list(result.actions),
        "validate": {
            "ok": result.validate.ok,
            "errors": [{k: v for k, v in e.to_dict().items()} for e in result.validate.errors],
        },
    }


# ---------------------------------------------------------------------------
# POST /api/admin/report (decisions/00095) — the review drawer's "Send a
# report" button; also reachable after a failed publish.
# ---------------------------------------------------------------------------


class ReportIn(BaseModel):
    context: str
    note: str | None = None


@router.post("/report", response_model=None)
async def post_report(body: ReportIn, request: Request) -> JsonObject:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    wixy_repo_root: Path = request.app.state.wixy_repo_root
    settings: Settings = request.app.state.settings
    publish_job: PublishJob | None = request.app.state.publish_job
    now = datetime.now(UTC).isoformat()

    def _run() -> ReportResult:
        return submit_report(
            project,
            paths,
            wixy_repo_root,
            settings,
            publish_job,
            context=body.context,
            note=body.note,
            now=now,
        )

    result = await anyio.to_thread.run_sync(_run)
    return {"saved": result.saved, "emailed": result.emailed}


# ---------------------------------------------------------------------------
# POST /api/admin/restore (milestone 9 slice 3)
# ---------------------------------------------------------------------------


class RestoreIn(BaseModel):
    version: int


@router.post("/restore", response_model=None)
async def post_restore(body: RestoreIn, request: Request) -> JsonObject:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    publish_job: PublishJob | None = request.app.state.publish_job
    if publish_job is not None and publish_job.is_running:
        raise HTTPException(status_code=409, detail="a publish is currently running")

    now = datetime.now(UTC).isoformat()

    def _run() -> RestoreResult:
        return run_restore(project, paths, version=body.version, now=now)

    try:
        result = await anyio.to_thread.run_sync(_run)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except RestoreError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"version": result.version, "sha": result.sha, "of": result.of}


# ---------------------------------------------------------------------------
# POST /api/admin/pages/duplicate, POST /api/admin/pages/delete
# (milestone 9 slice 4)
# ---------------------------------------------------------------------------


class PagesDuplicateIn(BaseModel):
    """`from` is a Python keyword, so the wire field (spec/05 §2: `{from, slug,
    navLabel}`) is aliased to the `from_` attribute. FastAPI's request-body
    parsing path emits a spurious `UnsupportedFieldAttributeWarning` for this
    (verified harmless — `model_validate`/`model_dump(by_alias=True)` both
    round-trip correctly; only FastAPI's own runtime parsing path triggers the
    warning, not a plain pydantic `model_validate` or app/route construction —
    `Annotated[str, Field(alias=...)]` doesn't avoid it either, so the simpler
    assignment form is used) — a known, accepted cosmetic pydantic quirk, not
    a functional problem; see decisions/00029."""

    model_config = ConfigDict(populate_by_name=True)

    from_: str = Field(alias="from")
    slug: str
    navLabel: str
    expectedRev: int


class PagesDeleteIn(BaseModel):
    slug: str
    expectedRev: int


def _merged_pages(project: ProjectConfig, paths: ProjectPaths, overlay: Overlay) -> set[str]:
    source = build_site_source(project, paths.repo)
    merged = merge_overlay(source, overlay)
    return set(merged.page_contents)


def _apply_page_duplicate(
    project: ProjectConfig, paths: ProjectPaths, body: PagesDuplicateIn, *, by: str, now: str
) -> int:
    # Whole read-modify-write under the process-wide lock (decisions/00144) —
    # same reasoning as _apply_draft_patch.
    with tree_lock():
        overlay = _load_overlay_for(paths)
        if not _SLUG_RE.match(body.slug):
            raise PageOpError(f"invalid page slug: {body.slug!r}")
        pages = _merged_pages(project, paths, overlay)
        if body.from_ not in pages:
            raise BuildError(f"no such page: {body.from_}", location=body.from_)
        if body.slug in pages:
            raise PageOpError(f"page already exists: {body.slug}")

        new_overlay = add_page(
            overlay,
            body.expectedRev,
            from_slug=body.from_,
            slug=body.slug,
            nav_label=body.navLabel,
            by=by,
            now=now,
        )
        save_overlay(paths.draft_overlay, new_overlay)
        return new_overlay.rev


@router.post("/pages/duplicate", response_model=None)
async def post_pages_duplicate(body: PagesDuplicateIn, request: Request) -> dict[str, int]:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths
    by = _current_author(request)
    now = datetime.now(UTC).isoformat()

    def _run() -> int:
        return _apply_page_duplicate(project, paths, body, by=by, now=now)

    try:
        rev = await anyio.to_thread.run_sync(_run)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except RevConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except BuildError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except PageOpError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    return {"rev": rev}


def _apply_page_delete(project: ProjectConfig, paths: ProjectPaths, body: PagesDeleteIn) -> int:
    # Whole read-modify-write under the process-wide lock (decisions/00144).
    with tree_lock():
        overlay = _load_overlay_for(paths)
        pages = _merged_pages(project, paths, overlay)
        if body.slug not in pages:
            raise BuildError(f"no such page: {body.slug}", location=body.slug)

        new_overlay = delete_page(overlay, body.expectedRev, body.slug)
        save_overlay(paths.draft_overlay, new_overlay)
        return new_overlay.rev


@router.post("/pages/delete", response_model=None)
async def post_pages_delete(body: PagesDeleteIn, request: Request) -> dict[str, int]:
    project: ProjectConfig = request.app.state.project
    paths: ProjectPaths = request.app.state.paths

    def _run() -> int:
        return _apply_page_delete(project, paths, body)

    try:
        rev = await anyio.to_thread.run_sync(_run)
    except CheckoutError as exc:
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except RevConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except BuildError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"rev": rev}
