"""No answer, including one's own, is published before a matching pair of taps."""

import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from wixy_server.livechat.notifier import LiveChatNotifier
from wixy_server.livechat.pinclient import CmdPinVerifier
from wixy_server.livechat.store import LiveChatStore, MutualConflict
from wixy_server.livechat.tokens import SERVER_TOKEN_HEADER, mint_unlock_token
from wixy_server.routes_livechat import router
from wixy_server.tests.test_livechat_view_once import (  # noqa: F401
    _dev_no_auth,
    fake_cmd_state,
    origin_repo,
    pin_verifier,
    storage_root,
    wixy_repo_root,
)
from wixy_server.tests.test_livechat_wyr import BASE, _client


@pytest.fixture
def store(tmp_path: Path) -> LiveChatStore:
    return LiveChatStore(tmp_path / "server" / "server.db")


def test_sealed_window(store: LiveChatStore) -> None:
    a = ("Josh", "device-one", "shared@example.com")
    b = ("Sam", "device-two", "shared@example.com")
    seq = store.mutual(a, answer="Soup", seq=None, now=1)
    with pytest.raises(MutualConflict):
        store.mutual(a, answer=None, seq=seq, now=2)
    for invalid in [a, ("Sam", a[1], a[2]), (" jOsH ", b[1], b[2])]:
        with pytest.raises(MutualConflict):
            store.mutual(invalid, answer="Oops", seq=seq, now=2)
    store.mutual(b, answer="Carbonara", seq=seq, now=3)
    for invalid in [("Sam", a[1], a[2]), ("Sam", b[1], "other@example.com")]:
        with pytest.raises(MutualConflict):
            store.mutual(invalid, answer=None, seq=seq, now=4)
    store.mutual(a, answer=None, seq=seq, now=5)
    store.mutual(a, answer=None, seq=seq, now=14)
    active = store.active_mutual()
    assert active and active.mutual and active.mutual.deadline == 15
    assert "Soup" not in repr(active) and "Carbonara" not in repr(active)
    store.mutual(b, answer=None, seq=seq, now=15)
    active = store.active_mutual()
    assert active and active.mutual and active.mutual.starter == "Sam"
    assert active.mutual.deadline == 25 and active.mutual.answers is None
    final = store.mutual(a, answer=None, seq=seq, now=24.99)
    assert store.active_mutual() is None
    rows, _, _ = store.list_messages(before=None, limit=10)
    assert len(rows) == 1 and rows[0].seq == final
    assert rows[0].mutual and rows[0].mutual.answers == ("Soup", "Carbonara")
    store.delete_message(seq=final, now=30)
    with store._read_txn() as conn:
        assert not conn.execute("SELECT 1 FROM mutual_reveals").fetchall()


def test_simultaneous_taps_and_wipe(store: LiveChatStore) -> None:
    players = [("Josh", "device-one", ""), ("Sam", "device-two", "")]
    seq = store.mutual(players[0], answer="A", seq=None)
    store.mutual(players[1], answer="B", seq=seq)
    with ThreadPoolExecutor(2) as pool:
        list(pool.map(lambda p: store.mutual(p, answer=None, seq=seq), players))
    assert store.active_mutual() is None
    store.mutual(players[1], answer="C", seq=None)
    store.wipe(now=60)
    assert store.active_mutual() is None
    with store._read_txn() as conn:
        assert not conn.execute("SELECT 1 FROM mutual_reveals").fetchall()


def test_mutual_wire(
    storage_root: Path,  # noqa: F811
    wixy_repo_root: Path,  # noqa: F811
    pin_verifier: CmdPinVerifier,  # noqa: F811
) -> None:
    client, headers = _client(storage_root, wixy_repo_root, pin_verifier, None, "a@example.com")
    url = BASE + "/mutual"
    try:
        assert client.get(url).status_code == 401
        assert client.get(url, headers=headers).json() == {"message": None}
        a = dict(sender="Josh", deviceId="device-one")
        b = dict(sender="Sam", deviceId="device-two")
        for bad in ("  ", "Z" * 201):
            assert (
                client.post(url, headers=headers, json=dict(**a, seq=None, answer=bad)).status_code
                == 422
            )
        first = client.post(url, headers=headers, json=dict(**a, seq=None, answer="Soup"))
        assert first.status_code == 200, first.text
        seq = first.json()["message"]["seq"]
        db: LiveChatStore = cast(FastAPI, client.app).state.livechat_store
        for i in range(55):
            db.create_message(
                client_id=f"chat-{i}",
                sender="Sam",
                device_id="device-two",
                by_email=None,
                text=f"hello {i}",
                attachment_ids=[],
                now=10 + i,
            )
        page = client.get(BASE + "/messages", headers=headers).json()
        assert page["pendingMutual"]["seq"] == seq
        assert all(row["seq"] > seq for row in page["messages"])
        second = client.post(url, headers=headers, json=dict(**b, seq=seq, answer="Carbonara"))
        assert second.json()["message"]["mutual"]["names"] == ["Josh", "Sam"]
        tap = client.post(url, headers=headers, json=dict(**b, seq=seq, answer=None))
        assert 0 < tap.json()["message"]["mutual"]["remainingMs"] <= 10000
        for result in (
            first,
            second,
            tap,
            client.get(url, headers=headers),
            client.get(BASE + "/messages", headers=headers),
        ):
            assert "Soup" not in result.text and "Carbonara" not in result.text
        final = client.post(url, headers=headers, json=dict(**a, seq=seq, answer=None))
        assert final.json()["message"]["mutual"]["answers"] == ["Soup", "Carbonara"]
        assert client.get(url, headers=headers).json() == {"message": None}
        history = client.get(BASE + "/messages", headers=headers).json()
        assert "pendingMutual" not in history
        assert history["messages"][-1] == final.json()["message"]
        assert history["messages"][-2]["text"] == "hello 54"
    finally:
        client.__exit__(None, None, None)


