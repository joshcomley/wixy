"""Voice-note microphone-dropout gaps: the sanitiser, schema v25, promotion-only persistence,
the upload routes (never a 422 for a bad `gaps`), the live `state.gaps` field and the
timestamp-hole alignment of `process_voice`."""

from __future__ import annotations

import json
import shutil
import sqlite3
import subprocess
from array import array
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from wixy_server.livechat import live_voice, processing, uploads
from wixy_server.livechat.models import (
    MAX_VOICE_GAPS,
    AttachmentResult,
    AttachmentRow,
    attachment_json,
    sanitize_voice_gaps,
)
from wixy_server.livechat.store import _LATEST_SCHEMA_VERSION, LiveChatStore
from wixy_server.livechat.tokens import MediaSigner
from wixy_server.storage import ProjectPaths
from wixy_server.tests.live_voice_testkit import (
    UPLOADS,
    LiveEnv,
    live_env,
    make_webm,
    make_wixy_repo,
    slices_of,
)

DEVICE = "device-gaps-1"
_MiB = 1 << 20


# ---------------------------------------------------------------------------
# sanitize_voice_gaps
# ---------------------------------------------------------------------------


class TestSanitize:
    @pytest.mark.parametrize(
        "raw",
        [None, "x", 5, {"a": 1}, b"[]", [], [[]], [[1]], [[1, 2, 3]], ["ab"], [None], [[None, 1]]],
    )
    def test_non_list_and_malformed_input_is_empty_and_never_raises(self, raw: object) -> None:
        assert sanitize_voice_gaps(raw) == ()

    def test_bad_items_are_skipped_but_good_ones_kept(self) -> None:
        raw = [
            "x",
            [True, 5],
            [1, False],
            ["1", "2"],
            [float("nan"), 5],
            [1, float("inf")],
            [10, 10],
            [30, 20],
            [-50, -10],
            [100.4, 200.6],
        ]
        assert sanitize_voice_gaps(raw) == ((100, 201),)

    def test_negative_clamps_to_zero_and_over_cap_clamps(self) -> None:
        assert sanitize_voice_gaps([[-5, 10]]) == ((0, 10),)
        assert sanitize_voice_gaps([[90, 500]], cap_ms=100) == ((90, 100),)
        assert sanitize_voice_gaps([[100, 500]], cap_ms=100) == ()

    def test_huge_values_do_not_raise(self) -> None:
        assert sanitize_voice_gaps([[0, 10**400]]) == ()

    def test_overlapping_and_contiguous_ranges_merge_and_sort(self) -> None:
        raw = [[500, 600], [0, 100], [90, 200], [200, 250], [400, 450]]
        assert sanitize_voice_gaps(raw) == ((0, 250), (400, 450), (500, 600))

    def test_at_most_64_ranges_survive(self) -> None:
        raw = [[i * 10, i * 10 + 5] for i in range(200)]
        assert len(sanitize_voice_gaps(raw)) == MAX_VOICE_GAPS

    def test_only_the_first_256_items_are_read(self) -> None:
        raw: list[Any] = ["junk"] * 256 + [[1, 2]]
        assert sanitize_voice_gaps(raw) == ()


# ---------------------------------------------------------------------------
# Store: schema v25, promotion-only persistence
# ---------------------------------------------------------------------------


def _init_live(store: LiveChatStore, paths: ProjectPaths, **extra: Any) -> str:
    return uploads.init_upload(
        store=store,
        kind="voice",
        mime_type="audio/webm",
        size_bytes=0,
        filename=None,
        by_email=None,
        chunk_bytes=8 * _MiB,
        quota_bytes=10**12,
        min_free_bytes=0,
        media_available=True,
        disk_check_path=paths.root,
        now=1000.0,
        disk_usage=lambda _p: (10**12, 0, 10**12),
        live=True,
        device_id=DEVICE,
        **extra,
    ).upload_id


