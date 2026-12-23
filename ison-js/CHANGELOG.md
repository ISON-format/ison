# Changelog

## [1.3.0] - 2026-12-20

> **Canonical bytes change.** Strings holding whitespace other than space and
> tab, and strings starting with `---`, are now quoted, so documents containing
> them serialize differently. Anything storing ISONCS hashes of such documents
> will see them move once.
>
> The same applies to strings that look like a number (`1e5`, `+1`, `nan`,
> `1_000`, ...), see the number entry under Fixed.

### Fixed

- **`Reference.namespace` Was Missing From The Type Declarations**: the getter exists at runtime but `ison-parser.d.ts` did not declare it. A new `test/test_types.js` now fails when a runtime export or public method has no declaration, or a declaration has no export.
- **`-0` Is The Float `-0.0`**: a JavaScript number has a single zero type, so a `-0` built in code is written `-0.0`, and the integer token `-0` reads as `0`. This is pinned by tests; nothing changed.

- **Unicode Whitespace Was Lost At Line Edges (CRITICAL)**: every reader trims each line with its language's Unicode-aware trim, but the writer quoted only strings containing a space, tab, newline or CR. A string holding other whitespace -- U+00A0, U+3000, U+0085, U+2028, `\x0b`, `\x0c` and the rest -- was written bare and lost that whitespace at either end of a line: `"a\u3000"` as the last cell read back as `"a"`, and `"\u00a0"` alone read back as a blank line that ended the block. A string holding any whitespace is now quoted, in all four serializers (ISON, canonical ISON, ISONL, canonical ISONL). The set is the union of what the seven readers trim -- Unicode `White_Space`, plus U+001C..U+001F (Python) and U+FEFF (JavaScript) -- so all seven quote the same strings and emit the same bytes.
- **A Cell Holding `---` Became The Summary Separator**: a one-column row holding `---` was written bare and read back as the summary separator, and the rows after it were lost. A string starting with `---` is now quoted in ISON. This reader takes any line starting with `---` as the separator, so `----` and `---x` were lost the same way; the prefix is quoted, not only the exact string. ISONL has no separator and is unchanged.
- **Strings That Look Like Numbers Were Written Bare, Differently In Each Port**: the writer decided "looks like a number" with a private rule, and the three JavaScript/Python rules disagreed, so the same graph was not byte-identical across ports. ison-js asked `parseFloat` and `isFinite`, which stop at the first bad character and coerce, so it left `nan`, `inf`, `Infinity` and `1_000` bare and quoted `0x1F`, where ison-py does the opposite. The rule is now the grammar of Python's `float()`, which is what the reference implementation quotes on, in all four serializers: an optional sign, digits (with single `_` separators, and any Unicode decimal digit) with an optional `.` and exponent, or `nan`/`inf`/`infinity` in any case. Hex (`0x1F`) is not part of it and stays bare. A bare lookalike was always read back as a string and a quoted one still is, so old and new files read the same; but **canonical bytes, and hashes or cache keys built from them, change for any document holding such a string**. Pinned by the new `number_lookalike` parity case.
- **An Integer `-0` Was Written As The Float `-0.0`**: the reader turned the integer token `-0` into JavaScript's negative zero, which the writer (rightly, for a float) spells `-0.0`, so `-0` changed type and bytes where ison-py writes `0`. An integer token is now never negative zero; the float `-0.0` is unchanged. **Canonical bytes change for a document holding an integer `-0`.** Pinned by the new `negative_zero` parity case.
- **A Float Written With An Exponent Came Back As A String**: `1e21` and `8.95e-14` -- what `Number.prototype.toString` gives for large and small floats -- were written with an exponent, which no ISON reader takes as a number, so the float read back as a string, and ison-py spelled the same float differently (`1e+21`). A float is now written in plain decimal, never with an exponent: the shortest digits that round-trip, expanded, with a fractional digit (`1000000000000000000000.0`, `0.0000000000000895`), identically in all seven ports. Readers are unchanged, so old files read exactly as before; a bare `1e21` is still a string. **Canonical bytes change for a document holding such a float.** Pinned by the new `float_plain_decimal` parity case.

### Changed

