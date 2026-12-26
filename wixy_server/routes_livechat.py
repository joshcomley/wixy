"""`/api/admin/server/*` — the PIN-protected admin live chat (spec/server-chat/
00-brief.md §5.1/§5.2/§5.3/§5.4/§5.7). P1 implements unlock, history, send,
stream and usage; P2b adds uploads (§5.5) and media (§5.6); P3b adds push (§5.8).

Every route here (except `POST /unlock`, which has no token yet) calls
`require_server_token` FIRST — a missing/invalid/expired token is a 401
`{"error":"locked"}` (Inv 41), and the client locks on any 401 it sees. `POST /unlock`
instead runs `unlock_request_refusal` FIRST (custom guard header + strict JSON content
type + same-origin `Sec-Fetch-Site`), so a cross-site page cannot make cmd charge
PIN attempts against the owner.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import math
import random
import re
import time
from collections.abc import AsyncGenerator, AsyncIterator, Callable
from typing import Any, Literal

import anyio
import httpx
from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt

from builder.jsontypes import JsonObject
from wixy_server.background import ContainedTaskGroup
from wixy_server.http_tls import shared_ssl_context
from wixy_server.livechat import janitor as livechat_janitor
from wixy_server.livechat.drawing_broker import DrawingBroker, LiveDrawingQueue
from wixy_server.livechat.drawings import (
    MAX_COLUMN_WIDTH,
    MAX_LIVE_ANCHOR_SEQ,
    MAX_LIVE_BATCH_INDEX,
    MAX_LIVE_BATCHES_PER_SECOND,
    MAX_LIVE_POINTS_PER_BATCH,
    MAX_POINT_X_PAD,
    MAX_POINT_Y_ABS,
    MAX_POINTS_PER_STROKE,
    MIN_COLUMN_WIDTH,
    MIN_POINT_X,
    MIN_POINTS_PER_STROKE,
    is_allowed_drawing_color,
    is_allowed_drawing_width,
)
from wixy_server.livechat.grants import (
    GRANT_ID_RE,
    GRANT_IDLE_EXPIRY_S,
    MAX_LIVE_GRANTS_PER_IDENTITY,
    GrantFailureLimiter,
    InvalidLabelError,
    clean_label,
    new_grant,
    secret_hash_from_wire,
)
from wixy_server.livechat.live_voice import LiveVoiceHub, LiveVoiceUnavailableError
from wixy_server.livechat.models import (
    LEGACY_TEASE_WIRE_KEY,
    DrawingRow,
    EventRow,
    MessageHook,
    MessageRow,
    PushSubscriptionRow,
    SearchHit,
    TranscriptRow,
    drawing_json,
    live_tail,
    message_json,
    transcript_json,
)
from wixy_server.livechat.notifier import LiveChatNotifier, wait_on_any
from wixy_server.livechat.pinclient import PinVerifier
from wixy_server.livechat.push import (
    PushEndpointError,
    VapidKeys,
    send_payloadless_push,
    validate_push_endpoint,
)
from wixy_server.livechat.reactions import is_allowed_reaction, reactor_key
from wixy_server.livechat.search import MAX_QUERY_CHARS, excerpt, query_words
from wixy_server.livechat.store import (
    AttachmentNotReadyError,
    DrawingAnchorNotFoundError,
    DrawingLimitExceededError,
    DrawingNotFoundError,
    DrawingPointsOutOfBoundsError,
    LiveChatStore,
    MessageNotFoundError,
    MutualConflict,
    UnusableAttachmentError,
    WyrBadStateError,
    WyrNotPlayerError,
    WyrRoundFullError,
    WyrRoundNotFoundError,
)
from wixy_server.livechat.textcheck import has_unpaired_surrogate
from wixy_server.livechat.tokens import (
    SERVER_TOKEN_HEADER,
    MediaSigner,
    ServerAuth,
    mint_unlock_token,
    require_server_token,
    unlock_request_refusal,
)
from wixy_server.livechat.transcription import (
    SlidingWindowRateLimiter,
    TranscriptionRuntime,
)
from wixy_server.livechat.wyr_game import (
    WyrDemand,
    attach_pooled_images,
    generate_round_images,
    pick_round,
    wyr_image_limiter,
    wyr_view_json,
)
from wixy_server.livechat.wyr_images import ComfyImageGenerator
from wixy_server.livechat.wyr_pool import WyrPool
from wixy_server.livechat.wyr_questions import (
    WyrQuestion,
    questions_in_topics,
    topic_summary,
)
from wixy_server.routes_livechat_media import _MEDIA_TYPE_BY_SUFFIX, _resolve_rendition_path
from wixy_server.settings import Settings
from wixy_server.storage import ProjectPaths

router = APIRouter(prefix="/api/admin/server")
_LOGGER = logging.getLogger(__name__)

_PING_INTERVAL_S = 15.0
_NOTIFIER_WAIT_S = 2.0
_DELETE_SCRUB_DEADLINE_S = 10.0
_ATTACHMENT_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_CLAIM_ID_RE = re.compile(r"^[0-9a-f]{32}$")
_CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f]")


def _valid_sender(sender: str) -> bool:
    """§5.3's sender rule (1-32 characters, trimmed, no control characters), plus the
    surrogate check (`textcheck.has_unpaired_surrogate`). Shared by every route that accepts
    a display name: `send_message`, `set_reaction`, and `put_push_subscription`."""
    return (
        1 <= len(sender) <= 32
        and _CONTROL_CHAR_RE.search(sender) is None
        and not has_unpaired_surrogate(sender)
    )


def _invalid(detail: str) -> JSONResponse:
    """§5.3's 422 shape — literal `{"error":"invalid","detail":...}`, not FastAPI's
    default per-field validation-error array. Used for every BUSINESS rule (empty
    message, bad sender, too-long field, unusable attachment) — a malformed/missing
    JSON field still gets FastAPI's own generic 422 via pydantic, which is fine:
    that's a different failure class (the request isn't even shaped right) than
    these named business rejections."""
    return JSONResponse(status_code=422, content={"error": "invalid", "detail": detail})


def _scrub_pending_locked(store: LiveChatStore, *, deadline_at: float) -> bool:
    """Scrub and clear the current marker within the mutation's full deadline."""
    remaining = deadline_at - time.monotonic()
    if remaining <= 0:
        return False
    with store.scrub_guard(timeout_s=remaining) as acquired:
        if not acquired:
            return False
        pending_token = store.scrub_pending_token()
        if pending_token is None:
            # The background worker may already have completed this request's scrub.
            return True
        remaining = deadline_at - time.monotonic()
        if remaining <= 0 or not store.scrub(deadline_s=remaining):
            return False
        if not store.clear_scrub_pending(expected_token=pending_token):
            return False
        try:
            store.scrub(deadline_s=min(0.25, max(0.0, deadline_at - time.monotonic())))
        except Exception:
            _LOGGER.warning(
                "Best-effort checkpoint after clearing pending scrub failed", exc_info=True
            )
        return True


async def _finish_committed_erasure(
    *,
    store: LiveChatStore,
    paths: ProjectPaths,
    notifier: LiveChatNotifier,
    attachment_ids: list[str],
    upload_ids: list[str],
    wipe_token: str | None,
    deadline_at: float,
) -> Response:
    """Finish best-effort work after commit; committed mutations never return 5xx."""
    try:
        notifier.publish()
        items = {
            item
            for storage_id in attachment_ids
            for item in (("attachment", storage_id), ("upload", storage_id))
        }
        items.update(("upload", storage_id) for storage_id in upload_ids)
        await anyio.to_thread.run_sync(
            lambda: livechat_janitor.cleanup_deleted_storage_once(
                store=store, paths=paths, only_items=items
            )
        )
        if wipe_token is not None:
            await anyio.to_thread.run_sync(
                lambda: livechat_janitor.cleanup_unreferenced_storage_once(store=store, paths=paths)
            )
        await anyio.to_thread.run_sync(
            lambda: _scrub_pending_locked(store, deadline_at=deadline_at)
        )
        erasure_pending = await anyio.to_thread.run_sync(
            lambda: store.scrub_pending() or store.storage_cleanup_pending()
        )
    except Exception:
        _LOGGER.exception("Server chat erasure committed but synchronous cleanup did not finish")
        return JSONResponse(status_code=202, content={"erasurePending": True})
    if erasure_pending:
        return JSONResponse(status_code=202, content={"erasurePending": True})
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# POST /unlock (§5.1) — the ONLY route with no token requirement.
# ---------------------------------------------------------------------------


def _request_guard_refusal(request: Request, route: str) -> JSONResponse | None:
    """Refuse a request a cross-site page could have sent, BEFORE the body is read, cmd is
    called or a store is touched (audit round 4, F14). Shared by `/unlock` and every
    device-grant route (03-permanent-unlock.md §3), each of which either charges a PIN
    attempt or hands out a token."""
    refusal = unlock_request_refusal(request)
    if refusal is None:
        return None
    _LOGGER.warning("Server chat %s refused before doing anything: %s", route, refusal.reason)
    return JSONResponse(status_code=refusal.status_code, content={"error": refusal.error})


async def _json_object(request: Request) -> dict[str, object] | None:
    """The request body as a JSON object, or `None` for anything else (not JSON, not
    UTF-8, or not an object). Callers turn `None` into their own 422."""
    try:
        body = await request.json()
    except json.JSONDecodeError:
        return None
    except UnicodeDecodeError:
        return None
    if not isinstance(body, dict):
        return None
    return body


async def _verify_pin(request: Request, pin: object) -> JSONResponse | None:
    """§5.1's PIN check — shape validation, cmd's verify, and the outcome -> status
    mapping — shared by `POST /unlock` and `POST /device-grants` (03 §3: "the same
    PinVerifier path ... the same 401/429/409/503/422 mapping and copy apply"). Returns
    the error response, or `None` when cmd said the PIN is right."""
    verifier: PinVerifier | None = request.app.state.livechat_pin_verifier
    access_email = getattr(request.state, "access_email", None) or ""
    if (
        not isinstance(pin, str)
        or not pin.isascii()
        or not pin.isdecimal()
        or not 4 <= len(pin) <= 16
    ):
        return JSONResponse(status_code=422, content={"error": "invalid_pin"})

    if verifier is None:
        # Standalone edition (no cmd here) — R4: "there's no PIN verifier, so
        # /unlock -> 503 not_configured." Closed, never open.
        return JSONResponse(status_code=503, content={"error": "not_configured"})

    result = await verifier.verify(pin=pin, subject=access_email)

    if result.outcome == "ok":
        return None
    if result.outcome == "wrong_pin":
        return JSONResponse(
            status_code=401,
            content={"error": "wrong_pin", "attemptsLeft": result.attempts_left},
        )
    if result.outcome == "locked_out":
        retry_after = result.retry_after_s if result.retry_after_s is not None else 1
        return JSONResponse(
            status_code=429,
            content={"error": "locked_out", "retryAfterS": retry_after},
            headers={"Retry-After": str(retry_after)},
        )
    if result.outcome == "pin_changed":
        # §5.1 v1.4: the PIN rotated mid-check on cmd's side. Nothing was spent —
        # the owner just tries again.
        return JSONResponse(status_code=409, content={"error": "pin_changed"})
    if result.outcome == "invalid_request":
        # §5.1's mapping table: cmd's 400 invalid_request -> wixy 422, never a
        # closed-fail 503 — "wixy validates first, so this is a wixy bug."
        # Provably unreachable via any real user path (manual 4-16 ASCII digit
        # validation above rejects anything that could trigger it), but the
        # frozen contract still specifies this exact mapping.
        return _invalid("cmd rejected the PIN request as malformed — this is a wixy-side bug")
    if result.outcome == "not_configured":
        return JSONResponse(status_code=503, content={"error": "not_configured"})
    return JSONResponse(status_code=503, content={"error": "pin_service_unavailable"})


