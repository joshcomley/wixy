"""`GET /admin/review/{page}.html` and the `review` block of the publish preview
(decisions/00220)."""

from __future__ import annotations

import json
import subprocess
from collections.abc import Iterator
from pathlib import Path

import pytest
from bs4 import BeautifulSoup, Tag
from fastapi.testclient import TestClient

from wixy_server.app import create_app

_PAGE = """<!DOCTYPE html>
<html><head><title>x</title></head>
<body>
<!-- wx:partial header -->
<section>
<div class="draft-flag reveal" data-wx="draftFlag">note</div>
<h1 data-wx="hero.title">t</h1>
<p data-wx="hero.body">b</p>
<div class="reveal" data-wx-bg="hero.bg" style=""></div>
<ul data-wx-list="cards"><li data-wx-list-item data-wx=".name">n</li></ul>
<a href="/about.html">About</a>
</section>
<!-- wx:partial footer -->
<!-- wx:partial booking-modal -->
</body></html>
"""
_FOOTER = '<body><footer><p data-wx="@blurb">f</p></footer></body>\n'
_CONTENT = {
    "meta": {"title": "Home", "navLabel": "Home", "inNav": True, "navOrder": 10},
    "draftFlag": "Review me",
    "hero": {
        "title": "Quality from within",
        "body": "Deep hydration and glow",
        "bg": {"src": "images/hero.jpg", "alt": ""},
    },
    "cards": [{"name": "One"}, {"name": "Two"}],
}


def _git(args: list[str], cwd: Path) -> None:
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True)


@pytest.fixture
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setenv("WIXY_DEV_NO_AUTH", "1")
    origin = tmp_path / "origin"
    for d in ("pages", "partials", "content", "images"):
        (origin / d).mkdir(parents=True)
    _git(["init", "--initial-branch=main"], origin)
    _git(["config", "user.email", "t@example.com"], origin)
    _git(["config", "user.name", "T"], origin)
    (origin / "pages" / "index.html").write_text(_PAGE, encoding="utf-8")
    (origin / "pages" / "about.html").write_text(
        _PAGE.replace(
            '<ul data-wx-list="cards"><li data-wx-list-item data-wx=".name">n</li></ul>', ""
        ),
        encoding="utf-8",
    )
    for name in ("header", "booking-modal"):
        (origin / "partials" / f"{name}.html").write_text("<body></body>\n", encoding="utf-8")
    (origin / "partials" / "footer.html").write_text(_FOOTER, encoding="utf-8")
    about = {k: v for k, v in _CONTENT.items() if k != "cards"}
    about["meta"] = {"title": "About", "navLabel": "About", "inNav": True, "navOrder": 20}
    (origin / "content" / "index.json").write_text(json.dumps(_CONTENT), encoding="utf-8")
    (origin / "content" / "about.json").write_text(json.dumps(about), encoding="utf-8")
    (origin / "content" / "_global.json").write_text(json.dumps({"blurb": "Old blurb"}), "utf-8")
    (origin / "images" / "hero.jpg").write_bytes(b"x")
    _git(["add", "."], origin)
    _git(["commit", "-m", "initial"], origin)
    root = tmp_path / "wixy-repo"
    (root / "projects").mkdir(parents=True)
    (root / "projects" / "test.json").write_text(
        json.dumps(
            {
                "slug": "test",
                "name": "Test",
                "repo": str(origin),
                "defaultBranch": "main",
                "cmdProject": "test",
                "domain": "test.example.invalid",
                "locale": "en-GB",
                "indexable": False,
                "previewOnlyClasses": ["draft-flag"],
                "media": {"maxLongSidePx": 2000, "jpegQuality": 85},
            }
        ),
        encoding="utf-8",
    )
    app = create_app(storage_root=tmp_path / "storage", wixy_repo_root=root)
    with TestClient(app) as c:
        yield c


def _patch(client: TestClient, ops: list[dict[str, object]]) -> None:
    rev = client.get("/api/admin/state").json()["draft"]["rev"]
    assert (
        client.patch("/api/admin/draft", json={"expectedRev": rev, "ops": ops}).status_code == 200
    )


def _soup(html: str) -> BeautifulSoup:
    return BeautifulSoup(html, "html5lib")


def _stage(client: TestClient) -> None:
    _patch(
        client,
        [
            {"file": "index", "path": "draftFlag", "value": "Skin Boosters"},
            {"file": "index", "path": "hero.title", "value": "Quality from within and out"},
            {"file": "index", "path": "hero.body", "value": "Deep hydration and gentle glow"},
            {"file": "index", "path": "hero.bg", "value": {"src": "images/new.jpg", "alt": ""}},
            {"file": "index", "path": "cards", "value": [{"name": "One"}, {"name": "Three"}]},
            {"file": "_global", "path": "blurb", "value": "New blurb"},
        ],
    )


def test_three_sides_and_no_store(client: TestClient) -> None:
    _stage(client)
    for side in ("before", "after", "marked"):
        r = client.get(f"/admin/review/index.html?side={side}")
        assert r.status_code == 200
        assert r.headers["cache-control"] == "no-store"
        assert "editor.js" not in r.text and "wx-bindings" not in r.text
        assert ".reveal" in r.text  # the always-visible override
    before = client.get("/admin/review/index.html?side=before").text
    after = client.get("/admin/review/index.html?side=after").text
    assert "Quality from within</h1>" in before
    assert "Quality from within and out</h1>" in after
    assert "Old blurb" in before and "New blurb" in after


