#!/usr/bin/env python3
"""
ISON v1.0 Reference Parser
Interchange Simple Object Notation

A minimal, LLM-friendly data serialization format optimized for
graph databases, multi-agent systems, and RAG pipelines.

Usage:
    import ison_parser

    # Parse from string
    doc = ison_parser.loads(ison_string)

    # Parse from file
    doc = ison_parser.load('data.ison')

    # Serialize to ISON
    ison_string = ison_parser.dumps(doc)

    # ISONL streaming
    from ison_parser import loads_isonl, isonl_stream
    doc = loads_isonl(isonl_text)

Author: Mahesh Vaikri
Version: 1.3.0
"""

from __future__ import annotations

import re
import json
import math
from dataclasses import dataclass, field
from decimal import Decimal
from functools import lru_cache
from typing import Any, Optional, Generator
from pathlib import Path

__version__ = "1.3.0"
__author__ = "Mahesh Vaikri"

# =============================================================================
# Data Structures
# =============================================================================

@dataclass
class Reference:
    """
    Represents a reference to another record.

    Syntax variants:
        :10              - Simple reference (id only)
        :user:101        - Namespaced reference (type:id)
        :MEMBER_OF:10    - Relationship-typed reference (relationship:target)

    The type field can be:
        - A namespace (e.g., 'user', 'product')
        - A relationship type (e.g., 'MEMBER_OF', 'REPORTS_TO', 'IS_A')
    """
    id: str
    type: Optional[str] = None

    def __repr__(self):
        if self.type:
            return f"Reference({self.type}:{self.id})"
        return f"Reference({self.id})"

    def to_ison(self) -> str:
        """Convert back to ISON reference notation"""
        if self.type:
            return f":{self.type}:{self.id}"
        return f":{self.id}"

    def is_relationship(self) -> bool:
        """Check if this is a relationship-typed reference (uppercase type)"""
        return self.type is not None and self.type.isupper()

    @property
    def relationship_type(self) -> Optional[str]:
        """Get the relationship type if this is a relationship reference"""
        if self.is_relationship():
            return self.type
        return None

    @property
    def namespace(self) -> Optional[str]:
        """Get the namespace if this is a namespaced reference (lowercase type)"""
        if self.type and not self.type.isupper():
            return self.type
        return None


@dataclass
class FieldInfo:
    """
    Represents field metadata including optional type annotation.

    Syntax: field_name:type or field_name (untyped)

    Supported types:
        - int: Integer values
        - float: Floating point numbers
        - string: Text values
        - bool: Boolean (true/false)
        - ref: Reference to another record
        - computed: Derived/calculated field
        - node: Graph node reference
        - edge: Graph edge reference
    """
    name: str
    type: Optional[str] = None
    is_computed: bool = False

    @classmethod
    def parse(cls, field_str: str) -> 'FieldInfo':
        """Parse a field definition like 'name:string' or 'total:computed'"""
        if ':' in field_str:
            parts = field_str.split(':', 1)
            name = parts[0]
            type_hint = parts[1].lower()
            is_computed = type_hint == 'computed'
            return cls(name=name, type=type_hint, is_computed=is_computed)
        return cls(name=field_str)

    def __repr__(self):
        if self.type:
            return f"FieldInfo({self.name}:{self.type})"
        return f"FieldInfo({self.name})"


@dataclass
class Block:
    """Represents an ISON block (object, table, meta, etc.)"""
    kind: str
    name: str
    fields: list[str]
    rows: list[dict[str, Any]]
    field_info: list[FieldInfo] = field(default_factory=list)
    summary: Optional[str] = None  # Summary row after ---

    def __repr__(self):
        return f"Block({self.kind}.{self.name}, {len(self.rows)} rows)"

    @staticmethod
    def _try_parse_json(value: Any) -> Any:
        """Try to parse a string as JSON (for arrays/objects encoded as strings)"""
        if not isinstance(value, str):
            return value
        trimmed = value.strip()
        # Only try to parse if it looks like JSON array or object
        if ((trimmed.startswith('[') and trimmed.endswith(']')) or
            (trimmed.startswith('{') and trimmed.endswith('}'))):
            try:
                return json.loads(trimmed)
            except (json.JSONDecodeError, ValueError):
                return value  # Return original if parse fails
        return value

    @staticmethod
    def _process_row_values(row: dict) -> dict:
        """Process row values to restore JSON-encoded arrays/objects"""
        result = {}
        for key, value in row.items():
            result[key] = Block._try_parse_json(value)
        return result

    def to_dict(self) -> dict:
        """Convert to dictionary representation"""
        # Process rows to restore JSON-encoded values
        processed_rows = [self._process_row_values(row) for row in self.rows]

        if self.kind == "object" and len(processed_rows) == 1:
            return {self.name: processed_rows[0]}
        return {self.name: processed_rows}

    def get_field_type(self, field_name: str) -> Optional[str]:
        """Get the type annotation for a field"""
        for fi in self.field_info:
            if fi.name == field_name:
                return fi.type
        return None

    def get_computed_fields(self) -> list[str]:
        """Get list of computed field names"""
        return [fi.name for fi in self.field_info if fi.is_computed]


@dataclass
class Document:
    """Represents a complete ISON document"""
    blocks: list[Block] = field(default_factory=list)

    def __getitem__(self, name: str) -> Optional[Block]:
        """Get block by name"""
        for block in self.blocks:
            if block.name == name:
                return block
        return None

    def to_dict(self) -> dict:
        """Convert entire document to nested dictionary"""
        result = {}
        for block in self.blocks:
            block_dict = block.to_dict()
            result.update(block_dict)
        return result

    def to_json(self, indent: int = 2) -> str:
        """Convert to JSON string"""
        return json.dumps(self.to_dict(), indent=indent, default=_json_default)


def _format_number(value) -> str:
    """Render an int or float in ISON's canonical numeric form.

    A float renders as a float: 1.0 stays "1.0". ISON is a transport, and a
    transport that turns a float into an integer corrupts data in flight --
    system A sends 1.0, system B receives 1, and nothing reports it. That is
    unacceptable regardless of how convenient the collapsed form would be.

    A float is never written with an exponent. "1e+21" and "8.95e-14" are not
    read back as numbers by any ISON reader, so a float written that way came
    back as a string. It is written as the shortest digits that round-trip
    (what repr() gives), expanded to plain decimal with at least one
    fractional digit -- every port writes the same bytes. -0.0 stays "-0.0".

    The function exists so that the canonical row sort key and emission share
    one renderer: if they diverged, two implementations could order the same
    rows differently while each emitted correct bytes for its own ordering.
    """
    if isinstance(value, bool):          # bool is an int subclass in Python
        return 'true' if value else 'false'
    if isinstance(value, float):
        text = repr(value)
        if 'e' in text or 'E' in text:
            text = format(Decimal(text), 'f')
            if '.' not in text:
                text += '.0'
        return text
    return str(value)


def _json_default(obj):
    """JSON serializer for Reference objects"""
    if isinstance(obj, Reference):
        return obj.to_ison()
    raise TypeError(f"Object of type {type(obj)} is not JSON serializable")


# =============================================================================
# Parser Errors
# =============================================================================

class ISONError(Exception):
    """Base exception for ISON parsing errors"""
    pass


class ISONSyntaxError(ISONError):
    """Syntax error in ISON document"""
    def __init__(self, message: str, line: int = 0, col: int = 0):
        self.line = line
        self.col = col
        super().__init__(f"Line {line}, Col {col}: {message}")


class ISONTypeError(ISONError):
    """Type inference error"""
    pass


class ISONNameError(ISONError):
    """A block or field name has no unambiguous ISON encoding.

    Raised at serialization, not construction: a Document is free to hold any
    name in memory, but writing one that cannot be read back would produce a
    file that silently parses as different data.
    """
    pass


