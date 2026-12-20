"""Serving a file through the public host's OWN thread budget (`service.PublicThreads`).

Starlette's `FileResponse` reads a file with `anyio.open_file` / `anyio.to_thread` — anyio's
process-wide default thread pool, the one every private chat route also uses. A flood of anonymous
requests for `/assets/...` or `/media/...` could therefore take every default thread and starve the
private chat. `PooledFileResponse` is a `FileResponse` whose file reads (open, seek, read, close)
all run through the public `PublicThreads` limiter instead, and whose headers and behaviour are
otherwise exactly `FileResponse`'s: `Content-Length`, `Last-Modified`, `ETag`, `Accept-Ranges:
bytes`, and single and multiple byte ranges. The caller provides the `os.stat` result (taken
through the same budget), so the response itself never stats the file.
"""

from __future__ import annotations

import os
from collections.abc import AsyncIterator
from typing import BinaryIO, Final

import anyio
from starlette.datastructures import Headers, MutableHeaders
from starlette.responses import FileResponse, PlainTextResponse
from starlette.types import Receive, Scope, Send

from wixy_server.adventure_public.service import PublicThreads

CHUNK_SIZE: Final = 256 * 1024


class _MalformedRange(Exception):
    def __init__(self, content: str = "Malformed range header.") -> None:
        super().__init__(content)
        self.content = content


class _UnsatisfiableRange(Exception):
    def __init__(self, max_size: int) -> None:
        super().__init__(max_size)
        self.max_size = max_size


def _parse_byte_ranges(
    http_range: str, file_size: int, *, max_ranges: int
) -> list[tuple[int, int]]:
    try:
        units, range_spec = http_range.split("=", 1)
    except ValueError as exc:
        raise _MalformedRange() from exc
    if units.strip().lower() != "bytes":
        raise _MalformedRange("Only support bytes range")
    if range_spec.count(",") + 1 > max_ranges:
        return []

    ranges: list[tuple[int, int]] = []
    for raw_part in range_spec.split(","):
        part = raw_part.strip()
        if not part or part == "-" or "-" not in part:
            continue
        start_str, end_str = (piece.strip() for piece in part.split("-", 1))
        try:
            start = int(start_str) if start_str else max(file_size - int(end_str), 0)
            end = (
                int(end_str) + 1
                if start_str and end_str and int(end_str) < file_size
                else file_size
            )
            ranges.append((start, end))
        except ValueError:
            continue

    if not ranges:
        raise _MalformedRange("Range header: range must be requested")
    if any(not (0 <= start < file_size) for start, _ in ranges):
        raise _UnsatisfiableRange(file_size)
    if any(start >= end for start, end in ranges):
        raise _MalformedRange("Range header: start must be less than end")
    if len(ranges) == 1:
        return ranges

    ranges.sort()
    merged: list[tuple[int, int]] = [ranges[0]]
    for start, end in ranges[1:]:
        last_start, last_end = merged[-1]
        if start <= last_end:
            merged[-1] = (last_start, max(last_end, end))
        else:
            merged.append((start, end))
    return merged