- **Names Holding Unicode Whitespace Are Refused**: a header is trimmed like a row, so a field named `t\u3000` written last read back as `t`. A field name, block kind or block name holding any whitespace in the set above now raises `ISONNameError`, as a name holding a space already did. Whitespace at a name's edge parses, but is lost when that name lands last on the header line, and canonical sorting decides where that is, so edge whitespace must be refused. Internal whitespace is refused too, for a simple rule and because the ison-ts ISONL reader splits fields on `\s+`. This is deliberate: unlike the 1.1.0 rule it refuses some names that parse: headers such as `t\u3000 id` (where `t\u3000` is not last) and `id a\u00a0b` read, and now cannot be written back.
- **References With Whitespace At An Edge Are Refused**: a reference is written bare, so `:a\u3000` as the last cell read back as `:a`. A reference id or type that starts or ends with whitespace from the set above now raises `ISONNameError` in all four serializers, as one holding a space already did. Only the end of a reference is ever reached by a reader's trim, but both edges of every part are refused, for one simple rule; whitespace inside a part (`:a\u00a0b`) stays legal. Like the name rule, this deliberately refuses something that parses: `:a\u3000 x` reads, and now cannot be written back, because the canonical field order decides which reference lands last.

### Added

- **`largeIntegers` Reader Option: Exact Integers Beyond ±(2^53−1)**: an integer token such as `9007199254740993` was read with `parseInt`, silently rounded to the nearest double, so two adjacent ids became one value and the same file meant different data in ison-py and here. `loads` and `loadsISONL` now take `{ largeIntegers: "round" | "error" | "bigint" }`. `"round"` is the default and today's behaviour. `"error"` throws `ISONSyntaxError` naming the token and its line. `"bigint"` returns an exact `BigInt`; integers inside ±(2^53−1) stay plain Numbers, so only the values that need it change type. Floats, quoted strings and references are unaffected, and no int64 limit is applied. All four writers emit a `bigint` as its exact digits, bare, so it round-trips and the canonical bytes equal ison-py's. `toDict` passes it through, and `toJSON` throws an `ISONError` that says what to do, since JSON cannot carry it. An unknown mode is refused. See the new `integer_beyond_safe` parity case, which this package reads with `"bigint"`.
- **TypeScript Declarations Are Now Shipped**: `package.json` has always pointed `types` at `dist/ison-parser.d.ts` and `dist/validation.d.ts`, and the README said declarations were included, but neither file existed. Both are now written, built into `dist/`, and cover the whole public API, including `ParseOptions`, `LargeIntegers` and `bigint` values.

## [1.2.0] - 2026-09-03

> **Canonical bytes change.** Documents containing integral floats serialize
> differently than in 1.1.x. Anything storing ISONCS hashes will see them move
> once. This is the fix, not a regression: the previous output disagreed between
> implementations.

### Fixed

- **Integral Floats Were Not Portable (CRITICAL)**: an input of `1.0` produced three different canonical outputs across the family. ison-py and ison-cs emitted `1.0`; ison-go, ison-rust and ison-cpp emitted `1`; ison-js and ison-ts emitted `1` and turned `-0.0` into `0`. Byte-identity was broken for any document containing a float with no fractional part, and the parity corpus could not see it -- its types case uses `3.14` and `-2.5`, so no integral float was ever tested. A float is now written as a float in all seven: `1.0` stays `1.0`.
- **`-0.0` Kept Its Sign**: negative zero is written `-0.0`, never `-0` or `0`. Every implementation can hold it -- JavaScript included, where `Object.is(-0, 0)` is `false` and the sign was being lost only in formatting.
- **Float-ness Is Carried Across The Parse**: a JavaScript `number` cannot distinguish `1.0` from `1`, but the parser can -- the token matched the float pattern rather than the integer one. That is now recorded on the row as a non-enumerable `Symbol` property, so `row.v` is still a plain number and `Object.keys`, `JSON.stringify` and spread are unaffected. A document that arrives as ISON leaves as the same ISON.

### Why floats are not collapsed to integers

An earlier attempt went the other way: render `1.0` as `1`, on the argument that
JavaScript cannot distinguish the two and so no canonical form should promise it.
That was wrong. JavaScript cannot *originate* a float `1.0` -- writing
`{v: 1.0}` in source produces the integer `1` -- but on the transport path the
information is present and was merely being discarded. Collapsing floats would
mean one system sending `1.0` and the next receiving `1`, with nothing reporting
it, compounding silently across every hop. A format may decline to express
something; it may not quietly alter what it was handed.


## [1.1.1] - 2026-08-08

### Fixed

