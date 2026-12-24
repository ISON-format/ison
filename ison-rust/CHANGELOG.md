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

- **`cargo test --no-default-features` Did Not Compile**: two unit tests used the `serde` feature without being gated on it. They are now `#[cfg(feature = "serde")]`, and CI runs the no-default-features build.

- **Unicode Whitespace Was Lost At Line Edges (CRITICAL)**: every reader trims each line with its language's Unicode-aware trim, but the writer quoted only strings containing a space, tab, newline or CR. A string holding other whitespace -- U+00A0, U+3000, U+0085, U+2028, `\x0b`, `\x0c` and the rest -- was written bare and lost that whitespace at either end of a line: `"a\u3000"` as the last cell read back as `"a"`, and `"\u00a0"` alone read back as a blank line that ended the block. A string holding any whitespace is now quoted, in all four serializers (ISON, canonical ISON, ISONL, canonical ISONL). The set is the union of what the seven readers trim -- Unicode `White_Space`, plus U+001C..U+001F (Python) and U+FEFF (JavaScript) -- so all seven quote the same strings and emit the same bytes.
- **A Cell Holding `---` Became The Summary Separator**: a one-column row holding `---` was written bare and read back as the summary separator, and the rows after it were lost. A string starting with `---` is now quoted in ISON. This reader takes only a line that is exactly `---` as the separator, but ison-py, ison-js, ison-cs and ison-cpp take any line starting with `---`, so the prefix is quoted, not only the exact string. ISONL has no separator and is unchanged.
- **Strings That Look Like Numbers Are Quoted By The Same Rule As ison-py**: `1_000` was written bare where ison-py quotes it. Now the grammar of Python's `float()` -- an optional sign, digits (with single `_` separators) with an optional `.` and exponent, or `nan`/`inf`/`infinity` in any case -- in every serializer, so all ports emit the same bytes. Digits include every Unicode decimal digit (category Nd, from an embedded table), as in Python: `٣٤` and `𝟏𝟐` are quoted, while `1٫5`, `²` and `½` stay bare. Pinned by the new `number_lookalike` parity case. **Canonical bytes, and hashes built from them, change for any document holding such a string.**
- **Integers Beyond `i64` Are Read Exactly**: an integer token (`-?[0-9]+`) outside `i64`, such as `1234567890123456789012345`, failed `parse::<i64>()` and fell through to `f64`, silently becoming `1.2345678901234568e24`. It is now read as the new `Value::BigInt(String)`, holding its normalized digits (leading zeros stripped; a zero is `0`), and written back as those digits by all four serializers. Values inside `i64` are still `Value::Int`. `Value::big_int(&str)` builds either, `is_big_int()` / `as_big_int()` inspect it, and `as_float()` converts it lossily. A reference such as `:1234567890123456789012345` is reference text and was and stays exact. **Semver:** adding a variant to the public `Value` enum breaks downstream code that matches it exhaustively without a wildcard arm (`isonantic-rs` does not). With the `serde` feature a `BigInt` serializes as a JSON *string* of its digits: `serde_json` cannot hold an exact number past `u64` without its `arbitrary_precision` feature, which would change number handling for every user of the crate, so a string is the least bad exact option. A JSON string never deserializes back into `BigInt`; `json_to_document` / `json_to_ison` read a JSON number above `i64::MAX` up to `u64::MAX` as an exact `BigInt` (wider numbers are already `f64` by the time `serde_json` hands them over). Pinned by the new `integer_beyond_int64` parity case.
- **Floats Are Written In Plain Decimal, And Read Only As Plain Decimal**: a float is never written with an exponent (`1e21` is `1000000000000000000000.0`, `8.95e-14` is `0.0000000000000895`; `-0.0` and the `.0` on integral floats are kept), and the canonical row-sort key uses the same renderer. The writer already did; the reader did not agree with it. It handed the token to Rust's `f64` parser, which also accepts `1e21`, `8.95e-14`, `+1`, `1.`, `.5`, `inf` and `nan`, so the string `1e21` read as a float where ison-py (and the other ports) read a string. The reader now takes exactly `-?[0-9]+` as an integer and `-?[0-9]+\.[0-9]+` as a float, as ison-py does; anything else is a string. **Behaviour change:** bare `+1`, `1.`, `.5`, `1e5`, `inf` and `nan` now read as strings, not numbers. Pinned by the new `float_plain_decimal` parity case.
- **Float Digits On An Exact Tie Differed From Python And JavaScript**: where a double sits exactly halfway between two equally short decimals (`1469697441709070.25`), Rust's `Display` takes the upper one (`...070.3`), while Python's `repr` and JavaScript's `toString` round half to even (`...070.2`). The writer now resolves ties the same way, so the bytes match. Pinned by the new `float_shortest` parity case.

### Changed