# =============================================================================
# Name validation
# =============================================================================
#
# Names from loads() are safe by construction - the parser could not have
# produced them otherwise - with one exception: a header can carry whitespace
# other than space and tab in a name ('t\u3000 id', 'id a\u00a0b'), and that
# name is refused below. These rules exist for the other path: a Document built
# in code, from from_dict() or by hand, whose names never had to survive a
# parse.
#
# Each forbidden character is one the reader gives a meaning to:
#
#   whitespace   as _is_ison_whitespace defines it. Space and tab separate the
#                field header, so 'first name' reads back as two fields;
#                newline and CR end the header line. Other whitespace at a
#                name's edge parses, but every reader trims the line, so it is
#                lost when that name lands last on the header line - and
#                canonical sorting, not the author, decides which name that is.
#                Edge whitespace must therefore be refused. Internal whitespace
#                is refused too, for a simple rule and because the ison-ts
#                ISONL reader splits fields on \s+.
#   ':'          separates a field name from its type ('id:int')
#   '|'          the ISONL field delimiter
#   '#'          a comment, but only line-initial - 'a#b' is unambiguous and
#                stays legal, so this is a prefix rule rather than a
#                containment one
#
# '.' is deliberately absent for field names: dotted keys address nested
# values and flat keys containing dots round-trip correctly.
_FIELD_FORBIDDEN_CHARS = (':', '|')


def _is_ison_whitespace(ch: str) -> bool:
    """Whether some ISON reader treats ``ch`` as whitespace.

    Every reader trims each line before reading it, with its language's own
    Unicode-aware trim, so whitespace at either end of a line is lost. A value
    holding any of these characters is therefore quoted, and a name holding
    one is refused. The set is the union across the seven implementations, so
    that all of them quote the same values and emit the same bytes:

    - Unicode White_Space: Rust ``char::is_whitespace``, Go ``unicode.IsSpace``,
      C# ``char.IsWhiteSpace``. Includes U+0085, U+00A0, U+2028, U+3000.
    - U+001C..U+001F: ``str.strip`` here removes them.
    - U+FEFF: JavaScript's ``String.prototype.trim`` removes it.
    """
    return ch.isspace() or ch == '\ufeff'


def _has_ison_whitespace(s: str) -> bool:
    return any(_is_ison_whitespace(ch) for ch in s)


def _looks_like_summary_separator(s: str) -> bool:
    """Whether a bare value would be read as the '---' summary separator.

    This reader, ison-js, ison-cs and ison-cpp treat any line starting with
    '---' as the separator; ison-rust, ison-ts and ison-go only a line that is
    exactly '---'. A value is quoted if any reader would misread it.
    """
    return s.startswith('---')

_CHAR_NAMES = {' ': 'a space', '\t': 'a tab', '\n': 'a newline',
               '\r': 'a carriage return'}


def _describe(ch: str) -> str:
    if ch in _CHAR_NAMES:
        return _CHAR_NAMES[ch]
    if _is_ison_whitespace(ch):
        return f"whitespace U+{ord(ch):04X}"
    return f"{ch!r}"


def _first_forbidden(value: str, extra: tuple = ()) -> Optional[str]:
    for ch in value:
        if _is_ison_whitespace(ch) or ch in extra:
            return ch
    return None


def _validate_field_name(name: str) -> None:
    """Reject a field name that cannot be written and read back unchanged."""
    ch = _first_forbidden(name, _FIELD_FORBIDDEN_CHARS)
    if ch is not None:
        raise ISONNameError(
            f"field name {name!r} contains {_describe(ch)}, which has no "
            f"unambiguous ISON encoding"
        )
    if name.startswith('#'):
        raise ISONNameError(
            f"field name {name!r} starts with '#', which begins a comment; "
            f"'#' elsewhere in a name is fine"
        )
    if not name:
        raise ISONNameError("field name is empty")


def _validate_block_name(kind: str, name: str) -> None:
    """Reject a block header that cannot be written and read back unchanged."""
    for label, value in (('kind', kind), ('name', name)):
        ch = _first_forbidden(value)
        if ch is not None:
            raise ISONNameError(
                f"block {label} {value!r} contains {_describe(ch)}, which "
                f"has no unambiguous ISON encoding"
            )
        if not value:
            raise ISONNameError(f"block {label} is empty")
    # The header splits on the first '.', so a dot in the kind would move the
    # boundary and rename the block. A dot in the name lands in the remainder
    # and survives intact.
    if '.' in kind:
        raise ISONNameError(
            f"block kind {kind!r} contains '.', which separates kind from name"
        )


def _validate_block_names(block: 'Block') -> None:
    """Validate every name a block will emit."""
    _validate_block_name(block.kind, block.name)
    for field_name in block.fields:
        _validate_field_name(field_name)


@lru_cache(maxsize=4096)
def _dotted_path_parts(path: str) -> tuple[str, ...]:
    """Split a dotted field path, memoized.

    Bounded rather than unbounded: the keys are field names, which are drawn
    from a small set per document, but a long-lived process serializing many
    unrelated documents would otherwise grow this without limit. On overflow
    the cache simply evicts and the split is recomputed.
    """
    return tuple(path.split('.'))


# A reference emits as ``:type:id`` with no quoting. Every other value type
# passes through the quoting rules, so a string holding a space is quoted and
# survives; a reference has no such escape and the raw characters land in the
# row. Whitespace therefore splits the row into extra columns, and a newline
# ends it early - which truncates the reference silently rather than failing.
#
# Each form rejects exactly what it cannot parse, and nothing more. That is
# what keeps the invariant that anything obtained by parsing can be written
# back: a reference the reader could produce is always one the writer accepts.
#
#   ISON    whitespace only. No ISON document can contain ':p:a b' - the row
#           splits and fails to parse - so this only ever fires on a Document
#           built in code.
#   ISONL   whitespace and '|'. ISONL ends the field at a pipe, so it cannot
#           parse ':p:a|b' either.
#
# '|' is deliberately NOT rejected for ISON: ':p:a|b' parses there and reads
# back correctly, so refusing to write it would make a valid file readable but
# not writable. Converting such a document to ISONL now raises rather than
# silently corrupting it, which is the honest outcome for a document one form
# can hold and the other cannot.
#
# Other whitespace, as _is_ison_whitespace defines it, is refused only at the
# edge of a part, in both forms. Every reader trims the line, so whitespace at
# the end of a reference that lands last on it is lost: ':a\u3000' reads back
# as ':a'. Only that one edge is ever reached by the trim, but every part's
# edges are refused, for one simple rule. This is the one place the invariant
# above gives way: ':a\u3000 x' parses, and its reference cannot be written
# back, because the canonical field order decides which reference lands last.
# Whitespace inside a part is never trimmed and stays legal.
_REFERENCE_FORBIDDEN_ISON = ('\t', '\n', '\r', ' ')
_REFERENCE_FORBIDDEN_ISONL = _REFERENCE_FORBIDDEN_ISON + ('|',)


def _validate_reference(ref: 'Reference', forbidden=_REFERENCE_FORBIDDEN_ISON) -> None:
    """Reject a reference that cannot be written and read back unchanged."""
    for label, value in (('id', ref.id), ('type', ref.type)):
        if value is None:
            continue
        for ch in forbidden:
            if ch in value:
                raise ISONNameError(
                    f"reference {label} {value!r} contains {_describe(ch)}; a "
                    f"reference is written as ':type:id' with no quoting, so "
                    f"it has no unambiguous ISON encoding"
                )
        for edge, ch in (('starts', value[:1]), ('ends', value[-1:])):
            if ch and _is_ison_whitespace(ch):
                raise ISONNameError(
                    f"reference {label} {value!r} {edge} with {_describe(ch)}; "
                    f"every reader trims the line, so whitespace at the edge "
                    f"of a reference part has no unambiguous ISON encoding"
                )
    if not ref.id:
        raise ISONNameError("reference id is empty")


# =============================================================================
# Tokenizer
# =============================================================================

