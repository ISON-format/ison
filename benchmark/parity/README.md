# Cross-Language Parity Corpus

A shared corpus for verifying that every ISON implementation produces
**byte-identical output** for the same logical document.

Where `golden_fixture_field_sort.json` targets one algorithm (canonical field
sorting), this corpus covers the full surface: parsing, regular serialization,
canonical serialization, and both ISONL forms.

## Layout

Each case `<name>` consists of:

| File | Meaning |
| --- | --- |
| `<name>.ison` | Input document |
| `<name>.canonical.expected` | `dumps_canonical(loads(input))` |
| `<name>.dumps.expected` | `dumps(loads(input))` |
| `<name>.isonl.expected` | `dumps_isonl(loads(input))` |
| `<name>.canonical_isonl.expected` | `ISONLSerializer.dumps_canonical(loads(input))` |

All `.expected` files are generated from **ison-py**, the reference
implementation, with LF line endings and UTF-8 encoding.

## Cases

| Case | Covers |
| --- | --- |
| `basic` | Minimal table, ints, strings, bools |
| `types` | Full type inference incl. negative int and float |
| `quoting` | Every condition that forces a value to be quoted |
| `escapes` | `\n`, `\t`, `\"`, `\\` round-tripping |
| `references` | Simple, namespaced, and relationship references |
| `annotations` | Field type annotations, including `computed` |
| `scrambled_fields` | Field order normalization in canonical form |
| `unicode_fields` | UTF-8 vs UTF-16 ordering (Ａfield before 😀field) |
| `summary` | `---` summary rows |
| `multi_block` | Block ordering across several blocks |
| `null_keys` | Rows with a null key sort last |
| `numeric_keys` | Ordinal (not numeric) row ordering: `1 < 10 < 2` |
| `ordinal_keys` | Ordinal vs culture-sensitive ordering (`co-op`/`co_op`/`coop`) |
| `missing_trailing` | Missing trailing values become null |
| `header_lookalike` | Values shaped like `kind.name` must be quoted |
| `null_tilde` | Both spec'd null spellings (`~` and `null`) parse as null; the literal string `"~"` stays quoted |
| `unicode_whitespace` | Values holding whitespace other than space and tab (U+00A0, U+3000, U+2028, `\x0b`, U+0085, `\x0c`, `\x1c`, U+FEFF) are quoted, as the first, last and only cell |
| `reference_whitespace` | Whitespace other than space and tab *inside* a reference part stays legal and round-trips (`:a\u00a0b`, `:p\u3000q:x`); at a part's edge it is refused, see `built/reference_*` |
| `summary_lookalike` | Values starting with `---` are quoted in ISON so no reader takes them for the summary separator; ISONL leaves them bare |
| `number_lookalike` | Strings that look like a number are quoted by one rule, the grammar of Python's `float()`: exponents (`1e5`, `8.95E-14`), a leading `+`, `1.`, `.5`, `nan`/`inf`/`Infinity` in any case, `_` separators (`1_000`). Hex (`0x1F`) and near-misses (`1e`, `1__0`, `+-1`) stay bare |
| `integer_beyond_safe` | Integers beyond ±(2^53−1), up to int64 (`9007199254740993`, `-9223372036854775808`), and references holding them. ison-ts and ison-js read this corpus with `largeIntegers: "bigint"`; with the default they round, by design |
| `negative_zero` | An integer token `-0` / `-00` is the integer `0`; the float `-0.0` keeps its sign |

## Regenerating

Run against the reference implementation, writing LF endings and UTF-8:

```python
from ison_parser import loads, dumps, dumps_canonical, dumps_isonl, ISONLSerializer
doc = loads(source)
canonical       = dumps_canonical(doc)
regular         = dumps(doc)
isonl           = dumps_isonl(doc)
canonical_isonl = ISONLSerializer.dumps_canonical(doc)
```

Regenerate only when the reference behaviour intentionally changes — a
diff here is otherwise a bug in whichever implementation disagrees.

## Consumers

All six first-party implementations verify against this corpus:

| Implementation | Test |
| --- | --- |
| ison-py | reference — generates the `.expected` files |
| ison-js | `ison-js/test/test_parity.js` |
| ison-ts | `ison-ts/src/parity.test.ts` |
| ison-go | `ison-go/parity_test.go` |
| ison-rust | `ison-rust/tests/parity.rs` |
| ison-cpp | `ison-cpp/tests/test_parity.cpp` |
| ison-cs | `ison-cs/tests/TestCrossLanguageParity.cs` |

Each runs as part of that package's normal test command, so CI covers them
without extra wiring.

`cases.txt` lists every case name, so consumers can enumerate the corpus
without directory iteration (ison-cpp targets C++11, which has no
`<filesystem>`).

## Divergences this corpus caught

Every one of these was a real cross-implementation bug, found by running the
corpus and since fixed. They are listed as regression history — the corpus now
passes byte-for-byte everywhere.

1. **Locale-sensitive canonical ordering (ison-ts).** Canonical block and row
   sorting used `String.prototype.localeCompare`, which is culture-aware and
   treats punctuation as ignorable, ordering `co_op` before `co-op`. Output was
   also machine-locale dependent. Now ordinal. See the `ordinal_keys` case.

2. **Missing field sorting entirely (ison-ts).** `dumpsCanonical` emitted
   fields in document order, so canonical output differed from every other
   implementation whenever input field order did. See `scrambled_fields`.

3. **Null emitted as `~` (ison-go).** `Value.ToISON()` emitted the `~` alias
   for null, which ison-py and ison-js parse as the *string* `"~"` — silently
   corrupting every null that crossed implementations. Now emits `null`; `~` is
   still accepted on input.