def test_default_side_is_marked(client: TestClient) -> None:
    _stage(client)
    assert (
        "wx-del" in client.get("/admin/review/index.html").text
        or "wx-ins" in client.get("/admin/review/index.html").text
    )


def test_owner_notes_are_stripped_from_after_and_marked_not_before_is_live(
    client: TestClient,
) -> None:
    _stage(client)
    for side in ("after", "marked"):
        text = client.get(f"/admin/review/index.html?side={side}").text
        assert "draft-flag" not in text and "Skin Boosters" not in text
    # Before is publish mode too: the note is not on the live site either.
    assert "draft-flag" not in client.get("/admin/review/index.html?side=before").text


def test_marked_text_diff_numbering_and_media(client: TestClient) -> None:
    _stage(client)
    soup = _soup(client.get("/admin/review/index.html?side=marked").text)
    title = soup.find(attrs={"data-wx": "hero.title"})
    assert isinstance(title, Tag)
    assert [i.get_text() for i in title.find_all("ins")] == ["and out"]
    assert title.find_all("del") == []
    body = soup.find(attrs={"data-wx": "hero.body"})
    assert isinstance(body, Tag)
    assert [d.get_text().strip() for d in body.find_all("del")] == []
    assert [i.get_text().strip() for i in body.find_all("ins")] == ["gentle"]
    bg = soup.find(attrs={"data-wx-bg": "hero.bg"})
    assert isinstance(bg, Tag) and bg.has_attr("data-wx-change")
    assert "New picture" in bg.get_text()
    items = soup.find_all("li", attrs={"data-wx-change": True})
    assert len(items) == 1 and items[0].get_text().strip() == "Three"
    nums = [e["data-wx-change"] for e in soup.find_all(attrs={"data-wx-change": True})]
    assert nums == [str(i) for i in range(1, len(nums) + 1)]
    # The global footer change is marked on the first page that binds it (index).
    blurb = soup.find(attrs={"data-wx": "@blurb"})
    assert isinstance(blurb, Tag) and blurb.find("ins") is not None


def test_whole_text_replacement_shows_old_struck_then_new(client: TestClient) -> None:
    _patch(client, [{"file": "index", "path": "hero.title", "value": "Completely different"}])
    soup = _soup(client.get("/admin/review/index.html?side=marked").text)
    title = soup.find(attrs={"data-wx": "hero.title"})
    assert isinstance(title, Tag)
    assert [d.get_text().strip() for d in title.find_all("del")] == ["Quality from within"]
    assert [i.get_text().strip() for i in title.find_all("ins")] == ["Completely different"]


def test_marked_has_styles_but_before_and_after_do_not(client: TestClient) -> None:
    _stage(client)
    assert "wx-chg-badge" in client.get("/admin/review/index.html?side=marked").text
    assert "wx-chg-badge" not in client.get("/admin/review/index.html?side=after").text


def test_unknown_page_and_bad_side(client: TestClient) -> None:
    assert client.get("/admin/review/nope.html").status_code == 404
    assert client.get("/admin/review/index.html?side=sideways").status_code == 422


def test_preview_review_block(client: TestClient) -> None:
    _stage(client)
    _patch(client, [{"file": "about", "path": "hero.title", "value": "About us"}])
    review = client.get("/api/admin/publish/preview").json()["review"]
    pages = {p["slug"]: p for p in review["pages"]}
    assert [p["slug"] for p in review["pages"]] == ["index", "about"]
    assert pages["index"] == {"slug": "index", "title": "Home", "count": 5, "notes": 1}
    assert pages["about"]["count"] == 1
    assert review["themeChanged"] is False
    assert review["pagesAdded"] == [] and review["pagesDeleted"] == []


def test_word_diff_rules() -> None:
    from wixy_server.review_marks import word_diff

    assert word_diff("Deep hydration glow", "Deep hydration and glow") == [
        ("=", "Deep hydration "),
        ("+", "and "),
        ("=", "glow"),
    ]
    assert word_diff("Alpha", "Beta") is None  # no shared words: caller shows old then new
    assert word_diff("", "Beta") is None


def test_before_and_after_tag_changed_elements_invisibly(client: TestClient) -> None:
    _stage(client)
    for side in ("before", "after"):
        soup = _soup(client.get(f"/admin/review/index.html?side={side}").text)
        tagged = soup.find_all(attrs={"data-wx-change": True})
        assert len(tagged) >= 4
        assert soup.find_all(["ins", "del"]) == []
        title = soup.find(attrs={"data-wx": "hero.title"})
        assert isinstance(title, Tag) and title.has_attr("data-wx-change")
    before_items = _soup(client.get("/admin/review/index.html?side=before").text).find_all(
        "li", attrs={"data-wx-change": True}
    )
    assert [i.get_text().strip() for i in before_items] == ["Two"]


def test_word_diff_splits_punctuation() -> None:
    from wixy_server.review_marks import word_diff

    assert word_diff("Meet Purdi", "Meet Purdi, your nurse") == [
        ("=", "Meet Purdi"),
        ("+", ", your nurse"),
    ]
