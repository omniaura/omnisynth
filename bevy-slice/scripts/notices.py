#!/usr/bin/env python3
"""Collect declared licenses and notices for this crate's resolved host closure."""
import json
from pathlib import Path
import subprocess

host = next(line.split(": ", 1)[1] for line in subprocess.check_output(["rustc", "-vV"], text=True).splitlines() if line.startswith("host: "))
metadata = json.loads(subprocess.check_output(["cargo", "metadata", "--locked", "--format-version", "1", "--filter-platform", host], text=True))
nodes = {node["id"]: node for node in metadata["resolve"]["nodes"]}
reachable = set()
pending = [metadata["resolve"]["root"]]
while pending:
    package = pending.pop()
    if package in reachable:
        continue
    reachable.add(package)
    pending.extend(dep["pkg"] for dep in nodes[package]["deps"])
packages = sorted((p for p in metadata["packages"] if p["id"] in reachable), key=lambda p: (p["name"], p["version"]))
if any("hydra" in p["name"] or "strudel" in p["name"] for p in packages):
    raise SystemExit("Resolved dependency closure contains a Hydra/Strudel package")
output = Path("target/distribution")
output.mkdir(parents=True, exist_ok=True)
inventory = [{"name": p["name"], "version": p["version"], "license": p["license"], "repository": p["repository"]} for p in packages]
(output / "dependency-licenses.json").write_text(json.dumps({"target": host, "packages": inventory}, indent=2))
SENSITIVE_EXTS = {".p8", ".p12", ".pem", ".key", ".mobileprovision", ".cer", ".crt", ".jks", ".keystore"}
SENSITIVE_NAMES = {".env", ".npmrc", ".yarnrc", ".pypirc", ".netrc", ".git", ".tmp", "node_modules", ".ds_store"}


def safe_notice_file(candidate: Path, boundary: Path) -> Path | None:
    """Resolve `candidate` and return it only if it is a regular non-sensitive file inside `boundary`."""
    try:
        resolved = candidate.resolve(strict=True)
    except OSError:
        return None
    if not resolved.is_relative_to(boundary) or not resolved.is_file():
        return None

    def is_sensitive_segment(segment: str) -> bool:
        lower = segment.lower()
        if lower in SENSITIVE_NAMES or lower.startswith(".env."):
            return True
        return Path(lower).suffix in SENSITIVE_EXTS

    for part in resolved.relative_to(boundary).parts:
        if is_sensitive_segment(part):
            return None
    try:
        cand_rel_parts = candidate.relative_to(boundary).parts
    except ValueError:
        cand_rel_parts = (candidate.name,)
    for part in cand_rel_parts:
        if is_sensitive_segment(part):
            return None
    return resolved


with (output / "THIRD_PARTY.txt").open("w") as report:
    report.write("OmniSynth Bevy Slice: resolved dependency notices\nDeclared licenses are inventory, not a substitute for reviewing license terms.\n")
    for package in packages:
        root = Path(package["manifest_path"]).parent
        root_real = root.resolve(strict=True)
        report.write(f'\n\n=== {package["name"]} {package["version"]}: {package["license"]} ===\n')
        candidates = [p for p in root.iterdir() if p.name.upper().startswith(("LICENSE", "COPYING", "NOTICE"))]
        if package["license_file"]:
            lf = Path(package["license_file"])
            if not lf.is_absolute():
                candidates.append(root / lf)
        files = []
        for candidate in candidates:
            safe = safe_notice_file(candidate, root_real)
            if safe is not None:
                files.append(safe)
        for path in sorted(set(files)):
            report.write(f"\n--- {path.name} ---\n")
            report.write(path.read_text(errors="replace"))
    third_party_root = Path("third-party").resolve(strict=True)
    for candidate in sorted(Path("third-party").iterdir()):
        safe = safe_notice_file(candidate, third_party_root)
        if safe is None:
            continue
        report.write(f"\n\n=== Explicit bundled notice: {safe.name} ===\n")
        report.write(safe.read_text(errors="replace"))
print(f"Collected notices for {len(packages)} resolved packages on {host}; no Hydra/Strudel packages.")
