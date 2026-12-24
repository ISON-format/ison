# Changelog

## [1.3.0] - 2026-12-20

> **Canonical bytes change.** Strings holding whitespace other than space and
> tab, and strings starting with `---`, are now quoted, so documents containing
> them serialize differently. Anything storing ISONCS hashes of such documents
> will see them move once.
>
> The same applies to strings that look like a number (`1e5`, `+1`, `nan`,
> `1_000`, ...), see the number entry under Fixed. Floats are now written in
> plain decimal with their shortest round-trip digits, so floats with more than
> 6 significant digits or a very large or small magnitude change too.

### Fixed

- **`Document::to_json` Did Not Escape Strings**: a value holding `"`, `\`, a newline or another control character, and a block or field name holding the same, produced invalid JSON. Strings and names are now escaped (`\"`, `\\`, `\n`, `\r`, `\t`, `\b`, `\f`, and `\u00XX` for the rest of U+0000 to U+001F).

- **Unicode Whitespace Was Lost At Line Edges (CRITICAL)**: every reader trims each line with its language's Unicode-aware trim, but the writer quoted only strings containing a space, tab, newline or CR. A string holding other whitespace -- U+00A0, U+3000, U+0085, U+2028, `\x0b`, `\x0c` and the rest -- was written bare and lost that whitespace at either end of a line: `"a\u3000"` as the last cell read back as `"a"`, and `"\u00a0"` alone read back as a blank line that ended the block. This reader trims only ASCII whitespace, so it read such strings back intact itself, but the other six did not. A string holding any whitespace is now quoted, in all four serializers (ISON, canonical ISON, ISONL, canonical ISONL). The set is the union of what the seven readers trim -- Unicode `White_Space`, plus U+001C..U+001F (Python) and U+FEFF (JavaScript) -- so all seven quote the same strings and emit the same bytes.
- **A Cell Holding `---` Became The Summary Separator**: a one-column row holding `---` was written bare and read back as the summary separator, and the rows after it were lost. A string starting with `---` is now quoted in ISON. This reader takes any line starting with `---` as the separator, so `----` and `---x` were lost the same way; the prefix is quoted, not only the exact string. ISONL has no separator and is unchanged.
- **Strings That Look Like Numbers Are Quoted By The Same Rule As ison-py**: The old check recognised only `-?digits[.digits]` (and so quoted a lone `.`), leaving `1e5`, `+1`, `nan`, `inf` and `1_000` bare. Now the grammar of Python's `float()` -- an optional sign, digits (with single `_` separators) with an optional `.` and exponent, or `nan`/`inf`/`infinity` in any case -- in every serializer, so all ports emit the same bytes. Digits include every Unicode decimal digit (category Nd, so `٣٤` and `𝟏𝟐` are quoted, but U+066B, `²` and `½` are not), in the integer, fraction and exponent parts, as in Python; the table is generated from Python's `unicodedata` and embedded in the header. Pinned by the new `number_lookalike` parity case. **Canonical bytes, and hashes built from them, change for any document holding such a string.**
- **Floats Are Written In Plain Decimal, With Every Digit They Need**: `format_double` used the stream default of 6 significant digits, so `3.14159265358979` was silently written as `3.14159`. A float is now written as the shortest digits that read back as exactly the same double (tried from 1 to 17 digits), laid out in plain decimal with no exponent and at least one fractional digit: `1e21` -> `1000000000000000000000.0`, `8.95e-14` -> `0.0000000000000895`, `-0.0` stays `-0.0`, `inf`/`-inf`/`nan` as before. The digits are assembled by hand, so the output does not depend on the C locale's decimal point, and floats are read with a locale-proof `strtod` (no longer `std::stod`, which threw on subnormals such as `5e-324`). The canonical row-sort key uses the same function. `Document::to_json` now writes floats the same way (it used the same lossy default). Pinned by the new `float_plain_decimal` parity case. **Canonical bytes, and hashes built from them, change for any document holding a float with more than 6 significant digits or a very large or small magnitude.**
- **Integers Beyond int64 Are Read Exactly**: an integer token `-?[0-9]+` outside int64 hit `std::stoll`, which threw out-of-range and fell back to a lossy double. It is now a new value kind, `ValueType::BigInt`, holding the exact normalized digits (leading zeros stripped, zero is `0`) with no bignum dependency: `Value::from_integer_string`, `is_big_int()`, `as_big_int()` and the free helpers `is_big_int` / `as_big_int`. Values inside int64 stay `Int`, unchanged. All four serializers, `to_json` (as an exact JSON number) and the canonical sort key handle it; a reference such as `:1234567890123456789012345` stays reference text. Code that switches over `ValueType` needs a `BigInt` case. Pinned by the new `integer_beyond_int64` parity case.
- **Floats Were Not Always The Shortest Digits, And The Reader Took `.5` And `5.`**: just below a power of two the interval that rounds to a double is half as wide on the low side, so the correctly rounded shorter decimal can miss it while its upper neighbour is inside; the writer fell back to 17 digits (`0.000000059604644775390625` where every other port writes `0.00000005960464477539063`). It now tries the neighbouring decimal before adding a digit. The float reader also took `.5` and `5.` as floats; it now reads exactly `-?digits.digits`, as ison-py does, so those are strings. Pinned by the new `float_shortest` and `float_syntax` parity cases.