@pytest.fixture
def store(tmp_path: Path) -> LiveChatStore:
    return LiveChatStore(tmp_path / "server" / "server.db")


@pytest.fixture
def paths(tmp_path: Path) -> ProjectPaths:
    return ProjectPaths(slug="test", root=tmp_path / "storage" / "projects" / "test")


def _cols(db: Path, table: str) -> set[str]:
    conn = sqlite3.connect(str(db))
    try:
        return {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}
    finally:
        conn.close()


def _raw_gaps(db: Path, table: str, att_id: str) -> str | None:
    conn = sqlite3.connect(str(db))
    try:
        row = conn.execute(f"SELECT voice_gaps FROM {table} WHERE id = ?", (att_id,)).fetchone()
        return None if row is None else row[0]
    finally:
        conn.close()


class TestStore:
    def test_a_v24_database_gains_the_columns(self, tmp_path: Path) -> None:
        db = tmp_path / "server" / "server.db"
        LiveChatStore(db).pending_upload_bytes()
        assert _LATEST_SCHEMA_VERSION == 26
        conn = sqlite3.connect(str(db))
        try:
            conn.execute("ALTER TABLE uploads DROP COLUMN voice_gaps")
            conn.execute("ALTER TABLE attachments DROP COLUMN voice_gaps")
            conn.execute("PRAGMA user_version = 24")
            conn.commit()
        finally:
            conn.close()
        assert "voice_gaps" not in _cols(db, "uploads")
        LiveChatStore(db).pending_upload_bytes()
        assert "voice_gaps" in _cols(db, "uploads") and "voice_gaps" in _cols(db, "attachments")
        conn = sqlite3.connect(str(db))
        try:
            assert conn.execute("PRAGMA user_version").fetchone()[0] == 26
        finally:
            conn.close()

    def test_the_attachment_column_stays_null_while_live_and_is_written_at_end_live(
        self, store: LiveChatStore, paths: ProjectPaths, tmp_path: Path
    ) -> None:
        db = tmp_path / "server" / "server.db"
        up = _init_live(store, paths, listen=True, voice_gaps=((1000, 2000),))
        assert _raw_gaps(db, "uploads", up) == "[[1000,2000]]"
        assert _raw_gaps(db, "attachments", up) is None
        assert store.record_live_chunk(
            up, size_bytes=5, duration_ms=3000, now=1001.0, voice_gaps=((1000, 2000), (2500, 2700))
        )
        assert _raw_gaps(db, "uploads", up) == "[[1000,2000],[2500,2700]]"
        assert _raw_gaps(db, "attachments", up) is None
        live = store.get_attachment(up)
        assert live is not None and live.status == "live" and live.voice_gaps == ()
        ended = store.end_live(up, now=1002.0)
        assert ended is not None and ended.voice_gaps == ((1000, 2000), (2500, 2700))
        assert _raw_gaps(db, "attachments", up) == "[[1000,2000],[2500,2700]]"

    def test_end_live_with_explicit_gaps_overrides_and_settles_the_upload(
        self, store: LiveChatStore, paths: ProjectPaths, tmp_path: Path
    ) -> None:
        db = tmp_path / "server" / "server.db"
        up = _init_live(store, paths, listen=True, voice_gaps=((1, 2),))
        ended = store.end_live(up, now=2.0, voice_gaps=((10, 20),))
        assert ended is not None and ended.voice_gaps == ((10, 20),)
        assert _raw_gaps(db, "uploads", up) == "[[10,20]]"

    def test_promotion_of_an_ordinary_upload_copies_the_upload_gaps(
        self, store: LiveChatStore, paths: ProjectPaths, tmp_path: Path
    ) -> None:
        db = tmp_path / "server" / "server.db"
        up = _init_live(store, paths, voice_gaps=((100, 900),))
        assert _raw_gaps(db, "attachments", up) is None
        att = store.create_attachment_from_upload(att_id=up, kind="voice", now=5.0)
        assert att is not None and att.voice_gaps == ((100, 900),)

    def test_promotion_with_explicit_gaps_wins_and_replay_is_idempotent(
        self, store: LiveChatStore, paths: ProjectPaths
    ) -> None:
        up = _init_live(store, paths, voice_gaps=((100, 900),))
        att = store.create_attachment_from_upload(
            att_id=up, kind="voice", now=5.0, voice_gaps=((7, 8),)
        )
        assert att is not None and att.voice_gaps == ((7, 8),)
        again = store.create_attachment_from_upload(
            att_id=up, kind="voice", now=6.0, voice_gaps=((1, 2),)
        )
        assert again is not None and again.voice_gaps == ((7, 8),)

    def test_finish_attachment_keeps_the_gaps(
        self, store: LiveChatStore, paths: ProjectPaths
    ) -> None:
        up = _init_live(store, paths, voice_gaps=((100, 900),))
        assert store.create_attachment_from_upload(att_id=up, kind="voice", now=5.0)
        claimed = store.claim_processing(owner="w", now=6.0, lease_s=60.0)
        assert claimed is not None
        store.finish_attachment(
            att_id=up,
            owner="w",
            result=AttachmentResult(
                status="ready",
                mime="audio/mp4",
                width=None,
                height=None,
                duration_s=2.0,
                peaks=(0.5,),
                renditions=("play",),
                bytes_on_disk=10,
                failure=None,
            ),
            now=7.0,
        )
        done = store.get_attachment(up)
        assert done is not None and done.status == "ready" and done.voice_gaps == ((100, 900),)

    def test_wipe_removes_attachment_and_upload_rows(
        self, store: LiveChatStore, paths: ProjectPaths, tmp_path: Path
    ) -> None:
        db = tmp_path / "server" / "server.db"
        up = _init_live(store, paths, voice_gaps=((100, 900),))
        assert store.create_attachment_from_upload(att_id=up, kind="voice", now=5.0)
        store.wipe(now=9.0)
        assert _raw_gaps(db, "attachments", up) is None
        assert _raw_gaps(db, "uploads", up) is None
        conn = sqlite3.connect(str(db))
        try:
            assert conn.execute("SELECT COUNT(*) FROM attachments").fetchone()[0] == 0
            assert conn.execute("SELECT COUNT(*) FROM uploads").fetchone()[0] == 0
        finally:
            conn.close()

    def test_a_corrupt_stored_value_reads_as_no_gaps(
        self, store: LiveChatStore, paths: ProjectPaths, tmp_path: Path
    ) -> None:
        up = _init_live(store, paths)
        conn = sqlite3.connect(str(tmp_path / "server" / "server.db"))
        try:
            conn.execute("UPDATE uploads SET voice_gaps = 'not json' WHERE id = ?", (up,))
            conn.commit()
        finally:
            conn.close()
        row = store.get_upload(up)
        assert row is not None and row.voice_gaps == ()


