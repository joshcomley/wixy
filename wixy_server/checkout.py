"""Site-repo checkout manager: clone-if-absent, then fetch + fast-forward-only
(spec/04 §2, §7; spec/01 §1: "Storage\\...\\repo\\ ... fetch/ff-only").

This is Wixy's OWN working copy of the site repo — never a cmd workspace, never
authored by agents (spec/04 §2). Only read-only git operations are called from
THIS module's own functions (clone, fetch, `merge --ff-only`, `rev-parse`,
`log`) — `wixy_server.publisher` (milestone 9) is the only caller that commits,
pushes, or tags, but it reuses `run_git` (below) rather than re-implementing the
subprocess convention, since that convention (not the read-only-ness) is what's
actually shared. A full clone (no `--depth`/`--single-branch`) is used deliberately
— restore (milestone 9, spec/04 §5) needs an arbitrary historical tree, which a
shallow clone can't serve; this project has already hit a real bug from a
shallow-clone/short-SHA combination elsewhere in its history (see the wixy
`decisions/` log), so this module avoids that shape entirely.

Every git subprocess passes `-c credential.helper=` and a timeout, per the fleet's
git-subprocess convention.
"""

from __future__ import annotations

import subprocess
from dataclasses import dataclass
from pathlib import Path

from wixy_server.treelock import tree_lock

_GIT_TIMEOUT_S = 60
_laptop_repo: Path | None = None


def configure_laptop(repo: Path) -> None:
    """Called only in the dedicated laptop process, before starting any threads."""
    global _laptop_repo
    _laptop_repo = repo.resolve()


def is_laptop_repo(repo: Path | None) -> bool:
    return _laptop_repo is not None and repo is not None and repo.resolve() == _laptop_repo


_LOG_FIELD_SEP = "\x1f"  # ASCII unit separator — never appears in a commit subject/author

LIVE_MIRROR_REF = "wixy-live"
"""The branch on the site repo's origin that the wixy server force-pushes the current
live pointer's sha to, on every successful publish and restore — the ref the GitHub
Pages deploy workflow watches (spec/independence's go-live design; decisions/ entry
for the GitHub Pages architecture). Only this server ever writes it."""


class CheckoutError(Exception):
    """A git operation against the site-repo checkout failed."""


def run_git(args: list[str], *, cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
    """The shared git-subprocess runner (credential.helper disabled, timeout-bounded)
    — every git invocation anywhere in `wixy_server`, read or write, goes through
    this one function so the convention can't silently drift between callers."""
    # Laptop setup pre-clones with the owner's Git. Only that checkout may
    # continue using the owner's configured credential manager.
    options = [] if is_laptop_repo(cwd) else ["-c", "credential.helper="]
    return subprocess.run(
        ["git", *options, *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=_GIT_TIMEOUT_S,
    )


def ensure_checkout(repo_url: str, default_branch: str, checkout_dir: Path) -> None:
    """Clone `repo_url` into `checkout_dir` if it's not already a git checkout;
    otherwise fetch + fast-forward the working tree to `origin/<default_branch>`.

    Raises `CheckoutError` (with the git stderr) on any failure. A non-fast-forward
    local state is treated as a bug, never silently forced (spec/04 §5 step 1).
    """
    with tree_lock():
        if (checkout_dir / ".git").exists():
            _fetch_and_fast_forward(checkout_dir, default_branch)
            return

        checkout_dir.parent.mkdir(parents=True, exist_ok=True)
        result = run_git(["clone", "--branch", default_branch, repo_url, str(checkout_dir)])
        if result.returncode != 0:
            raise CheckoutError(f"git clone failed: {result.stderr.strip()}")


def _fetch_and_fast_forward(checkout_dir: Path, default_branch: str) -> None:
    fetch = run_git(["fetch", "origin"], cwd=checkout_dir)
    if fetch.returncode != 0:
        raise CheckoutError(f"git fetch failed: {fetch.stderr.strip()}")

    merge = run_git(["merge", "--ff-only", f"origin/{default_branch}"], cwd=checkout_dir)
    if merge.returncode != 0:
        raise CheckoutError(
            "git merge --ff-only failed (a non-fast-forward local state is a bug — "
            f"never force it): {merge.stderr.strip()}"
        )


def push_live_mirror(repo: Path, sha: str) -> bool:
    """Force-push `sha` to `refs/heads/wixy-live` on `repo`'s origin. Force is
    required — a restore can move this ref BACKWARDS (non-fast-forward) to an
    older sha, which a plain push would reject.

    Advisory only: retries once, then gives up and returns `False` rather than
    raising, since a failed mirror push must never fail or block a publish/
    restore — the public site simply lags until the next successful one heals
    it. Every exception a git subprocess can raise (a timeout, a missing
    executable) is swallowed for the same reason.
    """
    for _attempt in range(2):
        try:
            result = run_git(
                ["push", "--force", "origin", f"{sha}:refs/heads/{LIVE_MIRROR_REF}"], cwd=repo
            )
        except subprocess.SubprocessError, OSError:
            continue
        if result.returncode == 0:
            return True
    return False


def current_sha(checkout_dir: Path) -> str:
    """The checkout's current `HEAD` commit SHA."""
    result = run_git(["rev-parse", "HEAD"], cwd=checkout_dir)
    if result.returncode != 0:
        raise CheckoutError(f"git rev-parse HEAD failed: {result.stderr.strip()}")
    return result.stdout.strip()


@dataclass(frozen=True, slots=True)
class UpstreamCommit:
    """One commit reachable from HEAD but not yet published (spec/04 §7's
    `aheadOfPublished` — what the AI lane has merged since the last publish)."""

    sha: str
    subject: str
    author: str
    when: str


def commits_ahead(checkout_dir: Path, since_sha: str) -> list[UpstreamCommit]:
    """Commits in `since_sha..HEAD`, newest first (git log's own default order).

    `since_sha` is normally the published version's SHA (`live.json`); this function
    has no opinion on what it means when there's no live pointer yet — the caller
    decides that (spec/04 §8's `/api/admin/state`)."""
    sep = _LOG_FIELD_SEP
    result = run_git(
        ["log", f"{since_sha}..HEAD", f"--format=%H{sep}%s{sep}%an{sep}%aI"],
        cwd=checkout_dir,
    )
    if result.returncode != 0:
        raise CheckoutError(f"git log failed: {result.stderr.strip()}")

    commits: list[UpstreamCommit] = []
    for line in result.stdout.splitlines():
        if not line:
            continue
        sha, subject, author, when = line.split(_LOG_FIELD_SEP)
        commits.append(UpstreamCommit(sha=sha, subject=subject, author=author, when=when))
    return commits