- **Names Holding Unicode Whitespace Are Refused**: a header is trimmed like a row, so a field named `t\u3000` written last read back as `t`. A field name, block kind or block name holding any whitespace in the set above now returns `Err(ISONError)`, as a name holding a space already did. Whitespace at a name's edge parses, but is lost when that name lands last on the header line, and canonical sorting decides where that is, so edge whitespace must be refused. Internal whitespace is refused too, for a simple rule and because the ison-ts ISONL reader splits fields on `\s+`. This is deliberate: unlike the 1.1.0 rule it refuses some names that parse: headers such as `t\u3000 id` (where `t\u3000` is not last) and `id a\u00a0b` read, and now cannot be written back.
- **References With Whitespace At An Edge Are Refused**: a reference is written bare, so `:a\u3000` as the last cell read back as `:a`. A reference id or type that starts or ends with whitespace from the set above now returns `Err(ISONError)` in all four serializers, as one holding a space already did. Only the end of a reference is ever reached by a reader's trim, but both edges of every part are refused, for one simple rule; whitespace inside a part (`:a\u00a0b`) stays legal. Like the name rule, this deliberately refuses something that parses: `:a\u3000 x` reads, and now cannot be written back, because the canonical field order decides which reference lands last.

### Known issues

- **The RudraDB plugin's ISONL writer is not updated**: `plugins::rudradb_plugin` formats ISONL strings with its own `format_isonl_value`, which quotes only a space, tab, `|`, `true`, `false` and `null`. It does not apply the whitespace or `---` rules above, and it already missed `\r`, a leading `#`, `~` and number-like strings. The plugin's `rudradb` feature cannot be built: the `rudradb` crate is unpublished and the feature is commented out in `Cargo.toml`. It should delegate to the crate's ISONL quoting when that feature is enabled again.

## [1.2.0] - 2026-09-03

> **Canonical bytes change.** Documents containing integral floats serialize
> differently than in 1.1.x. Anything storing ISONCS hashes will see them move
> once. This is the fix, not a regression: the previous output disagreed between
> implementations.

### Fixed

- **Integral Floats Were Not Portable (CRITICAL)**: an input of `1.0` produced three different canonical outputs across the family. ison-py and ison-cs emitted `1.0`; ison-go, ison-rust and ison-cpp emitted `1`; ison-js and ison-ts emitted `1` and turned `-0.0` into `0`. Byte-identity was broken for any document containing a float with no fractional part, and the parity corpus could not see it -- its types case uses `3.14` and `-2.5`, so no integral float was ever tested. A float is now written as a float in all seven: `1.0` stays `1.0`.
- **`-0.0` Kept Its Sign**: negative zero is written `-0.0`, never `-0` or `0`. Every implementation can hold it -- JavaScript included, where `Object.is(-0, 0)` is `false` and the sign was being lost only in formatting.
- **`f64::to_string` Dropped The Decimal Point**: an integral `f64` rendered as `1`, so a float sent by another implementation came back as an integer. `format_float` now keeps it.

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

> `dumps`, `dumps_with_delimiter` and `dumps_canonical` now return
> `Result<String>` instead of `String`. This is a compile error for callers,
> which is the loudest available signal and cannot be missed.

### Changed

- **`dumps` / `dumps_with_delimiter` / `dumps_canonical` Return `Result<String>`**: they returned a bare `String` with nowhere to report an unwritable name. `dumps_isonl` and `dumps_canonical_isonl` already returned `Result` in this same crate, so this makes the API consistent rather than introducing a new convention.

### Fixed

- **References Could Not Encode Whitespace, And A Newline Destroyed Them (CRITICAL)**: a reference emits as `:type:id` with no quoting, so unlike every other value its characters land in the row raw. A space or tab split the row into extra columns and failed to parse; a newline ended the row early and truncated the reference *silently* -- `Reference(id="a" + newline + "b")` came back as `Reference(p:a)`, data gone, no error. Both the id and the type are now rejected at write when they hold whitespace.
- **ISONL Wrote Lines It Could Not Read (CRITICAL)**: a reference id containing `|` is valid ISON and round-trips there, but ISONL ends its field at a pipe -- so ISON -> ISONL emitted `table.t|id ref|1 :p:a|b`, a line with three pipes where the format allows two. It was written silently and failed later at read, in a different process, pointing at the reader. ISONL now refuses it at the point of conversion. ISON is unchanged and still writes it, because the rule is that each form rejects exactly what it cannot parse and nothing more: refusing in ISON would make a valid file readable but not writable.
- **Unwritable Names Were Silently Emitted (CRITICAL)**: a field named `first name` serialized to a header reading `first name`, which parses back as two fields — a document written by one program became different data when read by another, with no error at either end. The same held for `:` (the type separator), `|` (the ISONL delimiter), a line-initial `#` (a comment), and a space in a block name. Serialization now rejects them. Still legal, and pinned by corpus cases: `.` in a field name, `#` after the first character, and `.` in a block name.
- **Name Rules Shared Across Serializers**: the rules lived only in the ISONL envelope check, so regular and canonical ISON emitted unwritable names unchecked. A name unwritable in ISON is unwritable in ISONL, so both now share one implementation; ISONL keeps its own additional rules for the quote and backslash its value escaping needs.

