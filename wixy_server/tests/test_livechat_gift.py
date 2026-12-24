# ruff: noqa: F811  (shared pytest fixtures)
"""The gift shares an opening in memory, never a message or a new history event."""

from pathlib import Path

from wixy_server.livechat.drawing_broker import DrawingBroker, LiveFrame
from wixy_server.livechat.pinclient import CmdPinVerifier
from wixy_server.tests.adventure_testkit import BASE, unlocked_client
from wixy_server.tests.test_livechat_view_once import (  # noqa: F401
    _dev_no_auth,
    fake_cmd_state,
    origin_repo,
    pin_verifier,
    storage_root,
    wixy_repo_root,
)


def test_gift_open_relay(
    storage_root: Path, wixy_repo_root: Path, pin_verifier: CmdPinVerifier
) -> None:
    url = f"{BASE}/gift/open"
    with unlocked_client(storage_root, wixy_repo_root, pin_verifier) as (client, headers):
        broker: DrawingBroker = client.app.state.livechat_drawing_broker  # type: ignore[attr-defined]
        _, sender = broker.register()
        _, recipient = broker.register()
        body = {"seq": 42}
        assert client.post(url, json=body).status_code == 401
        for bad in ({"seq": True}, {"seq": 0}, {"seq": 2**53}, {"seq": "1"}, {**body, "text": "x"}):
            assert client.post(url, json=bad, headers=headers).status_code == 422
        assert client.post(url, json=body, headers=headers).status_code == 200
        expected = [LiveFrame(event="gift_open", data={"seq": 42})]
        assert sender.drain_frames() == recipient.drain_frames() == expected
        for _ in range(4):
            assert client.post(url, json=body, headers=headers).status_code == 200
        assert client.post(url, json=body, headers=headers).status_code == 429
        assert sender.drain_frames() == expected * 4
