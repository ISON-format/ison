"""ISONModel serialization quotes strings exactly as the ISON serializer does.

ison_parser.validation carried its own, narrower quoting rule -- space, tab,
quote and newline only -- so a model could be written as bytes that loads()
reads back as different data.
"""

from __future__ import annotations

import pytest

from ison_parser import ISONNameError, loads
from ison_parser.validation import ObjectModel, Reference, TableModel


class Note(ObjectModel):
    __ison_block__ = "object.note"
    text: str


class Item(TableModel):
    __ison_block__ = "table.items"
    id: int
    text: str


VALUES = [
    "a ",            # trailing space
    "---",           # summary separator
    "----",
    "#x",            # comment
    "a\u3000",       # Unicode whitespace at the line edge
    "\u00a0",
    "a\rb",          # raw CR would end the line
    "a\\b",          # raw backslash would be read as an escape
    "object.config", # header-shaped
    "~",             # null
]


@pytest.mark.parametrize("value", VALUES)
def test_to_ison_round_trips(value: str) -> None:
    out = Note(text=value).to_ison()
    block = loads(out).blocks[0]
    assert block.rows == [{"text": value}], out


@pytest.mark.parametrize("align", [True, False], ids=["aligned", "unaligned"])
def test_to_ison_table_round_trips(align: bool) -> None:
    # 'text' is the last column, so a trailing value lands at the line edge.
    models = [Item(id=i, text=v) for i, v in enumerate(VALUES)]
    out = Item.to_ison_table(models, align=align)
    rows = loads(out).blocks[0].rows
    assert [r["text"] for r in rows] == VALUES, out


class Link(ObjectModel):
    __ison_block__ = "object.link"
    target: Reference


@pytest.mark.parametrize("ref", [
    Reference("a\u3000"),          # whitespace at the edge is trimmed away
    Reference("a", "p\u00a0"),
    Reference("a b"),               # a space splits the row
], ids=["id-trailing-ideographic", "type-trailing-nbsp", "id-space"])
def test_unwritable_reference_is_refused(ref: Reference) -> None:
    with pytest.raises(ISONNameError, match="^reference"):
        Link(target=ref).to_ison()


def test_internal_whitespace_reference_round_trips() -> None:
    out = Link(target=Reference("a\u00a0b", "p")).to_ison()
    back = loads(out).blocks[0].rows[0]["target"]
    assert (back.id, back.type) == ("a\u00a0b", "p"), out