### Changed

- **Names Holding Unicode Whitespace Are Refused**: a header is trimmed like a row, so a field named `t\u3000` written last read back as `t`. A field name, block kind or block name holding any whitespace in the set above now raises `ISONNameError`, as a name holding a space already did. Whitespace at a name's edge parses, but is lost when that name lands last on the header line, and canonical sorting decides where that is, so edge whitespace must be refused. Internal whitespace is refused too, for a simple rule and because the ison-ts ISONL reader splits fields on `\s+`. This is deliberate: unlike the 1.1.0 rule it refuses some names that parse: headers such as `t\u3000 id` (where `t\u3000` is not last) and `id a\u00a0b` read, and now cannot be written back.
- **References With Whitespace At An Edge Are Refused**: a reference is written bare, so `:a\u3000` as the last cell read back as `:a`. A reference id or type that starts or ends with whitespace from the set above now throws `ISONNameError` in all four serializers, as one holding a space already did. Only the end of a reference is ever reached by a reader's trim, but both edges of every part are refused, for one simple rule; whitespace inside a part (`:a\u00a0b`) stays legal. Like the name rule, this deliberately refuses something that parses: `:a\u3000 x` reads, and now cannot be written back, because the canonical field order decides which reference lands last.

## [1.2.0] - 2026-09-03

> **Canonical bytes change.** Documents containing integral floats serialize
> differently than in 1.1.x. Anything storing ISONCS hashes will see them move
> once. This is the fix, not a regression: the previous output disagreed between
> implementations.

### Fixed

- **Integral Floats Were Not Portable (CRITICAL)**: an input of `1.0` produced three different canonical outputs across the family. ison-py and ison-cs emitted `1.0`; ison-go, ison-rust and ison-cpp emitted `1`; ison-js and ison-ts emitted `1` and turned `-0.0` into `0`. Byte-identity was broken for any document containing a float with no fractional part, and the parity corpus could not see it -- its types case uses `3.14` and `-2.5`, so no integral float was ever tested. A float is now written as a float in all seven: `1.0` stays `1.0`.
- **`-0.0` Kept Its Sign**: negative zero is written `-0.0`, never `-0` or `0`. Every implementation can hold it -- JavaScript included, where `Object.is(-0, 0)` is `false` and the sign was being lost only in formatting.
- **Default Stream Formatting Dropped The Decimal Point**: an integral `double` rendered as `1` via `ostringstream`, so a float sent by another implementation came back as an integer. `format_double` now keeps it.
- **`@version` Had Drifted**: the header's doc tag still read `1.1.0` after the 1.1.2 release, while `VERSION`, the numeric macros and CMake all read `1.1.2`. All four now move together.