@router.post("/unlock", response_model=None)
async def unlock(request: Request) -> JSONResponse:
    # No token yet, so the token header cannot be this route's CSRF guard: refuse a
    # request a cross-site page could have sent BEFORE reading the body or calling cmd,
    # which charges an attempt before it checks (audit round 4, F14).
    refused = _request_guard_refusal(request, "unlock")
    if refused is not None:
        return refused
    body = await _json_object(request)
    if body is None:
        return JSONResponse(status_code=422, content={"error": "invalid_pin"})

    error = await _verify_pin(request, body.get("pin"))
    if error is not None:
        return error
    secret: bytes = request.app.state.livechat_secret
    access_email = getattr(request.state, "access_email", None) or ""
    token, expires_at = mint_unlock_token(secret, email=access_email, now=time.time())
    return JSONResponse(status_code=200, content={"token": token, "expiresAt": expires_at})


# ---------------------------------------------------------------------------
# Device grants (03-permanent-unlock.md §3, Inv 48) — "Keep this device unlocked".
# ---------------------------------------------------------------------------

_GRANT_INVALID = {"error": "grant_invalid"}
# These two responses carry a credential (the one-time secret, a fresh unlock token).
_NO_STORE = {"Cache-Control": "no-store"}


@router.post("/device-grants", response_model=None)
async def create_device_grant(request: Request) -> JSONResponse:
    """Enroll this device. Needs BOTH a valid unlock token (you are inside the unlocked
    chat) AND a PIN that cmd verifies right now — an attempt is charged exactly as for
    `/unlock`. The secret is returned here and nowhere else."""
    refused = _request_guard_refusal(request, "device-grants")
    if refused is not None:
        return refused
    auth = await require_server_token(request)
    body = await _json_object(request)
    if body is None:
        return JSONResponse(status_code=422, content={"error": "invalid_pin"})
    try:
        label = clean_label(body.get("label"))
    except InvalidLabelError as exc:
        return _invalid(str(exc))

    error = await _verify_pin(request, body.get("pin"))
    if error is not None:
        return error

    store: LiveChatStore = request.app.state.livechat_store
    secret: bytes = request.app.state.livechat_secret
    grant = new_grant()
    now = time.time()
    await anyio.to_thread.run_sync(
        lambda: store.create_device_grant(
            grant_id=grant.grant_id,
            secret_hash=grant.secret_hash,
            email=auth.email,
            label=label,
            now=now,
            max_live=MAX_LIVE_GRANTS_PER_IDENTITY,
        )
    )
    # §9: bound from the moment it is created — the device is going into permanent mode at
    # once, and an unbound token here would reopen the F4 hole for up to 12h.
    token, expires_at = mint_unlock_token(
        secret, email=auth.email, now=now, grant_id=grant.grant_id
    )
    return JSONResponse(
        status_code=201,
        content={
            "grantId": grant.grant_id,
            "secret": grant.secret,
            "token": token,
            "expiresAt": expires_at,
        },
        headers=_NO_STORE,
    )


@router.post("/unlock-with-grant", response_model=None)
async def unlock_with_grant(request: Request) -> JSONResponse:
    """Mint a normal unlock token from a device grant. No PIN, and cmd is never
    contacted. Every way this can fail is the same reason-free 401 `grant_invalid`."""
    refused = _request_guard_refusal(request, "unlock-with-grant")
    if refused is not None:
        return refused
    body = await _json_object(request)
    if body is None:
        return _invalid("expected a JSON object with grantId and secret")

    limiter: GrantFailureLimiter = request.app.state.livechat_grant_limiter
    store: LiveChatStore = request.app.state.livechat_store
    access_email = getattr(request.state, "access_email", None) or ""
    mono_now = time.monotonic()
    retry_after = limiter.retry_after_s(access_email, mono_now)
    if retry_after is not None:
        return JSONResponse(
            status_code=429,
            content={"error": "rate_limited", "retryAfterS": retry_after},
            headers={"Retry-After": str(retry_after)},
        )

    grant_id = body.get("grantId")
    secret_hash = secret_hash_from_wire(body.get("secret"))
    now = time.time()
    valid = False
    bound_grant_id: str | None = None
    if isinstance(grant_id, str) and GRANT_ID_RE.fullmatch(grant_id) and secret_hash is not None:
        valid = await anyio.to_thread.run_sync(
            lambda: store.redeem_device_grant(
                grant_id=grant_id,
                secret_hash=secret_hash,
                email=access_email,
                now=now,
                max_idle_s=GRANT_IDLE_EXPIRY_S,
            )
        )
        if valid:
            bound_grant_id = grant_id
    if not valid:
        limiter.record_failure(access_email, mono_now)
        return JSONResponse(status_code=401, content=_GRANT_INVALID)

    secret: bytes = request.app.state.livechat_secret
    token, expires_at = mint_unlock_token(
        secret, email=access_email, now=now, grant_id=bound_grant_id
    )
    return JSONResponse(
        status_code=200,
        content={"token": token, "expiresAt": expires_at},
        headers=_NO_STORE,
    )


@router.delete("/device-grants/{grant_id}", response_model=None)
async def revoke_device_grant(grant_id: str, request: Request) -> Response:
    refused = _request_guard_refusal(request, "device-grants")
    if refused is not None:
        return refused
    auth = await require_server_token(request)
    store: LiveChatStore = request.app.state.livechat_store
    found = False
    if GRANT_ID_RE.fullmatch(grant_id):
        found = await anyio.to_thread.run_sync(
            lambda: store.revoke_device_grant(grant_id=grant_id, email=auth.email, now=time.time())
        )
    if not found:
        # An unknown id and another identity's grant look exactly alike.
        return JSONResponse(status_code=404, content={"error": "not_found"})
    return Response(status_code=204)


@router.delete("/device-grants", response_model=None)
async def revoke_all_device_grants(request: Request) -> Response:
    refused = _request_guard_refusal(request, "device-grants")
    if refused is not None:
        return refused
    auth = await require_server_token(request)
    store: LiveChatStore = request.app.state.livechat_store
    # §9 sub-ruling (ii): spare the caller's OWN grant when its session is bound to one, so
    # "other devices" is literally true and the click that fired this doesn't sign itself out.
    await anyio.to_thread.run_sync(
        lambda: store.revoke_all_device_grants(
            email=auth.email, now=time.time(), except_grant_id=auth.grant_id
        )
    )
    return Response(status_code=204)


# ---------------------------------------------------------------------------
# GET /messages (§5.2) — history paging.
# ---------------------------------------------------------------------------


def _voice_scope(secret: bytes, auth: ServerAuth) -> str:
    """Stable browser cache namespace. Never accept the owner's identity from a client."""
    return hmac.digest(secret, b"voice-heard\0" + auth.email.casefold().encode(), "sha256").hex()


class VoiceHeardIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ids: list[str] = Field(min_length=1, max_length=256)


@router.post("/voice-heard")
async def mark_voice_heard(body: VoiceHeardIn, request: Request) -> Response:
    auth = await require_server_token(request)
    if any(not 1 <= len(item) <= 128 for item in body.ids):
        raise HTTPException(status_code=422, detail="invalid attachment id")
    store: LiveChatStore = request.app.state.livechat_store
    scope = _voice_scope(request.app.state.livechat_secret, auth)
    if await anyio.to_thread.run_sync(store.mark_voice_heard, scope, body.ids):
        request.app.state.livechat_notifier.publish()
    return Response(status_code=204)


@router.get("/messages", response_model=None)
async def get_history(
    request: Request,
    before: int | None = None,
    limit: int = 50,
    around: int | None = None,
    after: int | None = None,
) -> JsonObject:
    """One page of history: the newest, or older than `before`. `around` is a message's own
    neighbourhood (going straight to it from Search, decisions/00208) and `after` the next page
    newer than a seq; both also say whether anything newer exists (`hasNewer`)."""
    auth = await require_server_token(request)
    if not (1 <= limit <= 100):
        raise HTTPException(status_code=422, detail="limit must be between 1 and 100")
    if sum(value is not None for value in (before, around, after)) > 1:
        raise HTTPException(status_code=422, detail="before, around and after are exclusive")

    store: LiveChatStore = request.app.state.livechat_store
    secret: bytes = request.app.state.livechat_secret
    signer = MediaSigner.for_auth(secret, auth)

    scope = _voice_scope(secret, auth)
    # Start replay BEFORE reading the newest messages. Otherwise a new note and a
    # read in the gap could both miss the page, but only the message would replay.
    voice_cursor = (
        await anyio.to_thread.run_sync(store.voice_heard_cursor, scope)
        if before is None and around is None and after is None
        else None
    )

    async def _heard(rows: list[MessageRow]) -> JsonObject:
        ids = [a.id for row in rows for a in row.attachments if a.kind == "voice"]
        heard = await anyio.to_thread.run_sync(store.voice_heard_ids, scope, ids) if ids else []
        return {"scope": scope, "cursor": voice_cursor, "ids": list(heard)}

    def _neighbourhood() -> tuple[list[MessageRow], bool, bool, int]:
        if around is not None:
            return store.list_messages_around(seq=around, limit=limit)
        assert after is not None
        return store.list_messages_after(after=after, limit=limit)

    if around is not None or after is not None:
        rows, has_older, has_newer, position = await anyio.to_thread.run_sync(_neighbourhood)
        return {
            "messages": [message_json(m, signer) for m in rows],
            "voiceHeard": await _heard(rows),
            "hasMore": has_older,
            "hasNewer": has_newer,
            "cursor": position,
        }

    def _list() -> tuple[list[MessageRow], bool, int]:
        return store.list_messages(before=before, limit=limit)

    messages, has_more, cursor = await anyio.to_thread.run_sync(_list)
    # The placeholder can be older than the first page. Read AFTER the cursor
    # snapshot so a racing change is also covered by replay from that cursor.
    pending = await anyio.to_thread.run_sync(store.active_mutual) if before is None else None
    return {
        **({"pendingMutual": message_json(pending, signer)} if pending else {}),
        "messages": [message_json(m, signer) for m in messages],
        "voiceHeard": await _heard(messages),
        "hasMore": has_more,
        "cursor": cursor,
    }


# ---------------------------------------------------------------------------
# GET /messages/links — the "Links" view (workspace 00052): only messages whose text holds a
# web link, newest page first, paged with `before` (the lowest seq already held).
# ---------------------------------------------------------------------------


