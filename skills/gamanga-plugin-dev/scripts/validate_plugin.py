#!/usr/bin/env python3
"""Static validator for Gamanga native JS source plugins (zero external deps)."""

import re
import sys
from pathlib import Path

KEY_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
SEMVER_RE = re.compile(r"^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$")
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


def validate_file(path: Path) -> list[str]:
    if not path.is_file():
        return [f"{path}: file not found"]
    try:
        content = path.read_text(encoding="utf-8")
    except UnicodeDecodeError as exc:
        return [f"{path}: invalid UTF-8 ({exc})"]

    errors: list[str] = []
    if not re.search(r"class\s+\w+\s+extends\s+ComicSource\b", content):
        errors.append(f"{path}: missing 'class ... extends ComicSource'")

    key = _extract_prop(content, "key").lower()
    name = _extract_prop(content, "name")
    version = _extract_prop(content, "version")

    if not KEY_RE.match(key):
        errors.append(f"{path}: invalid or missing key={key!r}")
    if not name:
        errors.append(f"{path}: missing name property")
    if not SEMVER_RE.match(version):
        errors.append(f"{path}: invalid SemVer version={version!r}")

    for label, pat in FORBIDDEN_PATTERNS:
        if pat.search(content):
            errors.append(f"{path}: forbidden pattern detected ({label})")
    return errors


def main() -> int:
    if len(sys.argv) < 2:
        print("Usage: python validate_plugin.py <plugin.js> [...]", file=sys.stderr)
        return 2

    has_error = False
    for arg in sys.argv[1:]:
        p = Path(arg)
        errs = validate_file(p)
        if errs:
            has_error = True
            for err in errs:
                print(f"[ERROR] {err}", file=sys.stderr)
        else:
            print(f"[OK] {p}")
    return 1 if has_error else 0


if __name__ == "__main__":
    raise SystemExit(main())