### Added

- **`json_to_document`**: builds a `Document` from JSON text. Every other implementation exposes a from-dict entry point; Rust only had converters that went straight to a string, which left the construction path unreachable from outside the crate — and therefore untested.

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
- **Canonical Serialization (ISONCS)**: New `dumps_canonical(doc)` and `dumps_canonical_isonl(doc)` functions produce byte-identical output across implementations by sorting blocks and rows ordinal-string and emitting with fixed settings (single-space delimiter, no alignment). Supports content addressing, prefix stability (ISONGraph), and LLM prompt caching.
- **Regression Tests**: Comprehensive test suite for canonical serialization with golden fixture verification.


### Fixed — cross-implementation parity

These were found by a new shared parity corpus (`benchmark/parity/`) whose expected output is generated from the ison-py reference. Every implementation now verifies against it byte-for-byte.

- **Over-Quoting Dotted Values**: the serializer quoted any value containing a `.`, so emails (`alice@example.com`), domains and version strings were quoted where every other implementation emits them bare — wasting tokens and breaking byte-identity. Only `ident.ident` shapes, which could be misread as a block header when alone on a line, are quoted now.
- **Canonical ISONL Used ISON Quoting Rules**: canonical ISONL reused the ISON string serializer, so it applied the block-header rule (which cannot apply in ISONL, where every line carries its own envelope) and omitted pipe escaping. ISONL now has its own canonical quoting.

- **Parity Test**: `tests/parity.rs` verifies all four renderings plus canonical idempotence against the shared corpus.

- **Literal String `"~"` Lost on Round Trip**: `~` parsed as null but the string `"~"` was never quoted on output, so it serialized bare and came back as null. Now quoted.


### Fixed
- **ISONL round-trip corruption**: values containing trailing backslashes, carriage returns, pipes, or embedded quotes no longer corrupt the line structure. Pipe-splitting is now quote- and escape-aware (an escaped backslash before a closing quote can no longer desync quote tracking), the ISONL serializer now quotes strings containing `\r` or `\\` and escapes `|` as `\|`, and quoted tokens keep their string type when parsed back (e.g. `"123"` stays a string).
- **Inline comment corruption**: inline comments are now handled at the token level in both formats — an *unquoted* token whose first character is `#` begins an inline comment; quoted tokens are always data. The old string-level `#` strip in the regular-format tokenizer could truncate quoted values containing `#` (its quote tracking desynced on an escaped backslash before a closing quote).
- **Regular serializer round-trip safety**: `dumps()` now quotes strings containing `\r` or `\\`, strings starting with `#`, and empty strings, so they survive a re-parse instead of corrupting the row or being silently dropped as comments.
- **Quoted tokens keep their string type in regular format**: `"true"`, `"123"`, `":ref"` etc. parse back as strings, matching the ISONL parser and the Python implementation.

### Added
- **ISONL envelope validation**: `dumps_isonl()` now rejects block kinds, names, and field names that cannot survive an ISONL round-trip (pipe, quote, backslash, or whitespace; additionally `.` or a leading `#` in the kind).

### Changed
- **Breaking**: `dumps_isonl()` now returns `Result<String>` instead of `String` so envelope violations surface as errors (`ison_to_isonl()` propagates them).
- **Breaking**: rows with more values than fields now return an error (`Row has N values but only M fields (extra value: ...)`) in both the regular and ISONL parsers instead of silently truncating the extras. Missing trailing values still pad with `null` (and are now inserted into the row as `Value::Null` instead of being omitted).
- Block-header detection inside a block now matches the Python parser (`_looks_like_header`): a line only ends the current block if it is a single `ident.ident` token, so data rows that merely contain a `.` are no longer misread as new block headers.
- `isonl_quote_if_needed` now also quotes strings starting with `#` so they cannot be mistaken for inline comments.

## [1.0.1] - 2025-12-29

### Changed
- **Default Alignment**: `dumps()` now defaults to `align_columns=false` for token efficiency
- **Delimiter Support**: New `dumps_with_delimiter()` function for custom column separators

### Fixed
- `isonl_to_ison()` now uses `align_columns=false` by default for consistency

## [1.0.0] - 2025-12-25

### Initial Release
- ISON v1.0 Parser for Rust
- Zero-copy parsing where possible
- Full support for ISON and ISONL formats
- Reference syntax (`:id`, `:type:id`, `:RELATIONSHIP:id`)
- Type inference and annotations
- Quoted string handling with escape sequences
- Optional Serde integration for JSON export
- ISONL streaming support
- No unsafe code
