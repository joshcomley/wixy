"""Laptop smoke test against a disposable remote, never the configured site."""

from __future__ import annotations

import importlib.util
import json
import os
import socket
import sys
from pathlib import Path
from types import ModuleType

import pytest
from starlette.testclient import TestClient

from wixy_server import app as engine
from wixy_server import checkout
from wixy_server.tests.test_publisher import _git, bare_origin  # noqa: F401


@pytest.fixture
def launcher() -> ModuleType:
    source = Path(__file__).parents[2]
    entry = Path(os.environ.get("LAPTOP_ENTRY", source / "deploy/laptop/launch.py"))
    spec = importlib.util.spec_from_file_location("laptop", entry)
    assert spec and spec.loader
    launcher = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(launcher)
    return launcher


@pytest.mark.skipif(sys.platform != "win32", reason="Windows launcher file lock")
def test_busy_port_and_single_instance(launcher: ModuleType, tmp_path: Path) -> None:
    with socket.socket() as other:
        other.bind(("127.0.0.1", 0))
        other.listen()
        with launcher.listener(tmp_path) as sock:
            assert sock.getsockname()[0] == "127.0.0.1"
            assert sock.getsockname()[1] != other.getsockname()[1]
            with pytest.raises(RuntimeError, match="already open"), launcher.listener(tmp_path):
                pytest.fail("second launcher started")
        with launcher.listener(tmp_path) as reopened:
            assert reopened.getsockname()[1] > 0


def test_destination(launcher: ModuleType, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    answers = iter(["", "https://github.com/Purdi/site/", ""])
    monkeypatch.setattr("builtins.input", lambda _: next(answers))
    assert launcher.destination(tmp_path) == (launcher.DEFAULT_SITE, "ca.cinnamons.uk")
    assert launcher.matches_push("cmdcap::" + launcher.DEFAULT_SITE, launcher.DEFAULT_SITE)
    assert not launcher.matches_push("cmdcap::https://github.com/other/site", launcher.DEFAULT_SITE)
    assert launcher.destination(tmp_path) == (
        "https://github.com/Purdi/site.git",
        "github.com/Purdi/site/actions",
    )
    settings = tmp_path / "website.json"
    for bad in (
        "https://github.com/JoshComley/..",
        "https://example.org/a/b",
        "https://user:token@github.com/a/b",
    ):
        settings.write_text(json.dumps({"repo": bad, "domain": ""}))
        with pytest.raises(RuntimeError):
            launcher.destination(tmp_path)


def test_laptop(
    tmp_path: Path,
    bare_origin: Path,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
    launcher: ModuleType,
) -> None:
    source = Path(__file__).parents[2]
    monkeypatch.setattr(launcher, "destination", lambda home: (str(bare_origin), "site.invalid"))
    root = tmp_path / "Wixie app"
    home = tmp_path / "owner data"
    (root / "projects").mkdir(parents=True)
    config = json.loads((source / "projects/ca.json").read_text(encoding="utf-8"))
    config.update(repo=str(bare_origin), adminSections=[])
    (root / "projects/ca.json").write_text(json.dumps(config), encoding="utf-8")
    _git(["tag", "wixy-publish-v1"], bare_origin)
    monkeypatch.setattr(checkout, "_laptop_repo", None)
    monkeypatch.setattr(engine, "_ADMIN_SHELL_HTML", engine._ADMIN_SHELL_HTML)
    monkeypatch.setattr(os, "environ", os.environ.copy())
    host = "127.0.0.1:48174"
    origin = "http://" + host

    def boot() -> tuple[TestClient, Path]:
        app, site = launcher.prepare(root, home)
        assert app.state.livechat_cookout_visuals.manifest.pack is None
        launcher.protect(app, host, "secret")
        return TestClient(app, base_url=origin), site

    client, site = boot()
    with client:
        assert client.get("/admin/").status_code == 403
        assert client.get("/open/secret").status_code == 200
        assert client.get("/api/admin/state").status_code == 200
        assert client.get("/api/admin/server").status_code == 404
        assert client.get("/admin/", headers={"host": "other"}).status_code == 403
        assert (
            client.post("/api/admin/publish", headers={"origin": "https://other"}).status_code
            == 403
        )
        draft = client.patch(
            "/api/admin/draft",
            headers={"origin": origin},
            json={
                "expectedRev": 0,
                "ops": [{"file": "index", "path": "hero.title", "value": "Visual"}],
            },
        )
        assert draft.is_success, draft.text

    (site / "content/about.json").write_text(
        json.dumps({"meta": {"title": "About Us"}, "intro": {"body": "Claude edit"}})
    )
    _git(["add", "content/about.json"], site)
    _git(
        ["-c", "user.name=Owner", "-c", "user.email=test@example.org", "commit", "-m", "edit"], site
    )
    _git(["push", "origin", "main"], site)
    (site / "unfinished.txt").write_text("keep")
    client, site = boot()
    with client:
        assert client.get("/open/secret").status_code == 200
        result = client.post(
            "/api/admin/publish",
            headers={"origin": origin},
            json={"expectedRev": 1, "message": "combined"},
        )
        assert result.is_success, result.text
        assert result.json()["sha"] == _git(["rev-parse", "wixy-live"], bare_origin).stdout.strip()
        assert "Visual" in _git(["show", "wixy-live:content/index.json"], bare_origin).stdout
        assert "Claude edit" in _git(["show", "wixy-live:content/about.json"], bare_origin).stdout
        assert (site / "unfinished.txt").read_text() == "keep"
        _git(["remote", "set-url", "--push", "origin", "https://example.org/other"], site)
        with pytest.raises(RuntimeError, match="Unexpected repository"):
            launcher.sync(str(bare_origin), site)
        assert (
            _git(["rev-parse", "wixy-publish-v1"], bare_origin).stdout.strip()
            != result.json()["sha"]
        )