def test_upgrade_v25_preserves_chat(tmp_path: Path) -> None:
    import sqlite3

    path = tmp_path / "server.db"
    db = LiveChatStore(path)
    db.create_message(
        client_id="existing-message",
        sender="Sam",
        device_id="device-two",
        by_email=None,
        text="Dinner?",
        attachment_ids=[],
        now=1,
    )
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE mutual_reveals")
        conn.execute("PRAGMA user_version = 25")
    conn.close()

    upgraded = LiveChatStore(path)
    upgraded.mutual(("Josh", "device-one", ""), answer="Soup", seq=None, now=2)
    rows, _, _ = upgraded.list_messages(before=None, limit=10)
    assert rows[0].text == "Dinner?"
    assert rows[1].mutual and rows[1].mutual.answers is None
    assert "Soup" not in repr(rows)


def test_unicode_answer_at_character_limit(store: LiveChatStore) -> None:
    app = FastAPI()
    app.include_router(router)
    app.state.livechat_store = store
    app.state.livechat_notifier = LiveChatNotifier()
    app.state.livechat_secret = b"x" * 32
    token, _ = mint_unlock_token(app.state.livechat_secret, email="", now=time.time())
    headers = {SERVER_TOKEN_HEADER: token}
    answer = "👩‍🍳" + "🙂" * 197
    a = dict(sender="Josh", deviceId="device-one")
    b = dict(sender="Sam", deviceId="device-two")
    with TestClient(app) as client:
        url = BASE + "/mutual"
        for invalid in (answer + "🙂", "fish\x00chips"):
            invalid_response = client.post(
                url, headers=headers, json=dict(**a, seq=None, answer=invalid)
            )
            assert invalid_response.status_code == 422
        first = client.post(url, headers=headers, json=dict(**a, seq=None, answer=answer))
        assert first.status_code == 200, first.text
        seq = first.json()["message"]["seq"]
        assert first.json()["message"]["mutual"]["answers"] is None
        second = client.post(
            url, headers=headers, json=dict(**b, seq=seq, answer="fish\u00a0and chips")
        )
        assert second.status_code == 200, second.text
        assert (
            client.post(url, headers=headers, json=dict(**a, seq=seq, answer=None)).status_code
            == 200
        )
        final = client.post(url, headers=headers, json=dict(**b, seq=seq, answer=None))
        assert final.json()["message"]["mutual"]["answers"] == [answer, "fish\u00a0and chips"]


@pytest.mark.parametrize("raw", [None, "  ", "  Dinner tonight?  ", "🍽" * 80])
def test_optional_title(store: LiveChatStore, raw: str | None) -> None:
    app = FastAPI()
    app.include_router(router)
    app.state.livechat_store = store
    app.state.livechat_notifier = LiveChatNotifier()
    app.state.livechat_secret = b"x" * 32
    token, _ = mint_unlock_token(app.state.livechat_secret, email="", now=time.time())
    headers = {SERVER_TOKEN_HEADER: token}
    url = BASE + "/mutual"
    expected = (raw or "").strip()
    a = dict(sender="Josh", deviceId="device-one")
    b = dict(sender="Sam", deviceId="device-two")
    with TestClient(app, headers=headers) as client:
        for invalid in ("x" * 81, "two\nlines"):
            assert (
                client.post(url, json=dict(**a, seq=None, answer="Soup", title=invalid)).status_code
                == 422
            )
        first = client.post(url, json=dict(**a, seq=None, answer="Soup", title=raw))
        assert first.status_code == 200, first.text
        msg = first.json()["message"]
        seq = msg["seq"]
        assert msg["text"] is None
        blank = {"answers": None, "names": ["Josh"], "remainingMs": 0, "starter": None}
        assert msg["mutual"] == (dict(blank, title=expected) if expected else blank)
        assert client.get(url).json()["message"]["mutual"] == msg["mutual"]
        assert client.get(BASE + "/messages").json()["pendingMutual"]["mutual"] == msg["mutual"]
        change = client.post(url, json=dict(**b, seq=seq, answer="Bread", title="Replacement"))
        assert change.status_code == 422
        for move in (dict(**b, seq=seq, answer="Bread"), dict(**a, seq=seq, answer=None)):
            response = client.post(url, json=move)
            assert response.status_code == 200
            assert "Soup" not in response.text and "Bread" not in response.text
            assert response.json()["message"]["mutual"].get("title", "") == expected
        final = client.post(url, json=dict(**b, seq=seq, answer=None)).json()["message"]
        assert final["mutual"]["answers"] == ["Soup", "Bread"]
        assert final["mutual"].get("title", "") == expected
        assert client.get(BASE + "/messages").json()["messages"] == [final]


def test_upgrade_v27_preserves_untitled_pair(tmp_path: Path) -> None:
    import sqlite3

    path = tmp_path / "server.db"
    db = LiveChatStore(path)
    seq = db.mutual(("Josh", "device-one", ""), answer="Soup", seq=None)
    with sqlite3.connect(path) as conn:
        conn.execute("ALTER TABLE mutual_reveals DROP COLUMN title")
        conn.execute("PRAGMA user_version = 27")
    conn.close()
    pending = LiveChatStore(path).active_mutual()
    assert pending and pending.seq == seq and pending.mutual
    assert pending.mutual.answers is None and "title" not in pending.mutual.wire()