- **ESM Bundle Was Missing Canonical Exports (CRITICAL for ESM consumers)**: `dumpsCanonical` and `dumpsCanonicalISONL` were added to the CommonJS export object and never to the hand-maintained list in the ESM build script, so `import { dumpsCanonical } from 'ison-parser'` has thrown since canonical serialization shipped, while `require` worked. The list is now derived from the CJS object, so the two cannot diverge.
- **ESM Build Produced An Invalid Module On CRLF Checkouts**: the strip regexes matched a bare `
`. On Windows the CommonJS wrapper survived into the ES module, leaving `module.exports = ISON` inside a file the runtime parses as ESM, and every `import` threw. Published bundles were correct only because CI builds on LF.

### Testing

- **The ESM Bundle Is Now Tested**: no test touched `dist/` before, which is why both bugs above shipped -- the bundle is generated at publish time from a source that was never wrong. The new test rebuilds it and checks export parity with CJS in both directions, absence of CommonJS remnants, and a real `import` that calls `dumpsCanonical` and compares bytes.

## [1.1.0] - 2026-08-05

> **Breaking.** Serialization now rejects block and field names that cannot be
> written and read back as themselves. Documents holding such a name used to
> serialize into bytes that parsed as different data; they now raise. Names
> obtained by parsing are unaffected — the parser could never produce one.

### Fixed

- **References Could Not Encode Whitespace, And A Newline Destroyed Them (CRITICAL)**: a reference emits as `:type:id` with no quoting, so unlike every other value its characters land in the row raw. A space or tab split the row into extra columns and failed to parse; a newline ended the row early and truncated the reference *silently* -- `Reference(id="a" + newline + "b")` came back as `Reference(p:a)`, data gone, no error. Both the id and the type are now rejected at write when they hold whitespace.
- **ISONL Wrote Lines It Could Not Read (CRITICAL)**: a reference id containing `|` is valid ISON and round-trips there, but ISONL ends its field at a pipe -- so ISON -> ISONL emitted `table.t|id ref|1 :p:a|b`, a line with three pipes where the format allows two. It was written silently and failed later at read, in a different process, pointing at the reader. ISONL now refuses it at the point of conversion. ISON is unchanged and still writes it, because the rule is that each form rejects exactly what it cannot parse and nothing more: refusing in ISON would make a valid file readable but not writable.
- **Unwritable Names Were Silently Emitted (CRITICAL)**: a field named `first name` serialized to a header reading `first name`, which parses back as two fields — a document written by one program became different data when read by another, with no error at either end. The same held for `:` (the type separator), `|` (the ISONL delimiter), a line-initial `#` (a comment), and a space in a block name. Serialization now rejects them. Still legal, and pinned by corpus cases: `.` in a field name, `#` after the first character, and `.` in a block name.
- **Name Rules Shared Across Serializers**: the rules lived only in the ISONL envelope check, so regular and canonical ISON emitted unwritable names unchecked. A name unwritable in ISON is unwritable in ISONL, so both now share one implementation; ISONL keeps its own additional rules for the quote and backslash its value escaping needs.
- **Flat Row Keys Containing A Dot Were Destroyed**: a field named `a.b` was resolved purely as a dot path, so a row holding that literal key emitted `null` — the value was lost at write time, silently. The lookup now falls back to the literal key when the dot path does not resolve; genuinely nested values still take precedence. This was fixed in ison-py 1.0.5 but not ported, so it shipped in this package.
- **ESM Bundle Reported A Stale Version**: the ESM build script hardcoded `1.0.2` while the package shipped `1.0.3`, so the bundle advertised a version that was never released. It now reads from package.json, and exports `ISONNameError`.

### Testing

- **built/ Corpus Now Runs Here**: the shared corpus has a third shape — a Document constructed rather than parsed, which is the only way to hold a name the parser could not produce. It previously ran only in a standalone harness that nothing invoked, which is why the bug above went unnoticed. It now runs as part of this package's own test suite.


## [1.0.3] - 2026-08-05

> **Canonical bytes change.** Documents with tied key values or non-ASCII row
> values serialize differently than in previous releases. This is the fix, not a
> regression — the previous output depended on row insertion order. Anything
> storing ISONCS hashes will see them move once.

### Fixed