def _row(**over: Any) -> AttachmentRow:
    base: dict[str, Any] = {
        "id": "a" * 32,
        "kind": "voice",
        "status": "ready",
        "message_seq": 1,
        "ordinal": 0,
        "mime": "audio/mp4",
        "width": None,
        "height": None,
        "duration_s": 100.0,
        "peaks": (0.5,),
        "renditions": ("play",),
        "bytes_on_disk": 1,
        "failure": None,
        "lease_owner": None,
        "lease_expires_at": None,
        "created_at": 1.0,
        "updated_at": 1.0,
    }
    base.update(over)
    return AttachmentRow(**base)


class TestAttachmentJson:
    signer = MediaSigner(secret=b"s" * 32, email="a@example.com", exp=2_000_000_000)

    def test_gaps_are_clamped_to_the_duration(self) -> None:
        data = attachment_json(_row(voice_gaps=((50_000, 54_000), (99_000, 200_000))), self.signer)
        assert data["gaps"] == [[50_000, 54_000], [99_000, 100_000]]

    def test_a_gap_wholly_past_the_end_is_dropped(self) -> None:
        data = attachment_json(_row(voice_gaps=((150_000, 160_000),)), self.signer)
        assert data["gaps"] is None

    def test_no_gaps_is_null_and_non_voice_never_carries_them(self) -> None:
        assert attachment_json(_row(), self.signer)["gaps"] is None
        photo = _row(kind="photo", voice_gaps=((1, 2),))
        assert attachment_json(photo, self.signer)["gaps"] is None

    def test_unknown_duration_keeps_the_stored_gaps(self) -> None:
        data = attachment_json(_row(duration_s=None, voice_gaps=((1, 2),)), self.signer)
        assert data["gaps"] == [[1, 2]]