class Tokenizer:
    """Tokenizes a line into ISON values"""

    ESCAPE_MAP = {
        '"': '"',
        '\\': '\\',
        'n': '\n',
        't': '\t',
        'r': '\r',
        '|': '|',
    }

    def __init__(self, line: str, line_num: int = 0):
        self.line = line
        self.line_num = line_num
        self.pos = 0
        self.tokens = []

    def tokenize(self) -> list[str]:
        """Tokenize the line into a list of string tokens"""
        self.tokens = []
        self.pos = 0

        while self.pos < len(self.line):
            self._skip_whitespace()
            if self.pos >= len(self.line):
                break

            char = self.line[self.pos]

            if char == '"':
                self.tokens.append(self._read_quoted_string())
            else:
                self.tokens.append(self._read_unquoted_token())

        return self.tokens

    def _skip_whitespace(self):
        """Skip spaces and tabs"""
        while self.pos < len(self.line) and self.line[self.pos] in ' \t':
            self.pos += 1

    def _read_quoted_string(self) -> str:
        """Read a quoted string with escape handling"""
        start_pos = self.pos
        self.pos += 1  # Skip opening quote
        result = []

        while self.pos < len(self.line):
            char = self.line[self.pos]

            if char == '"':
                self.pos += 1  # Skip closing quote
                return ''.join(result)

            if char == '\\':
                self.pos += 1
                if self.pos >= len(self.line):
                    raise ISONSyntaxError(
                        "Unexpected end of line after backslash",
                        self.line_num, self.pos
                    )
                escape_char = self.line[self.pos]
                if escape_char in self.ESCAPE_MAP:
                    result.append(self.ESCAPE_MAP[escape_char])
                else:
                    # Unknown escape, keep as-is
                    result.append(escape_char)
            else:
                result.append(char)

            self.pos += 1

        raise ISONSyntaxError(
            "Unterminated quoted string",
            self.line_num, start_pos
        )

    def _read_unquoted_token(self) -> str:
        """Read an unquoted token until whitespace"""
        start = self.pos
        while self.pos < len(self.line) and self.line[self.pos] not in ' \t':
            self.pos += 1
        return self.line[start:self.pos]


# =============================================================================
# Type Inference
# =============================================================================

class TypeInferrer:
    """Infers types from ISON tokens according to spec rules"""

    # Patterns for type detection
    INTEGER_PATTERN = re.compile(r'^-?[0-9]+$')
    FLOAT_PATTERN = re.compile(r'^-?[0-9]+\.[0-9]+$')
    REFERENCE_PATTERN = re.compile(r'^:(.+)$')

    @classmethod
    def infer(cls, token: str, was_quoted: bool = False) -> Any:
        """
        Infer the type of a token and return the typed value.

        Type inference rules (in order):
        1. If quoted -> string
        2. true/false -> boolean
        3. null -> None
        4. integer pattern -> int
        5. float pattern -> float
        6. starts with : -> reference
        7. else -> string
        """
        # Quoted strings are always strings
        if was_quoted:
            return token

        # Boolean
        if token == 'true':
            return True
        if token == 'false':
            return False

        # Null. Both spellings are spec'd (README: "~ or null for null
        # values"); '~' is the token-cheap form.
        if token == 'null' or token == '~':
            return None

        # Integer
        if cls.INTEGER_PATTERN.match(token):
            return int(token)

        # Float
        if cls.FLOAT_PATTERN.match(token):
            return float(token)

        # Reference
        ref_match = cls.REFERENCE_PATTERN.match(token)
        if ref_match:
            ref_value = ref_match.group(1)
            # Check for namespaced reference :type:id
            if ':' in ref_value:
                parts = ref_value.split(':', 1)
                return Reference(id=parts[1], type=parts[0])
            return Reference(id=ref_value)

        # Default: string
        return token


# =============================================================================
# Parser
# =============================================================================

class Parser:
    """Main ISON parser"""

    def __init__(self, text: str):
        self.text = text
        self.lines = text.split('\n')
        self.line_num = 0
        self.document = Document()

    def parse(self) -> Document:
        """Parse the entire document"""
        while self.line_num < len(self.lines):
            self._skip_empty_and_comments()
            if self.line_num >= len(self.lines):
                break

            block = self._parse_block()
            if block:
                self.document.blocks.append(block)

        return self.document

    def _current_line(self) -> str:
        """Get current line"""
        if self.line_num < len(self.lines):
            return self.lines[self.line_num]
        return ""

    def _skip_empty_and_comments(self):
        """Skip blank lines and comments"""
        while self.line_num < len(self.lines):
            line = self._current_line().strip()
            if line == "" or line.startswith('#'):
                self.line_num += 1
            else:
                break

    def _parse_block(self) -> Optional[Block]:
        """Parse a single block"""
        # Parse header
        header_line = self._current_line().strip()
        if '.' not in header_line:
            raise ISONSyntaxError(
                f"Invalid block header: '{header_line}' (expected 'kind.name')",
                self.line_num + 1, 0
            )

        kind, name = header_line.split('.', 1)
        self.line_num += 1

        # Parse fields
        self._skip_empty_and_comments()
        if self.line_num >= len(self.lines):
            raise ISONSyntaxError(
                f"Block '{kind}.{name}' missing field definitions",
                self.line_num + 1, 0
            )

        fields_line = self._current_line()
        tokenizer = Tokenizer(fields_line, self.line_num + 1)
        raw_fields = tokenizer.tokenize()
        self.line_num += 1

        # Parse field info (extract type annotations like id:int, name:string)
        field_info_list = []
        fields = []
        for raw_field in raw_fields:
            fi = FieldInfo.parse(raw_field)
            field_info_list.append(fi)
            fields.append(fi.name)  # Store just the field name for rows

        # Parse data rows
        rows = []
        summary = None
        while self.line_num < len(self.lines):
            line = self._current_line()
            stripped = line.strip()

            # Stop at blank line (block separator)
            if stripped == "":
                break

            # Skip comments within data section
            if stripped.startswith('#'):
                self.line_num += 1
                continue

            # Check for summary separator (---)
            if stripped.startswith('---'):
                self.line_num += 1
                # Next non-empty line is the summary
                while self.line_num < len(self.lines):
                    summary_line = self._current_line().strip()
                    if summary_line and not summary_line.startswith('#'):
                        summary = summary_line
                        self.line_num += 1
                        break
                    elif summary_line == "":
                        break
                    self.line_num += 1
                continue

            # Check for new block header
            if '.' in stripped and len(stripped.split()) == 1:
                if self._looks_like_header(stripped):
                    break

            row = self._parse_data_row(fields, line)
            rows.append(row)
            self.line_num += 1

        return Block(
            kind=kind,
            name=name,
            fields=fields,
            rows=rows,
            field_info=field_info_list,
            summary=summary
        )

    def _looks_like_header(self, line: str) -> bool:
        """Check if line looks like a block header"""
        if '.' not in line:
            return False
        parts = line.split('.')
        if len(parts) != 2:
            return False
        kind, name = parts
        # Valid identifiers
        id_pattern = re.compile(r'^[a-zA-Z_][a-zA-Z0-9_-]*$')
        return bool(id_pattern.match(kind) and id_pattern.match(name))

    def _parse_data_row(self, fields: list[str], line: str) -> dict[str, Any]:
        """Parse a data row into a dictionary"""
        tokenizer = Tokenizer(line, self.line_num + 1)
        raw_tokens = tokenizer.tokenize()

        # Track which tokens were quoted
        values = []
        quoted_flags = []
        pos = 0

        for raw_token in raw_tokens:
            # Find this token in the original line to check if quoted
            while pos < len(line) and line[pos] in ' \t':
                pos += 1

            was_quoted = pos < len(line) and line[pos] == '"'
            typed_value = TypeInferrer.infer(raw_token, was_quoted)
            values.append(typed_value)
            quoted_flags.append(was_quoted)

            # Advance past this token
            if was_quoted:
                # Skip the quoted string
                pos += 1
                while pos < len(line) and line[pos] != '"':
                    if line[pos] == '\\':
                        pos += 1
                    pos += 1
                pos += 1
            else:
                pos += len(raw_token)

        keep = self._strip_inline_comment(raw_tokens, quoted_flags)
        raw_tokens = raw_tokens[:keep]
        values = values[:keep]
        self._check_extra_tokens(raw_tokens, len(fields), self.line_num + 1)

        # Build row dictionary
        row = {}
        for i, field_name in enumerate(fields):
            if i < len(values):
                value = values[i]
            else:
                value = None  # Missing trailing value

            # Handle dot-path fields
            if '.' in field_name:
                self._set_nested_value(row, field_name, value)
            else:
                row[field_name] = value

        return row

    @staticmethod
    def _strip_inline_comment(raw_tokens: list[str],
                              quoted_flags: list[bool]) -> int:
        """
        Return the number of leading tokens that are data: an unquoted
        token starting with '#' begins an inline comment, ignoring it and
        everything after it. Quoted tokens are always data.
        """
        for i, token in enumerate(raw_tokens):
            if not quoted_flags[i] and token.startswith('#'):
                return i
        return len(raw_tokens)

    @staticmethod
    def _check_extra_tokens(raw_tokens: list[str], field_count: int,
                            line_num: int) -> None:
        """
        Reject rows with more values than fields instead of silently
        truncating them.
        """
        if len(raw_tokens) <= field_count:
            return
        raise ISONSyntaxError(
            f"Row has {len(raw_tokens)} values but only {field_count} "
            f"fields (extra value: {raw_tokens[field_count]!r})",
            line_num, 0
        )

    def _set_nested_value(self, obj: dict, path: str, value: Any):
        """Set a value in a nested dictionary using dot-path notation"""
        parts = path.split('.')
        current = obj

        for i, part in enumerate(parts[:-1]):
            if part not in current:
                current[part] = {}
            current = current[part]

        current[parts[-1]] = value


