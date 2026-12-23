# Changelog

## [1.3.0] - 2026-12-20

> **Canonical bytes change.** Strings holding whitespace other than space and
> tab, and strings starting with `---`, are now quoted, so documents containing
> them serialize differently. Anything storing ISONCS hashes of such documents
> will see them move once.

### Fixed

- **A `:float` Type Hint Accepted Exponents, `nan` And Hex Floats**: the hint went straight to `strconv.ParseFloat`, so `1e5`, `+1.5`, `.5`, `nan`, `inf` and `0x1p-2` became floats under `x:float` while every other reader, and Go without the hint, leaves them strings. The hint now takes only `-?digits` and `-?digits.digits`.

- **Unicode Whitespace Was Lost At Line Edges (CRITICAL)**: every reader trims each line with its language's Unicode-aware trim, but the writer quoted only strings containing a space, tab, newline or CR. A string holding other whitespace -- U+00A0, U+3000, U+0085, U+2028, `\x0b`, `\x0c` and the rest -- was written bare and lost that whitespace at either end of a line: `"a\u3000"` as the last cell read back as `"a"`, and `"\u00a0"` alone read back as a blank line that ended the block. A string holding any whitespace is now quoted, in all four serializers (ISON, canonical ISON, ISONL, canonical ISONL). The set is the union of what the seven readers trim -- Unicode `White_Space`, plus U+001C..U+001F (Python) and U+FEFF (JavaScript) -- so all seven quote the same strings and emit the same bytes.
- **A Cell Holding `---` Became The Summary Separator**: a one-column row holding `---` was written bare and read back as the summary separator, and the rows after it were lost. A string starting with `---` is now quoted in ISON. This reader takes only a line that is exactly `---` as the separator, but ison-py, ison-js, ison-cs and ison-cpp take any line starting with `---`, so the prefix is quoted, not only the exact string. ISONL has no separator and is unchanged.
- **Blocks With A Custom Kind Were Dropped**: only `table`, `object` and `meta` blocks were read; any other `kind.name` header (`nodes.p`) was skipped along with its rows, while the other six ports keep every kind. Any kind shaped like an identifier now parses and round-trips. A lone `kind.name` token inside a block starts the next block for any kind, as in ison-py; a header-shaped token that shares a row with other tokens is row data.
- **Floats Are Written In Plain Decimal, And Only `-?\d+\.\d+` Is Read As One**: the reader used `strconv.ParseFloat`, so `1e21`, `+1.5`, `.5`, `1.`, `inf`, `nan` and hex forms were read as floats and then written back as different bytes. No other port reads an exponent, so those tokens are now strings, as in ison-py. Floats are written as the shortest round-trip digits expanded to plain decimal with at least one fractional digit (`1e21` -> `1000000000000000000000.0`, `8.95e-14` -> `0.0000000000000895`, `-0.0` stays `-0.0`); the canonical row sort key uses the same renderer.
- **Integers Beyond int64 Are Read Exactly**: an integer token outside int64 was read as a float and lost digits. It is now a `TypeBigInt` value (`BigInt()`, `Value.AsBigInt()`) holding its normalized digits (leading zeros stripped), written as those digits in all four serializers, emitted as an exact JSON number, and accepted by `id:int` hints. Integers inside int64 are unchanged. References such as `:1234567890123456789012345` were already exact.
- **Number-Lookalike Quoting Follows ison-py**: a string is quoted iff Python's `float(s)` would accept it -- sign, digits with single `_` separators, `.`/fraction/exponent, `nan`/`inf`/`infinity` in any case, with any Unicode decimal digit (Nd). `1e5`, `+1`, `1.`, `.5`, `1_000`, `NaN` and `٣٤` are now quoted; `0x1F`, `1e`, `+-1`, `1__0`, `_1`, `1_`, `²` and `½` stay bare. One shared `looksLikeNumber` serves ISON and ISONL.

### Changed

- **Names Holding Unicode Whitespace Are Refused**: a header is trimmed like a row, so a field named `t\u3000` written last read back as `t`. A field name, block kind or block name holding any whitespace in the set above now returns an error, as a name holding a space already did. Whitespace at a name's edge parses, but is lost when that name lands last on the header line, and canonical sorting decides where that is, so edge whitespace must be refused. Internal whitespace is refused too, for a simple rule and because the ison-ts ISONL reader splits fields on `\s+`. This is deliberate: unlike the 1.1.0 rule it refuses some names that parse: headers such as `t\u3000 id` (where `t\u3000` is not last) and `id a\u00a0b` read, and now cannot be written back.
- **References With Whitespace At An Edge Are Refused**: a reference is written bare, so `:a\u3000` as the last cell read back as `:a`. A reference id or type that starts or ends with whitespace from the set above now returns an error in all four serializers, as one holding a space already did. Only the end of a reference is ever reached by a reader's trim, but both edges of every part are refused, for one simple rule; whitespace inside a part (`:a\u00a0b`) stays legal. Like the name rule, this deliberately refuses something that parses: `:a\u3000 x` reads, and now cannot be written back, because the canonical field order decides which reference lands last.