@router.get("/messages/links", response_model=None)
async def get_link_messages(
    request: Request, before: int | None = None, limit: int = 50
) -> JsonObject:
    auth = await require_server_token(request)
    if not (1 <= limit <= 100):
        raise HTTPException(status_code=422, detail="limit must be between 1 and 100")

    store: LiveChatStore = request.app.state.livechat_store
    secret: bytes = request.app.state.livechat_secret
    signer = MediaSigner.for_auth(secret, auth)

    messages, has_more = await anyio.to_thread.run_sync(
        lambda: store.list_link_messages(before=before, limit=limit)
    )
    return {"messages": [message_json(m, signer) for m in messages], "hasMore": has_more}


# ---------------------------------------------------------------------------
# POST /messages/search — the Search screen (decisions/00208). A POST so that what somebody
# searched for sits in a request body: a query string lands in access logs and in anything
# between the browser and here. Never logged, never kept, and the answer is never cached.
# ---------------------------------------------------------------------------


class SearchMessagesIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    q: str
    before: int | None = None
    only: int | None = None
    limit: int = 30


def _search_hit_json(hit: SearchHit, words: tuple[str, ...]) -> JsonObject:
    found = excerpt(hit.text, words)
    return {
        "seq": hit.seq,
        "sender": hit.sender,
        "createdAt": hit.created_at,
        "source": hit.source,
        "parts": [{"text": part.text, "match": part.match} for part in found.parts],
        "matched": list(found.matched),
    }


@router.post("/messages/search", response_model=None)
async def search_messages(body: SearchMessagesIn, request: Request) -> JSONResponse:
    await require_server_token(request)
    if not (1 <= len(body.q) <= MAX_QUERY_CHARS):
        return _invalid(f"q must be 1-{MAX_QUERY_CHARS} characters")
    if not (1 <= body.limit <= 100):
        return _invalid("limit must be between 1 and 100")

    store: LiveChatStore = request.app.state.livechat_store
    words = query_words(body.q)

    def _search() -> JsonObject:
        hits, has_more, total = store.search_messages(
            words=words, before=body.before, only=body.only, limit=body.limit
        )
        return {
            "results": [_search_hit_json(hit, words) for hit in hits],
            "hasMore": has_more,
            "total": total,
        }

    return JSONResponse(await anyio.to_thread.run_sync(_search), headers=_NO_STORE)


# ---------------------------------------------------------------------------
# POST /messages (§5.3) — send.
# ---------------------------------------------------------------------------


class SendMessageIn(BaseModel):
    clientId: str
    sender: str
    deviceId: str
    text: str | None = None
    attachmentIds: list[str] = Field(default_factory=list)
    # Typed loosely (round 2 ruling item 10 §(3)) rather than `int | None`:
    # pydantic v2 silently coerces `True`/`False` to `1`/`0` for an `int`
    # field (measured 2026-09-25), which would make a boolean indistinguishable
    # from a real seq by the time this model is built. The route below does
    # every real check by hand, exactly like every other business rule in this
    # handler (`_invalid(...)`, not FastAPI's generic per-field 422).
    replyToSeq: Any = None
    # `{"start": int, "end": int}`: the part of the target's text being quoted (code points).
    replyQuote: Any = None
    # Typed loosely for the same bool-coercion reason as `replyToSeq`; checked by hand below.
    # Set when the message is sent from inside a would-you-rather round's game chat.
    wyrSeq: Any = None


class WipeChatIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    confirm: Literal["WIPE"]


class SetReactionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    emoji: str
    sender: str
    reacted: StrictBool


_SQLITE_MAX_INTEGER = 2**63 - 1
MAX_MESSAGE_TEXT_CHARS = 200_000


def _parse_reply_quote(raw: Any) -> tuple[int, int] | None:
    """`{"start", "end"}` as a range, or `None` when it is not a well-formed one. Whether it fits
    the quoted message is the store's call, made against the live row."""
    if not isinstance(raw, dict) or raw.keys() != {"start", "end"}:
        return None
    start, end = raw.get("start"), raw.get("end")
    if type(start) is not int or type(end) is not int:  # `type`, so a boolean is refused
        return None
    return (start, end) if 0 <= start < end else None


@router.post("/messages", response_model=None)
async def send_message(body: SendMessageIn, request: Request) -> JSONResponse:
    auth = await require_server_token(request)

    if not (8 <= len(body.clientId) <= 64):
        return _invalid("clientId must be 8-64 characters")
    if not (8 <= len(body.deviceId) <= 64):
        return _invalid("deviceId must be 8-64 characters")
    sender = body.sender.strip()
    if not _valid_sender(sender):
        return _invalid("sender must be 1-32 characters with no control characters")
    text = body.text
    if text is not None and len(text) > MAX_MESSAGE_TEXT_CHARS:
        return _invalid(f"text must be at most {MAX_MESSAGE_TEXT_CHARS} characters")
    if not text and not body.attachmentIds:
        return _invalid("a message needs text or at least one attachment")
    if len(body.attachmentIds) > 10:
        return _invalid("at most 10 attachments per message")
    reply_to_seq: int | None = None
    if body.replyToSeq is not None:
        if (
            isinstance(body.replyToSeq, bool)
            or not isinstance(body.replyToSeq, int)
            or not (1 <= body.replyToSeq <= _SQLITE_MAX_INTEGER)
        ):
            # audit F7: a crafted replyToSeq >= 2**63 must 422 like any other
            # invalid shape, never reach SQLite and raise an OverflowError (500) —
            # the same range this file's own set_reaction route already guards.
            return _invalid("replyToSeq must be an integer >= 1")
        reply_to_seq = body.replyToSeq
    reply_quote = _parse_reply_quote(body.replyQuote)
    if "replyQuote" in body.model_fields_set and reply_quote is None:
        return _invalid("replyQuote must be {start, end} with 0 <= start < end")
    wyr_seq: int | None = None
    if body.wyrSeq is not None:
        if (
            isinstance(body.wyrSeq, bool)
            or not isinstance(body.wyrSeq, int)
            or not (1 <= body.wyrSeq <= _SQLITE_MAX_INTEGER)
        ):
            return _invalid("wyrSeq must be an integer >= 1")
        wyr_seq = body.wyrSeq

    store: LiveChatStore = request.app.state.livechat_store
    notifier: LiveChatNotifier = request.app.state.livechat_notifier
    hooks: list[MessageHook] = request.app.state.livechat_message_hooks
    background: ContainedTaskGroup = request.app.state.background_tasks
    secret: bytes = request.app.state.livechat_secret
    now = time.time()

    def _create() -> tuple[MessageRow, bool]:
        return store.create_message(
            client_id=body.clientId,
            sender=sender,
            device_id=body.deviceId,
            by_email=auth.email or None,
            text=text,
            attachment_ids=body.attachmentIds,
            reply_to_seq=reply_to_seq,
            reply_quote=reply_quote,
            wyr_anchor_seq=wyr_seq,
            now=now,
        )

    try:
        message, created = await anyio.to_thread.run_sync(_create)
    except UnusableAttachmentError as exc:
        return _invalid(f"attachment {exc.attachment_id} is unknown, already used, or failed")
    except WyrRoundNotFoundError:
        return JSONResponse(status_code=404, content={"error": "not_found"})

    if created:
        notifier.publish()
        for hook in hooks:
            # The contained group accepts positional arguments, not the
            # broader `Awaitable`-returning `MessageHook` shape the frozen spec
            # gives `livechat_message_hooks` — a tiny wrapper coroutine bridges
            # the two (default arg captures THIS iteration's `hook`, not the
            # loop variable at completion time).
            async def _dispatch(h: MessageHook = hook) -> None:
                await h(message)

            background.spawn("livechat-push-dispatch", _dispatch)

    signer = MediaSigner.for_auth(secret, auth)
    return JSONResponse(
        status_code=201 if created else 200,
        content={"message": message_json(message, signer)},
    )


class SendCanvasMessageIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    clientId: str
    sender: str
    deviceId: str


@router.post("/messages/canvas", response_model=None)
async def send_canvas_message(body: SendCanvasMessageIn, request: Request) -> JSONResponse:
    """A blank drawing surface in the thread (the header's ... menu). Same envelope and hooks
    as an ordinary send; it simply carries no text or attachments."""
    auth = await require_server_token(request)

    if not (8 <= len(body.clientId) <= 64):
        return _invalid("clientId must be 8-64 characters")
    if not (8 <= len(body.deviceId) <= 64):
        return _invalid("deviceId must be 8-64 characters")
    sender = body.sender.strip()
    if not _valid_sender(sender):
        return _invalid("sender must be 1-32 characters with no control characters")

    store: LiveChatStore = request.app.state.livechat_store
    notifier: LiveChatNotifier = request.app.state.livechat_notifier
    hooks: list[MessageHook] = request.app.state.livechat_message_hooks
    background: ContainedTaskGroup = request.app.state.background_tasks
    secret: bytes = request.app.state.livechat_secret
    now = time.time()

    message, created = await anyio.to_thread.run_sync(
        lambda: store.create_canvas_message(
            client_id=body.clientId,
            sender=sender,
            device_id=body.deviceId,
            by_email=auth.email or None,
            now=now,
        )
    )

    if created:
        notifier.publish()
        for hook in hooks:

            async def _dispatch(h: MessageHook = hook) -> None:
                await h(message)

            background.spawn("livechat-push-dispatch", _dispatch)

    signer = MediaSigner.for_auth(secret, auth)
    return JSONResponse(
        status_code=201 if created else 200,
        content={"message": message_json(message, signer)},
    )


class SendViewOnceMessageIn(BaseModel):
    clientId: str
    sender: str
    deviceId: str
    attachmentId: str
    durationS: int | None = None
    tease: StrictBool = False
    # TRANSITIONAL — REMOVE after 2026-10-27 (decisions/00172). A tab loaded before the
    # spotlight -> tease rename still sends the old key; without this, pydantic would
    # silently drop it and the photo would go out with Tease OFF (the full picture visible).
    spotlight: StrictBool | None = None
    replyToSeq: Any = None
    replyQuote: Any = None


class OpenViewOnceIn(BaseModel):
    claimId: str
    sender: str