# =============================================================================
# Serializer
# =============================================================================

class Serializer:
    """Serialize Python objects to ISON format"""

    @classmethod
    def dumps(cls, doc: Document, align_columns: bool = False, delimiter: str = ' ') -> str:
        """Serialize a Document to ISON string"""
        blocks_output = []

        for block in doc.blocks:
            block_str = cls._serialize_block(block, align_columns, delimiter)
            blocks_output.append(block_str)

        return '\n\n'.join(blocks_output)

    @classmethod
    def dumps_canonical(cls, doc: Document) -> str:
        """
        Serialize a Document to canonical ISON string.

        Canonical form sorts blocks and rows ordinal-string on their keys,
        uses single-space delimiter and no alignment, producing byte-identical
        output across implementations for the same logical data.

        The key for each row is the first column's value (conventionally 'id').
        Rows with null in the key column sort after rows with values.
        """
        blocks_output = []

        # Sort blocks ordinal-string by key (kind.name)
        sorted_blocks = sorted(doc.blocks, key=lambda b: f"{b.kind}.{b.name}")

        for block in sorted_blocks:
            block_str = cls._serialize_block_canonical(block)
            blocks_output.append(block_str)

        return '\n\n'.join(blocks_output)

    @classmethod
    def _serialize_block_canonical(cls, block: Block) -> str:
        """Serialize a single block in canonical form (sorted rows and fields, no alignment)"""
        _validate_block_names(block)

        lines = []

        # Header
        lines.append(f"{block.kind}.{block.name}")

        # Sort fields: id first (if present), then alphabetically by UTF-8 bytes
        sorted_fields = cls._sort_fields_canonical(block.fields)

        # Fields (with type annotations if present)
        if block.field_info:
            field_strs = []
            for field_name in sorted_fields:
                # Find field_info for this field
                fi = next((f for f in block.field_info if f.name == field_name), None)
                if fi:
                    if fi.type:
                        field_strs.append(f"{fi.name}:{fi.type}")
                    else:
                        field_strs.append(fi.name)
                else:
                    field_strs.append(field_name)
            lines.append(' '.join(field_strs))
        else:
            lines.append(' '.join(sorted_fields))

        # Sort rows ordinal-string by first column value (using canonical field order)
        sorted_rows = cls._sort_rows_by_key_canonical(block, sorted_fields)

        # Data rows (no alignment, single-space delimiter)
        for row in sorted_rows:
            values = []
            for field in sorted_fields:
                value = cls._get_nested_value(row, field)
                str_value = cls._value_to_ison(value)
                values.append(str_value)

            lines.append(' '.join(values).rstrip())

        # Summary row (if present) — goes to canonical form as-is
        if block.summary:
            lines.append('---')
            lines.append(block.summary)

        return '\n'.join(lines)

    @classmethod
    def _sort_fields_canonical(cls, fields: list[str]) -> list[str]:
        """Sort fields for canonical form: id first, then alphabetically by UTF-8 bytes.

        Rationale:
        - Canonical form must be order-independent across implementations
        - Python dict insertion-order preservation masks unordered iteration in
          Rust HashMap and Go map, causing cross-language byte-identity to fail
        - Sorting fields explicitly ensures byte-identical output regardless of
          how the parser discovered them
        - 'id' hoisted first (anchor for :type:id references); remaining fields
          sorted by UTF-8 byte comparison (ordinal, not Unicode code point)
        """
        # Partition fields: id vs others
        id_fields = [f for f in fields if f == "id"]
        other_fields = [f for f in fields if f != "id"]

        # Sort other fields by UTF-8 bytes (not by Unicode code points)
        # Using bytes comparison ensures the same rule across all implementations
        sorted_others = sorted(other_fields, key=lambda f: f.encode("utf-8"))

        # Return: id first (if present), then sorted others
        return id_fields + sorted_others

    @classmethod
    def _sort_rows_by_key_canonical(cls, block: Block, sorted_fields: list[str]) -> list[dict]:
        """Sort rows ordinal-string by first column value (key), using canonical field order.

        The row key must be built from the *canonical* field order, not the input
        order, or row sorting depends on field order (identical bug one level up).
        """
        if not block.rows or not sorted_fields:
            return block.rows

        def row_sort_key(row):
            # Key on EVERY canonical column, not just the first. Keying on the
            # first column alone leaves ties resolved by input order, so the
            # same logical data serializes to different bytes depending on the
            # order rows happened to be built in — which defeats the point of
            # canonical form (content addressing, prefix stability).
            #
            # Each column contributes (group, bytes):
            #   - group 0/1 keeps nulls sorting last at EVERY position, and
            #     keeps the key comparable — None is not orderable against str.
            #   - Ordering is by UTF-8 bytes. Python str comparison is by code
            #     point, and UTF-8 is constructed so that byte-wise order and
            #     code-point order coincide, so comparing str directly is
            #     equivalent here and avoids encoding every value. Verified over
            #     200k random pairs spanning 1-4 byte sequences.
            #
            #     The encoding is NOT redundant everywhere: UTF-16 languages
            #     (JS, TS, C#) compare code units, which reverses astral
            #     characters -- "Ａ" U+FF21 encodes to EF BF A1 and must precede
            #     "😀" U+1F600 at F0 9F 98 80, but UTF-16 puts the emoji's lead
            #     surrogate D83D first. Those ports must encode explicitly.
            # _format_number, not str: the sort key must render exactly as
            # emission does. str(1.0) is '1.0' while the emitted form is '1',
            # and every other implementation sorts on its own emitted form --
            # so keying on str() here made ison-py order rows differently from
            # the other six while each emitted correct bytes for its own order.
            key = []
            for field in sorted_fields:
                value = cls._get_nested_value(row, field)
                if value is None:
                    key.append((1, ''))
                else:
                    key.append((0, _format_number(value)))
            return tuple(key)

        # Fast path: if the first column already distinguishes every row there
        # are no ties to break, so the remaining columns cannot affect the
        # result. Building the full tuple costs O(rows x columns) and made
        # canonical serialization ~35% slower on the project benchmark; this
        # detection is O(rows) on one column. Most tables have a unique key
        # column, so the total order is only paid for when it is actually
        # needed.
        first = sorted_fields[0]

        def first_key(row):
            value = cls._get_nested_value(row, first)
            return (1, '') if value is None else (0, _format_number(value))

        first_keys = [first_key(r) for r in block.rows]
        if len(set(first_keys)) == len(first_keys):
            return [r for _, r in sorted(zip(first_keys, block.rows),
                                         key=lambda pair: pair[0])]

        return sorted(block.rows, key=row_sort_key)

    @classmethod
    def _sort_rows_by_key(cls, block: Block) -> list[dict]:
        """Sort rows ordinal-string by first column value (key)."""
        if not block.rows or not block.fields:
            return block.rows

        key_field = block.fields[0]

        def row_sort_key(row):
            key_value = cls._get_nested_value(row, key_field)
            # Rows with null key sort to the end
            if key_value is None:
                return (1, '')  # (sort_group, value)
            # Convert key to string for ordinal comparison
            return (0, _format_number(key_value) if isinstance(key_value, float) else str(key_value))

        return sorted(block.rows, key=row_sort_key)

    @classmethod
    def _serialize_block(cls, block: Block, align_columns: bool, delimiter: str = ' ') -> str:
        """Serialize a single block"""
        _validate_block_names(block)

        lines = []

        # Header
        lines.append(f"{block.kind}.{block.name}")

        # Fields (with type annotations if present)
        if block.field_info:
            field_strs = []
            for fi in block.field_info:
                if fi.type:
                    field_strs.append(f"{fi.name}:{fi.type}")
                else:
                    field_strs.append(fi.name)
            lines.append(delimiter.join(field_strs))
        else:
            lines.append(delimiter.join(block.fields))

        # Calculate column widths for alignment
        if align_columns and block.rows:
            col_widths = cls._calculate_column_widths(block)
        else:
            col_widths = None

        # Data rows
        for row in block.rows:
            values = []
            for i, field in enumerate(block.fields):
                value = cls._get_nested_value(row, field)
                str_value = cls._value_to_ison(value)

                if col_widths:
                    str_value = str_value.ljust(col_widths[i])

                values.append(str_value)

            lines.append(delimiter.join(values).rstrip())

        # Summary row (if present)
        if block.summary:
            lines.append('---')
            lines.append(block.summary)

        return '\n'.join(lines)

    @classmethod
    def _calculate_column_widths(cls, block: Block) -> list[int]:
        """Calculate maximum width for each column"""
        widths = [len(f) for f in block.fields]

        for row in block.rows:
            for i, field in enumerate(block.fields):
                value = cls._get_nested_value(row, field)
                str_value = cls._value_to_ison(value)
                widths[i] = max(widths[i], len(str_value))

        return widths

    @classmethod
    def _get_nested_value(cls, obj: dict, path: str) -> Any:
        """Get a value from nested dictionary using dot-path.

        A field name containing '.' is a dot path, so ``a.b`` normally reads
        ``obj['a']['b']``. When that path is absent but the literal key
        ``'a.b'`` is present, the flat key wins instead of the row emitting
        ``null``. Both forms cannot be present unless the caller built both,
        so the fallback is unambiguous, and without it a flat key holding a
        dot silently loses its value at write time.
        """
        if '.' not in path:
            return obj.get(path) if isinstance(obj, dict) else None

        # Split once per distinct path, not once per cell. A dotted field name
        # is resolved for every row and, in canonical form, twice per row --
        # once to build the sort key and once to emit -- so ``path.split('.')``
        # was allocating a fresh list on every one of those calls. Field names
        # are drawn from a small fixed set per document, so caching the split
        # turns that into one allocation per name. Measured at ~221ns per call
        # for a dotted path against ~111ns for a flat one; the difference was
        # almost entirely the split.
        parts = _dotted_path_parts(path)
        current = obj

        for part in parts:
            if isinstance(current, dict) and part in current:
                current = current[part]
            else:
                # Dot path missed - fall back to the literal key.
                if isinstance(obj, dict) and path in obj:
                    return obj[path]
                return None

        return current

    @classmethod
    def _value_to_ison(cls, value: Any) -> str:
        """Convert a Python value to ISON string representation"""
        if value is None:
            return 'null'

        if isinstance(value, bool):
            return 'true' if value else 'false'

        if isinstance(value, Reference):
            _validate_reference(value)
            return value.to_ison()

        if isinstance(value, (int, float)):
            return _format_number(value)

        if isinstance(value, str):
            return cls._quote_if_needed(value)

        # Handle arrays - JSON encode them as a string
        if isinstance(value, list):
            json_str = json.dumps(value)
            return cls._quote_if_needed(json_str)

        # Handle nested objects - JSON encode them as a string
        if isinstance(value, dict):
            json_str = json.dumps(value)
            return cls._quote_if_needed(json_str)

        # Fallback for other types
        return cls._quote_if_needed(str(value))

    @classmethod
    def _quote_if_needed(cls, s: str) -> str:
        """Quote a string if it contains spaces or special characters"""
        if not s:
            return '""'

        # Check if quoting is needed. '\r' and '\\' would be emitted raw and
        # corrupt on re-parse; a leading '#' would turn the line into a
        # comment (or an inline comment) and silently lose data; a value
        # shaped like 'kind.name' alone on a line would be re-parsed as a
        # new block header.
        needs_quote = (
            _has_ison_whitespace(s) or
            '"' in s or
            '\\' in s or
            s.startswith('#') or
            s in ('true', 'false', 'null', '~') or
            s.startswith(':') or
            cls._looks_like_number(s) or
            cls._looks_like_block_header(s) or
            _looks_like_summary_separator(s)
        )

        if needs_quote:
            # Escape special characters
            escaped = s.replace('\\', '\\\\')
            escaped = escaped.replace('"', '\\"')
            escaped = escaped.replace('\n', '\\n')
            escaped = escaped.replace('\t', '\\t')
            escaped = escaped.replace('\r', '\\r')
            return f'"{escaped}"'

        return s

    @classmethod
    def _looks_like_number(cls, s: str) -> bool:
        """Check if string looks like a number"""
        try:
            float(s)
            return True
        except ValueError:
            return False

    _HEADER_PART_PATTERN = re.compile(r'^[a-zA-Z_][a-zA-Z0-9_-]*$')

    @classmethod
    def _looks_like_block_header(cls, s: str) -> bool:
        """
        Check if a string would be mistaken for a 'kind.name' block header
        when emitted unquoted as the only token on a line.
        """
        parts = s.split('.')
        if len(parts) != 2:
            return False
        return bool(cls._HEADER_PART_PATTERN.match(parts[0]) and
                    cls._HEADER_PART_PATTERN.match(parts[1]))