### Why floats are not collapsed to integers

An earlier attempt went the other way: render `1.0` as `1`, on the argument that
JavaScript cannot distinguish the two and so no canonical form should promise it.
That was wrong. JavaScript cannot *originate* a float `1.0` -- writing
`{v: 1.0}` in source produces the integer `1` -- but on the transport path the
information is present and was merely being discarded. Collapsing floats would
mean one system sending `1.0` and the next receiving `1`, with nothing reporting
it, compounding silently across every hop. A format may decline to express
something; it may not quietly alter what it was handed.


## [1.1.2] - 2026-08-08

### Added

- **`ISON_VERSION_MAJOR` / `MINOR` / `PATCH`**: numeric version macros usable in preprocessor conditionals. `VERSION` is a `const char*`, so a consumer had no way to require a minimum parser version at compile time -- a stale `ison_parser.hpp` produced a subtle behavioural mismatch instead of a build failure. `#if !defined(ISON_VERSION_MAJOR)` also catches a header old enough to predate the macros.

### Fixed

- **`VERSION` Lagged The Release Tags**: the header reported `1.1.0` through the v1.1.1 release, so anything reading `ison::VERSION` on a v1.1.1 checkout got the wrong answer. Header, macros and CMake now agree. The macros cannot claim 1.1.0 or 1.1.1 -- both are already tagged without them -- so a consumer gating on `ISON_VERSION_*` needs 1.1.2, which is the release that actually carries them.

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

- **`ISONNameError`**: thrown when a name has no unambiguous ISON encoding. Derives from `ISONError`, so existing handlers keep working.

### Testing

- **built/ Corpus Now Runs Here**: added as a third ctest target. ison-cpp has no JSON reader, so unlike the other six it constructs the case Documents in code and reads only the verdicts from the corpus; a case listed in `cases.txt` with no C++ counterpart fails rather than silently skipping.


## [1.0.3] - 2026-08-05

> **Canonical bytes change.** Documents with tied key values or non-ASCII row
> values serialize differently than in previous releases. This is the fix, not a
> regression — the previous output depended on row insertion order. Anything
> storing ISONCS hashes will see them move once.

### Fixed

- **Canonical Row Order Was Not Total (CRITICAL)**: canonical row order keyed on the first column only, so rows tying on that column fell back to input order. The same logical data serialized to different bytes depending on how the rows were built, breaking content addressing and prefix stability — the two properties canonical form exists for. Rows now sort on the full canonical field tuple, with nulls sorting last at every position rather than only the key column.
- **Row Ordering Ignored UTF-8 Encoding**: row sorting compared values in the host language's native string order while field sorting compared UTF-8 bytes, so the two disagreed. In UTF-16 languages this ordered astral values differently from the reference — `"Ａ"` (U+FF21) must precede `"😀"` (U+1F600) by UTF-8 bytes, but UTF-16 puts the emoji's lead surrogate first. All seven implementations now agree.
- **Canonical ISONL Duplicated The Row Sort**: ISONL carried its own copy of the row-ordering logic, so fixing canonical ISON silently missed it. Both forms now share one implementation.

### Changed

- **`Serializer::row_less_canonical` Is Public**: `ISONLSerializer` shares the canonical row comparator rather than duplicating it.

## [1.0.2] - 2026-08-01

### Added
- **Field Sorting in ISONCS**: `dumps_canonical()` now sorts fields for deterministic output across implementations. Algorithm: `id` field first, then alphabetically by UTF-8 bytes.
- **UTF-8 Byte Comparison (CRITICAL)**: Uses unsigned char cast to avoid x86 signed char trap in byte comparisons. Ensures field ordering matches Python, Rust, JavaScript, TypeScript, C#, and Go implementations.
- **Canonical Serialization (ISONCS)**: New `dumps_canonical(const Document&)` and `dumps_canonical_isonl(const Document&)` functions produce byte-identical output across implementations by sorting blocks and rows ordinal-string and emitting with fixed settings (single-space delimiter, no alignment). Supports content addressing, prefix stability (ISONGraph), and LLM prompt caching.

