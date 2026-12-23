/**
 * Integer tokens beyond ±(2^53−1): a JavaScript Number cannot hold them, so
 * the reader needs a choice between rounding (the 1.x default), refusing, and
 * exact BigInt.
 */

import { describe, it, expect } from "vitest";
import {
  loads,
  loadsIsonl,
  dumps,
  dumpsCanonical,
  dumpsIsonl,
  dumpsCanonicalIsonl,
  isInt,
  fromDict,
  ISONSyntaxError,
  Document,
  Block,
} from "./index";

const SAFE_MAX = "9007199254740991";
const BEYOND = [
  "9007199254740992",
  "9007199254740993",
  "-9007199254740992",
  "-9007199254740993",
  "9223372036854775807",
  "-9223372036854775808",
  "1234567890123456789012345",
];

const doc1 = (a: string, b: string) => `nodes.p\nid n\n${a} ${b}`;

describe("largeIntegers: 'round' (default)", () => {
  it("keeps today's behaviour when no option is given", () => {
    const d = loads(doc1("9007199254740993", "9007199254740993"));
    expect(d.blocks[0].rows[0]).toEqual({ id: 9007199254740992, n: 9007199254740992 });
  });

  it("is what an explicit 'round' does too", () => {
    const d = loads(doc1("9007199254740993", "1"), { largeIntegers: "round" });
    expect(d.blocks[0].rows[0].id).toBe(9007199254740992);
  });
});

describe("largeIntegers: 'error'", () => {
  for (const tok of BEYOND) {
    it(`refuses ${tok}, naming the token and the line`, () => {
      expect(() => loads(doc1("1", tok), { largeIntegers: "error" })).toThrow(ISONSyntaxError);
      expect(() => loads(doc1("1", tok), { largeIntegers: "error" })).toThrow(tok);
      try {
        loads(doc1("1", tok), { largeIntegers: "error" });
      } catch (e) {
        expect((e as ISONSyntaxError).line).toBe(3);
      }
    });
  }

  it("accepts ±(2^53−1) exactly", () => {
    const d = loads(doc1(SAFE_MAX, "-" + SAFE_MAX), { largeIntegers: "error" });
    expect(d.blocks[0].rows[0]).toEqual({ id: 9007199254740991, n: -9007199254740991 });
  });

  it("leaves floats alone", () => {
    const d = loads(doc1("100000000000000000000.0", "1.5"), { largeIntegers: "error" });
    expect(d.blocks[0].rows[0].id).toBe(1e20);
  });

  it("does not touch quoted strings", () => {
    const d = loads(doc1('"9007199254740993"', "1"), { largeIntegers: "error" });
    expect(d.blocks[0].rows[0].id).toBe("9007199254740993");
  });

  it("applies to ISONL", () => {
    expect(() =>
      loadsIsonl("table.t|id n|1 9007199254740993", { largeIntegers: "error" })
    ).toThrow(ISONSyntaxError);
  });
});

describe("negative zero", () => {
  it("an integer -0 token is the integer 0, written 0", () => {
    const d = loads(doc1("-0", "-00"));
    expect(Object.is(d.blocks[0].rows[0].id, 0)).toBe(true);
    expect(Object.is(d.blocks[0].rows[0].n, 0)).toBe(true);
    expect(dumpsCanonical(d)).toBe("nodes.p\nid n\n0 0");
  });

  it("the float -0.0 keeps its sign", () => {
    const d = loads(doc1("1", "-0.0"));
    expect(dumpsCanonical(d)).toBe("nodes.p\nid n\n1 -0.0");
  });

  it("is the same in every largeIntegers mode and in ISONL", () => {
    for (const mode of ["round", "error", "bigint"] as const) {
      expect(dumpsCanonical(loads(doc1("-0", "1"), { largeIntegers: mode }))).toBe("nodes.p\nid n\n0 1");
    }
    expect(dumpsIsonl(loadsIsonl("table.t|id|-0"))).toBe("table.t|id|0");
  });
});