# =============================================================================
# Public API
# =============================================================================

def loads(text: str) -> Document:
    """
    Parse an ISON string into a Document.

    Args:
        text: ISON formatted string

    Returns:
        Document object containing parsed blocks

    Raises:
        ISONSyntaxError: If parsing fails
    """
    parser = Parser(text)
    return parser.parse()


def load(path: str | Path) -> Document:
    """
    Load and parse an ISON file.

    Args:
        path: Path to .ison file

    Returns:
        Document object containing parsed blocks
    """
    path = Path(path)
    text = path.read_text(encoding='utf-8')
    return loads(text)


def dumps(doc: Document, align_columns: bool = False, delimiter: str = ' ') -> str:
    """
    Serialize a Document to ISON string.

    Args:
        doc: Document to serialize
        align_columns: Whether to align columns with padding (default: False)
        delimiter: Column separator - ' ' (space, default) or ',' (comma for clarity)

    Returns:
        ISON formatted string
    """
    return Serializer.dumps(doc, align_columns, delimiter)


def dumps_canonical(doc: Document) -> str:
    """
    Serialize a Document to canonical ISON string.

    Canonical form produces byte-identical output across all implementations
    for the same logical data. Blocks are sorted ordinal-string by key
    (kind.name), rows within each block are sorted ordinal-string by the
    first column value (conventionally 'id'), using single-space delimiter
    and no alignment.

    Args:
        doc: Document to serialize

    Returns:
        Canonical ISON formatted string (deterministic, sorted)
    """
    return Serializer.dumps_canonical(doc)


def dump(doc: Document, path: str | Path, align_columns: bool = False, delimiter: str = ' '):
    """
    Serialize a Document and write to file.

    Args:
        doc: Document to serialize
        path: Output file path
        align_columns: Whether to align columns with padding (default: False)
        delimiter: Column separator - ' ' (space, default) or ',' (comma)
    """
    path = Path(path)
    text = dumps(doc, align_columns, delimiter)
    path.write_text(text, encoding='utf-8')


def _smart_order_fields(fields: list[str]) -> list[str]:
    """
    Reorder fields for optimal LLM comprehension.

    Order priority:
    1. 'id' field first (primary anchor)
    2. Human-readable fields: name, title, label, description
    3. Regular data fields
    4. Foreign key references (*_id) last

    This ordering helps LLMs anchor on identity first, then
    associate human-readable names, reducing column confusion.
    """
    # Categorize fields
    id_fields = []
    name_fields = []
    ref_fields = []  # *_id fields
    other_fields = []

    # Priority names that should come early
    priority_names = {'name', 'title', 'label', 'description', 'display_name', 'full_name'}

    for field in fields:
        field_lower = field.lower()
        if field_lower == 'id':
            id_fields.append(field)
        elif field_lower in priority_names:
            name_fields.append(field)
        elif field_lower.endswith('_id') and field_lower != 'id':
            ref_fields.append(field)
        else:
            other_fields.append(field)

    # Return in optimal order: id -> names -> data -> references
    return id_fields + name_fields + other_fields + ref_fields


