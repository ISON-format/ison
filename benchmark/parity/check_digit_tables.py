#!/usr/bin/env python3
"""Check the embedded Unicode decimal-digit tables against Python's.

ison-py quotes a string if float() would read it as a number, and float() takes
any Unicode general-category Nd digit. ison-go, ison-cs, ison-ts and ison-js get
the digit set from their runtime. ison-rust and ison-cpp cannot, so each embeds
a table copied from Python's `unicodedata`. This script keeps those two honest:

  * the Rust and C++ tables must be identical (always an error otherwise);
  * neither may hold a run that Python does not call Nd, when Python's Unicode
    data is at least the version the tables were generated from (an older
    Python, such as 3.10, cannot judge runs added since, so that is a note);
  * Python may know runs the tables lack, when it ships a newer Unicode than the
    one the tables were generated from. That is reported, and an error only with
    --strict. Regenerate with:  python check_digit_tables.py --print

Usage: python check_digit_tables.py [--strict] [--print]
"""
import re
import sys
import unicodedata
from pathlib import Path

# Unicode version of the Python the tables in ison-rust and ison-cpp came from.
GENERATED_FROM = (15, 0, 0)

ROOT = Path(__file__).resolve().parents[2]
RUST = ROOT / "ison-rust" / "src" / "lib.rs"
CPP = ROOT / "ison-cpp" / "include" / "ison_parser.hpp"


def python_unicode():
    return tuple(int(x) for x in unicodedata.unidata_version.split("."))


def python_runs():
    runs, start = [], None
    for cp in range(0x110000):
        if unicodedata.category(chr(cp)) == "Nd":
            if start is None:
                start = prev = cp
            elif cp == prev + 1:
                prev = cp
            else:
                runs.append((start, prev))
                start = prev = cp
    if start is not None:
        runs.append((start, prev))
    return runs


def table_runs(path, opener):
    text = path.read_text(encoding="utf-8")
    body = text[text.index(opener):]
    body = body[: body.index("};") if "};" in body else body.index("];")]
    pair = re.compile(r"[({]\s*0x([0-9A-Fa-f]+)\s*,\s*0x([0-9A-Fa-f]+)\s*[)}]")
    return [(int(a, 16), int(b, 16)) for a, b in pair.findall(body)]


def digits(runs):
    return {cp for lo, hi in runs for cp in range(lo, hi + 1)}


def main(argv):
    strict = "--strict" in argv
    py = python_runs()
    if "--print" in argv:
        print(f"# Python {sys.version.split()[0]}, unicodedata {unicodedata.unidata_version}")
        print(", ".join("{0x%04X, 0x%04X}" % r for r in py))
        return 0

    rust = table_runs(RUST, "const DECIMAL_DIGIT_RANGES")
    cpp = table_runs(CPP, "static const Range ranges[]")
    problems, notes = [], []

    if not rust or not cpp:
        problems.append("could not read a table (rust: %d runs, cpp: %d runs)" % (len(rust), len(cpp)))
    if digits(rust) != digits(cpp):
        problems.append("rust and cpp tables differ: %s" % [hex(c) for c in sorted(digits(rust) ^ digits(cpp))][:10])

    ref = digits(py)
    for name, runs in (("rust", rust), ("cpp", cpp)):
        d = digits(runs)
        extra = sorted(d - ref)
        missing = sorted(ref - d)
        if extra:
            msg = "%s table has code points Python does not call Nd: %s" % (name, [hex(c) for c in extra][:10])
            if python_unicode() >= GENERATED_FROM:
                problems.append(msg)
            else:
                notes.append(msg + " (Python's Unicode %s predates the tables, not checked)" % unicodedata.unidata_version)
        if missing:
            notes.append("%s table lacks %d Nd code points known to Python %s (Unicode %s), first %s"
                         % (name, len(missing), sys.version.split()[0], unicodedata.unidata_version,
                            hex(missing[0])))

    for line in notes:
        print("note:", line)
    for line in problems:
        print("ERROR:", line)
    if problems or (strict and notes):
        return 1
    print("digit tables ok: %d runs, %d code points (Python Unicode %s)"
          % (len(rust), len(digits(rust)), unicodedata.unidata_version))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
