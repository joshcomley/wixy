"""Build the Windows x64 distribution with a clean CPython 3.14 installation."""

import json
import subprocess
import sys
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent


def build(output: Path):
    if sys.platform != "win32" or sys.version_info[:2] != (3, 14):
        raise RuntimeError("Build with 64-bit Python 3.14 on Windows.")
    output.mkdir(parents=True, exist_ok=False)
    deps = output / "deps"
    # Only the developer parity harness needs Playwright and its Node driver.
    pins = (ROOT / "requirements.txt").read_text(encoding="utf-8").splitlines()
    runtime = output / "runtime.txt"
    runtime.write_text(
        "\n".join(line for line in pins if not line.startswith("playwright==")),
        encoding="utf-8",
    )
    subprocess.run(
        [
            sys.executable,
            "-m",
            "pip",
            "install",
            "--only-binary=:all:",
            "--no-compile",
            "--target",
            str(deps),
            "-r",
            str(runtime),
        ],
        check=True,
    )
    python = Path(sys.base_prefix)
    files = (
        subprocess.check_output(
            ["git", "ls-files", "-z", "builder", "wixy_server", "projects", "LICENSE"], cwd=ROOT
        )
        .decode()
        .split("\0")
    )
    with ZipFile(output / "Wixie.zip", "w", compression=ZIP_DEFLATED, compresslevel=4) as archive:
        for name in files:
            if name == "projects/ca.json":
                project = json.loads((ROOT / name).read_text(encoding="utf-8"))
                project.update(
                    repo="https://github.invalid/unconfigured.git", domain="site.invalid"
                )
                archive.writestr("Wixie/app/" + name, json.dumps(project))
                continue
            if not name or "tests" in Path(name).parts or name.endswith(".map"):
                continue
            if not (
                name.startswith(("wixy_server/static/", "wixy_server/templates/"))
                or name.endswith((".py", ".json", ".html", ".txt", ".css", ".js"))
                or name == "LICENSE"
            ):
                continue
            archive.write(ROOT / name, "Wixie/app/" + name)
        for name in ("Open Wixie.cmd", "Change website.cmd", "START HERE.txt"):
            archive.write(HERE / name, "Wixie/" + name)
        archive.write(HERE / "launch.py", "Wixie/app/launch.py")
        for name in (
            "python.exe",
            "python3.dll",
            "python314.dll",
            "vcruntime140.dll",
            "vcruntime140_1.dll",
            "LICENSE.txt",
        ):
            archive.write(python / name, "Wixie/runtime/" + name)
        for directory, target in [
            (python / "DLLs", "DLLs"),
            (python / "Lib", "Lib"),
            (deps, "Lib/site-packages"),
        ]:
            for path in directory.rglob("*"):
                rel = path.relative_to(directory)
                if (
                    rel.parts[0]
                    in {
                        "site-packages",
                        "test",
                        "idlelib",
                        "tkinter",
                        "ensurepip",
                        "bin",
                        "Scripts",
                    }
                    or "__pycache__" in rel.parts
                ):
                    continue
                if path.is_file() and path.suffix not in {".pyc", ".pdb"}:
                    archive.write(path, f"Wixie/runtime/{target}/{rel.as_posix()}")
        archive.writestr(
            "Wixie/runtime/python314._pth",
            "python314.zip\n.\nDLLs\nLib\nLib/site-packages\n../app\n",
        )


if __name__ == "__main__":
    build(Path(sys.argv[1]).resolve())