describe("largeIntegers: invalid", () => {
  it("is refused, not silently treated as 'round'", () => {
    expect(() => loads(doc1("1", "2"), { largeIntegers: "exact" as any })).toThrow(/largeIntegers/);
    expect(() => loadsIsonl("table.t|id|1", { largeIntegers: "exact" as any })).toThrow(/largeIntegers/);
  });
});

describe("largeIntegers: 'bigint'", () => {
  for (const tok of BEYOND) {
    it(`reads ${tok} exactly`, () => {
      const d = loads(doc1(tok, tok), { largeIntegers: "bigint" });
      expect(d.blocks[0].rows[0]).toEqual({ id: BigInt(tok), n: BigInt(tok) });
    });
  }

  it("keeps ±(2^53−1) as an ordinary number", () => {
    const d = loads(doc1(SAFE_MAX, "-" + SAFE_MAX), { largeIntegers: "bigint" });
    expect(d.blocks[0].rows[0]).toEqual({ id: 9007199254740991, n: -9007199254740991 });
  });

  it("keeps adjacent large ids distinct", () => {
    const d = loads(
      "nodes.p\nid\n9007199254740992\n9007199254740993\n9007199254740994",
      { largeIntegers: "bigint" }
    );
    expect(d.blocks[0].rows.map((r) => r.id)).toEqual([
      9007199254740992n, 9007199254740993n, 9007199254740994n,
    ]);
  });

  it("leaves floats alone", () => {
    const d = loads(doc1("100000000000000000000.0", "1.5"), { largeIntegers: "bigint" });
    expect(d.blocks[0].rows[0].id).toBe(1e20);
  });

  it("reads reference ids as text, exactly, in every mode", () => {
    const d = loads(doc1(":9007199254740993", ":user:9007199254740993"));
    const r = d.blocks[0].rows[0] as any;
    expect(r.id.id).toBe("9007199254740993");
    expect(r.n.id).toBe("9007199254740993");
  });

  it("isInt is true for a bigint", () => {
    expect(isInt(9007199254740993n)).toBe(true);
  });

  for (const [name, write, read] of [
    ["dumps", (d: Document) => dumps(d), loads],
    ["dumpsCanonical", dumpsCanonical, loads],
    ["dumpsIsonl", dumpsIsonl, loadsIsonl],
    ["dumpsCanonicalIsonl", dumpsCanonicalIsonl, loadsIsonl],
  ] as Array<[string, (d: Document) => string, typeof loads]>) {
    describe(name, () => {
      for (const tok of BEYOND) {
        it(`writes ${tok} bare and reads it back as the same integer`, () => {
          const b = new Block("table", "t");
          b.fields = ["id", "n"];
          b.fieldInfo = b.fields.map((f) => ({ name: f, type: undefined, isComputed: false }));
          b.rows = [{ id: BigInt(tok), n: 1 }];
          const d = new Document();
          d.blocks.push(b);
          const out = write(d);
          expect(out).toContain(tok);
          expect(out).not.toContain(`"${tok}"`);
          const back = read(out, { largeIntegers: "bigint" });
          expect(back.blocks[0].rows[0].id).toBe(BigInt(tok));
        });
      }
    });
  }

  it("canonical bytes for a written bigint equal the digits (ison-py's output)", () => {
    const d = loads(doc1("9007199254740993", "-9223372036854775808"), { largeIntegers: "bigint" });
    expect(dumpsCanonical(d)).toBe("nodes.p\nid n\n9007199254740993 -9223372036854775808");
  });
});

describe("bigint in toDict / toJson / fromDict", () => {
  it("toDict passes a bigint through", () => {
    const d = loads(doc1("9007199254740993", "1"), { largeIntegers: "bigint" });
    expect(d.toDict().p[0].id).toBe(9007199254740993n);
  });

  it("toJson refuses with a message that says what to do", () => {
    const d = loads(doc1("9007199254740993", "1"), { largeIntegers: "bigint" });
    expect(() => d.toJson()).toThrow(/9007199254740993.*BigInt|BigInt.*9007199254740993/);
  });

  it("fromDict accepts a bigint value", () => {
    const d = fromDict({ p: [{ id: 9007199254740993n, n: 1 }] });
    expect(dumpsCanonical(d)).toBe("table.p\nid n\n9007199254740993 1");
  });
});
