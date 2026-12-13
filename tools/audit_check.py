"""Check pip-audit's JSON report against tools/audit-accepted.json.

    uvx pip-audit -r req.txt --no-deps --disable-pip -f json -o audit.json || true
    python tools/audit_check.py audit.json

Prints a Markdown table of every vulnerable package (accepted or not) and exits 1 when one
is not in the accepted list (the nightly audit job is non-blocking: it shows, it doesn't stop).
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ACCEPTED = Path(__file__).with_name("audit-accepted.json")


def norm(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def main(path: str) -> int:
    report = json.loads(Path(path).read_text(encoding="utf-8"))
    accepted = {norm(k): v for k, v in json.loads(ACCEPTED.read_text(encoding="utf-8")).items() if not k.startswith("_")}
    rows, new = [], []
    for dep in report.get("dependencies", []):
        vulns = dep.get("vulns") or []
        if not vulns:
            continue
        name = norm(dep["name"])
        fixes = sorted({f for v in vulns for f in v.get("fix_versions", [])})
        reason = accepted.get(name)
        if reason is None:
            new.append(name)
        rows.append(f"| {dep['name']} | {dep['version']} | {len(vulns)} | {', '.join(fixes[:3]) or '-'} | {reason or '**NEW: not accepted**'} |")
    print("### Python dependency audit (pip-audit)\n")
    print("| Package | Version | Advisories | Fixed in | Accepted because |\n|---|---|---|---|---|")
    print("\n".join(rows) or "| (none) | | | | |")
    stale = sorted(set(accepted) - {norm(d["name"]) for d in report.get("dependencies", []) if d.get("vulns")})
    if stale:
        print(f"\nNo longer vulnerable (remove from audit-accepted.json): {', '.join(stale)}")
    if new:
        print(f"\n**{len(new)} vulnerable package(s) not in tools/audit-accepted.json:** {', '.join(new)}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1]))
