/**
 * Floats are written in plain decimal, never with an exponent: no ISON reader
 * takes "1e+21" or "8.95e-14" as a number, so a float written that way came
 * back as a string.
 */

import { describe, it, expect } from "vitest";
import { loads, dumps, dumpsCanonical, dumpsIsonl, dumpsCanonicalIsonl, formatNumber } from "./index";

const CASES: Array<[number, string]> = [
  [1e21, "1000000000000000000000.0"],
  [1e20, "100000000000000000000.0"],
  [8.95e-14, "0.0000000000000895"],
  [1.5e-7, "0.00000015"],
  [1e-6, "0.000001"],
  [-2.5e-7, "-0.00000025"],
  [1.7976931348623157e308, "17976931348623157" + "0".repeat(292) + ".0"],
  [5e-324, "0." + "0".repeat(323) + "5"],
  [1.0, "1.0"],
  [0.1, "0.1"],
  [0.30000000000000004, "0.30000000000000004"],
  [123456789.12345679, "123456789.12345679"],
];

describe("float formatting", () => {
  for (const [value, text] of CASES) {
    it(`${text.slice(0, 30)} is plain decimal and reads back as the same float`, () => {
      expect(formatNumber(value, true)).toBe(text);
      const doc = loads(`table.t\nid v\n1 ${text}`);
      expect(doc.blocks[0].rows[0].v).toBe(value);
      for (const write of [dumps, dumpsCanonical, dumpsIsonl, dumpsCanonicalIsonl]) {
        const out = write(doc);
        expect(out.endsWith(text)).toBe(true);
        expect(out).not.toMatch(/\d[eE][+-]?\d/);
      }
    });
  }

  it("a number built in code that is not a float is written without a point", () => {
    expect(formatNumber(1e21)).toBe("1000000000000000000000");
    expect(formatNumber(1.5e-7)).toBe("0.00000015");
  });

  it("an exponent token stays a string", () => {
    expect(loads("table.t\nid v\n1 1e21").blocks[0].rows[0].v).toBe("1e21");
  });
});

describe("row error lines", () => {
  it("an extra value reports the line it is on", () => {
    expect(() => loads("t.p\nid n\n1 2 3")).toThrow(/Line 3:/);
    expect(() => loads("t.p\nid n\n1 2\n1 2 3")).toThrow(/Line 4:/);
  });
});

describe("negative zero", () => {
  // A JavaScript number has one zero type: -0 is the float -0.0, so it is
  // written with its sign. An integer token "-0" reads as +0.
  it("the float -0.0 survives a round trip", () => {
    const doc = loads("table.t\nid v\n1 -0.0");
    expect(Object.is(doc.blocks[0].rows[0].v, -0)).toBe(true);
    expect(dumpsCanonical(doc)).toBe("table.t\nid v\n1 -0.0");
  });

  it("the integer token -0 reads as 0 and is written as 0", () => {
    const doc = loads("table.t\nid v\n1 -0");
    expect(Object.is(doc.blocks[0].rows[0].v, 0)).toBe(true);
    expect(dumpsCanonical(doc)).toBe("table.t\nid v\n1 0");
  });

  it("a -0 built in code is the float -0.0", () => {
    expect(formatNumber(-0)).toBe("-0.0");
  });
});
