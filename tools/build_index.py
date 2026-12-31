#!/usr/bin/env python3
"""Generate and validate index.json for the Gamanga native plugin repository."""

import argparse
import datetime
import hashlib
import json
import os
import pathlib
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SCRIPTS_DIR = os.path.join(ROOT, "scripts")
INDEX_PATH = os.path.join(ROOT, "index.json")

KEY_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
CLASS_START_RE = re.compile(r"class\s+\w+\s+extends\s+ComicSource\b[^{]*\{")
PROP_RE_TEMPLATE = r"""^[ \t]{{2,4}}{prop}\s*=\s*(["'])([^"']+)\1\s*;?\s*$"""
FORBIDDEN_PATTERNS = [
    ("file:// URI", re.compile(r"file://", re.IGNORECASE)),
    ("Windows local path", re.compile(r"[A-Za-z]:\\(?:Users|Windows|Program Files)\\", re.IGNORECASE)),
    ("POSIX home path", re.compile(r"/(?:Users|home)/[A-Za-z0-9._-]+/", re.IGNORECASE)),
    ("Hardcoded Bearer token", re.compile(r"Bearer\s+[A-Za-z0-9._\-]{24,}", re.IGNORECASE)),
    ("Dynamic eval() call", re.compile(r"(?<![.\w/])eval\s*\(")),
    ("Dynamic new Function()", re.compile(r"\bnew\s+Function\s*\(")),
]


def _extract_prop(text: str, prop: str) -> str:
    cls_match = CLASS_START_RE.search(text)
    scope = text[cls_match.end():cls_match.end() + 4096] if cls_match else text
    m = re.search(PROP_RE_TEMPLATE.format(prop=re.escape(prop)), scope, re.MULTILINE)
    return m.group(2).strip() if m else ""


def _extract_description(text: str) -> str:
    lines = text.splitlines()
    for line in lines[:3]:
        stripped = line.strip()
        if stripped.startswith("//"):
            comment = stripped[2:].strip()
            if comment and not comment.startswith("设计约束"):
                return comment
    return ""


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()



FORM_META = {
    "g-copymanga": ("漫画", ["CN"], False, True, False),
    "g-goda": ("漫画", ["CN"], False, True, False),
    "g-hitomi": ("图库", ["多语言"], True, False, False),
    "g-jmcomic": ("漫画", ["CN"], True, False, False),
    "g-komiic": ("漫画", ["TW"], False, False, False),
    "g-mangabz": ("漫画", ["CN"], False, False, False),
    "g-mangadex": ("漫画", ["多语言"], False, False, False),
    "g-nhentai": ("图库", ["多语言"], True, False, False),
    "g-rawkuma": ("漫画", ["JP"], False, False, False),
    "g-wnacg": ("图库", ["CN"], True, False, False),
}