def from_dict(data: dict, kind: str = "object", auto_refs: bool = False, smart_order: bool = False, flatten: bool = True) -> Document:
    """
    Create an ISON Document from a dictionary with recursive flattening.

    Args:
        data: Dictionary with block names as keys
        kind: Default block kind
        auto_refs: If True, auto-detect and convert foreign keys to References
        smart_order: If True, reorder columns for optimal LLM comprehension
                     (id first, then names, then data, then references)
        flatten: If True, flatten nested objects/arrays into separate tables (default: True)

    Returns:
        Document object
    """
    doc = Document()
    extra_blocks = []
    ref_counter = [1]  # Use list to allow mutation in nested functions

    # Helper: Check if value is a nested object (not list, not None)
    def is_nested_object(val):
        return val is not None and isinstance(val, dict)

    # Helper: Check if value is an array of objects
    def is_array_of_objects(val):
        return isinstance(val, list) and len(val) > 0 and isinstance(val[0], dict)

    # Helper: Check if value is an array of primitives
    def is_array_of_primitives(val):
        return isinstance(val, list) and (len(val) == 0 or not isinstance(val[0], (dict, list)))

    # Helper: Check if value is an array of arrays
    def is_array_of_arrays(val):
        return isinstance(val, list) and len(val) > 0 and isinstance(val[0], list)

    # Helper: Add or update an extra block
    def add_to_extra_block(block_name, block_kind, fields, row):
        existing_block = next((b for b in extra_blocks if b.name == block_name), None)
        if existing_block:
            # Add new fields if they don't exist
            for k in fields:
                if k not in existing_block.fields:
                    existing_block.fields.append(k)
            existing_block.rows.append(row)
        else:
            extra_blocks.append(Block(kind=block_kind, name=block_name, fields=list(fields), rows=[row]))

    # Helper: Recursively flatten nested structures
    def flatten_value(key, value, parent_name, row_id, parent_ref):
        nested_name = f"{parent_name}_{key}"

        if is_nested_object(value):
            # Nested object - create separate block and recurse
            nested_row = {}
            nested_row[f"{parent_name}_id"] = parent_ref

            nested_fields = [f"{parent_name}_id"]

            for nk, nv in value.items():
                if is_nested_object(nv) or is_array_of_objects(nv) or is_array_of_primitives(nv):
                    # Recurse for deeper nesting
                    flatten_value(nk, nv, nested_name, row_id, parent_ref)
                else:
                    nested_row[nk] = nv
                    nested_fields.append(nk)

            # Only add if there are fields beyond the reference
            if len(nested_row) > 1:
                add_to_extra_block(nested_name, 'table', nested_fields, nested_row)

            return {'skip': True}

        elif is_array_of_objects(value):
            # Array of objects - create separate table
            for item in value:
                nested_row = {}
                nested_row[f"{parent_name}_id"] = parent_ref
                nested_fields = [f"{parent_name}_id"]

                for nk, nv in item.items():
                    if is_nested_object(nv) or is_array_of_objects(nv) or is_array_of_primitives(nv):
                        # Recurse for deeper nesting
                        flatten_value(nk, nv, nested_name, row_id, parent_ref)
                    else:
                        nested_row[nk] = nv
                        if nk not in nested_fields:
                            nested_fields.append(nk)

                if len(nested_row) > 1:
                    add_to_extra_block(nested_name, 'table', nested_fields, nested_row)

            return {'skip': True}

        elif is_array_of_primitives(value) and len(value) > 0:
            # Array of primitives - create separate table with value column
            for item in value:
                nested_row = {}
                nested_row[f"{parent_name}_id"] = parent_ref
                nested_row['value'] = item
                add_to_extra_block(nested_name, 'table', [f"{parent_name}_id", 'value'], nested_row)

            return {'skip': True}

        # Not a nested structure - keep the value
        return {'skip': False, 'value': value}

    # Helper: Flatten a row, extracting nested structures
    def flatten_row(row, parent_name, row_id):
        flat_row = {}
        parent_ref = Reference(id=str(row_id))

        for key, value in row.items():
            if flatten and (is_nested_object(value) or is_array_of_objects(value) or is_array_of_primitives(value)):
                result = flatten_value(key, value, parent_name, row_id, parent_ref)
                if not result['skip']:
                    flat_row[key] = result.get('value')
                # Skip - field is flattened to separate table
            elif value is None:
                flat_row[key] = None
            else:
                flat_row[key] = value

        return flat_row

    # Process main data
    for name, content in data.items():
        if isinstance(content, list):
            if is_array_of_arrays(content):
                # Array of arrays - create table with generated column names
                max_cols = max(len(row) for row in content)

                # Generate column names: col1, col2, col3...
                fields = [f"col{i+1}" for i in range(max_cols)]
                rows = []
                for row in content:
                    obj = {}
                    for i, f in enumerate(fields):
                        obj[f] = row[i] if i < len(row) else None
                    rows.append(obj)
                block_kind = "table"

            elif content and isinstance(content[0], dict):
                # Table: array of objects
                field_set = []
                processed_rows = []

                for i, item in enumerate(content):
                    if isinstance(item, dict):
                        # Determine row ID
                        row_id = item.get('id', ref_counter[0])
                        if 'id' not in item:
                            ref_counter[0] += 1

                        # Flatten the row
                        flat_row = flatten_row(item, name, row_id)

                        for key in flat_row.keys():
                            if key not in field_set:
                                field_set.append(key)
                        processed_rows.append(flat_row)

                fields = field_set
                rows = processed_rows
                block_kind = "table"

            elif content:
                # Array of primitives - create a simple table
                fields = ['value']
                rows = [{'value': v} for v in content]
                block_kind = "table"
            else:
                continue

        elif isinstance(content, dict):
            # Object: key-value pairs
            row_id = content.get('id', name)
            flat_row = flatten_row(content, name, row_id)
            fields = list(flat_row.keys())
            rows = [flat_row]
            block_kind = "object"
        else:
            # Skip primitives at top level
            continue

        # Apply smart ordering if enabled
        if smart_order:
            fields = _smart_order_fields(fields)

        if fields and rows:
            block = Block(kind=block_kind, name=name, fields=fields, rows=rows)
            doc.blocks.append(block)

    # Add extra blocks from flattened nested structures
    for block in extra_blocks:
        doc.blocks.append(block)

    return doc


# =============================================================================
# ISONL (ISON Lines) Support
# =============================================================================

@dataclass
class ISONLRecord:
    """Represents a single ISONL record (one line)"""
    kind: str
    name: str
    fields: list[str]
    values: dict[str, Any]
    field_info: list[FieldInfo] = field(default_factory=list)

    def __repr__(self):
        return f"ISONLRecord({self.kind}.{self.name}, {self.values})"

    def to_block_key(self) -> str:
        """Get the block identifier for grouping"""
        return f"{self.kind}.{self.name}"


