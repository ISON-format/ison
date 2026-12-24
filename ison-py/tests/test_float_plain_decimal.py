"""Floats are written in plain decimal, never with an exponent.

An exponent form ("1e+21", "8.95e-14") is not read as a number by any ISON
reader, so a float written that way came back as a string. Plain decimal is
read as a float everywhere, and every port writes the same bytes: the shortest
digits that round-trip, expanded, with at least one fractional digit.
"""

import pytest

from ison_parser import dumps, dumps_canonical, dumps_isonl, loads, ISONLSerializer


CASES = [
    (1e21, "1000000000000000000000.0"),
    (1e20, "100000000000000000000.0"),
    (8.95e-14, "0.0000000000000895"),
    (1.5e-7, "0.00000015"),
    (1e-6, "0.000001"),
    (-2.5e-7, "-0.00000025"),
    (1.7976931348623157e308, "17976931348623157" + "0" * 292 + ".0"),
    (5e-324, "0." + "0" * 323 + "5"),
    (1.0, "1.0"),
    (-0.0, "-0.0"),
    (0.1, "0.1"),
    (0.30000000000000004, "0.30000000000000004"),
    (123456789.123456789, "123456789.12345679"),
]


@pytest.mark.parametrize("value,text", CASES)
def test_float_written_in_plain_decimal(value, text):
    doc = loads("table.t\nid v\n1 0.5")
    doc.blocks[0].rows[0]["v"] = value
    for write in (dumps, dumps_canonical, dumps_isonl, ISONLSerializer.dumps_canonical):
        out = write(doc)
        assert "e" not in out.split("\n")[-1].split("|")[-1].split(" ")[-1], out
        assert out.endswith(text), (write.__name__, out)


@pytest.mark.parametrize("value,text", CASES)
def test_plain_decimal_reads_back_as_the_same_float(value, text):
    doc = loads(f"table.t\nid v\n1 {text}")
    got = doc.blocks[0].rows[0]["v"]
    assert isinstance(got, float)
    assert got == value
    assert str(got) == str(value)