@router.post("/messages/view-once", response_model=None)
async def send_view_once_message(body: SendViewOnceMessageIn, request: Request) -> JSONResponse:
    auth = await require_server_token(request)

    if not (8 <= len(body.clientId) <= 64):
        return _invalid("clientId must be 8-64 characters")
    if not (8 <= len(body.deviceId) <= 64):
        return _invalid("deviceId must be 8-64 characters")
    sender = body.sender.strip()
    if not _valid_sender(sender):
        return _invalid("sender must be 1-32 characters with no control characters")
    if not _ATTACHMENT_ID_RE.match(body.attachmentId):
        return _invalid("attachmentId must be a 32-character hex string")
    if isinstance(body.durationS, bool) or body.durationS not in (None, 2, 5, 30):
        return _invalid("durationS must be 2, 5, 30, or null")

    reply_to_seq: int | None = None
    if body.replyToSeq is not None:
        if (
            isinstance(body.replyToSeq, bool)
            or not isinstance(body.replyToSeq, int)
            or not (1 <= body.replyToSeq <= _SQLITE_MAX_INTEGER)
        ):
            return _invalid("replyToSeq must be an integer >= 1")
        reply_to_seq = body.replyToSeq
    reply_quote = _parse_reply_quote(body.replyQuote)
    if "replyQuote" in body.model_fields_set and reply_quote is None:
        return _invalid("replyQuote must be {start, end} with 0 <= start < end")

    store: LiveChatStore = request.app.state.livechat_store
    notifier: LiveChatNotifier = request.app.state.livechat_notifier
    hooks: list[MessageHook] = request.app.state.livechat_message_hooks
    background: ContainedTaskGroup = request.app.state.background_tasks
    secret: bytes = request.app.state.livechat_secret
    now = time.time()

    def _create() -> tuple[MessageRow, bool]:
        return store.create_view_once_message(
            client_id=body.clientId,
            sender=sender,
            device_id=body.deviceId,
            by_email=auth.email or None,
            attachment_id=body.attachmentId,
            duration_s=body.durationS,
            tease=body.tease or body.spotlight is True,
            reply_to_seq=reply_to_seq,
            reply_quote=reply_quote,
            now=now,
        )

    try:
        message, created = await anyio.to_thread.run_sync(_create)
    except AttachmentNotReadyError:
        return JSONResponse(status_code=422, content={"error": "not_ready"})
    except UnusableAttachmentError as exc:
        return _invalid(
            f"attachment {exc.attachment_id} is unknown, already used, or invalid for view-once"
        )

    if created:
        notifier.publish()
        for hook in hooks:

            async def _dispatch(h: MessageHook = hook) -> None:
                await h(message)

            background.spawn("livechat-push-dispatch", _dispatch)

    signer = MediaSigner.for_auth(secret, auth)
    return JSONResponse(
        status_code=201 if created else 200,
        content={"message": message_json(message, signer)},
    )


