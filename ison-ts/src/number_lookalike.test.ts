/**
 * Strings that look like numbers must be written quoted, with the same rule
 * as ison-py (Python's float() grammar), so every writer emits the same bytes
 * and a string never turns into a number on a reader that accepts the form.
 */

import { describe, it, expect } from "vitest";
import {
  loads,
  loadsIsonl,
  dumps,
  dumpsCanonical,
  dumpsIsonl,
  dumpsCanonicalIsonl,
  Document,
  Block,
} from "./index";

const WRITERS: Array<[string, (d: Document) => string, (t: string) => Document]> = [
  ["dumps", (d) => dumps(d), loads],
  ["dumpsCanonical", dumpsCanonical, loads],
  ["dumpsIsonl", dumpsIsonl, loadsIsonl],
  ["dumpsCanonicalIsonl", dumpsCanonicalIsonl, loadsIsonl],
];

function docOf(s: string): Document {
  const block = new Block("table", "t");
  block.fields = ["id", "s"];
  block.fieldInfo = block.fields.map((f) => ({ name: f, type: undefined, isComputed: false }));
  block.rows = [{ id: 1, s }];
  const d = new Document();
  d.blocks.push(block);
  return d;
}

// Written quoted by ison-py, so by every writer.
const QUOTED = [
  "8.95E-14", "1e5", "1E5", "1e-7", "-1.5e+3", "+1", "1.", ".5", "-0",
  "nan", "NaN", "inf", "-inf", "+Infinity", "Infinity", "infinity",
  "1_000", "1_0.0_1e1_0", "007", "1.0", "123",
  "\u0663\u0664", // Arabic-Indic digits: float() accepts them
];

// Not numbers to float(): written bare.
const BARE = ["0x1F", "+-1", "1e", "e5", "1__0", "_1", "1_", "infinit", "1.2.3", "plain"];

describe("number-lookalike strings", () => {
  for (const [name, write, read] of WRITERS) {
    describe(name, () => {
      for (const s of QUOTED) {
        it(`quotes ${JSON.stringify(s)} and reads it back as the same string`, () => {
          const out = write(docOf(s));
          expect(out).toContain(`"${s}"`);
          expect(read(out).blocks[0].rows[0].s).toBe(s);
        });
      }
      for (const s of BARE) {
        it(`leaves ${JSON.stringify(s)} bare and reads it back as the same string`, () => {
          const out = write(docOf(s));
          expect(out).not.toContain(`"${s}"`);
          expect(read(out).blocks[0].rows[0].s).toBe(s);
        });
      }
    });
  }
});
