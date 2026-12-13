"""Compare upstream RC-stable-audio-tools' setup.py dependencies with our pyproject.toml.

    uv run --no-project --python 3.12 tools/upstream_deps.py            # local setup.py
    uv run --no-project --python 3.12 tools/upstream_deps.py <sha|ref>  # upstream at that commit

Prints a Markdown report: packages only upstream has, only we have, and different pins.
pyproject.toml is the source of truth here; setup.py is upstream's file, kept for merges.
"""
from __future__ import annotations

import ast
import re
import sys
import tomllib
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UPSTREAM_RAW = "https://raw.githubusercontent.com/RoyalCities/RC-stable-audio-tools/{ref}/setup.py"


def norm(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def split_req(req: str) -> tuple[str, str]:
    req = req.split(";")[0].strip()
    m = re.match(r"([A-Za-z0-9_.\-]+)(\[[^\]]*\])?\s*(.*)", req)
    return (norm(m.group(1)), m.group(3).strip()) if m else (norm(req), "")


def setup_requires(source: str) -> dict[str, str]:
    tree = ast.parse(source)
    for node in ast.walk(tree):
        if isinstance(node, ast.keyword) and node.arg == "install_requires":
            return dict(split_req(ast.literal_eval(elt)) for elt in node.value.elts)
    raise SystemExit("no install_requires in setup.py")


def pyproject_requires() -> dict[str, str]:
    data = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    return dict(split_req(r) for r in data["project"]["dependencies"])


def report(upstream: dict[str, str], ours: dict[str, str], label: str) -> str:
    only_up = sorted(set(upstream) - set(ours))
    only_us = sorted(set(ours) - set(upstream))
    changed = sorted(n for n in set(upstream) & set(ours) if upstream[n].replace(" ", "") != ours[n].replace(" ", ""))
    lines = [f"### Dependencies: {label} vs pyproject.toml", ""]
    lines += ["**Only upstream** (add to pyproject.toml if needed):", *(f"- `{n}{upstream[n]}`" for n in only_up)] if only_up else ["Only upstream: none"]
    lines += ["", "**Different pins** (upstream -> ours):", *(f"- `{n}`: `{upstream[n] or '*'}` -> `{ours[n] or '*'}`" for n in changed)] if changed else ["", "Different pins: none"]
    lines += ["", f"Only ours: {len(only_us)} package(s) ({', '.join(only_us[:12])}{'...' if len(only_us) > 12 else ''})"]
    return "\n".join(lines)


def main() -> None:
    if len(sys.argv) > 1:
        ref = sys.argv[1]
        with urllib.request.urlopen(UPSTREAM_RAW.format(ref=ref), timeout=30) as r:
            source, label = r.read().decode("utf-8"), f"upstream setup.py @ {ref[:12]}"
    else:
        source, label = (ROOT / "setup.py").read_text(encoding="utf-8"), "setup.py (local copy)"
    print(report(setup_requires(source), pyproject_requires(), label))


if __name__ == "__main__":
    main()