class ISONLParser:
    """Parser for ISONL (ISON Lines) format"""

    ESCAPE_MAP = {
        '"': '"',
        '\\': '\\',
        'n': '\n',
        't': '\t',
        'r': '\r',
        '|': '|',
    }

    def __init__(self):
        self.line_num = 0

    def parse_line(self, line: str, line_num: int = 0) -> Optional[ISONLRecord]:
        """
        Parse a single ISONL line.

        Format: kind.name|field1 field2 field3|value1 value2 value3

        Args:
            line: The ISONL line to parse
            line_num: Line number for error reporting

        Returns:
            ISONLRecord or None if line is empty/comment
        """
        self.line_num = line_num
        line = line.strip()

        # Skip empty lines and comments
        if not line or line.startswith('#'):
            return None

        # Split by pipe - must have exactly 3 sections
        sections = self._split_by_pipe(line)

        if len(sections) != 3:
            raise ISONSyntaxError(
                f"ISONL line must have exactly 3 pipe-separated sections, got {len(sections)}",
                line_num, 0
            )

        header, fields_str, values_str = sections

        # Parse header (kind.name)
        if '.' not in header:
            raise ISONSyntaxError(
                f"Invalid ISONL header: '{header}' (expected 'kind.name')",
                line_num, 0
            )
        kind, name = header.split('.', 1)

        # Parse fields, including any type annotations. Without this an
        # annotated envelope written by another implementation would be read
        # as fields literally named 'id:int', silently corrupting the row keys.
        tokenizer = Tokenizer(fields_str, line_num)
        raw_fields = tokenizer.tokenize()
        field_info_list = [FieldInfo.parse(rf) for rf in raw_fields]
        fields = [fi.name for fi in field_info_list]

        # Parse values
        values_tokenizer = Tokenizer(values_str, line_num)
        raw_values = values_tokenizer.tokenize()

        # Infer types for values
        typed_values = []
        quoted_flags = []
        pos = 0
        for raw_value in raw_values:
            # Find this token to check if quoted
            while pos < len(values_str) and values_str[pos] in ' \t':
                pos += 1
            was_quoted = pos < len(values_str) and values_str[pos] == '"'
            typed_values.append(TypeInferrer.infer(raw_value, was_quoted))
            quoted_flags.append(was_quoted)
            if was_quoted:
                pos += 1
                while pos < len(values_str) and values_str[pos] != '"':
                    if values_str[pos] == '\\':
                        pos += 1
                    pos += 1
                pos += 1
            else:
                pos += len(raw_value)

        keep = Parser._strip_inline_comment(raw_values, quoted_flags)
        raw_values = raw_values[:keep]
        typed_values = typed_values[:keep]
        Parser._check_extra_tokens(raw_values, len(fields), line_num)

        # Zip fields and values
        values_dict = {}
        for i, field in enumerate(fields):
            if i < len(typed_values):
                values_dict[field] = typed_values[i]
            else:
                values_dict[field] = None

        return ISONLRecord(kind=kind, name=name, fields=fields,
                           values=values_dict, field_info=field_info_list)

    def _split_by_pipe(self, line: str) -> list[str]:
        """Split line by unquoted pipe characters"""
        sections = []
        current = []
        in_quotes = False
        i = 0

        while i < len(line):
            char = line[i]

            if in_quotes and char == '\\' and i + 1 < len(line):
                # Consume the escape pair so an escaped backslash before a
                # closing quote ("foo\\") can't desync the quote tracking
                current.append(char)
                current.append(line[i + 1])
                i += 2
                continue

            if char == '"':
                in_quotes = not in_quotes
                current.append(char)
            elif char == '|' and not in_quotes:
                sections.append(''.join(current).strip())
                current = []
            else:
                current.append(char)

            i += 1

        # Add the last section
        sections.append(''.join(current).strip())

        return sections

    def parse_string(self, text: str) -> list[ISONLRecord]:
        """
        Parse multiple ISONL lines from a string.

        Args:
            text: Multi-line ISONL string

        Returns:
            List of ISONLRecord objects
        """
        records = []
        for i, line in enumerate(text.split('\n'), 1):
            record = self.parse_line(line, i)
            if record:
                records.append(record)
        return records

    def parse_to_document(self, text: str) -> Document:
        """
        Parse ISONL string and convert to ISON Document.

        Groups records by block header and creates ISON blocks.

        Args:
            text: ISONL formatted string

        Returns:
            Document object
        """
        records = self.parse_string(text)
        return self._records_to_document(records)

    def _records_to_document(self, records: list[ISONLRecord]) -> Document:
        """Convert list of records to Document, grouping by block"""
        from collections import OrderedDict

        blocks_map: OrderedDict[str, list[ISONLRecord]] = OrderedDict()

        for record in records:
            key = record.to_block_key()
            if key not in blocks_map:
                blocks_map[key] = []
            blocks_map[key].append(record)

        doc = Document()
        for key, recs in blocks_map.items():
            kind, name = key.split('.', 1)
            # Use fields from first record
            fields = recs[0].fields
            rows = [r.values for r in recs]

            block = Block(kind=kind, name=name, fields=fields, rows=rows,
                          field_info=recs[0].field_info)
            doc.blocks.append(block)

        return doc


class ISONLSerializer:
    """Serialize to ISONL format"""

    # Characters that would corrupt the line structure if they appeared
    # raw in the envelope (kind, name, or field names)
    _ENVELOPE_FORBIDDEN = set('|"\\ \t\n\r')

    @classmethod
    def _validate_envelope(cls, block) -> None:
        """Reject kind/name/fields that cannot survive an ISONL round-trip.

        The shared ISON name rules apply here too - a name unwritable in ISON
        is unwritable in ISONL. ISONL then adds two of its own, for different
        reasons: the quote, which it genuinely cannot parse in an envelope,
        and the backslash, which it can parse but keeps out of the raw
        envelope as a deliberate guard - it is the escape character inside
        values. See ISONCS.md, 'Where ISONL is stricter, and why'.
        """
        _validate_block_names(block)

        for label, value in (('kind', block.kind), ('name', block.name)):
            if not value:
                raise ISONError(f"ISONL block {label} must be non-empty")
            if any(c in cls._ENVELOPE_FORBIDDEN for c in value):
                raise ISONError(
                    f"ISONL block {label} {value!r} contains characters that "
                    "cannot be serialized (pipe, quote, backslash, or whitespace)"
                )
        if '.' in block.kind:
            raise ISONError(
                f"ISONL block kind {block.kind!r} must not contain '.'"
            )
        if block.kind.startswith('#'):
            raise ISONError(
                f"ISONL block kind {block.kind!r} must not start with '#'"
            )
        for field in block.fields:
            if not field:
                raise ISONError("ISONL field names must be non-empty")
            if any(c in cls._ENVELOPE_FORBIDDEN for c in field):
                raise ISONError(
                    f"ISONL field name {field!r} contains characters that "
                    "cannot be serialized (pipe, quote, backslash, or whitespace)"
                )

    @classmethod
    def _fields_header(cls, block, field_names: list[str]) -> str:
        """
        Build the ISONL field section, preserving type annotations.

        Dropping annotations here makes an ISON -> ISONL -> ISON round trip
        lossy, and diverges from the implementations that do emit them.
        """
        if not block.field_info:
            return ' '.join(field_names)

        parts = []
        for name in field_names:
            fi = next((f for f in block.field_info if f.name == name), None)
            if fi is not None and fi.type:
                parts.append(f"{fi.name}:{fi.type}")
            else:
                parts.append(name)
        return ' '.join(parts)

    @classmethod
    def dumps(cls, doc: Document) -> str:
        """
        Serialize a Document to ISONL string.

        Each row becomes a separate line.

        Args:
            doc: Document to serialize

        Returns:
            ISONL formatted string
        """
        lines = []

        for block in doc.blocks:
            cls._validate_envelope(block)
            header = f"{block.kind}.{block.name}"
            fields_str = cls._fields_header(block, block.fields)

            for row in block.rows:
                values = []
                for field in block.fields:
                    value = row.get(field)
                    values.append(cls._value_to_isonl(value))

                values_str = ' '.join(values)
                line = f"{header}|{fields_str}|{values_str}"
                lines.append(line)

        return '\n'.join(lines)

    @classmethod
    def dumps_canonical(cls, doc: Document) -> str:
        """
        Serialize a Document to canonical ISONL string.

        Blocks are sorted ordinal-string by key (kind.name), rows within
        each block are sorted ordinal-string by first column value, producing
        byte-identical output across implementations for the same logical data.

        Args:
            doc: Document to serialize

        Returns:
            Canonical ISONL formatted string (deterministic, sorted)
        """
        lines = []

        # Sort blocks ordinal-string by key (kind.name)
        sorted_blocks = sorted(doc.blocks, key=lambda b: f"{b.kind}.{b.name}")

        for block in sorted_blocks:
            cls._validate_envelope(block)
            header = f"{block.kind}.{block.name}"

            # Canonical form normalizes field order too, exactly as canonical
            # ISON does. Without this, a document built from an unordered map
            # (Rust HashMap, Go map, C# Dictionary) emits fields in whatever
            # order iteration happened to produce.
            sorted_fields = Serializer._sort_fields_canonical(block.fields)
            fields_str = cls._fields_header(block, sorted_fields)

            # Sort rows on the full canonical tuple, matching canonical ISON.
            # Keying on the first column alone leaves ties resolved by input
            # order; see Serializer._sort_rows_by_key_canonical for why each
            # column contributes (group, utf-8 bytes).
            if sorted_fields:
                sorted_rows = Serializer._sort_rows_by_key_canonical(block, sorted_fields)
            else:
                sorted_rows = block.rows

            for row in sorted_rows:
                values = []
                for field in sorted_fields:
                    value = row.get(field)
                    values.append(cls._value_to_isonl(value))

                values_str = ' '.join(values)
                line = f"{header}|{fields_str}|{values_str}"
                lines.append(line)

        return '\n'.join(lines)

    @classmethod
    def _value_to_isonl(cls, value: Any) -> str:
        """Convert a value to ISONL string representation"""
        if value is None:
            return 'null'

        if isinstance(value, bool):
            return 'true' if value else 'false'

        if isinstance(value, Reference):
            _validate_reference(value, _REFERENCE_FORBIDDEN_ISONL)
            return value.to_ison()

        if isinstance(value, (int, float)):
            return _format_number(value)

        if isinstance(value, str):
            return cls._quote_if_needed(value)

        if isinstance(value, (list, dict)):
            json_str = json.dumps(value)
            return cls._quote_if_needed(json_str)

        return cls._quote_if_needed(str(value))

    @classmethod
    def _quote_if_needed(cls, s: str) -> str:
        """Quote string if it contains special characters"""
        if not s:
            return '""'

        needs_quote = (
            _has_ison_whitespace(s) or
            '"' in s or
            '\\' in s or
            '|' in s or
            s.startswith('#') or
            s in ('true', 'false', 'null', '~') or
            s.startswith(':')
        )

        # Check if it looks like a number
        try:
            float(s)
            needs_quote = True
        except ValueError:
            pass

        if needs_quote:
            escaped = s.replace('\\', '\\\\')
            escaped = escaped.replace('"', '\\"')
            escaped = escaped.replace('\n', '\\n')
            escaped = escaped.replace('\t', '\\t')
            escaped = escaped.replace('\r', '\\r')
            escaped = escaped.replace('|', '\\|')
            return f'"{escaped}"'

        return s


