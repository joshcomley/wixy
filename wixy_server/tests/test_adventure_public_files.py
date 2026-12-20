"""ASGI checks for files served with the public thread budget."""

from collections.abc import Callable
from pathlib import Path

import pytest
from starlette.types import Message, Scope

from wixy_server.adventure_public.files import PooledFileResponse
from wixy_server.adventure_public.service import PublicThreads


@pytest.mark.anyio
async def test_full_file_uses_public_threads_when_pathsend_is_available(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    asset = Path(__file__)
    threads = PublicThreads()
    calls: list[str] = []
    run = threads.run

    async def track_call[T](fn: Callable[..., T], *args: object) -> T:
        calls.append(fn.__name__)
        return await run(fn, *args)

    monkeypatch.setattr(threads, "run", track_call)
    response = PooledFileResponse(
        asset, threads=threads, stat_result=asset.stat(), media_type="application/octet-stream"
    )
    scope: Scope = {
        "type": "http",
        "method": "GET",
        "headers": [],
        "extensions": {"http.response.pathsend": {}},
    }
    messages: list[Message] = []

    async def receive() -> Message:
        return {"type": "http.disconnect"}

    async def send(message: Message) -> None:
        messages.append(message)

    await response(scope, receive, send)

    assert calls == ["open", "read", "close"]
    assert messages[0]["status"] == 200
    assert b"".join(message["body"] for message in messages[1:]) == asset.read_bytes()