4. **ISONL dropped type annotations (ison-py, ison-js, ison-cpp, ison-cs).**
   The ISONL serializer emitted bare field names, making an
   ISON → ISONL → ISON round trip lossy; and those parsers read an annotated
   envelope as fields literally named `id:int`, corrupting row keys. See the
   `annotations` case.

5. **Canonical ISONL did not normalize field order (ison-py, ison-go,
   ison-ts).** `ISONCS.md` requires field insertion order to be normalized in
   canonical form; only ISON did so.

6. **Over-quoting every dotted value (ison-rust).** Any value containing `.`
   was quoted, so emails, domains and version strings were quoted where other
   implementations emit them bare — costing tokens and breaking byte-identity.
   Only `ident.ident` shapes need quoting. See `header_lookalike`.

7. **`dumps()` default alignment (ison-js).** Defaulted to
   `alignColumns = true` while every other implementation defaulted to `false`,
   contradicting its own changelog and losing the token efficiency ISON exists
   for.

8. **Trailing newlines (ison-go).** `Dumps`, `DumpsISONL` and
   `DumpsCanonicalISONL` appended a trailing newline while `DumpsCanonical` did
   not, and no other implementation does. Now consistent.

9. **The `~` null spelling was only half-supported.** `README.md` documents
   `~ or null for null values`, but ison-py, ison-js and ison-cs parsed a bare
   `~` as the *string* `"~"` — so the README's own example misparsed in the
   reference implementation. All six now accept both spellings.

10. **The literal string `"~"` did not survive a round trip (ison-ts).**
    ison-ts parsed `~` as null but never quoted the string `"~"` on output, so
    it serialized bare and came back as null. Every implementation that accepts
    `~` as null now quotes the literal string. `null` remains what gets
    emitted, since older published versions of ison-py and ison-js cannot read
    `~`; emission can move to the shorter form once those releases have
    propagated.

11. **Unicode whitespace was lost at line edges (all seven).** Every reader
    trims each line with a Unicode-aware trim (ison-cpp excepted, which trims
    ASCII only), but every writer quoted only a space, tab, newline or CR. A
    bare `"a\u3000"` as the last cell read back as `"a"`; a bare `"\u00a0"`
    alone on a line read as a blank line and ended the block. All seven now
    quote the same set: Unicode `White_Space`, U+001C..U+001F and U+FEFF, the
    union of what the readers trim. Field and block names holding any of it
    are refused. See `unicode_whitespace`, and `built/field_name_ideographic_space`
    and `built/block_name_nbsp`.

12. **A cell holding `---` became the summary separator (all seven).** A
    one-column row holding `---` was written bare and read back as the
    separator. ison-py, ison-js, ison-cs and ison-cpp take any line *starting*
    with `---` as the separator, ison-rust, ison-ts and ison-go only the exact
    line, so every ISON writer now quotes the prefix. See `summary_lookalike`.

13. **Unicode whitespace at the end of a reference was lost (all seven).** A
    reference is written bare, so `:a\u3000` as the last cell read back as
    `:a`. Writers refused only space, tab, newline and CR in a reference. All
    seven now also refuse whitespace from the shared set at either edge of the
    id or type; inside a part it stays legal. A reference like that can still
    be parsed when it is not last on its line, which is why its `built/` cases
    are given as `.build.ison` rather than JSON. See `reference_whitespace` and
    `built/reference_*`.

14. **Strings that look like numbers were quoted by three different rules
    (ison-ts, ison-js, ison-rust, ison-cs, ison-cpp).** Each writer decided
    "looks like a number" privately: ison-ts matched only `-?digits[.digits]`,
    ison-js asked `parseFloat` and `isFinite`, ison-rust and ison-cs used their
    float parsers (no `_` separators), ison-cpp matched digits and dots only.
    The same graph was not byte-identical across ports for `1e5`, `+1`, `nan`,
    `1_000` and `0x1F`. All now follow ison-py, which means Python's `float()`
    grammar. A bare lookalike always read back as a string, so this is a byte
    difference, not a type change. See `number_lookalike`.

15. **An integer `-0` was written as the float `-0.0` (ison-ts, ison-js).**
    `parseInt("-0")` is JavaScript's negative zero, which the writer spells
    `-0.0`; ison-py reads the integer `0`. The reader now never produces a
    negative zero from an integer token. See `negative_zero`.

## Known divergences not yet fixed

These are real, found while adding `integer_beyond_safe`, and deliberately kept
out of the corpus so it stays green. Each needs its own change.

- **Integers beyond int64 (ison-go, ison-cs, ison-rust).** `1234567890123456789012345`
  is an exact integer in ison-py. ison-go and ison-cs read it as a *string* (and
  so write it quoted); ison-rust reads it as a *float* and writes
  `1234567890123456800000000.0`. The corpus stops at int64 for that reason. The
  25-digit value is covered in the ison-ts and ison-js tests.
- **Unknown block kinds (ison-go).** `nodes.p` parses to no block at all; only
  `table`, `object` and the other kinds Go knows are kept. Other ports keep any
  `kind.name`.
- **A float written with an exponent reads back as a string (all).** `1e+20`
  and `8.95e-14`, which Python and JavaScript write for large and small floats,
  are not read as numbers by any port, and Python and JavaScript spell the same
  float differently. Needs a decision: never write an exponent, or read one.
- **Non-ASCII decimal digits (ison-rust, ison-cpp, and astral digits in ison-cs).**
  Python's `float()` accepts them, so ison-py quotes `"\u0663\u0664"`; those ports
  do not. ison-ts and ison-js match.