def isonl_stream(file_handle) -> Generator[ISONLRecord, None, None]:
    """
    Stream parse ISONL from a file handle.

    Yields ISONLRecord objects one at a time for memory-efficient processing.

    Args:
        file_handle: File-like object to read from

    Yields:
        ISONLRecord objects

    Example:
        with open('data.isonl') as f:
            for record in isonl_stream(f):
                process(record)
    """
    parser = ISONLParser()
    for i, line in enumerate(file_handle, 1):
        record = parser.parse_line(line, i)
        if record:
            yield record


def loads_isonl(text: str) -> Document:
    """
    Parse an ISONL string into a Document.

    Args:
        text: ISONL formatted string

    Returns:
        Document object containing parsed blocks
    """
    parser = ISONLParser()
    return parser.parse_to_document(text)


def load_isonl(path: str | Path) -> Document:
    """
    Load and parse an ISONL file.

    Args:
        path: Path to .isonl file

    Returns:
        Document object
    """
    path = Path(path)
    text = path.read_text(encoding='utf-8')
    return loads_isonl(text)


def dumps_isonl(doc: Document) -> str:
    """
    Serialize a Document to ISONL string.

    Args:
        doc: Document to serialize

    Returns:
        ISONL formatted string
    """
    return ISONLSerializer.dumps(doc)


def dumps_canonical_isonl(doc: Document) -> str:
    """
    Serialize a Document to canonical ISONL string.

    Canonical form produces byte-identical output across all implementations
    for the same logical data. Blocks are sorted ordinal-string by key
    (kind.name), rows within each block are sorted ordinal-string by the
    first column value (conventionally 'id').

    Args:
        doc: Document to serialize

    Returns:
        Canonical ISONL formatted string (deterministic, sorted)
    """
    return ISONLSerializer.dumps_canonical(doc)


def dump_isonl(doc: Document, path: str | Path):
    """
    Serialize a Document and write to ISONL file.

    Args:
        doc: Document to serialize
        path: Output file path
    """
    path = Path(path)
    text = dumps_isonl(doc)
    path.write_text(text, encoding='utf-8')


def ison_to_isonl(ison_text: str) -> str:
    """
    Convert ISON format to ISONL format.

    Args:
        ison_text: ISON formatted string

    Returns:
        ISONL formatted string
    """
    doc = loads(ison_text)
    return dumps_isonl(doc)


def isonl_to_ison(isonl_text: str) -> str:
    """
    Convert ISONL format to ISON format.

    Args:
        isonl_text: ISONL formatted string

    Returns:
        ISON formatted string
    """
    doc = loads_isonl(isonl_text)
    return dumps(doc)


# =============================================================================
# CLI Interface
# =============================================================================

def main():
    """Command-line interface for ISON parser"""
    import sys
    import argparse

    parser = argparse.ArgumentParser(
        description='ISON v1.0 Parser - Interchange Simple Object Notation'
    )
    parser.add_argument(
        'input',
        nargs='?',
        help='Input ISON file (or stdin if not provided)'
    )
    parser.add_argument(
        '-o', '--output',
        help='Output file (stdout if not provided)'
    )
    parser.add_argument(
        '-f', '--format',
        choices=['ison', 'json'],
        default='json',
        help='Output format (default: json)'
    )
    parser.add_argument(
        '--validate',
        action='store_true',
        help='Validate only, no output'
    )

    args = parser.parse_args()

    # Read input
    if args.input:
        try:
            doc = load(args.input)
        except FileNotFoundError:
            print(f"Error: File not found: {args.input}", file=sys.stderr)
            sys.exit(1)
        except ISONError as e:
            print(f"Parse error: {e}", file=sys.stderr)
            sys.exit(1)
    else:
        # Read from stdin
        text = sys.stdin.read()
        try:
            doc = loads(text)
        except ISONError as e:
            print(f"Parse error: {e}", file=sys.stderr)
            sys.exit(1)

    # Validate mode
    if args.validate:
        print(f"Valid ISON: {len(doc.blocks)} block(s)")
        for block in doc.blocks:
            print(f"  - {block.kind}.{block.name}: {len(block.rows)} row(s)")
        sys.exit(0)

    # Generate output
    if args.format == 'json':
        output = doc.to_json(indent=2)
    else:
        output = dumps(doc)

    # Write output
    if args.output:
        Path(args.output).write_text(output, encoding='utf-8')
    else:
        print(output)


# =============================================================================
# Exports
# =============================================================================

__all__ = [
    # Version
    '__version__',

    # Classes
    'Reference',
    'FieldInfo',
    'Block',
    'Document',
    'ISONError',
    'ISONSyntaxError',
    'ISONTypeError',
    'ISONNameError',
    'ISONLRecord',
    'ISONLParser',
    'ISONLSerializer',

    # ISON Functions
    'loads',
    'load',
    'dumps',
    'dump',
    'from_dict',

    # ISONL Functions
    'loads_isonl',
    'load_isonl',
    'dumps_isonl',
    'dump_isonl',
    'isonl_stream',
    'ison_to_isonl',
    'isonl_to_ison',

    # CLI
    'main',

    # Note: 'plugins' and 'integrations' are NOT in __all__ to avoid
    # infinite recursion with star imports (from ison_parser import *).
    # They are lazily loaded via __getattr__ and should be imported directly:
    #   from ison_parser import plugins
    #   from ison_parser.plugins import rudradb
]

# Lazy load plugins, integrations, and validation to avoid import errors if dependencies aren't installed
def __getattr__(name):
    if name == 'plugins':
        from . import plugins
        return plugins
    if name == 'integrations':
        from . import integrations
        return integrations
    if name == 'validation':
        import importlib
        return importlib.import_module('.validation', __name__)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")


if __name__ == '__main__':
    main()