# ---------------------------------------------------------------------------
# Routes, live socket (real app + ffmpeg)
# ---------------------------------------------------------------------------


@pytest.fixture(scope="module")
def repo(tmp_path_factory: pytest.TempPathFactory) -> Path:
    return make_wixy_repo(tmp_path_factory.mktemp("repo"))


@pytest.fixture(scope="module")
def note_slices(tmp_path_factory: pytest.TempPathFactory) -> list[bytes]:
    return slices_of(make_webm(tmp_path_factory.mktemp("audio") / "note.webm"))


@pytest.fixture(autouse=True)
def _fast_state_cadence(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(live_voice, "STATE_INTERVAL_S", 0.05)


@pytest.fixture
def env(tmp_path: Path, repo: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[LiveEnv]:
    with live_env(tmp_path, repo, monkeypatch) as live:
        yield live


def _init(env: LiveEnv, **extra: Any) -> Any:
    body: dict[str, Any] = {
        "kind": "voice",
        "mimeType": "audio/webm",
        "live": True,
        "deviceId": DEVICE,
        **extra,
    }
    return env.client.post(UPLOADS, json=body, headers=env.headers)


class TestRoutes:
    @pytest.mark.parametrize("gaps", ["nope", 7, {"a": 1}, [[1]], [["x", "y"]], [[True, 5]]])
    def test_a_malformed_init_gaps_is_still_201(self, env: LiveEnv, gaps: object) -> None:
        response = _init(env, gaps=gaps)
        assert response.status_code == 201, response.text
        row = env.store.get_upload(response.json()["uploadId"])
        assert row is not None and row.voice_gaps == ()

    def test_init_gaps_are_sanitised_and_stored(self, env: LiveEnv) -> None:
        response = _init(env, gaps=[[10.4, 20.6], [15, 30], "junk"])
        assert response.status_code == 201
        row = env.store.get_upload(response.json()["uploadId"])
        assert row is not None and row.voice_gaps == ((10, 30),)

    def test_a_chunk_updates_the_upload_but_not_the_attachment_row(
        self, env: LiveEnv, note_slices: list[bytes]
    ) -> None:
        note = env.start_note()
        gaps = json.dumps([[1000, 2000]])
        response = env.client.put(
            f"{UPLOADS}/{note.upload_id}/chunks/0",
            params={"gaps": gaps},
            content=note_slices[0],
            headers=env.headers,
        )
        assert response.status_code == 204
        up = env.store.get_upload(note.upload_id)
        att = env.store.get_attachment(note.upload_id)
        assert up is not None and up.voice_gaps == ((1000, 2000),)
        assert att is not None and att.status == "live" and att.voice_gaps == ()
        assert env.hub.notes[note.upload_id].gaps == ((1000, 2000),)

    @pytest.mark.parametrize("gaps", ["not json", "{}", '"x"', "[[1]]", "x" * 9000])
    def test_a_bad_chunk_gaps_query_never_422s(
        self, env: LiveEnv, note_slices: list[bytes], gaps: str
    ) -> None:
        note = env.start_note()
        response = env.client.put(
            f"{UPLOADS}/{note.upload_id}/chunks/0",
            params={"gaps": gaps},
            content=note_slices[0],
            headers=env.headers,
        )
        assert response.status_code == 204

    def test_complete_takes_a_large_body_with_many_gaps(
        self, env: LiveEnv, note_slices: list[bytes]
    ) -> None:
        note = env.start_note()
        for i, piece in enumerate(note_slices[:3]):
            assert env.put(note.upload_id, i, piece).status_code == 204
        gaps = [[i * 200_000, i * 200_000 + 100_000] for i in range(60)]
        body = json.dumps({"chunkCount": 3, "gaps": gaps})
        assert 1024 < len(body) < 16_384
        response = env.client.post(
            f"{UPLOADS}/{note.upload_id}/complete",
            content=body,
            headers={**env.headers, "Content-Type": "application/json"},
        )
        assert response.status_code == 202, response.text
        att = env.store.get_attachment(note.upload_id)
        assert att is not None and len(att.voice_gaps) == 60
        assert att.voice_gaps[0] == (0, 100_000)

    def test_complete_rejects_a_body_over_16_kib(
        self, env: LiveEnv, note_slices: list[bytes]
    ) -> None:
        note = env.start_note()
        assert env.put(note.upload_id, 0, note_slices[0]).status_code == 204
        response = env.client.post(
            f"{UPLOADS}/{note.upload_id}/complete",
            content=json.dumps({"gaps": [[1, 2]] * 5000}),
            headers={**env.headers, "Content-Type": "application/json"},
        )
        assert response.status_code == 422

    @pytest.mark.parametrize("gaps", ["nope", 5, {"x": 1}, [[1]], [["a", "b"]], None])
    def test_complete_with_malformed_gaps_is_still_202(
        self, env: LiveEnv, note_slices: list[bytes], gaps: object
    ) -> None:
        note = env.start_note()
        assert env.put(note.upload_id, 0, note_slices[0]).status_code == 204
        response = env.client.post(
            f"{UPLOADS}/{note.upload_id}/complete",
            json={"chunkCount": 1, "gaps": gaps},
            headers=env.headers,
        )
        assert response.status_code == 202, response.text

    def test_complete_without_a_gaps_key_keeps_the_ones_the_chunks_carried(
        self, env: LiveEnv, note_slices: list[bytes]
    ) -> None:
        note = env.start_note()
        env.client.put(
            f"{UPLOADS}/{note.upload_id}/chunks/0",
            params={"gaps": "[[500,900]]"},
            content=note_slices[0],
            headers=env.headers,
        )
        assert env.complete(note.upload_id, 1).status_code == 202
        att = env.store.get_attachment(note.upload_id)
        assert att is not None and att.voice_gaps == ((500, 900),)

    def test_an_ordinary_voice_upload_takes_gaps_on_init_and_complete(self, env: LiveEnv) -> None:
        response = env.client.post(
            UPLOADS,
            json={
                "kind": "voice",
                "mimeType": "audio/webm",
                "sizeBytes": 4,
                "gaps": [[10, 20]],
            },
            headers=env.headers,
        )
        assert response.status_code == 201, response.text
        up_id = response.json()["uploadId"]
        assert (
            env.client.put(
                f"{UPLOADS}/{up_id}/chunks/0", content=b"abcd", headers=env.headers
            ).status_code
            == 204
        )
        done = env.client.post(
            f"{UPLOADS}/{up_id}/complete", json={"gaps": [[30, 60]]}, headers=env.headers
        )
        assert done.status_code == 202, done.text
        att = env.store.get_attachment(up_id)
        assert att is not None and att.voice_gaps == ((30, 60),)


class TestLiveSocket:
    def test_state_carries_gaps_and_updates_without_touching_the_attachment_row(
        self, env: LiveEnv, note_slices: list[bytes]
    ) -> None:
        note = env.start_note()
        with env.socket() as sock:
            sock.send(type="watch", attachmentId=note.upload_id)
            sock.until(lambda: sock.of("state", note.upload_id))
            assert sock.of("state", note.upload_id)[0]["gaps"] == []
            sock.messages.clear()
            response = env.client.put(
                f"{UPLOADS}/{note.upload_id}/chunks/0",
                params={"gaps": "[[1000,2500]]"},
                content=note_slices[0],
                headers=env.headers,
            )
            assert response.status_code == 204
            sock.until(lambda: any(m.get("gaps") == [[1000, 2500]] for m in sock.of("state")))
        att = env.store.get_attachment(note.upload_id)
        assert att is not None and att.voice_gaps == ()
        assert env.complete(note.upload_id, 1).status_code == 202
        att = env.store.get_attachment(note.upload_id)
        assert att is not None and att.voice_gaps == ((1000, 2500),)


# ---------------------------------------------------------------------------
# process_voice: a timestamp hole keeps duration, peaks and gaps on one timeline
# ---------------------------------------------------------------------------


def test_a_timestamp_hole_is_filled_so_peaks_stay_aligned(tmp_path: Path) -> None:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if ffmpeg is None or ffprobe is None:
        pytest.fail("ffmpeg/ffprobe not found on PATH; this suite runs real ffmpeg by design")
    src = tmp_path / "hole.webm"
    # 6 s of tone whose second half is shifted 5 s later: a 5 s PTS hole after 3 s.
    subprocess.run(
        [
            ffmpeg,
            "-hide_banner",
            "-v",
            "error",
            "-y",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=300:duration=6",
            "-af",
            "asetpts='if(gte(N,132300),PTS+5/TB,PTS)'",
            "-c:a",
            "libopus",
            "-b:a",
            "32k",
            "-f",
            "webm",
            str(src),
        ],
        check=True,
        capture_output=True,
    )
    result = processing.process_voice(
        src, output_dir=tmp_path / "out", ffmpeg=ffmpeg, ffprobe=ffprobe
    )
    assert 10.5 <= result.duration_s <= 11.6
    assert len(result.peaks) == 64
    assert max(result.peaks[2:14]) > 0.5  # the first 3 s
    assert max(result.peaks[56:62]) > 0.5  # the last 3 s
    assert max(result.peaks[24:40]) < 0.05  # the silent hole, mid-recording


def _decode_live_webm(ffmpeg: str, webm: bytes) -> bytes:
    def clock() -> float:
        return 0.0

    note = live_voice.LiveNote("note", upload_dir=Path(), clock=clock, on_audio=lambda: None)

    async def on_frame(_index: int, _pcm: bytes) -> None:
        pass

    decoder = live_voice.Decoder(note, ffmpeg=ffmpeg, start_frame=0, on_frame=on_frame, clock=clock)
    return subprocess.run(
        decoder._argv("matroska"), input=webm, check=True, capture_output=True
    ).stdout


@pytest.mark.anyio
@pytest.mark.parametrize("live", [False, True], ids=["saved", "live"])
@pytest.mark.parametrize(
    ("bidirectional", "hole_ms"),
    [(False, 0), (True, 0), (True, 80), (True, 5000)],
    ids=["early-4ms", "bidirectional-7ms", "bidirectional-80ms-hole", "bidirectional-5s-hole"],
)
async def test_packet_jitter_does_not_punch_holes_in_continuous_audio(
    tmp_path: Path, live: bool, bidirectional: bool, hole_ms: int
) -> None:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    assert ffmpeg is not None and ffprobe is not None
    src = tmp_path / "jitter.webm"
    # Like a browser delivering 60 ms Opus packets, vary timestamps without removing
    # a single sample. The second pattern starts at -7 ms and moves between -7 and
    # +7 ms in steps of at most 7 ms, so an initial timestamp can be 14 ms away from
    # a later one even though each packet is within 7 ms of its ideal position. For
    # the hole cases, additionally delay every packet from index 17 onwards.
    timestamp_offset = "336*(1-abs(mod(max(N-1,0),4)-2))" if bidirectional else "-192*mod(N,2)"
    subprocess.run(
        [
            ffmpeg,
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=1000:sample_rate=48000:duration=2",
            "-c:a",
            "libopus",
            "-frame_duration",
            "60",
            "-bsf:a",
            f"setts=pts='PTS+({timestamp_offset})+{hole_ms * 48}*gte(N,17)'",
            str(src),
        ],
        check=True,
        capture_output=True,
    )
    if live:
        pcm = _decode_live_webm(ffmpeg, src.read_bytes())
    else:
        result = processing.process_voice(
            src, output_dir=tmp_path / "out", ffmpeg=ffmpeg, ffprobe=ffprobe
        )
        pcm = subprocess.run(
            [
                ffmpeg,
                "-v",
                "error",
                "-i",
                str(result.renditions["play"]),
                "-ar",
                str(live_voice.RATE),
                "-f",
                "s16le",
                "-",
            ],
            check=True,
            capture_output=True,
        ).stdout

    # Each interior millisecond contains a full cycle. Ignore codec priming and tail padding.
    samples = array("h", pcm)
    ms = live_voice.RATE // 1000
    assert abs(len(samples) / ms - (2000 + hole_ms)) < 60
    if hole_ms:
        # N=17 arrives around 1.02 s. Check inside the actual hole, allowing for
        # codec padding/rounding at its edges, as well as continuous audio on both sides.
        assert max(abs(sample) for sample in samples[1045 * ms : (990 + hole_ms) * ms]) < 1000
        audible_spans = [(100, 900), (1200 + hole_ms, 1800 + hole_ms)]
    else:
        audible_spans = [(100, 1800)]
    for start, end in audible_spans:
        assert min(max(samples[i : i + ms]) for i in range(start * ms, end * ms, ms)) > 1000


@pytest.mark.anyio
async def test_subsecond_timestamp_hole_is_filled_on_both_timelines(tmp_path: Path) -> None:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    assert ffmpeg is not None and ffprobe is not None
    src = tmp_path / "short-hole.webm"
    subprocess.run(
        [
            ffmpeg,
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=300:sample_rate=48000:duration=2",
            "-af",
            "asetpts='if(gte(N,48000),PTS+0.08/TB,PTS)'",
            "-c:a",
            "libopus",
            str(src),
        ],
        check=True,
        capture_output=True,
    )
    result = processing.process_voice(
        src, output_dir=tmp_path / "out", ffmpeg=ffmpeg, ffprobe=ffprobe
    )
    assert 2.06 <= result.duration_s <= 2.12
    assert min(result.peaks[30:36]) < 0.2

    pcm = _decode_live_webm(ffmpeg, src.read_bytes())
    second = live_voice.RATE * 2
    # The 80 ms timestamp hole sits shortly after 1 s (~1.034-1.114 s across libopus builds);
    # the middle of the hole must be exact silence and audio must resume afterward.
    assert 2.06 <= len(pcm) / second <= 2.12
    assert not any(pcm[second * 106 // 100 : second * 109 // 100])
    assert any(pcm[second * 115 // 100 : second * 120 // 100])


@pytest.mark.anyio
async def test_live_decode_keeps_pcm_buckets_on_the_gap_timeline() -> None:
    ffmpeg = shutil.which("ffmpeg")
    assert ffmpeg is not None
    webm = subprocess.run(
        [
            ffmpeg,
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=300:duration=6",
            "-af",
            "asetpts='if(gte(N,132300),PTS+5/TB,PTS)'",
            "-c:a",
            "libopus",
            "-f",
            "webm",
            "pipe:1",
        ],
        check=True,
        capture_output=True,
    ).stdout

    pcm = _decode_live_webm(ffmpeg, webm)
    second = live_voice.RATE * 2  # two bytes per mono PCM sample
    assert 10.5 <= len(pcm) / second <= 11.6
    assert not any(pcm[4 * second : 7 * second])
    assert any(pcm[9 * second : 10 * second])