## [1.2.0] - 2026-09-03

> **Canonical bytes change.** Documents containing integral floats serialize
> differently than in 1.1.x. Anything storing ISONCS hashes will see them move
> once. This is the fix, not a regression: the previous output disagreed between
> implementations.

### Fixed

- **Integral Floats Were Not Portable (CRITICAL)**: an input of `1.0` produced three different canonical outputs across the family. ison-py and ison-cs emitted `1.0`; ison-go, ison-rust and ison-cpp emitted `1`; ison-js and ison-ts emitted `1` and turned `-0.0` into `0`. Byte-identity was broken for any document containing a float with no fractional part, and the parity corpus could not see it -- its types case uses `3.14` and `-2.5`, so no integral float was ever tested. A float is now written as a float in all seven: `1.0` stays `1.0`.
- **`-0.0` Kept Its Sign**: negative zero is written `-0.0`, never `-0` or `0`. Every implementation can hold it -- JavaScript included, where `Object.is(-0, 0)` is `false` and the sign was being lost only in formatting.
- **`strconv.FormatFloat` Dropped The Decimal Point**: an integral `float64` rendered as `1`, so a float sent by another implementation came back as an integer. `formatFloat` now keeps it.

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

> `Dumps`, `DumpsWithOptions` and `DumpsCanonical` now return
> `(string, error)` instead of `string`. This is a compile error for callers,
> which is the loudest available signal and cannot be missed.

### Changed

- **`Dumps` / `DumpsWithOptions` / `DumpsCanonical` Return `(string, error)`**: they returned a bare `string` with nowhere to report an unwritable name. `DumpsISONL` and `DumpsCanonicalISONL` already returned an error in this same package, so this makes the API consistent rather than introducing a new convention. `Dump` and `DumpWithOptions` propagate it.

### Fixed

- **References Could Not Encode Whitespace, And A Newline Destroyed Them (CRITICAL)**: a reference emits as `:type:id` with no quoting, so unlike every other value its characters land in the row raw. A space or tab split the row into extra columns and failed to parse; a newline ended the row early and truncated the reference *silently* -- `Reference(id="a" + newline + "b")` came back as `Reference(p:a)`, data gone, no error. Both the id and the type are now rejected at write when they hold whitespace.
- **ISONL Wrote Lines It Could Not Read (CRITICAL)**: a reference id containing `|` is valid ISON and round-trips there, but ISONL ends its field at a pipe -- so ISON -> ISONL emitted `table.t|id ref|1 :p:a|b`, a line with three pipes where the format allows two. It was written silently and failed later at read, in a different process, pointing at the reader. ISONL now refuses it at the point of conversion. ISON is unchanged and still writes it, because the rule is that each form rejects exactly what it cannot parse and nothing more: refusing in ISON would make a valid file readable but not writable.
- **Unwritable Names Were Silently Emitted (CRITICAL)**: a field named `first name` serialized to a header reading `first name`, which parses back as two fields — a document written by one program became different data when read by another, with no error at either end. The same held for `:` (the type separator), `|` (the ISONL delimiter), a line-initial `#` (a comment), and a space in a block name. Serialization now rejects them. Still legal, and pinned by corpus cases: `.` in a field name, `#` after the first character, and `.` in a block name.
- **Name Rules Shared Across Serializers**: the rules lived only in the ISONL envelope check, so regular and canonical ISON emitted unwritable names unchecked. A name unwritable in ISON is unwritable in ISONL, so both now share one implementation; ISONL keeps its own additional rules for the quote and backslash its value escaping needs.

### Testing

- **built/ Corpus Now Runs Here**: the shared corpus has a third shape — a Document constructed rather than parsed, which is the only way to hold a name the parser could not produce. It previously ran only in a standalone harness that nothing invoked, which is why the bug above went unnoticed. It now runs as part of this package's own test suite.


## [1.0.2] - 2026-08-05

> **Canonical bytes change.** Documents with tied key values or non-ASCII row
> values serialize differently than in previous releases. This is the fix, not a
> regression — the previous output depended on row insertion order. Anything
> storing ISONCS hashes will see them move once.