@router.post("/messages/{seq}/view-once/open", response_model=None)
async def open_view_once(seq: int, body: OpenViewOnceIn, request: Request) -> JSONResponse:
    auth = await require_server_token(request)
    if not (0 < seq <= _SQLITE_MAX_INTEGER):
        return JSONResponse(status_code=404, content={"error": "not_found"})

    if not _CLAIM_ID_RE.match(body.claimId):
        return _invalid("claimId must be 32 lowercase hex characters")
    sender = body.sender.strip()
    if not _valid_sender(sender):
        return _invalid("sender must be 1-32 characters with no control characters")

    store: LiveChatStore = request.app.state.livechat_store
    now = time.time()

    outcome, msg, att = await anyio.to_thread.run_sync(
        lambda: store.claim_view_once(
            seq=seq,
            claim_id=body.claimId,
            email=auth.email or "",
            sender=sender,
            now=now,
        )
    )
    if outcome == "not_found":
        return JSONResponse(status_code=404, content={"error": "not_found"})
    if outcome == "own_message":
        return JSONResponse(status_code=403, content={"error": "own_message"})
    if outcome == "already_opened":
        return JSONResponse(status_code=409, content={"error": "already_opened"})

    assert msg is not None and att is not None
    duration_s = None if msg.view_once_s == 0 else msg.view_once_s
    return JSONResponse(
        status_code=200,
        content={
            "durationS": duration_s,
            "tease": bool(msg.view_tease),
            LEGACY_TEASE_WIRE_KEY: bool(msg.view_tease),
            "kind": att.kind,
            "mime": att.mime,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.get("/messages/{seq}/view-once/content", response_model=None)
async def get_view_once_content(seq: int, request: Request) -> Response:
    auth = await require_server_token(request)
    if not (0 < seq <= _SQLITE_MAX_INTEGER):
        raise HTTPException(status_code=404, detail={"error": "not_found"})
    claim_id = request.headers.get("X-Wixy-View-Claim")
    if not claim_id or not _CLAIM_ID_RE.match(claim_id):
        raise HTTPException(status_code=403, detail={"error": "forbidden"})

    store: LiveChatStore = request.app.state.livechat_store
    paths: ProjectPaths = request.app.state.paths
    now = time.time()
    outcome, msg, att = await anyio.to_thread.run_sync(
        lambda: store.get_view_once_content_info(
            seq=seq, claim_id=claim_id, email=auth.email or "", now=now
        )
    )
    if outcome == "not_found":
        raise HTTPException(status_code=404, detail={"error": "not_found"})
    if outcome == "forbidden":
        raise HTTPException(status_code=403, detail={"error": "forbidden"})
    if outcome == "expired":
        return JSONResponse(status_code=410, content={"error": "expired"})

    assert att is not None
    rendition = "full" if att.kind == "photo" else "play"
    if att.view_once_renditions is None or rendition not in att.view_once_renditions:
        raise HTTPException(status_code=404, detail={"error": "not_found"})
    path = await anyio.to_thread.run_sync(lambda: _resolve_rendition_path(paths, att.id, rendition))
    if path is None or not path.is_file():
        raise HTTPException(status_code=404, detail={"error": "not_found"})

    media_type = _MEDIA_TYPE_BY_SUFFIX.get(path.suffix, "application/octet-stream")
    notifier: LiveChatNotifier = request.app.state.livechat_notifier
    background: ContainedTaskGroup = request.app.state.background_tasks

    async def _content_stream() -> AsyncIterator[bytes]:
        completed = False
        try:
            async with await anyio.open_file(path, "rb") as f:
                while True:
                    chunk = await f.read(16 * 1024)
                    if not chunk:
                        break
                    yield chunk
            completed = True
        finally:
            if completed:

                async def _erase() -> None:
                    attachment_ids, _ = await anyio.to_thread.run_sync(
                        lambda: store.delete_message_for_scrub(seq=seq, now=time.time())
                    )
                    commit_returned_at = time.monotonic()
                    await _finish_committed_erasure(
                        store=store,
                        paths=paths,
                        notifier=notifier,
                        attachment_ids=attachment_ids,
                        upload_ids=[],
                        wipe_token=None,
                        deadline_at=commit_returned_at + _DELETE_SCRUB_DEADLINE_S,
                    )

                background.spawn("livechat-view-once-erase", _erase)

    return StreamingResponse(
        _content_stream(),
        media_type=media_type,
        headers={
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.put("/messages/{seq}/reactions", response_model=None)
async def set_reaction(seq: int, body: SetReactionIn, request: Request) -> JSONResponse:
    """Set one reactor's emoji on a message to present or absent (desired state, not a
    toggle, so a retry after a dropped response cannot flip it back). Reuses the
    `message_updated` event; a request that changes nothing writes no event."""
    auth = await require_server_token(request)

    if not is_allowed_reaction(body.emoji):
        return _invalid("emoji is not one of the allowed reactions")
    sender = body.sender.strip()
    if not _valid_sender(sender):
        return _invalid("sender must be 1-32 characters with no control characters")
    if not (0 < seq <= _SQLITE_MAX_INTEGER):
        return JSONResponse(status_code=404, content={"error": "not_found"})

    store: LiveChatStore = request.app.state.livechat_store
    notifier: LiveChatNotifier = request.app.state.livechat_notifier
    secret: bytes = request.app.state.livechat_secret

    def _set() -> tuple[MessageRow, bool]:
        return store.set_reaction(
            seq=seq,
            sender=sender,
            by_email=auth.email or None,
            emoji=body.emoji,
            reacted=body.reacted,
            now=time.time(),
        )

    try:
        message, changed = await anyio.to_thread.run_sync(_set)
    except MessageNotFoundError:
        return JSONResponse(status_code=404, content={"error": "not_found"})

    if changed:
        notifier.publish()
    signer = MediaSigner.for_auth(secret, auth)
    return JSONResponse(status_code=200, content={"message": message_json(message, signer)})


@router.delete("/messages/{seq}", response_model=None)
async def delete_message(seq: int, request: Request) -> Response:
    await require_server_token(request)
    if not (0 < seq <= _SQLITE_MAX_INTEGER):
        return Response(status_code=204)  # no such message can exist; the delete is idempotent
    store: LiveChatStore = request.app.state.livechat_store
    paths: ProjectPaths = request.app.state.paths
    notifier: LiveChatNotifier = request.app.state.livechat_notifier

    attachment_ids, _pending_token = await anyio.to_thread.run_sync(
        lambda: store.delete_message_for_scrub(seq=seq, now=time.time())
    )
    # A live voice note being recorded and heard (spec/server-chat/07 §6.1): stop its decoder and
    # tell its listeners it is over, before the erasure removes its files.
    live_hub: LiveVoiceHub = request.app.state.livechat_live_voice
    live_hub.deleted(attachment_ids)
    commit_returned_at = time.monotonic()
    return await _finish_committed_erasure(
        store=store,
        paths=paths,
        notifier=notifier,
        attachment_ids=attachment_ids,
        upload_ids=[],
        wipe_token=None,
        deadline_at=commit_returned_at + _DELETE_SCRUB_DEADLINE_S,
    )


@router.post("/wipe", response_model=None)
async def wipe_chat(body: WipeChatIn, request: Request) -> Response:
    await require_server_token(request)
    store: LiveChatStore = request.app.state.livechat_store
    paths: ProjectPaths = request.app.state.paths
    notifier: LiveChatNotifier = request.app.state.livechat_notifier

    attachment_ids, upload_ids, _pending_token, wipe_token = await anyio.to_thread.run_sync(
        lambda: store.wipe_for_scrub(now=time.time())
    )
    live_hub: LiveVoiceHub = request.app.state.livechat_live_voice
    live_hub.deleted(attachment_ids)
    commit_returned_at = time.monotonic()
    return await _finish_committed_erasure(
        store=store,
        paths=paths,
        notifier=notifier,
        attachment_ids=attachment_ids,
        upload_ids=upload_ids,
        wipe_token=wipe_token,
        deadline_at=commit_returned_at + _DELETE_SCRUB_DEADLINE_S,
    )


# ---------------------------------------------------------------------------
# Live drawing — the pen tool (spec/server-chat/07-live-drawing.md).
#
# Persisted state (create/append/delete) rides the EXISTING event machinery: every
# change appends one `message_updated` row for the anchor, exactly as a reaction does.
# The Message JSON carries only a summary (`drawings: [{id, rev}]`); a client fetches
# bodies with GET /messages/{seq}/drawings when it sees a summary entry it lacks or a
# newer `rev`. In-progress strokes are a SEPARATE, deliberately lossy channel that never
# touches the database (`drawing_broker.py`) — see `_stream_events` below for how the
# two are interleaved on one connection.
# ---------------------------------------------------------------------------


class CreateDrawingStrokeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    strokeId: str
    color: str
    width: int
    points: list[list[StrictInt]]


class CreateDrawingIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    clientId: str
    anchorSeq: int
    columnWidth: float
    sender: str
    deviceId: str
    stroke: CreateDrawingStrokeIn


class AppendDrawingStrokeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    strokeId: str
    color: str
    width: int
    points: list[list[StrictInt]]


class GiftOpenIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    seq: StrictInt = Field(ge=1, le=MAX_LIVE_ANCHOR_SEQ)


class LiveDrawingIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    drawingClientId: str
    anchorSeq: int
    columnWidth: float
    strokeId: str
    batch: int
    color: str
    width: int
    points: list[list[StrictInt]] = Field(default_factory=list)
    cancel: StrictBool = False


def _validate_drawing_points(
    points: list[list[int]], *, x_upper_bound: float, min_count: int, max_count: int
) -> str | None:
    """spec §3: bounds are checked after the CLIENT's own simplification (Ramer-Douglas-
    Peucker) — the server only re-checks the result is sane, never re-simplifies."""
    if not (min_count <= len(points) <= max_count):
        return f"points must have {min_count}-{max_count} pairs"
    for point in points:
        if len(point) != 2:
            return "each point must be an [x, y] pair"
        x, y = point
        if not (MIN_POINT_X <= x <= x_upper_bound):
            return "a point's x is out of bounds for this column width"
        if not (-MAX_POINT_Y_ABS <= y <= MAX_POINT_Y_ABS):
            return "a point's y is out of bounds"
    return None


@router.post("/drawings", response_model=None)
async def create_drawing(body: CreateDrawingIn, request: Request) -> JSONResponse:
    auth = await require_server_token(request)

    if not (8 <= len(body.clientId) <= 64):
        return _invalid("clientId must be 8-64 characters")
    if not (8 <= len(body.deviceId) <= 64):
        return _invalid("deviceId must be 8-64 characters")
    sender = body.sender.strip()
    if not _valid_sender(sender):
        return _invalid("sender must be 1-32 characters with no control characters")
    if not (0 < body.anchorSeq <= _SQLITE_MAX_INTEGER):
        return JSONResponse(status_code=404, content={"error": "not_found"})
    if not (MIN_COLUMN_WIDTH <= body.columnWidth <= MAX_COLUMN_WIDTH):
        return _invalid(f"columnWidth must be {MIN_COLUMN_WIDTH:.0f}-{MAX_COLUMN_WIDTH:.0f}")
    if not (8 <= len(body.stroke.strokeId) <= 64):
        return _invalid("strokeId must be 8-64 characters")
    if not is_allowed_drawing_color(body.stroke.color):
        return _invalid("color is not one of the allowed drawing colours")
    if not is_allowed_drawing_width(body.stroke.width):
        return _invalid("width is not one of the allowed drawing widths")
    points_error = _validate_drawing_points(
        body.stroke.points,
        x_upper_bound=body.columnWidth + MAX_POINT_X_PAD,
        min_count=MIN_POINTS_PER_STROKE,
        max_count=MAX_POINTS_PER_STROKE,
    )
    if points_error is not None:
        return _invalid(points_error)

    store: LiveChatStore = request.app.state.livechat_store
    notifier: LiveChatNotifier = request.app.state.livechat_notifier
    now = time.time()

    def _create() -> tuple[DrawingRow, bool]:
        return store.create_drawing(
            client_id=body.clientId,
            anchor_seq=body.anchorSeq,
            column_width=body.columnWidth,
            sender=sender,
            device_id=body.deviceId,
            by_email=auth.email or None,
            stroke_id=body.stroke.strokeId,
            color=body.stroke.color,
            width=body.stroke.width,
            points=[(p[0], p[1]) for p in body.stroke.points],
            now=now,
        )

    try:
        drawing, created = await anyio.to_thread.run_sync(_create)
    except DrawingAnchorNotFoundError:
        return JSONResponse(status_code=404, content={"error": "not_found"})
    except DrawingLimitExceededError:
        return JSONResponse(status_code=409, content={"error": "full"})

    if created:
        notifier.publish()
    return JSONResponse(
        status_code=201 if created else 200,
        content={"id": drawing.id, "rev": drawing.rev},
    )


@router.post("/drawings/{drawing_id}/strokes", response_model=None)
async def append_drawing_stroke(
    drawing_id: int, body: AppendDrawingStrokeIn, request: Request
) -> JSONResponse:
    await require_server_token(request)
    if not (0 < drawing_id <= _SQLITE_MAX_INTEGER):
        return JSONResponse(status_code=404, content={"error": "not_found"})

    if not (8 <= len(body.strokeId) <= 64):
        return _invalid("strokeId must be 8-64 characters")
    if not is_allowed_drawing_color(body.color):
        return _invalid("color is not one of the allowed drawing colours")
    if not is_allowed_drawing_width(body.width):
        return _invalid("width is not one of the allowed drawing widths")
    # This route's body carries no columnWidth (spec §4), so the cheap pre-check here can
    # only apply the global maximum; the drawing's OWN stored width is applied inside
    # `store.append_stroke`, in the transaction that already reads the drawing (audit F7).
    points_error = _validate_drawing_points(
        body.points,
        x_upper_bound=MAX_COLUMN_WIDTH + MAX_POINT_X_PAD,
        min_count=MIN_POINTS_PER_STROKE,
        max_count=MAX_POINTS_PER_STROKE,
    )
    if points_error is not None:
        return _invalid(points_error)

    store: LiveChatStore = request.app.state.livechat_store
    notifier: LiveChatNotifier = request.app.state.livechat_notifier
    now = time.time()

    def _append() -> DrawingRow:
        return store.append_stroke(
            drawing_id=drawing_id,
            stroke_id=body.strokeId,
            color=body.color,
            width=body.width,
            points=[(p[0], p[1]) for p in body.points],
            now=now,
        )

    try:
        drawing = await anyio.to_thread.run_sync(_append)
    except DrawingNotFoundError:
        return JSONResponse(status_code=404, content={"error": "not_found"})
    except DrawingLimitExceededError:
        return JSONResponse(status_code=409, content={"error": "full"})
    except DrawingPointsOutOfBoundsError:
        return _invalid("a point's x is out of bounds for this drawing's column width")

    notifier.publish()
    return JSONResponse(status_code=200, content={"rev": drawing.rev})


@router.delete("/drawings/{drawing_id}", response_model=None)
async def delete_drawing(drawing_id: int, request: Request) -> Response:
    """Either person may delete any drawing (Inv 46's "Delete for everyone" pattern).

    Erasure, like `DELETE /messages/{seq}` (spec 07 §6, Inv 53): the delete and the "a WAL scrub
    is owed" marker commit together, then the scrub runs before the answer, so `204` means the
    strokes' bytes are gone from `server.db` and its WAL. `202 {"erasurePending": true}` means the
    delete committed and the background scrubber owes the rest (audit F4)."""
    await require_server_token(request)
    if not (0 < drawing_id <= _SQLITE_MAX_INTEGER):
        return Response(status_code=204)  # no such drawing can exist; deleting it is idempotent
    store: LiveChatStore = request.app.state.livechat_store
    paths: ProjectPaths = request.app.state.paths
    notifier: LiveChatNotifier = request.app.state.livechat_notifier

    await anyio.to_thread.run_sync(
        lambda: store.delete_drawing_for_scrub(drawing_id=drawing_id, now=time.time())
    )
    commit_returned_at = time.monotonic()
    return await _finish_committed_erasure(
        store=store,
        paths=paths,
        notifier=notifier,
        attachment_ids=[],
        upload_ids=[],
        wipe_token=None,
        deadline_at=commit_returned_at + _DELETE_SCRUB_DEADLINE_S,
    )


@router.get("/messages/{seq}/drawings", response_model=None)
async def get_message_drawings(seq: int, request: Request) -> JsonObject:
    await require_server_token(request)
    if not (0 < seq <= _SQLITE_MAX_INTEGER):
        return {"drawings": []}
    store: LiveChatStore = request.app.state.livechat_store
    drawings = await anyio.to_thread.run_sync(lambda: store.get_drawings_for_message(seq=seq))
    return {"drawings": [drawing_json(d) for d in drawings]}


# -- would-you-rather game (workspace 00045) -------------------------------------------------
#
# A round is anchored to a message (like a canvas), so it lives in the thread, streams via the
# ordinary `message_updated` events and erases with the message (Inv 54). Mutations answer with
# the viewer's filtered view; the other player's pick/guess never leaves the server before both
# press Reveal (`wyr_game.wyr_view_json`).


class MutualMove(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    sender: str
    deviceId: str
    seq: int | None
    answer: str | None
    title: str | None = None


@router.get("/mutual", response_model=None)
async def active_mutual(request: Request) -> JsonObject:
    auth = await require_server_token(request)
    store: LiveChatStore = request.app.state.livechat_store
    message = await anyio.to_thread.run_sync(store.active_mutual)
    signer = MediaSigner.for_auth(request.app.state.livechat_secret, auth)
    return {"message": message_json(message, signer) if message else None}


@router.post("/mutual", response_model=None)
async def mutual_move(request: Request, body: MutualMove) -> JSONResponse:
    auth = await require_server_token(request)
    sender = body.sender.strip()
    answer = body.answer.strip() if body.answer is not None else None
    title = (body.title or "").strip() or None
    if title is not None:
        if body.seq is not None:
            return _invalid("Only the person starting a reveal can set the title")
        if len(title) > 80 or _CONTROL_CHAR_RE.search(title) or has_unpaired_surrogate(title):
            return _invalid("Use up to 80 characters without control characters for the title")
    if not _valid_sender(sender) or not 8 <= len(body.deviceId) <= 64:
        return _invalid("Invalid player")
    if body.seq is not None and not 0 < body.seq <= _SQLITE_MAX_INTEGER:
        return _invalid("Invalid round")
    if answer is not None and (
        not 1 <= len(answer) <= 200
        or _CONTROL_CHAR_RE.search(answer) is not None
        or has_unpaired_surrogate(answer)
    ):
        return _invalid("Use 1–200 characters without control characters")
    store: LiveChatStore = request.app.state.livechat_store
    notifier: LiveChatNotifier = request.app.state.livechat_notifier
    player = (sender, body.deviceId, auth.email)
    try:
        seq = await anyio.to_thread.run_sync(
            lambda: store.mutual(player, answer=answer, seq=body.seq, title=title)
        )
    except MutualConflict:
        return JSONResponse(status_code=409, content={"error": "mutual_conflict"})
    notifier.publish()
    rows = await anyio.to_thread.run_sync(store.get_messages, [seq])
    signer = MediaSigner.for_auth(request.app.state.livechat_secret, auth)
    return JSONResponse(content={"message": message_json(rows[0], signer) if rows else None})


class CreateWyrIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    clientId: str
    sender: str
    deviceId: str


class WyrVoteIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sender: str
    vote: Literal["play", "skip"]


class WyrAnswerIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sender: str
    choice: Literal["a", "b"]
    guess: Literal["a", "b"]


class WyrRevealIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sender: str


def _wyr_error(exc: Exception) -> JSONResponse:
    if isinstance(exc, WyrRoundNotFoundError):
        return JSONResponse(status_code=404, content={"error": "not_found"})
    if isinstance(exc, WyrRoundFullError):
        return JSONResponse(status_code=409, content={"error": "full"})
    if isinstance(exc, WyrNotPlayerError):
        return JSONResponse(status_code=409, content={"error": "not_player"})
    if isinstance(exc, WyrBadStateError):
        return JSONResponse(status_code=409, content={"error": "bad_state"})
    raise exc


def _wyr_question_for(request: Request, question_id: str) -> WyrQuestion | None:
    questions: tuple[WyrQuestion, ...] = request.app.state.livechat_wyr_questions
    for q in questions:
        if q.id == question_id:
            return q
    return None


async def _wyr_view_response(
    request: Request, seq: int, viewer: str, viewer_email: str | None
) -> JSONResponse:
    store: LiveChatStore = request.app.state.livechat_store
    round_ = await anyio.to_thread.run_sync(lambda: store.get_wyr_round(anchor_seq=seq))
    if round_ is None:
        return JSONResponse(status_code=404, content={"error": "not_found"})
    question = _wyr_question_for(request, round_.question_id)
    return JSONResponse(
        status_code=200, content=wyr_view_json(round_, question, viewer, viewer_email)
    )


class WyrTopicsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The categories to play; `null` means every topic. An empty list is refused (no questions).
    topics: list[str] | None


def _wyr_topics_json(
    questions: tuple[WyrQuestion, ...], selected: frozenset[str] | None
) -> JsonObject:
    summary = topic_summary(questions)
    known = {category for category, _label, _count in summary}
    chosen = None if selected is None or not (selected & known) else selected & known
    return {
        "topics": [
            {
                "id": category,
                "label": label,
                "count": count,
                "selected": chosen is None or category in chosen,
            }
            for category, label, count in summary
        ],
        "all": chosen is None or len(chosen) == len(known),
    }


@router.get("/wyr/topics", response_model=None)
async def get_wyr_topics(request: Request) -> JsonObject:
    """The game's topics with how many questions each holds and which are being played. Declared
    before `/wyr/{seq}` so the literal path wins."""
    await require_server_token(request)
    store: LiveChatStore = request.app.state.livechat_store
    questions: tuple[WyrQuestion, ...] = request.app.state.livechat_wyr_questions
    selected = await anyio.to_thread.run_sync(store.wyr_selected_topics)
    return _wyr_topics_json(questions, selected)


@router.put("/wyr/topics", response_model=None)
async def put_wyr_topics(body: WyrTopicsIn, request: Request) -> JSONResponse:
    """Choose which topics the next rounds come from (either player's Next uses it)."""
    await require_server_token(request)
    store: LiveChatStore = request.app.state.livechat_store
    questions: tuple[WyrQuestion, ...] = request.app.state.livechat_wyr_questions
    known = {category for category, _label, _count in topic_summary(questions)}
    topics = body.topics
    if topics is not None:
        if not topics:
            return _invalid("choose at least one topic")
        if any(topic not in known for topic in topics):
            return _invalid("unknown topic")
        if set(topics) == known:
            topics = None
    await anyio.to_thread.run_sync(lambda: store.set_wyr_topics(topics))
    selected = await anyio.to_thread.run_sync(store.wyr_selected_topics)
    return JSONResponse(status_code=200, content=_wyr_topics_json(questions, selected))


@router.post("/wyr", response_model=None)
async def create_wyr_round(body: CreateWyrIn, request: Request) -> JSONResponse:
    """Start a round (the header's ... menu): picks a random unplayed question (preferring one
    whose pictures the pool already holds), supersedes any still-open round, and attaches the
    pictures — instantly from the pool, or by painting them in the background when the pool has
    none."""
    auth = await require_server_token(request)

    if not (8 <= len(body.clientId) <= 64):
        return _invalid("clientId must be 8-64 characters")
    if not (8 <= len(body.deviceId) <= 64):
        return _invalid("deviceId must be 8-64 characters")
    sender = body.sender.strip()
    if not _valid_sender(sender):
        return _invalid("sender must be 1-32 characters with no control characters")

    store: LiveChatStore = request.app.state.livechat_store
    notifier: LiveChatNotifier = request.app.state.livechat_notifier
    hooks: list[MessageHook] = request.app.state.livechat_message_hooks
    background: ContainedTaskGroup = request.app.state.background_tasks
    secret: bytes = request.app.state.livechat_secret
    paths: ProjectPaths = request.app.state.paths
    questions: tuple[WyrQuestion, ...] = request.app.state.livechat_wyr_questions
    generator: ComfyImageGenerator | None = request.app.state.livechat_wyr_image_generator
    pool: WyrPool | None = request.app.state.livechat_wyr_pool
    demand: WyrDemand = request.app.state.livechat_wyr_demand
    now = time.time()

    def _start() -> tuple[MessageRow, bool, WyrQuestion] | None:
        playable = questions_in_topics(questions, store.wyr_selected_topics())
        question, pooled = pick_round(store, playable, pool, random.Random())
        if question is None:
            return None
        try:
            message, created = store.create_wyr_round(
                client_id=body.clientId,
                sender=sender,
                device_id=body.deviceId,
                by_email=auth.email or None,
                question_id=question.id,
                images_pending=generator is not None,
                now=now,
            )
        except BaseException:
            # The round was never created (a busy database, a cancelled request): the reserved
            # pair is still good — give it back rather than strand it until the next sweep.
            if pooled is not None:
                assert pool is not None
                pool.restore(pooled)
            raise
        if pooled is not None:
            if not created:
                assert pool is not None
                pool.restore(pooled)  # a replayed request: nothing was consumed
            elif attach_pooled_images(
                store=store,
                paths=paths,
                pooled=pooled,
                anchor_seq=message.seq,
                by_email=auth.email or None,
            ):
                # The pictures are already attached: answer with the fresh message and no job.
                [message] = store.get_messages([message.seq])
                return message, created, question
        return message, created, question

    started = await anyio.to_thread.run_sync(_start)
    if started is None:
        return JSONResponse(status_code=503, content={"error": "game_unavailable"})
    message, created, question = started

    if created:
        notifier.publish()
        for hook in hooks:

            async def _dispatch(h: MessageHook = hook) -> None:
                await h(message)

            background.spawn("livechat-push-dispatch", _dispatch)
        # Pictures still owed (no pool pair was attached): the on-demand job paints them.
        if generator is not None and not message.attachments:
            by_email = auth.email or None

            limiter = wyr_image_limiter(request.app.state)
            demand.count += 1

            async def _paint() -> None:
                def _run() -> bool:
                    return generate_round_images(
                        store=store,
                        paths=paths,
                        generator=generator,
                        question=question,
                        anchor_seq=message.seq,
                        by_email=by_email,
                        publish=lambda: anyio.from_thread.run_sync(notifier.publish),
                    )

                # One picture job at a time: ComfyUI renders serially anyway, and a waiting
                # job is a parked coroutine, not a held thread of the shared worker pool.
                try:
                    await anyio.to_thread.run_sync(_run, limiter=limiter)
                finally:
                    demand.count -= 1

            background.spawn("livechat-wyr-images", _paint)

    signer = MediaSigner.for_auth(secret, auth)
    return JSONResponse(
        status_code=201 if created else 200,
        content={"message": message_json(message, signer)},
    )


@router.get("/wyr/{seq}", response_model=None)
async def get_wyr_round(seq: int, request: Request) -> JSONResponse:
    """The viewer-filtered round body. `?as=<sender>` names who is looking (the chat's trust
    model: a display name, like every other route here)."""
    auth = await require_server_token(request)
    viewer = request.query_params.get("as", "").strip()
    if viewer and not _valid_sender(viewer):
        return _invalid("as must be 1-32 characters with no control characters")
    if not (0 < seq <= _SQLITE_MAX_INTEGER):
        return JSONResponse(status_code=404, content={"error": "not_found"})
    return await _wyr_view_response(request, seq, viewer, auth.email or None)


async def _wyr_mutation(
    request: Request,
    seq: int,
    sender_raw: str,
    action: Callable[..., object],
    *,
    store_clock_after_lock: bool = False,
) -> JSONResponse:
    auth = await require_server_token(request)
    sender = sender_raw.strip()
    if not _valid_sender(sender):
        return _invalid("sender must be 1-32 characters with no control characters")
    if not (0 < seq <= _SQLITE_MAX_INTEGER):
        return JSONResponse(status_code=404, content={"error": "not_found"})
    store: LiveChatStore = request.app.state.livechat_store
    notifier: LiveChatNotifier = request.app.state.livechat_notifier
    key = reactor_key(sender)
    email = auth.email or None
    try:
        if store_clock_after_lock:
            await anyio.to_thread.run_sync(lambda: action(store, key, sender, email))
        else:
            now = time.time()
            await anyio.to_thread.run_sync(lambda: action(store, key, sender, email, now))
    except (
        WyrRoundNotFoundError,
        WyrRoundFullError,
        WyrNotPlayerError,
        WyrBadStateError,
    ) as exc:
        return _wyr_error(exc)
    notifier.publish()
    return await _wyr_view_response(request, seq, sender, email)


@router.post("/wyr/{seq}/vote", response_model=None)
async def vote_wyr_round(seq: int, body: WyrVoteIn, request: Request) -> JSONResponse:
    return await _wyr_mutation(
        request,
        seq,
        body.sender,
        lambda store, key, name, email, now: store.vote_wyr(
            anchor_seq=seq,
            voter_key=key,
            voter_name=name,
            voter_email=email,
            vote=body.vote,
            now=now,
        ),
    )


@router.post("/wyr/{seq}/answer", response_model=None)
async def answer_wyr_round(seq: int, body: WyrAnswerIn, request: Request) -> JSONResponse:
    return await _wyr_mutation(
        request,
        seq,
        body.sender,
        lambda store, key, name, email, now: store.answer_wyr(
            anchor_seq=seq,
            player_key=key,
            player_email=email,
            choice=body.choice,
            guess=body.guess,
            now=now,
        ),
    )


@router.post("/wyr/{seq}/reveal", response_model=None)
async def reveal_wyr_round(seq: int, body: WyrRevealIn, request: Request) -> JSONResponse:
    return await _wyr_mutation(
        request,
        seq,
        body.sender,
        lambda store, key, name, email: store.reveal_wyr(
            anchor_seq=seq, player_key=key, player_email=email
        ),
        store_clock_after_lock=True,
    )


_drawing_live_limiter = SlidingWindowRateLimiter(
    max_events=MAX_LIVE_BATCHES_PER_SECOND, window_s=1.0
)


def _live_relay_budget_key(request: Request, auth: ServerAuth) -> str:
    """Whose 30-batches-a-second budget a live POST spends (spec 07 §4: "per device").

    It is the AUTHENTICATED identity, never anything in the body: a token holder chooses every
    body field, so a budget keyed by `drawingClientId` is reset by inventing a new id per
    request, and its table then grows by one key per request (audit F1). A device-bound token
    spends its grant's budget (re-unlocking with the grant cannot reset it); a PIN-unlocked token
    spends its own, and a fresh one costs a PIN entry. Two people drawing at once are two
    tokens, so neither throttles the other. The token is hashed so the table never keeps a
    usable credential."""
    if auth.grant_id is not None:
        return f"grant:{auth.grant_id}"
    token = request.headers.get(SERVER_TOKEN_HEADER, "")
    return "token:" + hashlib.sha256(token.encode("utf-8")).hexdigest()


@router.post("/gift/open", response_model=None)
async def post_gift_open(body: GiftOpenIn, request: Request) -> JSONResponse:
    """A best-effort cue for an already visible gift. No message lookup or retained state."""
    auth = await require_server_token(request)
    limiter: SlidingWindowRateLimiter = request.app.state.livechat_gift_limiter
    retry_after = limiter.hit(_live_relay_budget_key(request, auth))
    if retry_after is not None:
        seconds = max(1, math.ceil(retry_after))
        return JSONResponse(
            status_code=429,
            content={"error": "rate_limited", "retryAfterS": seconds},
            headers={"Retry-After": str(seconds)},
        )

    broker: DrawingBroker = request.app.state.livechat_drawing_broker
    broker.publish({"seq": body.seq}, "gift_open")
    return JSONResponse(content={"ok": True})


@router.post("/drawings/live", response_model=None)
async def post_drawing_live(body: LiveDrawingIn, request: Request) -> JSONResponse:
    """Relays an in-progress stroke's latest points to EVERY open stream (the drawer's own
    other tabs included; the client ignores frames for a drawing it is drawing), without
    ever touching the database, a file, or a log line (spec §4 — live points are chat
    content, so Inv 40/46 apply). `POST /drawings/live` requires the token like every
    other route, and revocation/lock behaviour is unchanged: the relay rides the same
    stream connections those already gate."""
    auth = await require_server_token(request)

    limiter: SlidingWindowRateLimiter = getattr(
        request.app.state, "livechat_drawing_live_limiter", _drawing_live_limiter
    )
    retry_after = limiter.hit(_live_relay_budget_key(request, auth))
    if retry_after is not None:
        seconds = max(1, math.ceil(retry_after))
        return JSONResponse(
            status_code=429,
            content={"error": "rate_limited", "retryAfterS": seconds},
            headers={"Retry-After": str(seconds)},
        )

    # Every field below is copied verbatim into up to 64 queued frames per open stream, so each
    # one is bounded like its create/append twin (audit F3): ids 8-64 characters, anchorSeq a
    # real message seq, batch a sane counter.
    if not (8 <= len(body.drawingClientId) <= 64):
        return _invalid("drawingClientId must be 8-64 characters")
    if not (8 <= len(body.strokeId) <= 64):
        return _invalid("strokeId must be 8-64 characters")
    if not (1 <= body.anchorSeq <= MAX_LIVE_ANCHOR_SEQ):
        return _invalid("anchorSeq must be a message seq")
    if not (0 <= body.batch <= MAX_LIVE_BATCH_INDEX):
        return _invalid(f"batch must be 0-{MAX_LIVE_BATCH_INDEX}")
    if not (MIN_COLUMN_WIDTH <= body.columnWidth <= MAX_COLUMN_WIDTH):
        return _invalid(f"columnWidth must be {MIN_COLUMN_WIDTH:.0f}-{MAX_COLUMN_WIDTH:.0f}")
    if not body.cancel:
        if not is_allowed_drawing_color(body.color):
            return _invalid("color is not one of the allowed drawing colours")
        if not is_allowed_drawing_width(body.width):
            return _invalid("width is not one of the allowed drawing widths")
        points_error = _validate_drawing_points(
            body.points,
            x_upper_bound=body.columnWidth + MAX_POINT_X_PAD,
            min_count=1,
            max_count=MAX_LIVE_POINTS_PER_BATCH,
        )
        if points_error is not None:
            return _invalid(points_error)

    broker: DrawingBroker = request.app.state.livechat_drawing_broker
    frame: JsonObject = {
        "drawingClientId": body.drawingClientId,
        "anchorSeq": body.anchorSeq,
        "columnWidth": body.columnWidth,
        "strokeId": body.strokeId,
        "batch": body.batch,
        "color": body.color,
        "width": body.width,
        "points": [list(p) for p in body.points],
        "cancel": body.cancel,
    }
    broker.publish(frame)
    return JSONResponse(status_code=200, content={"ok": True})


# ---------------------------------------------------------------------------
# GET /stream (§5.4, §3's SSE loop) — SSE over fetch(), not EventSource/WebSocket.
# ---------------------------------------------------------------------------


def _format_sse(event: str, data: JsonObject, *, event_id: int | None = None) -> str:
    lines: list[str] = []
    if event_id is not None:
        lines.append(f"id: {event_id}")
    lines.append(f"event: {event}")
    lines.append(f"data: {json.dumps(data)}")
    return "\n".join(lines) + "\n\n"


async def _stream_events(
    store: LiveChatStore,
    notifier: LiveChatNotifier,
    secret: bytes,
    auth: ServerAuth,
    after: int,
    live_queue: LiveDrawingQueue | None = None,
    voice_after: int | None = None,
) -> AsyncGenerator[str]:
    """§3's per-connection loop. Typed as the more specific `AsyncGenerator` (not
    just `AsyncIterator`) so a test can drive this directly and `.aclose()` it —
    same reasoning as `routes_chat.py::_stream_events`'s own note.

    `live_queue` (spec/server-chat/07-live-drawing.md §4) is this connection's own
    in-progress-drawing relay, entirely separate from `notifier`/`events_after`: it
    never advances `cursor` and never touches the database. Draining it happens FIRST
    on every tick, before the persisted-event work below, so a live frame's latency
    is never held up by a coalescing pass over unrelated messages. Defaults to a
    fresh, unregistered queue (never receives anything) so every EXISTING caller of
    this function — this file's own `stream()` route aside — keeps working unchanged;
    only `stream()` passes the broker-registered one that can actually receive frames."""
    cursor = after
    voice_scope = _voice_scope(secret, auth)
    last_ping = anyio.current_time()
    grant_id = auth.grant_id
    queue = live_queue if live_queue is not None else LiveDrawingQueue()

    while True:
        # Capture BOTH wake-up events before the checks, the queue drain and every awaited read
        # below (audit F2). `queue.push` and `notifier.publish` each swap in a fresh event and set
        # the old one, so an event read only at the wait, after the grant check and `events_after`
        # have yielded to the loop, is already the fresh unset one: a frame pushed in that gap
        # would sit in the queue for the whole 2 s timeout. Captured here, the old event is the
        # one that gets set, and the wait below returns at once.
        wake_events = (notifier.current_event, queue.event)

        if auth.exp <= time.time():
            # §6 R6: reaching the token's expiresAt locks. §5.4: "the token
            # expired mid-stream; the server closes after it."
            yield _format_sse("locked", {})
            return

        if grant_id is not None:
            # §9 (audit F4): a bound stream re-checks grant liveness on this same loop tick
            # (at most every `_NOTIFIER_WAIT_S`), so a revoked grant ends the connection within
            # about 2s — not just at the next fresh request.
            live = await anyio.to_thread.run_sync(
                lambda: store.is_device_grant_live(
                    grant_id=grant_id,
                    email=auth.email,
                    now=time.time(),
                    max_idle_s=GRANT_IDLE_EXPIRY_S,
                )
            )
            if not live:
                yield _format_sse("locked", {})
                return

        # Live frames go out only AFTER the expiry and grant checks above (audit F6): spec 07 §4
        # says the grant check, token expiry and `locked` apply unchanged to the relay, and the
        # persisted path below also checks before it emits.
        for live_frame in queue.drain_frames():
            yield _format_sse(live_frame.event, live_frame.data)

        if anyio.current_time() - last_ping >= _PING_INTERVAL_S:
            last_ping = anyio.current_time()
            yield ": ping\n\n"

        # Only clients with an inbox snapshot opt in. No SSE id, shared event,
        # sender notification or message update is produced by a read.
        if voice_after is not None:
            markers = await anyio.to_thread.run_sync(
                store.voice_heard_after, voice_scope, voice_after
            )
            if markers:
                voice_after = markers[-1][0]
                yield _format_sse(
                    "voice_heard", {"cursor": voice_after, "ids": [item[1] for item in markers]}
                )
                if len(markers) == 256:
                    continue

        events = await anyio.to_thread.run_sync(store.events_after, cursor)

        if not events:
            # §3 step 3: the 2 s re-check is what covers a sibling process's
            # write during a blue/green overlap (`notifier` only wakes THIS
            # process's own waiters — see notifier.py's own docstring). Racing
            # `live_queue`'s own event alongside it (spec 07 §4: "The stream loop waits
            # on the notifier OR its queue") means a live drawing frame is drained on
            # the very next tick rather than waiting out the rest of this timeout.
            await wait_on_any(wake_events, timeout_s=_NOTIFIER_WAIT_S)
            continue

        # Forward progress first, regardless of what's emitted below — an event
        # whose message somehow can't be loaded must still never be re-fetched
        # forever.
        cursor = max(event.event_seq for event in events)

        # Coalesce message events only within the region between wipes. A wipe
        # is an ordering boundary: a later message in this batch must be sent
        # after the wipe so clients never clear newer content or regress their
        # event cursor.
        batches: list[dict[int, list[EventRow]] | EventRow] = []
        groups: dict[int, list[EventRow]] = {}
        for event in events:
            if event.type == "wiped":
                if groups:
                    batches.append(groups)
                    groups = {}
                batches.append(event)
                continue
            message_seq = event.message_seq
            assert message_seq is not None  # every non-'wiped' event carries one
            if message_seq not in groups:
                groups[message_seq] = []
            groups[message_seq].append(event)
        if groups:
            batches.append(groups)

        signer = MediaSigner.for_auth(secret, auth)
        for batch in batches:
            if isinstance(batch, EventRow):
                yield _format_sse("wiped", {}, event_id=batch.event_seq)
                continue
            order = sorted(
                batch,
                key=lambda message_seq: max(event.event_seq for event in batch[message_seq]),
            )
            messages = await anyio.to_thread.run_sync(store.get_messages, order)
            by_seq = {message.seq: message for message in messages}
            for message_seq in order:
                group = batch[message_seq]
                message = by_seq.get(message_seq)
                event_id = max(e.event_seq for e in group)
                if message is None:
                    # A genuine delete emits 'message_deleted'; a stale
                    # message event whose row vanished is skipped.
                    if any(e.type == "message_deleted" for e in group):
                        yield _format_sse(
                            "message_deleted", {"seq": message_seq}, event_id=event_id
                        )
                    continue
                # Coalesce per message within this no-wipe region, carrying the
                # current full message JSON.
                event_type = (
                    "message" if any(e.type == "message" for e in group) else "message_updated"
                )
                yield _format_sse(event_type, message_json(message, signer), event_id=event_id)


@router.get("/stream")
async def stream(
    request: Request, after: int = 0, voiceAfter: int | None = None
) -> StreamingResponse:
    auth = await require_server_token(request)
    if voiceAfter is not None and not 0 <= voiceAfter <= _SQLITE_MAX_INTEGER:
        raise HTTPException(status_code=422, detail="invalid voice cursor")
    store: LiveChatStore = request.app.state.livechat_store
    notifier: LiveChatNotifier = request.app.state.livechat_notifier
    secret: bytes = request.app.state.livechat_secret
    broker: DrawingBroker = request.app.state.livechat_drawing_broker

    async def _events() -> AsyncIterator[str]:
        conn_id, live_queue = broker.register()
        try:
            async for payload in _stream_events(
                store, notifier, secret, auth, after, live_queue, voiceAfter
            ):
                yield payload
        finally:
            # Runs on client disconnect too: Starlette closes this generator
            # (`GeneratorExit`) when the response body finishes for any reason, which
            # this `try/finally` catches like any other cleanup.
            broker.unregister(conn_id)

    return StreamingResponse(
        _events(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


# ---------------------------------------------------------------------------
# GET /usage (§5.7).
# ---------------------------------------------------------------------------


@router.get("/usage", response_model=None)
async def usage(request: Request) -> JsonObject:
    await require_server_token(request)
    store: LiveChatStore = request.app.state.livechat_store
    settings: Settings = request.app.state.settings
    media_available: bool = request.app.state.livechat_media_available
    transcription: TranscriptionRuntime = request.app.state.livechat_transcription

    used_bytes = await anyio.to_thread.run_sync(store.media_bytes_used)
    quota_bytes = settings.server_media_quota_bytes
    return {
        "usedBytes": used_bytes,
        "quotaBytes": quota_bytes,
        "freeBytes": max(0, quota_bytes - used_bytes),
        "mediaAvailable": media_available,
        "erasurePending": await anyio.to_thread.run_sync(
            lambda: store.scrub_pending() or store.storage_cleanup_pending()
        ),
        "transcriptionAvailable": await transcription.available(),
    }


# ---------------------------------------------------------------------------
# POST /attachments/{id}/transcribe — opt-in voice-note transcription
# (spec/server-chat/05-voice-transcription.md). Asynchronous: Cloudflare cuts a proxied
# origin response at 100 s, and a long note can take longer than that.
# ---------------------------------------------------------------------------


@router.post("/attachments/{att_id}/transcribe", response_model=None)
async def transcribe_attachment(
    att_id: str,
    request: Request,
    retranscribe: bool = False,
) -> JSONResponse:
    auth = await require_server_token(request)
    store: LiveChatStore = request.app.state.livechat_store
    runtime: TranscriptionRuntime = request.app.state.livechat_transcription
    notifier: LiveChatNotifier = request.app.state.livechat_notifier
    background: ContainedTaskGroup = request.app.state.background_tasks

    retranscribe = retranscribe or request.query_params.get("force") in ("1", "true")

    def _not_found() -> JSONResponse:
        return JSONResponse(status_code=404, content={"error": "not_found"})

    def _stored(transcript: TranscriptRow | None, *, status_code: int) -> JSONResponse:
        return JSONResponse(
            status_code=status_code, content={"transcript": transcript_json(transcript)}
        )

    if not _ATTACHMENT_ID_RE.match(att_id):
        return _not_found()
    attachment = await anyio.to_thread.run_sync(store.get_attachment, att_id)
    if attachment is None or attachment.kind != "voice" or attachment.message_seq is None:
        return _not_found()
    if attachment.status == "live":
        return await _transcribe_live(request, auth.email, att_id)
    if attachment.status != "ready":
        return JSONResponse(status_code=409, content={"error": "not_ready"})

    def _pending() -> JSONResponse:
        return JSONResponse(status_code=202, content={"transcript": {"status": "pending"}})

    existing = attachment.transcript
    if existing is not None and existing.status == "done" and not retranscribe:
        return _stored(existing, status_code=200)  # reading a stored transcript needs no cmd
    if att_id in runtime.inflight:
        return _pending()  # single-flight: this process already has a job for the note

    if not await runtime.available():
        return JSONResponse(status_code=503, content={"error": "not_configured"})
    if att_id in runtime.inflight:  # a concurrent request claimed it while we probed
        return _pending()
    retry_after = runtime.rate_limiter.hit(auth.email)
    if retry_after is not None:
        seconds = max(1, math.ceil(retry_after))
        return JSONResponse(
            status_code=429,
            content={"error": "rate_limited", "retryAfterS": seconds},
            headers={"Retry-After": str(seconds)},
        )

    # Claim the note BEFORE the next await (nothing has been awaited since the check above), so a
    # concurrent request sees it in flight. A `pending` row with no claim here belongs to a job
    # that is gone (its outcome could not be recorded), so it is restarted rather than left
    # answering 202 forever.
    runtime.inflight.add(att_id)
    try:
        begin = await anyio.to_thread.run_sync(
            lambda: store.begin_transcript(
                att_id=att_id,
                now=time.time(),
                restart_pending=True,
                restart_done=retranscribe,
            )
        )
        if begin.state == "started":
            notifier.publish()  # the other device's spinner
            background.spawn("livechat-transcription", runtime.run_job, att_id)
            return _stored(begin.transcript, status_code=202)
    except BaseException:
        runtime.inflight.discard(att_id)
        raise
    runtime.inflight.discard(att_id)
    if begin.state == "done":
        return _stored(begin.transcript, status_code=200)
    return _not_found()  # "gone": deleted while we were deciding


async def _transcribe_live(request: Request, identity: str, att_id: str) -> JSONResponse:
    """`transcribe` on a voice note that is still being recorded (spec/server-chat/07 §3): the same
    opt-in, private-mode, rate-limited request, but the job is the live transcription loop, and the
    answer is always the live transcript shape `{"status":"live","text","tail"}` (202)."""
    store: LiveChatStore = request.app.state.livechat_store
    runtime: TranscriptionRuntime = request.app.state.livechat_transcription
    notifier: LiveChatNotifier = request.app.state.livechat_notifier
    hub: LiveVoiceHub = request.app.state.livechat_live_voice
    live = hub.transcriber
    assert live is not None

    def _live_shape(text: str) -> JSONResponse:
        return JSONResponse(
            status_code=202,
            content={"transcript": {"status": "live", "text": text, "tail": live_tail(att_id)}},
        )

    if att_id in live.active:
        current = await anyio.to_thread.run_sync(store.get_attachment, att_id)
        text = current.transcript.text if current is not None and current.transcript else None
        return _live_shape(text or "")  # single-flight: a loop is already running for the note
    if not await runtime.available():
        return JSONResponse(status_code=503, content={"error": "not_configured"})
    retry_after = runtime.rate_limiter.hit(identity)
    if retry_after is not None:
        seconds = max(1, math.ceil(retry_after))
        return JSONResponse(
            status_code=429,
            content={"error": "rate_limited", "retryAfterS": seconds},
            headers={"Retry-After": str(seconds)},
        )
    begin = await anyio.to_thread.run_sync(
        lambda: store.begin_transcript(att_id=att_id, now=time.time(), restart_pending=True)
    )
    if begin.state != "started":
        return JSONResponse(status_code=404, content={"error": "not_found"})
    try:
        live.start(att_id)
    except LiveVoiceUnavailableError:
        await anyio.to_thread.run_sync(
            lambda: store.finish_transcript(
                att_id=att_id,
                status="failed",
                text=None,
                failure="unavailable",
                engine=None,
                now=time.time(),
            )
        )
        notifier.publish()
        return JSONResponse(status_code=503, content={"error": "not_configured"})
    notifier.publish()  # the other device's live transcript
    return _live_shape("")


# ---------------------------------------------------------------------------
# Push subscriptions (§5.8).
# ---------------------------------------------------------------------------


class PushKeysIn(BaseModel):
    p256dh: str
    auth: str


class PushSubscriptionIn(BaseModel):
    endpoint: str
    keys: PushKeysIn


class PushSubscriptionUpsertIn(BaseModel):
    sender: str
    subscription: PushSubscriptionIn


@router.get("/push/config", response_model=None)
async def push_config(request: Request) -> JsonObject:
    await require_server_token(request)
    keys = request.app.state.livechat_vapid_keys
    return {"publicKey": keys.public_key_b64}


@router.get("/push/subscriptions/{device_id}", response_model=None)
async def push_subscription_status(device_id: str, request: Request) -> JsonObject:
    await require_server_token(request)
    store: LiveChatStore = request.app.state.livechat_store
    subscription = await anyio.to_thread.run_sync(store.get_push_subscription, device_id)
    return {
        "subscribed": subscription is not None,
        "endpoint": subscription.endpoint if subscription is not None else None,
    }


@router.put("/push/subscriptions/{device_id}", response_model=None)
async def put_push_subscription(
    device_id: str, body: PushSubscriptionUpsertIn, request: Request
) -> Response:
    await require_server_token(request)
    sender = body.sender.strip()
    if not _valid_sender(sender):
        return _invalid("sender must be 1-32 characters with no control characters")
    try:
        validate_push_endpoint(body.subscription.endpoint)
    except PushEndpointError as exc:
        return _invalid(str(exc))

    row = PushSubscriptionRow(
        device_id=device_id,
        sender=sender,
        endpoint=body.subscription.endpoint,
        p256dh=body.subscription.keys.p256dh,
        auth=body.subscription.keys.auth,
        created_at=time.time(),
        last_ok_at=None,
        consecutive_failures=0,
    )
    store: LiveChatStore = request.app.state.livechat_store
    await anyio.to_thread.run_sync(store.upsert_push_subscription, row)
    return Response(status_code=204)


@router.delete("/push/subscriptions/{device_id}", response_model=None)
async def delete_push_subscription(device_id: str, request: Request) -> Response:
    await require_server_token(request)
    store: LiveChatStore = request.app.state.livechat_store
    await anyio.to_thread.run_sync(store.delete_push_subscription, device_id)
    return Response(status_code=204)


_PUSH_TEST_RATE_LIMIT_S = 5.0
_push_test_limiter = SlidingWindowRateLimiter(max_events=1, window_s=_PUSH_TEST_RATE_LIMIT_S)


@router.post("/push/subscriptions/{device_id}/test", response_model=None)
async def post_push_test(device_id: str, request: Request) -> JSONResponse:
    await require_server_token(request)
    limiter: SlidingWindowRateLimiter = getattr(
        request.app.state, "livechat_push_test_limiter", _push_test_limiter
    )
    retry_after = limiter.hit(device_id)
    if retry_after is not None:
        seconds = max(1, math.ceil(retry_after))
        return JSONResponse(
            status_code=429,
            content={"error": "rate_limited", "retryAfterS": seconds},
            headers={"Retry-After": str(seconds)},
        )

    store: LiveChatStore = request.app.state.livechat_store
    subscription = await anyio.to_thread.run_sync(store.get_push_subscription, device_id)
    if subscription is None:
        return JSONResponse(status_code=404, content={"error": "not_found"})

    try:
        validate_push_endpoint(subscription.endpoint)
    except PushEndpointError as exc:
        return _invalid(str(exc))

    keys: VapidKeys = request.app.state.livechat_vapid_keys
    project = request.app.state.project
    project_domain = project.domain
    push_client: httpx.AsyncClient | None = getattr(request.app.state, "livechat_push_client", None)
    close_client = False
    if push_client is None:
        push_client = httpx.AsyncClient(timeout=10.0, verify=shared_ssl_context())
        close_client = True

    try:
        result = await send_payloadless_push(
            push_client,
            subscription.endpoint,
            project_domain,
            keys,
        )
    except httpx.HTTPError:
        return JSONResponse(
            status_code=200,
            content={"ok": False, "statusCode": 502},
        )
    finally:
        if close_client:
            await push_client.aclose()

    if result.delete_subscription:
        await anyio.to_thread.run_sync(store.delete_push_subscription, subscription.device_id)
    elif result.ok:
        await anyio.to_thread.run_sync(
            lambda: store.record_push_result(
                device_id=subscription.device_id, ok=True, now=time.time()
            )
        )
    else:
        await anyio.to_thread.run_sync(
            lambda: store.record_push_result(
                device_id=subscription.device_id, ok=False, now=time.time()
            )
        )

    return JSONResponse(
        status_code=200,
        content={"ok": result.ok, "statusCode": result.status_code},
    )
