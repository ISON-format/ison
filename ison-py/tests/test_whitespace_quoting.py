"""String values that a reader would alter if they were written bare.

Every reader trims each line with its language's Unicode-aware trim. A value
holding whitespace other than space and tab -- U+00A0, U+3000, U+2028, \\x0b and
the rest -- was written bare, so at either end of a line that whitespace was
lost: "a\\u3000" as the last cell read back as "a", and "\\u00a0" alone read back
as a blank line, ending the block. A one-column row holding "---" was written
bare and read back as the summary separator.
"""

from __future__ import annotations

import pytest

from ison_parser import (
    Block,
    Document,
    ISONLSerializer,
    dumps,
    dumps_canonical,
    dumps_isonl,
    loads,
    loads_isonl,
)

WRITERS = pytest.mark.parametrize("dump,load", [
    (dumps, loads),
    (lambda d: dumps(d, align_columns=True), loads),
    (dumps_canonical, loads),
    (dumps_isonl, loads_isonl),
    (ISONLSerializer.dumps_canonical, loads_isonl),
], ids=["dumps", "dumps-aligned", "canonical", "isonl", "canonical_isonl"])

VALUES = [
    "a\u00a0", "\u3000", "x\u2028y", "\x0b", "\x85z", "\x0c", "\u2029",
    "\u1680", "\ufeff", "\x1c", "a\u202f", "\u205fb",
]


def _doc(fields: list[str], rows: list[dict]) -> Document:
    return Document(blocks=[Block(kind="table", name="t", fields=fields, rows=rows)])


@WRITERS
@pytest.mark.parametrize("value", VALUES, ids=[f"U+{ord(v[0]):04X}..." if len(v) > 1 else f"U+{ord(v):04X}" for v in VALUES])
@pytest.mark.parametrize("layout", ["first", "last", "only"])
def test_unicode_whitespace_value_round_trips(dump, load, value: str, layout: str) -> None:
    if layout == "first":
        fields, row = ["v", "w"], {"v": value, "w": "x"}
    elif layout == "last":
        fields, row = ["w", "v"], {"w": "x", "v": value}
    else:
        fields, row = ["v"], {"v": value}
    out = dump(_doc(fields, [row]))
    back = load(out)
    assert len(back.blocks) == 1, out
    assert back.blocks[0].rows == [row], out


@WRITERS
def test_summary_separator_lookalike_round_trips(dump, load) -> None:
    cells = ["a", "---", "b", "----", "---x"]
    out = dump(_doc(["v"], [{"v": c} for c in cells]))
    back = load(out)
    assert sorted(r["v"] for r in back.blocks[0].rows) == sorted(cells), out
    assert getattr(back.blocks[0], "summary", None) is None, out