### Fixed

- **Canonical Row Order Was Not Total (CRITICAL)**: canonical row order keyed on the first column only, so rows tying on that column fell back to input order. The same logical data serialized to different bytes depending on how the rows were built, breaking content addressing and prefix stability — the two properties canonical form exists for. Rows now sort on the full canonical field tuple, with nulls sorting last at every position rather than only the key column.
- **Row Ordering Ignored UTF-8 Encoding**: row sorting compared values in the host language's native string order while field sorting compared UTF-8 bytes, so the two disagreed. In UTF-16 languages this ordered astral values differently from the reference — `"Ａ"` (U+FF21) must precede `"😀"` (U+1F600) by UTF-8 bytes, but UTF-16 puts the emoji's lead surrogate first. All seven implementations now agree.
- **Canonical ISONL Duplicated The Row Sort**: ISONL carried its own copy of the row-ordering logic, so fixing canonical ISON silently missed it. Both forms now share one implementation.
- **Version Constant Drift**: the `validation` subpackage reported 1.0.0 while the root package reported 1.0.1.

### Changed

- **Row Comparison Uses strings.Compare**: identical to `bytes.Compare` on Go's UTF-8 strings, without allocating a `[]byte` per value on every comparison.

## [1.0.1] - 2026-08-01

### Added
- **Field Sorting in ISONCS**: `DumpsCanonical()` now sorts fields for deterministic output across implementations. Algorithm: `id` field first, then alphabetically by UTF-8 bytes.
- **UTF-8 Byte Comparison**: Uses Go's native `bytes.Compare()` for consistent UTF-8 byte ordering, ensuring field ordering matches Python, Rust, JavaScript, TypeScript, C#, and C++ implementations.
- **Canonical Serialization (ISONCS)**: New `DumpsCanonical(doc)` and `DumpsCanonicalISONL(doc)` functions produce byte-identical output across implementations by sorting blocks and rows ordinal-string and emitting with fixed settings (single-space delimiter, no alignment). Supports content addressing, prefix stability (ISONGraph), and LLM prompt caching.

### Changed
- **ISONCS Specification Updated**: Field ordering rules now explicit with UTF-8 vs Unicode divergence tests (e.g., Ａfield vs 😀field).
- **Tests Expanded**: Golden fixture validation confirms byte-for-byte match across all implementations (Python, Rust, JavaScript, TypeScript, C#, Go, C++).

### Testing
- All 54 tests passing
- Golden fixture: byte-for-byte match with reference implementation
- Cross-language: verified against Python (v1.0.4) and other implementations
- UTF-8 ordering confirmed with non-BMP character tests


### Fixed — cross-implementation parity

These were found by a new shared parity corpus (`benchmark/parity/`) whose expected output is generated from the ison-py reference. Every implementation now verifies against it byte-for-byte.

- **Null Emitted as `~` (CRITICAL)**: `Value.ToISON()` emitted the `~` alias for null, which ison-py and ison-js parse as the *string* `"~"` — silently turning every null into a string when a document crossed implementations. Null is now emitted as `null`; `~` is still accepted on input for backward compatibility.
- **Canonical ISONL Did Not Normalize Field Order**: `DumpsCanonicalISONL()` emitted fields in document order, so a document built from a Go map produced non-deterministic canonical ISONL. Fields are now sorted and rows keyed off the first canonical column.
- **Inconsistent Trailing Newlines**: `Dumps`, `DumpsISONL` and `DumpsCanonicalISONL` appended a trailing newline while `DumpsCanonical` did not, and no other implementation emits one. All four now end at the last row.

- **Parity Test**: `parity_test.go` verifies all four renderings plus canonical idempotence against the shared corpus.


## [1.0.0] - 2026-07-13

### Fixed
- **ISONL Round-Trip Corruption**: Values ending in escaped backslashes no longer desync quote tracking in the line splitter, which previously caused parse errors when a later `|` appeared on the same line.
- **Extra Values Error**: Rows with more values than fields now return an error instead of silently truncating.
- **Quoted Token Preservation**: Quoted tokens like `"123"` now stay strings on re-parse.
- **Inline Comment Formalization**: Unquoted tokens starting with `#` begin inline comments; quoted tokens are always data.

### Added
- **ISONL Envelope Validation**: Envelope field validation for serialization safety.

## [1.0.0] - 2025-12-25

### Initial Release
- ISON v1.0 Parser for Go
- Full support for ISON and ISONL formats
- Reference syntax (`:id`, `:type:id`)
- Type inference
- Quoted string handling with escape sequences