def _load_existing_descriptions() -> dict:
    if not os.path.isfile(INDEX_PATH):
        return {}
    try:
        with open(INDEX_PATH, "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return {}
    items = data if isinstance(data, list) else data.get("sources") or data.get("plugins") or []
    out = {}
    for item in items:
        if isinstance(item, dict) and item.get("key") and item.get("description"):
            out[str(item["key"]).strip().lower()] = str(item["description"]).strip()
    return out


def scan_plugins(normalize_lf: bool = False) -> tuple[list[dict], list[str]]:
    errors: list[str] = []
    entries: list[dict] = []
    seen_keys: set[str] = set()
    existing_desc = _load_existing_descriptions()

    if not os.path.isdir(SCRIPTS_DIR):
        return [], [f"Missing scripts directory: {SCRIPTS_DIR}"]

    for name in sorted(os.listdir(SCRIPTS_DIR)):
        if not name.endswith(".js"):
            continue
        full_path = os.path.join(SCRIPTS_DIR, name)
        rel_path = f"scripts/{name}"
        try:
            raw_bytes = pathlib.Path(full_path).read_bytes()
        except OSError as exc:
            errors.append(f"{rel_path}: failed to read ({exc})")
            continue
        if b"\r" in raw_bytes:
            if normalize_lf:
                raw_bytes = raw_bytes.replace(b"\r\n", b"\n").replace(b"\r", b"\n")
                pathlib.Path(full_path).write_bytes(raw_bytes)
                print(f"[FIX] Normalized CRLF -> LF: {rel_path}")
            else:
                errors.append(f"{rel_path}: contains CRLF/CR; must use LF to match GitHub raw sha256")
                continue
        try:
            content = raw_bytes.decode("utf-8")
        except UnicodeDecodeError as exc:
            errors.append(f"{rel_path}: invalid UTF-8 ({exc})")
            continue

        key = _extract_prop(content, "key").lower()
        plugin_name = _extract_prop(content, "name")
        version = _extract_prop(content, "version")

        if not KEY_RE.match(key):
            errors.append(f"{rel_path}: invalid or missing key={key!r}")
        elif key in seen_keys:
            errors.append(f"{rel_path}: duplicate plugin key={key!r}")
        else:
            seen_keys.add(key)

        if not plugin_name:
            errors.append(f"{rel_path}: missing name property")
        if not re.match(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$", version):
            errors.append(f"{rel_path}: invalid SemVer version={version!r}")
        if not re.search(r"class\s+\w+\s+extends\s+ComicSource\b", content):
            errors.append(f"{rel_path}: missing 'class ... extends ComicSource'")

        for label, pat in FORBIDDEN_PATTERNS:
            if pat.search(content):
                errors.append(f"{rel_path}: forbidden pattern detected ({label})")

        mtime = os.path.getmtime(full_path)
        updated_at = datetime.date.fromtimestamp(mtime).isoformat()
        desc = re.sub(r"\s+", " ", re.sub(r"\s*V\d+\s+", " ", (existing_desc.get(key) or _extract_description(content)).replace("Gamanga 原生完全版插件", "Gamanga 原生插件").replace("Gamanga 专用版插件", "Gamanga 原生插件"))).replace("） ", "）").strip()

        entries.append(
            {
                "key": key,
                "name": plugin_name,
                "version": version,
                "fileName": rel_path,
                "description": desc,
                "sha256": _sha256_file(full_path),
                "dedicated": True,
                "category": FORM_META.get(key, ("漫画", ["CN"], False, False, False))[0],
                "languages": FORM_META.get(key, ("漫画", ["CN"], False, False, False))[1],
                "nsfw": FORM_META.get(key, ("漫画", ["CN"], False, False, False))[2],
                "requiresBrowser": FORM_META.get(key, ("漫画", ["CN"], False, False, False))[3],
                "requiresLogin": FORM_META.get(key, ("漫画", ["CN"], False, False, False))[4],
                "updatedAt": updated_at,
            }
        )

    if not entries and not errors:
        errors.append("No plugin scripts found under scripts/")
    return entries, errors


def check_existing_index(expected_entries: list[dict]) -> list[str]:
    if not os.path.isfile(INDEX_PATH):
        return [f"Missing {INDEX_PATH}; run without --check to generate it."]
    try:
        with open(INDEX_PATH, "r", encoding="utf-8") as fh:
            current = json.load(fh)
    except (OSError, ValueError) as exc:
        return [f"Failed to read {INDEX_PATH}: {exc}"]

    if not isinstance(current, list):
        return ["index.json must be a JSON array."]

    errors: list[str] = []
    if len(current) != len(expected_entries):
        errors.append(f"Entry count mismatch: index.json={len(current)}, scripts={len(expected_entries)}")
        return errors

    expected_by_key = {e["key"]: e for e in expected_entries}
    seen_keys: set[str] = set()
    for item in current:
        if not isinstance(item, dict):
            errors.append("index.json contains non-object entry")
            continue
        key = str(item.get("key", "")).strip().lower()
        if key in seen_keys:
            errors.append(f"index.json contains duplicate plugin key={key!r}")
            continue
        seen_keys.add(key)
        exp = expected_by_key.get(key)
        if not exp:
            errors.append(f"index.json contains unknown plugin key={key!r}")
            continue
        for field in ("name", "version", "fileName", "sha256"):
            if item.get(field) != exp[field]:
                errors.append(
                    f"index.json[{key}].{field} mismatch: index={item.get(field)!r}, actual={exp[field]!r}"
                )
    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description="Build or validate Gamanga plugin repository index.json")
    parser.add_argument("--check", action="store_true", help="Validate scripts and index.json without writing")
    args = parser.parse_args()

    entries, errors = scan_plugins(normalize_lf=not args.check)
    if errors:
        for err in errors:
            print(f"[ERROR] {err}", file=sys.stderr)
        return 1

    if args.check:
        idx_errors = check_existing_index(entries)
        if idx_errors:
            for err in idx_errors:
                print(f"[ERROR] {err}", file=sys.stderr)
            return 1
        print(f"[OK] Validated {len(entries)} plugin(s) and index.json")
        return 0

    with open(INDEX_PATH, "w", encoding="utf-8", newline="\n") as fh:
        json.dump(entries, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    print(f"[OK] Wrote {INDEX_PATH} with {len(entries)} plugin(s)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
