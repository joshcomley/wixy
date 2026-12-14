"""Human wording on the review-drawer / History diff payloads (decisions/00219)."""

from __future__ import annotations

import json
from pathlib import Path

from builder.config import MediaConfig, ProjectConfig
from builder.jsontypes import JsonObject
from builder.render import SiteSource, load_site_source
from wixy_server.diff_labels import DiffLabeler, humanize_key

_PAGE = """<!DOCTYPE html>
<html><head><title>placeholder</title></head>
<body>
<!-- wx:partial header -->
<section class="page-hero">
  <p class="eyebrow" data-wx="pageHero.eyebrow">x</p>
  <h1 data-wx="pageHero.title">x</h1>
</section>
<section class="treat">
  <div class="draft-flag" data-wx="draftFlag">note</div>
  <p class="eyebrow" data-wx="intro.eyebrow">x</p>
  <h2 data-wx="intro.title">x</h2>
  <p data-wx="intro.body1">x</p>
  <p data-wx="intro.body2">x</p>
  <a class="btn" href="#" data-wx-href="intro.ctaHref" data-wx="intro.cta">x</a>
  <ul data-wx-list="intro.items"><li data-wx-list-item data-wx=".t">x</li></ul>
</section>
<!-- wx:partial footer -->
<!-- wx:partial booking-modal -->
</body></html>
"""
_FOOTER = '<body><footer><p data-wx="@footerBlurb">x</p></footer></body>\n'


def _site(tmp_path: Path) -> SiteSource:
    (tmp_path / "pages").mkdir()
    (tmp_path / "partials").mkdir()
    (tmp_path / "content").mkdir()
    (tmp_path / "pages" / "skin-boosters.html").write_text(_PAGE, encoding="utf-8")
    (tmp_path / "pages" / "plain-page.html").write_text(
        _PAGE.replace("draft-flag", "x"), encoding="utf-8"
    )
    for name in ("header", "booking-modal"):
        (tmp_path / "partials" / f"{name}.html").write_text("<body></body>\n", encoding="utf-8")
    (tmp_path / "partials" / "footer.html").write_text(_FOOTER, encoding="utf-8")
    content: JsonObject = {
        "meta": {"title": "Skin Boosters in Hartlebury — Site", "navLabel": "Skin Boosters"},
        "draftFlag": "note",
        "pageHero": {"eyebrow": "e", "title": "Skin Boosters in Hartlebury"},
        "intro": {"title": "Quality &amp; <em>more</em>", "body1": "a", "body2": "b"},
    }
    (tmp_path / "content" / "skin-boosters.json").write_text(json.dumps(content), encoding="utf-8")
    (tmp_path / "content" / "plain-page.json").write_text(
        json.dumps(
            {
                "meta": {"title": "Plain Title | Site"},
                **{k: v for k, v in content.items() if k != "meta"},
            }
        ),
        encoding="utf-8",
    )
    (tmp_path / "content" / "_global.json").write_text(
        json.dumps({"footerBlurb": "hi"}), encoding="utf-8"
    )
    project = ProjectConfig(
        slug="t",
        name="T",
        repo="x",
        default_branch="main",
        cmd_project="t",
        domain="t.invalid",
        locale="en-GB",
        indexable=False,
        media=MediaConfig(max_long_side_px=2000, jpeg_quality=85),
        preview_only_classes=("draft-flag",),
    )
    return load_site_source(tmp_path, project, None)


def _entry(key: str, kind: str = "text") -> JsonObject:
    return {"key": key, "kind": kind, "old": "a", "new": "b"}


def test_titles(tmp_path: Path) -> None:
    labeler = DiffLabeler.build(_site(tmp_path))
    assert labeler.titles["skin-boosters"] == "Skin Boosters"
    assert labeler.titles["plain-page"] == "Plain Title"
    assert labeler.titles["_global"] == "Whole site"
    assert labeler.titles["theme"] == "Theme"


def test_preview_only_note_is_labelled(tmp_path: Path) -> None:
    out = DiffLabeler.build(_site(tmp_path)).annotate("skin-boosters", _entry("draftFlag"))
    assert out["label"] == "Note for you (never shown on your website)"
    assert out["previewOnly"] is True
    assert "hint" not in out
    assert out["old"] == "a" and out["new"] == "b"


def test_element_kinds_numbering_and_hint(tmp_path: Path) -> None:
    labeler = DiffLabeler.build(_site(tmp_path))

    def ann(key: str, kind: str = "text") -> JsonObject:
        return labeler.annotate("skin-boosters", _entry(key, kind))

    assert ann("pageHero.title")["label"] == "Main heading"
    assert ann("intro.title")["label"] == "Heading"
    assert "hint" not in ann("intro.title")  # a heading is its own section's name
    assert ann("intro.eyebrow")["label"] == "Small heading"
    assert ann("intro.body1")["label"] == "Paragraph 1"
    assert ann("intro.body2")["label"] == "Paragraph 2"
    assert ann("intro.body1")["hint"] == "Section “Quality & more”"
    assert ann("intro.cta")["label"] == "Button text"
    assert ann("intro.ctaHref", "href")["label"] == "Button link"
    assert ann("intro.items", "list")["label"] == "List"
    assert "previewOnly" not in ann("intro.body1")


def test_global_key_in_footer(tmp_path: Path) -> None:
    out = DiffLabeler.build(_site(tmp_path)).annotate("_global", _entry("footerBlurb"))
    assert out["label"] == "Paragraph"
    assert out["hint"] == "In the footer"


def test_unknown_key_falls_back_to_humanised(tmp_path: Path) -> None:
    labeler = DiffLabeler.build(_site(tmp_path))
    assert (
        labeler.annotate("theme", _entry("colors.brandPrimary", "theme"))["label"]
        == "Colour: Brand primary"
    )
    assert labeler.annotate("skin-boosters", _entry("mystery.someKey"))["label"] == "Some key"


def test_humanize_key() -> None:
    assert humanize_key("pageHero.draftFlag") == "Draft flag"
    assert humanize_key("@hours") == "Hours"
