import { describe, it, expect } from "vitest";
import {
  loads,
  dumps,
  loadsIsonl,
  dumpsIsonl,
  dumpsCanonical,
  dumpsCanonicalIsonl,
  Document,
  Block,
  Row,
  ISONNameError,
} from "./index";

// Every writer, paired with the reader for its format.
const WRITERS: Array<[string, (d: Document) => string, (t: string) => Document]> = [
  ["dumps", (d) => dumps(d), loads],
  ["dumps aligned", (d) => dumps(d, { alignColumns: true }), loads],
  ["dumpsCanonical", dumpsCanonical, loads],
  ["dumpsIsonl", dumpsIsonl, loadsIsonl],
  ["dumpsCanonicalIsonl", dumpsCanonicalIsonl, loadsIsonl],
];

function doc(fields: string[], rows: Row[], name = "t"): Document {
  const block = new Block("table", name);
  block.fields = fields;
  block.fieldInfo = fields.map((f) => ({ name: f, type: undefined, isComputed: false }));
  block.rows = rows;
  const d = new Document();
  d.blocks.push(block);
  return d;
}

const VALUES = [
  "a\u00a0", "\u3000", "x\u2028y", "\u000b", "\u0085z", "\u000c", "\u2029",
  "\u1680", "\ufeff", "\u001c", "a\u202f", "\u205fb",
];

describe("Unicode whitespace in values", () => {
  // Every reader trims each line with Unicode-aware trimming, so a value
  // holding whitespace other than space and tab lost it at a line edge when
  // written bare: "a\u3000" as the last cell read back as "a", and "\u00a0"
  // alone read back as a blank line that ended the block.
  for (const [label, write, read] of WRITERS) {
    for (const v of VALUES) {
      const layouts: Array<[string, string[], Row]> = [
        ["first", ["v", "w"], { v, w: "x" }],
        ["last", ["w", "v"], { w: "x", v }],
        ["only", ["v"], { v }],
      ];
      for (const [where, fields, row] of layouts) {
        it(`${label}: ${JSON.stringify(v)} as the ${where} cell round-trips`, () => {
          const out = write(doc(fields, [row]));
          const back = read(out);
          expect(back.blocks.length).toBe(1);
          expect(back.blocks[0].rows).toEqual([row]);
        });
      }
    }
  }
});

describe("Summary separator lookalikes", () => {
  // A one-column row holding "---" was written bare and read back as the
  // summary separator, moving every later row into the summary.
  for (const [label, write, read] of WRITERS) {
    it(`${label}: "---" and its prefixes stay rows`, () => {
      const cells = ["a", "---", "b", "----", "---x"];
      const out = write(doc(["v"], cells.map((v) => ({ v }))));
      const back = read(out);
      expect(back.blocks[0].rows.map((r) => r.v).sort()).toEqual([...cells].sort());
      expect(back.blocks[0].summaryRows).toEqual([]);
    });
  }
});

describe("Unicode whitespace in names", () => {
  // A header is trimmed like a row, so a field named "t\u3000" written last
  // read back as "t".
  for (const [label, write] of WRITERS) {
    it(`${label}: refuses a field name holding U+3000`, () => {
      expect(() => write(doc(["t\u3000"], [{ "t\u3000": 1 }]))).toThrow(ISONNameError);
    });
    it(`${label}: refuses a field name holding U+00A0 inside it`, () => {
      expect(() => write(doc(["a\u00a0b"], [{ "a\u00a0b": 1 }]))).toThrow(ISONNameError);
    });
    it(`${label}: refuses a block name holding U+00A0`, () => {
      expect(() => write(doc(["id"], [{ id: 1 }], "t\u00a0"))).toThrow(ISONNameError);
    });
  }
});
