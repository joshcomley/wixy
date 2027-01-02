"""Wixie laptop entry point. Packaged beside the engine and projects/."""

import hashlib
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import webbrowser
from contextlib import contextmanager
from pathlib import Path

import uvicorn
from starlette.requests import Request
from starlette.responses import PlainTextResponse, RedirectResponse

from wixy_server import app as engine
from wixy_server.checkout import configure_laptop
from wixy_server.livechat.cookout_visuals import empty_manifest, load_visuals
from wixy_server.registry import load_registry
from wixy_server.storage import project_paths

HOST = "127.0.0.1"
ROOT = Path(__file__).resolve().parent
INSTRUCTIONS = """You are helping the owner edit her Cottage Aesthetics website in Wixie.
Work only on site content, templates and assets in this clone. Use plain English.
Before editing, check git status and fast-forward from origin main if clean.
Preserve existing work. Stop and explain conflicts. Never force, reset or clean.
Show the changes, ask before committing and pushing to main for Wixie review.
Stage only the agreed files. Never push tags or wixy-live, or deploy anything.
After pushing, ask her to refresh Wixie in a few seconds, review, and click Publish.
Visual editor drafts live separately. Avoid editing the same fields in both."""
BLOCKED = (
    "/internal",
    "/api/admin/chat",
    "/api/admin/server",
    "/api/admin/engine",
    "/api/admin/ai",
    "/api/admin/system",
    "/api/admin/report",
    "/admin/server",
    "/admin/chat",
    "/admin/guide",
)


def protect(app, host, key):
    origin = "http://" + host

    @app.middleware("http")
    async def local_only(request: Request, call_next):
        headers = request.headers
        path = request.url.path
        if headers.getlist("host") != [host] or headers.get("origin", origin) != origin:
            return PlainTextResponse("Open Wixie from the launcher.", 403)
        if path == "/open/" + key and request.method == "GET":
            response = RedirectResponse("/admin/", 303)
            response.set_cookie("wixie", key, httponly=True, samesite="strict")
            response.headers["Referrer-Policy"] = "no-referrer"
            response.headers["Cache-Control"] = "no-store"
            return response
        if (
            request.cookies.get("wixie") != key
            or headers.get("sec-fetch-site", "none") not in ("none", "same-origin")
            or (request.method not in ("GET", "HEAD") and "origin" not in headers)
        ):
            return PlainTextResponse("Reopen Wixie from the launcher.", 403)
        if path.startswith(BLOCKED):
            return PlainTextResponse("Unavailable on laptop", 404)
        response = await call_next(request)
        response.headers["X-Frame-Options"] = "SAMEORIGIN"
        response.headers["Referrer-Policy"] = "no-referrer"
        return response


DEFAULT_SITE = "https://github.com/joshcomley/cottage-aesthetics-preview.git"


def destination(home):
    settings = home / "website.json"
    if settings.exists() and "--change-site" not in sys.argv:
        data = json.loads(settings.read_text(encoding="utf-8"))
        url, domain = data["repo"], data["domain"]
    else:
        print("Welcome, Purdi. Publish updates the selected website.")
        print("Press Enter for Josh's current Cottage Aesthetics site:", DEFAULT_SITE)
        url = input("Or paste your own site repository URL: ").strip().rstrip("/")
        if not url:
            url, domain = DEFAULT_SITE, "ca.cinnamons.uk"
        else:
            domain = input("Public domain (optional, without https://): ").strip().lower()
    match = re.fullmatch(r"https://github\.com/([A-Za-z0-9-]+)/([A-Za-z0-9_.-]+)", url)
    if not match or not match[2].removesuffix(".git").strip("."):
        raise RuntimeError("Use a https://github.com/owner/repository address.")
    if domain and not re.fullmatch(r"[a-z0-9-]+(?:\.[a-z0-9-]+)+", domain):
        raise RuntimeError("Enter only the domain, such as www.example.com.")
    url = url.removesuffix(".git") + ".git"
    return url, domain or f"github.com/{match[1]}/{match[2].removesuffix('.git')}/actions"


