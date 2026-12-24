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

- **`-0` Is The Float `-0.0`**: a JavaScript number has a single zero type, so a `-0` built in code is written `-0.0`, and the integer token `-0` reads as `0`. This is pinned by tests; nothing changed.

- **Unicode Whitespace Was Lost At Line Edges (CRITICAL)**: every reader trims each line with its language's Unicode-aware trim, but the writer quoted only strings containing a space, tab, newline or CR. A string holding other whitespace -- U+00A0, U+3000, U+0085, U+2028, `\x0b`, `\x0c` and the rest -- was written bare and lost that whitespace at either end of a line: `"a\u3000"` as the last cell read back as `"a"`, and `"\u00a0"` alone read back as a blank line that ended the block. A string holding any whitespace is now quoted, in all four serializers (ISON, canonical ISON, ISONL, canonical ISONL). The set is the union of what the seven readers trim -- Unicode `White_Space`, plus U+001C..U+001F (Python) and U+FEFF (JavaScript) -- so all seven quote the same strings and emit the same bytes.
- **A Cell Holding `---` Became The Summary Separator**: a one-column row holding `---` was written bare and read back as the summary separator, and the rows after it were lost. A string starting with `---` is now quoted in ISON. This reader takes only a line that is exactly `---` as the separator, but ison-py, ison-js, ison-cs and ison-cpp take any line starting with `---`, so the prefix is quoted, not only the exact string. ISONL has no separator and is unchanged.
- **Strings That Look Like Numbers Were Written Bare, Differently In Each Port**: the writer decided "looks like a number" with a private rule, and the three JavaScript/Python rules disagreed, so the same graph was not byte-identical across ports. ison-ts quoted only `-?digits[.digits]`, so `1e5`, `8.95E-14`, `+1`, `1.`, `.5`, `nan`, `inf`, `Infinity` and `1_000` were written bare where ison-py quotes them. The rule is now the grammar of Python's `float()`, which is what the reference implementation quotes on, in all four serializers: an optional sign, digits (with single `_` separators, and any Unicode decimal digit) with an optional `.` and exponent, or `nan`/`inf`/`infinity` in any case. Hex (`0x1F`) is not part of it and stays bare. A bare lookalike was always read back as a string and a quoted one still is, so old and new files read the same; but **canonical bytes, and hashes or cache keys built from them, change for any document holding such a string**. Pinned by the new `number_lookalike` parity case.
- **An Integer `-0` Was Written As The Float `-0.0`**: the reader turned the integer token `-0` into JavaScript's negative zero, which the writer (rightly, for a float) spells `-0.0`, so `-0` changed type and bytes where ison-py writes `0`. An integer token is now never negative zero; the float `-0.0` is unchanged. **Canonical bytes change for a document holding an integer `-0`.** Pinned by the new `negative_zero` parity case.
- **A Float Written With An Exponent Came Back As A String**: `1e21` and `8.95e-14` -- what `Number.prototype.toString` gives for large and small floats -- were written with an exponent, which no ISON reader takes as a number, so the float read back as a string, and ison-py spelled the same float differently (`1e+21`). A float is now written in plain decimal, never with an exponent: the shortest digits that round-trip, expanded, with a fractional digit (`1000000000000000000000.0`, `0.0000000000000895`), identically in all seven ports. Readers are unchanged, so old files read exactly as before; a bare `1e21` is still a string. **Canonical bytes change for a document holding such a float.** Pinned by the new `float_plain_decimal` parity case.
- **An Extra Value In A Row Reported The Wrong Line**: the "Row has N values but only M fields" error named the line after the row (a bad row on line 3 said line 4). It now names the row.

### Changed