class PooledFileResponse(FileResponse):
    chunk_size = CHUNK_SIZE

    def __init__(
        self,
        path: str | os.PathLike[str],
        *,
        threads: PublicThreads,
        stat_result: os.stat_result,
        media_type: str,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(path, media_type=media_type, headers=headers, stat_result=stat_result)
        self._threads = threads
        self._size = stat_result.st_size

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        scope_type = scope["type"]
        send_header_only = scope_type == "http" and scope["method"].upper() == "HEAD"
        send_pathsend = scope_type == "http" and "http.response.pathsend" in scope.get(
            "extensions", {}
        )

        req_headers = Headers(scope=scope)
        http_range = req_headers.get("range")
        http_if_range = req_headers.get("if-range")
        use_range = http_range is not None and (
            http_if_range is None
            or http_if_range == self.headers.get("last-modified")
            or http_if_range == self.headers.get("etag")
        )

        if not use_range or http_range is None:
            await self._send_simple(send, send_header_only, send_pathsend)
        else:
            try:
                ranges = _parse_byte_ranges(
                    http_range, self._size, max_ranges=getattr(self, "max_ranges", 100)
                )
            except _MalformedRange as exc:
                await PlainTextResponse(exc.content, status_code=400)(scope, receive, send)
                return
            except _UnsatisfiableRange as exc:
                response = PlainTextResponse(
                    status_code=416, headers={"Content-Range": f"bytes */{exc.max_size}"}
                )
                await response(scope, receive, send)
                return

            if not ranges:
                await self._send_simple(send, send_header_only, send_pathsend)
            elif len(ranges) == 1:
                start, end = ranges[0]
                await self._send_single_range(send, start, end, self._size, send_header_only)
            else:
                await self._send_multiple_ranges(send, ranges, self._size, send_header_only)

        if self.background is not None:
            await self.background()

    async def _chunks(self, start: int, end: int) -> AsyncIterator[bytes]:
        """The bytes `[start, end)` of the file, read a chunk at a time on the public threads."""
        handle: BinaryIO = await self._threads.run(open, self.path, "rb")
        try:
            if start:
                await self._threads.run(handle.seek, start)
            remaining = end - start
            while remaining > 0:
                chunk = await self._threads.run(handle.read, min(self.chunk_size, remaining))
                if not chunk:
                    break
                remaining -= len(chunk)
                yield chunk
        finally:
            with anyio.CancelScope(shield=True):  # still close the file if the client went away
                await self._threads.run(handle.close)

    async def _send_range(self, send: Send, start: int, end: int, *, more_body: bool) -> None:
        async for chunk in self._chunks(start, end):
            await send({"type": "http.response.body", "body": chunk, "more_body": True})
        if not more_body:
            await send({"type": "http.response.body", "body": b"", "more_body": False})

    async def _send_simple(self, send: Send, send_header_only: bool, send_pathsend: bool) -> None:
        await send(
            {"type": "http.response.start", "status": self.status_code, "headers": self.raw_headers}
        )
        if send_header_only:
            await send({"type": "http.response.body", "body": b"", "more_body": False})
        elif send_pathsend:
            await send({"type": "http.response.pathsend", "path": str(self.path)})
        else:
            await self._send_range(send, 0, self._size, more_body=False)

    async def _send_single_range(
        self, send: Send, start: int, end: int, file_size: int, send_header_only: bool
    ) -> None:
        headers = MutableHeaders(raw=list(self.raw_headers))
        headers["content-range"] = f"bytes {start}-{end - 1}/{file_size}"
        headers["content-length"] = str(end - start)
        await send({"type": "http.response.start", "status": 206, "headers": headers.raw})
        if send_header_only:
            await send({"type": "http.response.body", "body": b"", "more_body": False})
        else:
            await self._send_range(send, start, end, more_body=False)

    async def _send_multiple_ranges(
        self,
        send: Send,
        ranges: list[tuple[int, int]],
        file_size: int,
        send_header_only: bool,
    ) -> None:
        boundary = os.urandom(13).hex()
        content_length, header_generator = self.generate_multipart(
            ranges, boundary, file_size, self.headers["content-type"]
        )
        headers = MutableHeaders(raw=list(self.raw_headers))
        headers["content-type"] = f"multipart/byteranges; boundary={boundary}"
        headers["content-length"] = str(content_length)
        await send({"type": "http.response.start", "status": 206, "headers": headers.raw})
        if send_header_only:
            await send({"type": "http.response.body", "body": b"", "more_body": False})
            return
        for start, end in ranges:
            await send(
                {
                    "type": "http.response.body",
                    "body": header_generator(start, end),
                    "more_body": True,
                }
            )
            await self._send_range(send, start, end, more_body=True)
            await send({"type": "http.response.body", "body": b"\r\n", "more_body": True})
        await send(
            {
                "type": "http.response.body",
                "body": f"--{boundary}--".encode("latin-1"),
                "more_body": False,
            }
        )