def matches_push(actual, expected):
    # The managed workstation routes Git writes through its own transport.
    # Keep that routing intact and reject multiple or redirected destinations.
    return actual in (expected, "cmdcap::" + expected)


def sync(url, folder):
    def git(*args):
        return subprocess.check_output(["git", "-C", str(folder), *args], text=True).strip()

    if not (folder / ".git").is_dir():
        folder.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "clone", "--branch", "main", url, str(folder)], check=True)
    if (
        git("remote", "get-url", "origin") != url
        or not matches_push(git("remote", "get-url", "--push", "--all", "origin"), url)
        or git("branch", "--show-current") != "main"
    ):
        raise RuntimeError(
            f"Unexpected repository or branch in {folder}. Your files are unchanged."
        )
    if git("status", "--porcelain"):
        print(f"Keeping unfinished changes in {folder}. Check these before editing.")
        return
    git("pull", "--ff-only", "origin", "main")


def prepare(root, home):
    for name in tuple(os.environ):
        if name.startswith("WIXY_"):
            del os.environ[name]
    os.environ.update(WIXY_ENV="dev", WIXY_DEV_NO_AUTH="1")
    url, domain = destination(home)
    os.environ.update(WIXY_SITE_REPO=url, WIXY_DOMAIN=domain)
    project = load_registry(root).get("ca")
    print("Wixie will publish to", url)
    workspace = home / hashlib.sha256(url.lower().encode()).hexdigest()[:16]
    storage = workspace / "Storage"
    repo = project_paths(storage, "ca").repo
    site = workspace / "Site"
    sync(project.repo, site)
    sync(project.repo, repo)
    settings = home / "website.json"
    if not settings.exists() or "--change-site" in sys.argv:
        pending = settings.with_suffix(".tmp")
        pending.write_text(
            json.dumps({"repo": url, "domain": domain if "/" not in domain else ""}),
            encoding="utf-8",
        )
        pending.replace(settings)
    configure_laptop(repo)
    engine._ADMIN_SHELL_HTML = engine._ADMIN_SHELL_HTML.replace(
        "</head>",
        '<style>[data-route-kind="chat"],[data-route-kind="server"]'
        "{display:none!important}</style></head>",
    )
    app = engine.create_app(
        storage_root=storage,
        wixy_repo_root=root,
        watcher_interval_s=10,
        cookout_visuals=load_visuals([], manifest=empty_manifest()),
    )
    return app, site


@contextmanager
def listener(home):
    import msvcrt

    home.mkdir(parents=True, exist_ok=True)
    with (home / "session.lock").open("a+b") as lock, socket.socket() as sock:
        lock.seek(0)
        try:
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError as exc:
            raise RuntimeError("Wixie is already open. Check your other windows.") from exc
        sock.bind((HOST, 0))
        yield sock


def main():
    home = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "Wixie"
    claude = shutil.which("claude")
    if not claude or not shutil.which("git"):
        raise RuntimeError("Install Git and Claude Code first. See START HERE.txt.")
    with listener(home) as sock:
        print("Opening Wixie. Checking GitHub for updates…")
        app, site = prepare(ROOT, home)
        host = f"{HOST}:{sock.getsockname()[1]}"
        key = secrets.token_urlsafe()
        protect(app, host, key)
        ready = threading.Event()

        class Server(uvicorn.Server):
            async def startup(self, sockets=None):
                await super().startup(sockets)
                ready.set()

        server = Server(
            uvicorn.Config(
                app, ws="none", proxy_headers=False, access_log=False, log_level="warning"
            )
        )
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            if not ready.wait(90) or not server.started:
                raise RuntimeError("Wixie could not start. Check the messages above.")
            url = f"http://{host}/open/{key}"
            if not webbrowser.open(url):
                print("Open this private link in your browser:", url)
            subprocess.run([claude, "--append-system-prompt", INSTRUCTIONS], cwd=site)
            input("Wixie is still open. Finish publishing, then press Enter to close it.")
        finally:
            server.should_exit = True
            thread.join(15)


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