### Changed
- **ISONCS Specification Updated**: Field ordering rules now explicit with UTF-8 vs Unicode divergence tests (e.g., Ａfield vs 😀field).
- **Tests Expanded**: Golden fixture validation confirms byte-for-byte match across all implementations (Python, Rust, JavaScript, TypeScript, C#, Go, C++).

### Testing
- All 45 tests passing
- Golden fixture: byte-for-byte match with reference implementation
- Cross-language: verified against Python (v1.0.4) and other implementations
- UTF-8 ordering confirmed with non-BMP character tests


### Fixed — cross-implementation parity

These were found by a new shared parity corpus (`benchmark/parity/`) whose expected output is generated from the ison-py reference. Every implementation now verifies against it byte-for-byte.

- **ISONL Dropped Type Annotations**: `dumps_isonl()` and `dumps_canonical_isonl()` emitted bare field names, making an ISON → ISONL → ISON round trip lossy, and `ISONLParser` read an annotated envelope as fields literally named `id:int`, corrupting row keys. Annotations are now emitted and parsed.

- **Parity Test**: `tests/test_parity.cpp` verifies all four renderings plus canonical idempotence against the shared corpus (C++11, reads `cases.txt`).

- **Literal String `"~"` Lost on Round Trip**: `~` parsed as null but the string `"~"` was never quoted on output, so it serialized bare and came back as null. Now quoted.


## [1.0.1] - 2026-07-13

### Fixed
- **ISONL Round-Trip Corruption**: Fixed quote-tracking desync in the ISONL section splitter — a quoted value ending in an escaped backslash (e.g. `"x \\"`) let a later `|` split the line in the wrong place. The splitter now consumes escape pairs instead of using look-behind.
- **ISONL Serialization of `\r` and `\\`**: The ISONL serializer now quotes strings containing carriage returns or backslashes (and bare numeric strings), so they survive a round-trip instead of being emitted raw.
- **Explicit `\|` Unescape**: The tokenizer now maps the `\|` escape to `|` explicitly.
- **Extra Values Now Error**: A data row (regular ISON or ISONL) with more values than fields now throws `ISONSyntaxError` (`"Row has N values but only M fields (extra value: ...)"`) instead of silently truncating. Missing trailing values still pad with `null`.
- **Regular Serializer Quoting**: `Serializer` now quotes strings containing `\r` or `\\`, strings starting with `#` (which would be re-parsed as a comment), and strings shaped like a `kind.name` block header (which, alone on a row line, would be re-parsed as the start of a new block), so they survive a round-trip.
- **ISONL Serializer Quoting**: The ISONL serializer now also quotes strings starting with `#`, which would otherwise be re-parsed as an inline comment in the values section.

### Added
- **ISONL Envelope Validation**: `dumps_isonl` now throws `ISONError` for block kind/name or field names that cannot be serialized (empty, or containing pipe, quote, backslash, or whitespace; kind additionally must not contain `.` or start with `#`) instead of silently emitting corrupt lines. Dots in the block name remain legal — the parser splits `kind.name` on the first dot.
- **Inline Comments Formalized**: In data rows (regular ISON) and ISONL values sections, an unquoted token starting with `#` begins an inline comment — it and everything after it on the line are ignored. Quoted tokens are always data, never comments.

## [1.0.1] - 2025-12-29

### Changed
- **Default Alignment**: `dumps()` now defaults to `align_columns=false` for token efficiency
- **Delimiter Support**: Added `delimiter` parameter to `dumps()` function

## [1.0.0] - 2025-12-25

### Initial Release
- ISON v1.0 Parser for C++17
- Header-only library
- Full support for ISON and ISONL formats
- Reference syntax (`:id`, `:type:id`, `:RELATIONSHIP:id`)
- Type inference and annotations
- Quoted string handling with escape sequences
- JSON export
- ISONL streaming support
- Compatible with llama.cpp and modern C++ projects