- **Names Holding Unicode Whitespace Are Refused**: a header is trimmed like a row, so a field named `t\u3000` written last read back as `t`. A field name, block kind or block name holding any whitespace in the set above now raises `ISONNameError`, as a name holding a space already did. Whitespace at a name's edge parses, but is lost when that name lands last on the header line, and canonical sorting decides where that is, so edge whitespace must be refused. Internal whitespace is refused too, for a simple rule and because the ison-ts ISONL reader splits fields on `\s+`. This is deliberate: unlike the 1.1.0 rule it refuses some names that parse: headers such as `t\u3000 id` (where `t\u3000` is not last) and `id a\u00a0b` read, and now cannot be written back.
- **References With Whitespace At An Edge Are Refused**: a reference is written bare, so `:a\u3000` as the last cell read back as `:a`. A reference id or type that starts or ends with whitespace from the set above now raises `ISONNameError` in all four serializers, as one holding a space already did. Only the end of a reference is ever reached by a reader's trim, but both edges of every part are refused, for one simple rule; whitespace inside a part (`:a\u00a0b`) stays legal. Like the name rule, this deliberately refuses something that parses: `:a\u3000 x` reads, and now cannot be written back, because the canonical field order decides which reference lands last.

### Added

- **`largeIntegers` Reader Option: Exact Integers Beyond ±(2^53−1)**: an integer token such as `9007199254740993` was read with `parseInt`, silently rounded to the nearest double, so two adjacent ids became one value and the same file meant different data in ison-py and here. `loads`, `parse` and `loadsIsonl` now take `{ largeIntegers: "round" | "error" | "bigint" }`. `"round"` is the default and today's behaviour. `"error"` throws `ISONSyntaxError` naming the token and its line. `"bigint"` returns an exact `BigInt`; integers inside ±(2^53−1) stay plain Numbers, so only the values that need it change type. Floats, quoted strings and references are unaffected, and no int64 limit is applied. All four writers emit a `bigint` as its exact digits, bare, so it round-trips and the canonical bytes equal ison-py's. `Value` gains `bigint`, `isInt` is true for one, `toDict` passes it through, and `toJson` throws an `ISONError` that says what to do, since JSON cannot carry it. An unknown mode is refused. See the new `integer_beyond_safe` parity case, which this package reads with `"bigint"`.

## [1.2.0] - 2026-09-03

> **Canonical bytes change.** Documents containing integral floats serialize
> differently than in 1.1.x. Anything storing ISONCS hashes will see them move
> once. This is the fix, not a regression: the previous output disagreed between
> implementations.

### Fixed

- **Integral Floats Were Not Portable (CRITICAL)**: an input of `1.0` produced three different canonical outputs across the family. ison-py and ison-cs emitted `1.0`; ison-go, ison-rust and ison-cpp emitted `1`; ison-js and ison-ts emitted `1` and turned `-0.0` into `0`. Byte-identity was broken for any document containing a float with no fractional part, and the parity corpus could not see it -- its types case uses `3.14` and `-2.5`, so no integral float was ever tested. A float is now written as a float in all seven: `1.0` stays `1.0`.
- **`-0.0` Kept Its Sign**: negative zero is written `-0.0`, never `-0` or `0`. Every implementation can hold it -- JavaScript included, where `Object.is(-0, 0)` is `false` and the sign was being lost only in formatting.
- **Float-ness Is Carried Across The Parse**: a TypeScript `number` cannot distinguish `1.0` from `1`, but the parser can. That is now recorded on the row as a non-enumerable `Symbol` property, so `row.v` is still a plain number and `Object.keys`, `JSON.stringify` and spread are unaffected.

### Why floats are not collapsed to integers

An earlier attempt went the other way: render `1.0` as `1`, on the argument that
JavaScript cannot distinguish the two and so no canonical form should promise it.
That was wrong. JavaScript cannot *originate* a float `1.0` -- writing
`{v: 1.0}` in source produces the integer `1` -- but on the transport path the
information is present and was merely being discarded. Collapsing floats would
mean one system sending `1.0` and the next receiving `1`, with nothing reporting
it, compounding silently across every hop. A format may decline to express
something; it may not quietly alter what it was handed.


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

### Added

- **`ISONError` Base Class**: `ISONSyntaxError` and the new `ISONNameError` now share a common ancestor, so `catch (e) { if (e instanceof ISONError) }` can be written once for the whole family. ison-ts was the only implementation whose errors had no base. Backward compatible — an `ISONSyntaxError` is still an `ISONSyntaxError` and still an `Error`.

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

## [1.0.2] - 2026-08-01