- **Canonical Row Order Was Not Total (CRITICAL)**: canonical row order keyed on the first column only, so rows tying on that column fell back to input order. The same logical data serialized to different bytes depending on how the rows were built, breaking content addressing and prefix stability — the two properties canonical form exists for. Rows now sort on the full canonical field tuple, with nulls sorting last at every position rather than only the key column.
- **Row Ordering Ignored UTF-8 Encoding**: row sorting compared values in the host language's native string order while field sorting compared UTF-8 bytes, so the two disagreed. In UTF-16 languages this ordered astral values differently from the reference — `"Ａ"` (U+FF21) must precede `"😀"` (U+1F600) by UTF-8 bytes, but UTF-16 puts the emoji's lead surrogate first. All seven implementations now agree.
- **Canonical ISONL Duplicated The Row Sort**: ISONL carried its own copy of the row-ordering logic, so fixing canonical ISON silently missed it. Both forms now share one implementation.
- **Source Header Version Drift**: the file header reported 1.0.1 while package.json reported 1.0.2.

## [1.0.2] - 2026-08-01

### Added
- **Canonical Serialization (ISONCS)**: New `dumpsCanonical(doc)` and `dumpsCanonicalISONL(doc)` functions produce byte-identical output across implementations by sorting blocks and rows ordinal-string and emitting with fixed settings (single-space delimiter, no alignment). Supports content addressing, prefix stability (ISONGraph), and LLM prompt caching.
- **Regression Tests**: Comprehensive test suite for canonical serialization with SHA256-verified golden fixture cross-implementation verification.


### Fixed — cross-implementation parity

These were found by a new shared parity corpus (`benchmark/parity/`) whose expected output is generated from the ison-py reference. Every implementation now verifies against it byte-for-byte.

- **`dumps()` Defaulted to Aligned Output**: `dumps(doc)` defaulted to `alignColumns = true` while every other implementation defaults to `false`, contradicting the v1.0.1 changelog entry and emitting padded, token-inefficient output by default. Now defaults to `false`; pass `true` explicitly for aligned output.
- **ISONL Dropped Type Annotations**: `dumpsISONL()` emitted bare field names, making an ISON → ISONL → ISON round trip lossy, and `ISONLParser` read an annotated envelope as fields literally named `id:int`, corrupting row keys. Annotations are now emitted and parsed.

- **`~` Null Spelling Only Half-Supported**: `README.md` documents `~ or null for null values`, but a bare `~` parsed as the *string* `"~"` — so the README's own example misparsed. Both spellings now parse as null, and the literal string `"~"` is quoted on output so it still round-trips. Emission stays `null`, since older published releases cannot read `~`.


### Fixed
- **ISONL Round-Trip Corruption**: Values ending in a backslash (e.g. `C:\path\`) no longer desync quote tracking in the ISONL line splitter, which caused parse errors or silent corruption when a later `|` appeared on the same line
- **ISONL Quoting**: The ISONL serializer now quotes strings containing `\r` or `\`, so carriage returns and backslashes survive a round-trip instead of being emitted raw
- **Extra Values Now Error**: Rows with more values than declared fields now throw `ISONSyntaxError` (e.g. `Row has 3 values but only 2 fields`) in both ISON and ISONL instead of silently truncating the extra data; missing trailing values still parse as `null`
- **Serializer Quoting (ISON)**: The regular ISON serializer now quotes strings containing `\r` or `\`, strings starting with `#`, and lone `kind.name`-shaped strings that would otherwise be misread as a block header or comment on re-parse

### Added
- **ISONL Envelope Validation**: `dumpsISONL` now throws `ISONError` for block kind/name/field names that cannot be serialized (containing pipe, quote, backslash, or whitespace; kind additionally must not contain `.` or start with `#`) instead of writing corrupt lines
- **Inline Comments Formalized**: In data rows (ISON) and values sections (ISONL), an unquoted token starting with `#` begins an inline comment — it and everything after it is ignored; quoted tokens like `"#tag"` are always data. Serializers quote leading-`#` strings so they round-trip as data

## [1.0.1] - 2025-12-29

### Fixed
- **ESM Build**: Fixed IIFE wrapper removal in ESM build script for proper ES module support

### Changed
- **Default Alignment**: `dumps()` now defaults to `alignColumns=false` for token efficiency

## [1.0.0] - 2025-12-25

### Initial Release
- ISON v1.0 Reference Parser for JavaScript
- Full support for ISON and ISONL formats
- Reference syntax (`:id`, `:type:id`, `:RELATIONSHIP:id`)
- Type inference (int, float, bool, string, null)
- Quoted string handling with escape sequences
- JSON to ISON and ISON to JSON conversion
- ISONL streaming support
- Works in Node.js and browser environments
- Zero dependencies