### Added
- **Canonical Serialization (ISONCS)**: New `dumpsCanonical(doc)` and `dumpsCanonicalIsonl(doc)` functions produce byte-identical output across implementations by sorting blocks and rows ordinal-string and emitting with fixed settings (single-space delimiter, no alignment). Supports content addressing, prefix stability (ISONGraph), and LLM prompt caching.
- **Regression Tests**: Comprehensive test suite for canonical serialization with golden fixture verification.


### Fixed — cross-implementation parity

These were found by a new shared parity corpus (`benchmark/parity/`) whose expected output is generated from the ison-py reference. Every implementation now verifies against it byte-for-byte.

- **Locale-Sensitive Canonical Ordering (CRITICAL)**: Canonical block and row sorting used `String.prototype.localeCompare`, which is culture-aware and treats punctuation as ignorable — ordering `co_op` before `co-op` where every other implementation orders `co-op` first — and is machine-locale dependent, so identical input could produce different bytes on different machines. All four sites now use ordinal comparison.
- **Missing Field Sorting (CRITICAL)**: `dumpsCanonical()` and `dumpsCanonicalIsonl()` emitted fields in document order, so canonical output diverged from every other implementation whenever input field order differed. Fields are now sorted per ISONCS — `id` first, then by UTF-8 byte order via `TextEncoder` (not UTF-16 code units, which reverse non-BMP field names such as `Ａfield` vs `😀field`). Row ordering now keys off the first canonical column rather than the first input column.

- **Literal String `"~"` Lost on Round Trip**: `~` parsed as null but the string `"~"` was never quoted on output, so it serialized bare and came back as null. Now quoted.


### Fixed
- **Extra Values Now Error**: Rows with more values than fields now throw `ISONSyntaxError` (`Row has N values but only M fields (extra value: ...)`) in both the regular and ISONL parsers instead of silently truncating data. Missing trailing values still pad with `null`
- **Inline Comments Formalized**: In data rows (regular format) and ISONL values sections, an unquoted token whose first character is `#` begins an inline comment — it and everything after it are discarded. Quoted tokens containing `#` are always data. The regular parser now tracks quoting per token, so quoted values are no longer re-interpreted as numbers/booleans/nulls/references and a mid-token `#` no longer truncates the row
- **Regular Serializer Quoting**: `dumps()` now quotes strings containing `\r` or `\\`, strings starting with `#` (which would parse back as inline comments), empty strings, and bare `kind.name` header lookalikes (which would prematurely end the block on re-parse), so these values round-trip unchanged. The ISONL serializer likewise quotes leading-`#` strings
- **ISONL Round-Trip Corruption**: Values containing trailing backslashes (`"x \\"`), carriage returns, pipes, or quote/escape combinations now survive `dumpsIsonl()` → `loadsIsonl()` unchanged. Pipe-splitting is now quote- and escape-aware, the serializer quotes and escapes `\r`, `\\`, `\|`, and empty strings, and quoted tokens are no longer re-interpreted as numbers/booleans/nulls/references (so the string `"123"` stays a string)
- **ISONL Envelope Validation**: `dumpsIsonl()` now throws `ISONSyntaxError` for block kinds, names, or field names that cannot be serialized (containing pipe, quote, backslash, or whitespace; empty; kind containing `.` or starting with `#`) instead of silently emitting corrupt output. Dots in block names remain legal (header splits on the first dot)

## [1.0.1] - 2025-12-29

### Changed
- **Default Alignment**: `dumps()` now defaults to `alignColumns=false` for token efficiency
- **Delimiter Option**: New `delimiter` parameter in `dumps(doc, { delimiter: ' ' })` for custom column separators

### Fixed
- Serializer now uses configurable delimiter instead of hardcoded space

## [1.0.0] - 2025-12-25

### Initial Release
- ISON v1.0 Parser for TypeScript
- Full TypeScript type definitions
- Full support for ISON and ISONL formats
- Reference syntax (`:id`, `:type:id`, `:RELATIONSHIP:id`)
- Type inference and annotations
- Quoted string handling with escape sequences
- JSON export via `toJson()`
- ISONL streaming support
- Works in Node.js and browser environments
- Zero runtime dependencies
