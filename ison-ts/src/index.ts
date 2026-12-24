/**
 * ISON Parser for TypeScript
 *
 * A TypeScript implementation of the ISON (Interchange Simple Object Notation) parser.
 * ISON is a minimal, LLM-friendly data serialization format optimized for AI/ML workflows.
 */

export const VERSION = "1.3.0";

// =============================================================================
// Types
// =============================================================================

/**
 * Reference to another record in the document
 */
export class Reference {
  constructor(
    public readonly id: string,
    public readonly type?: string
  ) {}

  /**
   * Check if this is a relationship reference (UPPERCASE type)
   */
  isRelationship(): boolean {
    if (!this.type) return false;
    return this.type === this.type.toUpperCase() && /^[A-Z_]+$/.test(this.type);
  }

  /**
   * Get namespace (for non-relationship references)
   */
  getNamespace(): string | undefined {
    if (this.isRelationship()) return undefined;
    return this.type;
  }

  /**
   * Get relationship type (for relationship references)
   */
  relationshipType(): string | undefined {
    if (!this.isRelationship()) return undefined;
    return this.type;
  }

  /**
   * Convert to ISON string representation
   */
  toIson(): string {
    if (this.type) {
      return `:${this.type}:${this.id}`;
    }
    return `:${this.id}`;
  }

  toString(): string {
    return this.toIson();
  }
}

/**
 * Possible value types in ISON
 */
export type Value = null | boolean | number | bigint | string | Reference;

/**
 * A row of data (field name -> value mapping)
 */
export type Row = Record<string, Value>;

/**
 * Field information including optional type annotation
 */
export interface FieldInfo {
  name: string;
  type?: string;
  isComputed: boolean;
}

/**
 * A block of structured data
 */
export class Block {
  public rows: Row[] = [];
  public fields: string[] = [];
  public fieldInfo: FieldInfo[] = [];
  public summaryRows: Row[] = [];

  constructor(
    public readonly kind: string,
    public readonly name: string
  ) {}

  /**
   * Number of data rows
   */
  size(): number {
    return this.rows.length;
  }

  /**
   * Get row by index
   */
  getRow(index: number): Row | undefined {
    return this.rows[index];
  }

  /**
   * Get field type annotation
   */
  getFieldType(fieldName: string): string | undefined {
    const info = this.fieldInfo.find(f => f.name === fieldName);
    return info?.type;
  }

  /**
   * Get list of computed fields
   */
  getComputedFields(): string[] {
    return this.fieldInfo.filter(f => f.isComputed).map(f => f.name);
  }
}

/**
 * A complete ISON document
 */
export class Document {
  public blocks: Block[] = [];

  /**
   * Get block by name
   */
  getBlock(name: string): Block | undefined {
    return this.blocks.find(b => b.name === name);
  }

  /**
   * Check if block exists
   */
  has(name: string): boolean {
    return this.blocks.some(b => b.name === name);
  }

  /**
   * Number of blocks
   */
  size(): number {
    return this.blocks.length;
  }

  /**
   * Convert document to plain object
   */
  toDict(): Record<string, any> {
    const result: Record<string, any> = {};
    for (const block of this.blocks) {
      result[block.name] = block.rows.map(row => {
        const obj: Record<string, any> = {};
        for (const [key, value] of Object.entries(row)) {
          if (value instanceof Reference) {
            obj[key] = { $ref: value.id, type: value.type };
          } else {
            obj[key] = value;
          }
        }
        return obj;
      });
    }
    return result;
  }

  /**
   * Convert to JSON string
   */
  toJson(indent: number = 2): string {
    return JSON.stringify(
      this.toDict(),
      (_key, value) => {
        if (typeof value === "bigint") {
          // JSON has no BigInt, and a Number would round it: refuse rather
          // than write different data.
          throw new ISONError(
            `cannot write the BigInt ${value} to JSON without losing it: ` +
              `convert it first (toString() keeps every digit), or use toDict()`
          );
        }
        return value;
      },
      indent
    );
  }
}

// =============================================================================
// Parser
// =============================================================================

/**
 * Base for every error this library raises.
 *
 * ison-py and ison-parser have had this base since the start; ison-ts was the
 * outlier, which meant `catch (e) { if (e instanceof ...) }` could not be
 * written once for the family. Adding it is backward compatible: an
 * ISONSyntaxError is still an Error and still an ISONSyntaxError.
 */
export class ISONError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ISONError";
  }
}

export class ISONSyntaxError extends ISONError {
  constructor(
    message: string,
    public readonly line?: number,
    public readonly column?: number
  ) {
    super(line !== undefined ? `Line ${line}: ${message}` : message);
    this.name = "ISONSyntaxError";
  }
}

/**
 * A block or field name has no unambiguous ISON encoding.
 *
 * Thrown at serialization, not construction: a Document may hold any name in
 * memory, but writing one that cannot be read back would produce a file that
 * silently parses as different data.
 */
export class ISONNameError extends ISONError {
  constructor(message: string) {
    super(message);
    this.name = "ISONNameError";
  }
}

// =============================================================================
// Name validation
// =============================================================================
//
// Names from loads() are safe by construction - the parser could not have
// produced them otherwise - with one exception: a header can carry whitespace
// other than space and tab in a name ('t\u3000 id', 'id a\u00a0b'), and that
// name is refused below. These rules exist for the other path: a Document
// built in code whose names never had to survive a parse.
//
// Each forbidden character is one the reader gives a meaning to:
//
//   whitespace   as ISON_WHITESPACE defines it. Space and tab separate the
//                field header, so 'first name' reads back as two fields;
//                newline and CR end the header line. Other whitespace at a
//                name's edge parses, but every reader trims the line, so it is
//                lost when that name lands last on the header line - and
//                canonical sorting, not the author, decides which name that
//                is. Edge whitespace must therefore be refused. Internal
//                whitespace is refused too, for a simple rule and because this
//                package's ISONL reader splits fields on \s+.
//   ':'          separates a field name from its type ('id:int')
//   '|'          the ISONL field delimiter
//   '#'          a comment, but only line-initial - 'a#b' is unambiguous and
//                stays legal, so this is a prefix rule
//
// '.' is deliberately absent for field names: dotted keys address nested
// values and flat keys containing dots round-trip correctly.
const FIELD_FORBIDDEN_CHARS = [":", "|"];

/**
 * Whitespace that some ISON reader strips or splits on.
 *
 * Every reader trims each line before reading it, with its language's own
 * Unicode-aware trim, so whitespace at either end of a line is lost. A value
 * holding any of these characters is therefore quoted, and a name holding one
 * is refused. The set is the union across the seven implementations, so that
 * all of them quote the same values and emit the same bytes: Unicode
 * White_Space (Rust, Go and C# trim exactly this; it includes U+0085, which
 * String.prototype.trim here does not), plus U+001C..U+001F, which Python's
 * str.strip removes, plus U+FEFF, which String.prototype.trim removes.
 */
const ISON_WHITESPACE =
  /[\t\n\v\f\r \u001c-\u001f\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/;

/**
 * Whether a bare value would be read as the '---' summary separator. This
 * reader, ison-rust and ison-go take only a line that is exactly '---';
 * ison-py, ison-js, ison-cs and ison-cpp take any line starting with '---'. A
 * value is quoted if any reader would misread it.
 */
function looksLikeSummarySeparator(s: string): boolean {
  return s.startsWith("---");
}

/**
 * Whether a bare string would be taken for a number by some reader, and so
 * must be quoted. This is the grammar of Python's float(), which is what the
 * reference implementation (ison-py) quotes on; every writer follows it so
 * that all of them emit the same bytes:
 *
 *   [sign] digits ["." [digits]] [exponent]   or   [sign] "." digits [exponent]
 *   [sign] "nan" | "inf" | "infinity"         (any case)
 *
 * where digits may hold single "_" separators between digits and any Unicode
 * decimal digit (Nd), and exponent is "e"/"E", an optional sign and digits.
 * That includes forms no ISON reader turns into a number ("1e5", "+1", "1.",
 * "nan", "1_000"): quoting them keeps the bytes identical, and means a reader
 * that later accepts such a literal cannot turn a string into a number. Hex
 * ("0x1F") is not part of the grammar and stays bare.
 */
const NUMBER_DIGITS = "\\p{Nd}(?:_?\\p{Nd})*";
const NUMBER_LOOKALIKE = new RegExp(
  `^[+-]?(?:(?:${NUMBER_DIGITS})?\\.${NUMBER_DIGITS}|${NUMBER_DIGITS}\\.?)(?:[eE][+-]?${NUMBER_DIGITS})?$` +
    "|^[+-]?(?:nan|inf|infinity)$",
  "iu"
);

function looksLikeNumber(s: string): boolean {
  return NUMBER_LOOKALIKE.test(s);
}

const CHAR_NAMES: Record<string, string> = {
  " ": "a space", "\t": "a tab", "\n": "a newline", "\r": "a carriage return",
};

function describeChar(ch: string): string {
  if (CHAR_NAMES[ch]) return CHAR_NAMES[ch];
  if (ISON_WHITESPACE.test(ch)) {
    return `whitespace U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, "0")}`;
  }
  return JSON.stringify(ch);
}

/** The first character of `value` that a name may not hold, or null. */
function firstForbidden(value: string, extra: string[] = []): string | null {
  for (const ch of value) {
    if (ISON_WHITESPACE.test(ch) || extra.includes(ch)) return ch;
  }
  return null;
}

/** Reject a field name that cannot be written and read back unchanged. */
export function validateFieldName(name: string): void {
  const ch = firstForbidden(name, FIELD_FORBIDDEN_CHARS);
  if (ch !== null) {
    throw new ISONNameError(
      `field name ${JSON.stringify(name)} contains ${describeChar(ch)}, ` +
      `which has no unambiguous ISON encoding`
    );
  }
  if (name.startsWith("#")) {
    throw new ISONNameError(
      `field name ${JSON.stringify(name)} starts with '#', which begins a ` +
      `comment; '#' elsewhere in a name is fine`
    );
  }
  if (!name) {
    throw new ISONNameError("field name is empty");
  }
}

/** Reject a block header that cannot be written and read back unchanged. */
export function validateBlockName(kind: string, name: string): void {
  for (const [label, value] of [["kind", kind], ["name", name]] as const) {
    const ch = firstForbidden(value);
    if (ch !== null) {
      throw new ISONNameError(
        `block ${label} ${JSON.stringify(value)} contains ${describeChar(ch)}, ` +
        `which has no unambiguous ISON encoding`
      );
    }
    if (!value) {
      throw new ISONNameError(`block ${label} is empty`);
    }
  }
  // The header splits on the first '.', so a dot in the kind would move the
  // boundary and rename the block. A dot in the name survives.
  if (kind.includes(".")) {
    throw new ISONNameError(
      `block kind ${JSON.stringify(kind)} contains '.', which separates kind from name`
    );
  }
}

/**
 * Render a number in ISON's canonical numeric form.
 *
 * ISON has one integer-valued number: a float that happens to be integral
 * renders as an integer. TypeScript gets this for free -- 1.0 and 1 are the
 * same value here, which is precisely why the format defines it that way.
 *
 * Negative zero is the exception, and the only one. It is integral but has no
 * integer form, and `(-0).toString()` is "0", which silently discards a sign
 * JavaScript is perfectly capable of holding: `Object.is(-0, 0)` is false.
 * Emitting "-0.0" keeps it, and keeps these bytes identical to the other six
 * implementations.
 */
export function formatNumber(value: number, isFloat = false): string {
  if (Object.is(value, -0)) {
    return "-0.0";
  }
  const s = expandExponent(value.toString());
  if (isFloat && !s.includes(".")) {
    return s + ".0";
  }
  return s;
}

/**
 * Expand an exponent form ("1e+21", "8.95e-14") to plain decimal.
 *
 * No ISON reader takes an exponent as a number, so a float written that way
 * came back as a string. Number.prototype.toString already gives the shortest
 * digits that round-trip; this only moves the decimal point, so every port
 * writes the same bytes (ison-py does the same with repr()).
 */
function expandExponent(s: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (!m) return s;
  const [, sign, intPart, frac = "", exp] = m;
  const digits = intPart + frac;
  const point = intPart.length + parseInt(exp, 10);
  if (point <= 0) return `${sign}0.${"0".repeat(-point)}${digits}`;
  if (point >= digits.length) return `${sign}${digits}${"0".repeat(point - digits.length)}`;
  return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
}

/**
 * Fields whose value was parsed from float syntax.
 *
 * A JavaScript number cannot distinguish the float 1.0 from the integer 1 --
 * Object.is(1.0, 1) is true -- but the parser can: the token matched the float
 * pattern rather than the integer one. Discarding that made ISON corrupt data
 * in transport, turning a float sent by one system into an integer at the next,
 * silently. So it is kept.
 *
 * Stored as a non-enumerable Symbol property on the row object, so row.v is
 * still a plain number and Object.keys, JSON.stringify and spread are all
 * unaffected. It rides on the row's identity and survives the canonical sort.
 *
 * It records only what was parsed. A row built in code holds whatever
 * TypeScript holds: `{v: 1.0}` is an integer here, and is written as one.
 */
const FLOAT_FIELDS = Symbol("isonFloatFields");

export function markFloatField(row: Row, field: string): void {
  const holder = row as unknown as Record<symbol, Set<string> | undefined>;
  if (!holder[FLOAT_FIELDS]) {
    Object.defineProperty(row, FLOAT_FIELDS, {
      value: new Set<string>(), enumerable: false, writable: true, configurable: true,
    });
  }
  holder[FLOAT_FIELDS]!.add(field);
}

export function isFloatField(row: Row | undefined, field: string): boolean {
  if (!row) return false;
  const holder = row as unknown as Record<symbol, Set<string> | undefined>;
  return !!holder[FLOAT_FIELDS]?.has(field);
}

const FLOAT_TOKEN = /^-?\d+\.\d+$/;

/** Validate every name a block will emit. */
export function validateBlockNames(block: Block): void {
  validateBlockName(block.kind, block.name);
  for (const field of block.fields) {
    validateFieldName(field);
  }
}

// A reference emits as ':type:id' with no quoting. Every other value type
// passes through the quoting rules, so a string holding a space is quoted and
// survives; a reference has no such escape and the raw characters land in the
// row. Whitespace therefore splits the row into extra columns, and a newline
// ends it early - which truncates the reference silently.
//
// Each form rejects exactly what it cannot parse, and nothing more. That is
// what keeps the invariant that anything obtained by parsing can be written
// back.
//
//   ISON    whitespace only
//   ISONL   whitespace and '|', because ISONL ends the field at a pipe
//
// '|' is deliberately NOT rejected for ISON: ':p:a|b' parses there and reads
// back correctly, so refusing to write it would make a valid file readable but
// not writable.
//
// Other whitespace, as ISON_WHITESPACE defines it, is refused only at the
// edge of a part, in both forms. Every reader trims the line, so whitespace
// at the end of a reference that lands last on it is lost: ':a\u3000' reads
// back as ':a'. Only that one edge is ever reached by the trim, but every
// part's edges are refused, for one simple rule. This is the one place the
// invariant above gives way: ':a\u3000 x' parses, and its reference cannot
// be written back, because the canonical field order decides which
// reference lands last. Whitespace inside a part is never trimmed and stays
// legal.
const REFERENCE_FORBIDDEN_ISON = ["\t", "\n", "\r", " "];
export const REFERENCE_FORBIDDEN_ISONL = [...REFERENCE_FORBIDDEN_ISON, "|"];

/** Reject a reference that cannot be written and read back unchanged. */
export function validateReference(
  ref: Reference,
  forbidden: string[] = REFERENCE_FORBIDDEN_ISON
): void {
  for (const [label, value] of [["id", ref.id], ["type", ref.type]] as const) {
    if (value === null || value === undefined) continue;
    for (const ch of forbidden) {
      if (value.includes(ch)) {
        throw new ISONNameError(
          `reference ${label} ${JSON.stringify(value)} contains ${describeChar(ch)}; ` +
          `a reference is written as ':type:id' with no quoting, so it has no ` +
          `unambiguous ISON encoding`
        );
      }
    }
    const edges: Array<[string, string]> = [["starts", value.charAt(0)], ["ends", value.charAt(value.length - 1)]];
    for (const [edge, ch] of edges) {
      if (ch && ISON_WHITESPACE.test(ch)) {
        throw new ISONNameError(
          `reference ${label} ${JSON.stringify(value)} ${edge} with ${describeChar(ch)}; ` +
          `every reader trims the line, so whitespace at the edge of a reference part ` +
          `has no unambiguous ISON encoding`
        );
      }
    }
  }
  if (!ref.id) {
    throw new ISONNameError("reference id is empty");
  }
}

/**
 * A raw row token plus whether it appeared quoted in the source
 */
interface RowToken {
  token: string;
  wasQuoted: boolean;
}

/**
 * Return the leading tokens that are data: an unquoted token whose first
 * character is '#' begins an inline comment, discarding it and everything
 * after it. Quoted tokens are always data.
 */
function stripInlineComment(tokens: RowToken[]): RowToken[] {
  for (let i = 0; i < tokens.length; i++) {
    if (!tokens[i].wasQuoted && tokens[i].token.startsWith("#")) {
      return tokens.slice(0, i);
    }
  }
  return tokens;
}

/**
 * Reject rows with more values than fields instead of silently truncating
 */
function checkExtraTokens(tokens: RowToken[], fieldCount: number, line?: number): void {
  if (tokens.length <= fieldCount) return;
  throw new ISONSyntaxError(
    `Row has ${tokens.length} values but only ${fieldCount} fields ` +
    `(extra value: ${JSON.stringify(tokens[fieldCount].token)})`,
    line
  );
}

/**
 * What a reader does with an integer token outside ±(2^53−1), which a
 * JavaScript Number cannot hold exactly.
 *
 * - `"round"` (default): read it as a Number, rounding to the nearest double.
 *   This is the 1.x behaviour, and it is silent: `9007199254740993` and
 *   `9007199254740992` become the same value.
 * - `"error"`: throw an ISONSyntaxError naming the token and its line.
 * - `"bigint"`: return an exact BigInt. Integers inside the safe range are
 *   still plain Numbers, so only the values that need it change type.
 *
 * Floats, quoted strings and references are not affected in any mode. No
 * int64 limit is applied here: the parser's job is to not lose digits.
 */
export type LargeIntegers = "round" | "error" | "bigint";

export interface ParseOptions {
  /** How to read an integer token beyond ±(2^53−1) (default: "round") */
  largeIntegers?: LargeIntegers;
}

const SAFE_INTEGER_DIGITS = String(Number.MAX_SAFE_INTEGER).length;

const LARGE_INTEGER_MODES: readonly string[] = ["round", "error", "bigint"];

function resolveLargeIntegers(mode: LargeIntegers | undefined): LargeIntegers {
  if (mode === undefined) return "round";
  if (!LARGE_INTEGER_MODES.includes(mode)) {
    throw new ISONError(
      `invalid largeIntegers option ${JSON.stringify(mode)}; ` +
        `expected one of ${LARGE_INTEGER_MODES.map((m) => `"${m}"`).join(", ")}`
    );
  }
  return mode;
}

function isBeyondSafeInteger(token: string): boolean {
  const digits = token.startsWith("-") ? token.substring(1) : token;
  const trimmed = digits.replace(/^0+(?=\d)/, "");
  if (trimmed.length !== SAFE_INTEGER_DIGITS) return trimmed.length > SAFE_INTEGER_DIGITS;
  return trimmed > String(Number.MAX_SAFE_INTEGER);
}

/** Read an integer token (`/^-?\d+$/`) according to the chosen mode. */
function parseIntegerToken(token: string, mode: LargeIntegers, line?: number): number | bigint {
  if (mode !== "round" && isBeyondSafeInteger(token)) {
    if (mode === "bigint") return BigInt(token);
    throw new ISONSyntaxError(
      `integer ${token} is outside ±(2^53−1) and cannot be held exactly by a ` +
        `JavaScript Number; quote it as a string, or read with ` +
        `{ largeIntegers: "bigint" }`,
      line
    );
  }
  // An integer has no negative zero: "-0" is the integer 0, as in ison-py.
  // parseInt gives -0, which would then be written as the float "-0.0".
  const n = parseInt(token, 10);
  return n === 0 ? 0 : n;
}

class Parser {
  private pos = 0;
  private line = 1;
  private col = 1;

  constructor(
    private readonly text: string,
    largeIntegers: LargeIntegers = "round"
  ) {
    this.largeIntegers = resolveLargeIntegers(largeIntegers);
  }
  private readonly largeIntegers: LargeIntegers;

  parse(): Document {
    const doc = new Document();

    this.skipWhitespaceAndComments();

    while (this.pos < this.text.length) {
      const block = this.parseBlock();
      if (block) {
        doc.blocks.push(block);
      }
      this.skipWhitespaceAndComments();
    }

    return doc;
  }

  private parseBlock(): Block | null {
    // Parse block header: kind.name
    const headerLine = this.readLine();
    if (!headerLine || headerLine.startsWith("#")) {
      return null;
    }

    const dotIndex = headerLine.indexOf(".");
    if (dotIndex === -1) {
      throw new ISONSyntaxError(`Invalid block header: ${headerLine}`, this.line);
    }

    const kind = headerLine.substring(0, dotIndex).trim();
    const name = headerLine.substring(dotIndex + 1).trim();

    if (!kind || !name) {
      throw new ISONSyntaxError(`Invalid block header: ${headerLine}`, this.line);
    }

    const block = new Block(kind, name);

    // Parse field definitions
    this.skipEmptyLines();
    const fieldsLine = this.readLine();
    if (!fieldsLine) {
      return block;
    }

    const fieldTokens = this.tokenizeLine(fieldsLine);
    for (const token of fieldTokens) {
      const colonIndex = token.indexOf(":");
      if (colonIndex !== -1) {
        const fieldName = token.substring(0, colonIndex);
        const fieldType = token.substring(colonIndex + 1);
        block.fields.push(fieldName);
        block.fieldInfo.push({
          name: fieldName,
          type: fieldType,
          isComputed: fieldType === "computed"
        });
      } else {
        block.fields.push(token);
        block.fieldInfo.push({
          name: token,
          type: undefined,
          isComputed: false
        });
      }
    }

    // Parse data rows
    let inSummary = false;
    while (this.pos < this.text.length) {
      const line = this.peekLine();

      // Empty line or new block header = end of current block
      if (!line || this.looksLikeHeader(line)) {
        break;
      }

      this.readLine(); // consume the line

      // Skip comments
      if (line.startsWith("#")) {
        continue;
      }

      // Summary separator
      if (line.trim() === "---") {
        inSummary = true;
        continue;
      }

      const tokens = stripInlineComment(this.tokenizeRow(line));
      if (tokens.length === 0) {
        continue; // line held nothing but an inline comment
      }
      // readLine() has already moved past the row, so the row is the line before
      checkExtraTokens(tokens, block.fields.length, this.line - 1);

      const row: Row = {};
      for (let i = 0; i < block.fields.length; i++) {
        row[block.fields[i]] =
          i < tokens.length ? this.parseValue(tokens[i].token, tokens[i].wasQuoted) : null;
        // Remember that this cell came from float syntax; a number cannot
        // carry it and the writer needs it to emit "1.0".
        if (i < tokens.length && !tokens[i].wasQuoted &&
            FLOAT_TOKEN.test(tokens[i].token)) {
          markFloatField(row, block.fields[i]);
        }
      }

      if (inSummary) {
        block.summaryRows.push(row);
      } else {
        block.rows.push(row);
      }
    }

    return block;
  }

  private tokenizeLine(line: string): string[] {
    const tokens: string[] = [];
    let i = 0;

    // Remove inline comments
    const commentIndex = this.findCommentStart(line);
    if (commentIndex !== -1) {
      line = line.substring(0, commentIndex);
    }

    while (i < line.length) {
      // Skip whitespace
      while (i < line.length && (line[i] === " " || line[i] === "\t")) {
        i++;
      }

      if (i >= line.length) break;

      // Quoted string
      if (line[i] === '"') {
        const [token, newPos] = this.parseQuotedString(line, i);
        tokens.push(token);
        i = newPos;
      } else {
        // Unquoted token
        const start = i;
        while (i < line.length && line[i] !== " " && line[i] !== "\t") {
          i++;
        }
        tokens.push(line.substring(start, i));
      }
    }

    return tokens;
  }

  /**
   * Tokenize a data row, tracking whether each token was quoted. Unlike
   * tokenizeLine, no comment pre-stripping happens here: inline comments are
   * handled at the token level (see stripInlineComment) so that quoted
   * tokens containing '#' are never mistaken for comments.
   */
  private tokenizeRow(line: string): RowToken[] {
    const tokens: RowToken[] = [];
    let i = 0;

    while (i < line.length) {
      // Skip whitespace
      while (i < line.length && (line[i] === " " || line[i] === "\t")) {
        i++;
      }

      if (i >= line.length) break;

      if (line[i] === '"') {
        const [token, newPos] = this.parseQuotedString(line, i);
        tokens.push({ token, wasQuoted: true });
        i = newPos;
      } else {
        const start = i;
        while (i < line.length && line[i] !== " " && line[i] !== "\t") {
          i++;
        }
        tokens.push({ token: line.substring(start, i), wasQuoted: false });
      }
    }

    return tokens;
  }

  /**
   * A line ends the current block only when the entire line is a single
   * 'kind.name' token with both parts valid identifiers — a data token that
   * merely starts with 'word.' must not terminate the block.
   */
  private looksLikeHeader(line: string): boolean {
    if (/\s/.test(line) || !line.includes(".")) {
      return false;
    }
    const parts = line.split(".");
    if (parts.length !== 2) {
      return false;
    }
    const identifier = /^[a-zA-Z_][a-zA-Z0-9_-]*$/;
    return identifier.test(parts[0]) && identifier.test(parts[1]);
  }

  private findCommentStart(line: string): number {
    let inQuote = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"' && (i === 0 || line[i-1] !== '\\')) {
        inQuote = !inQuote;
      } else if (line[i] === '#' && !inQuote) {
        return i;
      }
    }
    return -1;
  }

  private parseQuotedString(line: string, start: number): [string, number] {
    let result = "";
    let i = start + 1; // skip opening quote

    while (i < line.length) {
      if (line[i] === "\\") {
        if (i + 1 < line.length) {
          const next = line[i + 1];
          switch (next) {
            case "n": result += "\n"; break;
            case "t": result += "\t"; break;
            case "r": result += "\r"; break;
            case "\\": result += "\\"; break;
            case '"': result += '"'; break;
            default: result += next;
          }
          i += 2;
        } else {
          result += "\\";
          i++;
        }
      } else if (line[i] === '"') {
        return [result, i + 1];
      } else {
        result += line[i];
        i++;
      }
    }

    throw new ISONSyntaxError("Unterminated string", this.line);
  }

  private parseValue(token: string, wasQuoted = false): Value {
    // Quoted tokens are always literal strings — never re-interpreted as
    // null/bool/number/reference (otherwise "123" could not round-trip)
    if (wasQuoted) {
      return token;
    }

    // Null
    if (token === "null" || token === "~") {
      return null;
    }

    // Boolean
    if (token === "true") return true;
    if (token === "false") return false;

    // Reference
    if (token.startsWith(":")) {
      return this.parseReference(token);
    }

    // Number
    if (/^-?\d+$/.test(token)) {
      // readLine() has already moved past the row, so the row is the line before
      return parseIntegerToken(token, this.largeIntegers, this.line - 1);
    }
    if (/^-?\d+\.\d+$/.test(token)) {
      return parseFloat(token);
    }

    // String
    return token;
  }

  private parseReference(token: string): Reference {
    const parts = token.substring(1).split(":");
    if (parts.length === 1) {
      return new Reference(parts[0]);
    } else if (parts.length === 2) {
      return new Reference(parts[1], parts[0]);
    }
    throw new ISONSyntaxError(`Invalid reference: ${token}`, this.line);
  }

  private readLine(): string | null {
    if (this.pos >= this.text.length) return null;

    const start = this.pos;
    while (this.pos < this.text.length && this.text[this.pos] !== "\n") {
      this.pos++;
    }

    const line = this.text.substring(start, this.pos);

    if (this.pos < this.text.length) {
      this.pos++; // skip newline
    }
    this.line++;

    return line.trim();
  }

  private peekLine(): string | null {
    const savedPos = this.pos;
    const savedLine = this.line;
    const result = this.readLine();
    this.pos = savedPos;
    this.line = savedLine;
    return result;
  }

  private skipWhitespaceAndComments(): void {
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
        if (ch === "\n") this.line++;
        this.pos++;
      } else if (ch === "#") {
        // Skip comment line
        while (this.pos < this.text.length && this.text[this.pos] !== "\n") {
          this.pos++;
        }
      } else {
        break;
      }
    }
  }

  private skipEmptyLines(): void {
    while (this.pos < this.text.length) {
      const ch = this.text[this.pos];
      if (ch === " " || ch === "\t" || ch === "\r") {
        this.pos++;
      } else if (ch === "\n") {
        this.pos++;
        this.line++;
      } else if (ch === "#") {
        while (this.pos < this.text.length && this.text[this.pos] !== "\n") {
          this.pos++;
        }
      } else {
        break;
      }
    }
  }
}

// =============================================================================
// Serializer
// =============================================================================

/**
 * Ordinal (code-unit) string comparison.
 *
 * Canonical form must order keys by code unit, never by locale. String.prototype
 * .localeCompare is culture-aware and treats punctuation as ignorable, so it
 * orders "co_op" before "co-op" while every other ISON implementation orders
 * "co-op" first. It is also locale-dependent, so the same input can produce
 * different bytes on different machines. Both break ISONCS byte-identity.
 */
function compareOrdinal(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Sort fields for canonical form: 'id' first, then by UTF-8 byte order.
 *
 * Canonical form must be independent of the order a parser happened to
 * discover fields in, because hash-table iteration is unspecified (Rust
 * HashMap, Go map, C# Dictionary).
 *
 * TypeScript strings are UTF-16 internally, so the comparison must run over
 * the UTF-8 encoding. Comparing strings directly compares UTF-16 code units
 * and reverses non-BMP field names: "Ａfield" (U+FF21) encodes to EF BF A1 and
 * must precede "😀field" (U+1F600) which encodes to F0 9F 98 80, yet in UTF-16
 * the emoji's leading surrogate D83D sorts before FF21.
 */
function sortFieldsCanonical(fields: string[]): string[] {
  const encoder = new TextEncoder();
  const idFields = fields.filter(f => f === 'id');
  const otherFields = fields.filter(f => f !== 'id');

  const sortedOthers = otherFields.slice().sort((a, b) => {
    const ab = encoder.encode(a);
    const bb = encoder.encode(b);
    const min = Math.min(ab.length, bb.length);
    for (let i = 0; i < min; i++) {
      if (ab[i] !== bb[i]) return ab[i] - bb[i];
    }
    return ab.length - bb.length;
  });

  return [...idFields, ...sortedOthers];
}

/**
 * Build a field header for the given field order, preserving type annotations.
 */
function fieldsHeader(block: Block, fieldNames: string[]): string {
  if (!block.fieldInfo || block.fieldInfo.length === 0) {
    return fieldNames.join(' ');
  }
  return fieldNames
    .map(name => {
      const fi = block.fieldInfo.find(f => f.name === name);
      return fi && fi.type ? `${fi.name}:${fi.type}` : name;
    })
    .join(' ');
}

/**
 * Sort rows on the full canonical field tuple; null values sort last at every
 * position.
 *
 * Keying on the first column alone leaves ties resolved by input order, so the
 * same logical data serializes to different bytes depending on how the rows
 * were built -- which defeats content addressing and prefix stability.
 *
 * Values compare as UTF-8 bytes, matching sortFieldsCanonical. TypeScript
 * string comparison is UTF-16 code units, which orders astral characters
 * differently: "Ａ" (U+FF21) encodes to EF BF A1 and must precede "😀"
 * (U+1F600) at F0 9F 98 80, but in UTF-16 the emoji's lead surrogate D83D
 * sorts below FF21.
 */
function sortRowsCanonical(rows: Row[], sortedFields: string[]): Row[] {
  if (!rows || rows.length === 0 || !sortedFields || sortedFields.length === 0) {
    return rows;
  }

  const encoder = new TextEncoder();

  const compareBytes = (a: Uint8Array, b: Uint8Array): number => {
    const min = Math.min(a.length, b.length);
    for (let i = 0; i < min; i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return a.length - b.length;
  };

  return [...rows].sort((rowA, rowB) => {
    for (const field of sortedFields) {
      const va = rowA[field];
      const vb = rowB[field];
      const aNull = va === null || va === undefined;
      const bNull = vb === null || vb === undefined;
      if (aNull && bNull) continue;
      if (aNull) return 1;
      if (bNull) return -1;

      const cmp = compareBytes(encoder.encode(String(va)), encoder.encode(String(vb)));
      if (cmp !== 0) return cmp;
    }
    return 0;
  });
}

class Serializer {
  constructor(
    private readonly alignColumns: boolean = false,
    private readonly delimiter: string = ' '
  ) {}

  serialize(doc: Document): string {
    const parts: string[] = [];

    for (const block of doc.blocks) {
      parts.push(this.serializeBlock(block));
    }

    return parts.join("\n\n");
  }

  private serializeBlock(block: Block): string {
    validateBlockNames(block);

    const lines: string[] = [];

    // Header
    lines.push(`${block.kind}.${block.name}`);

    // Fields with types
    const fieldDefs = block.fieldInfo.map(fi => {
      if (fi.type) {
        return `${fi.name}:${fi.type}`;
      }
      return fi.name;
    });
    lines.push(fieldDefs.join(this.delimiter));

    // Calculate column widths for alignment
    const widths = this.alignColumns ? this.calculateWidths(block) : [];

    // Data rows
    for (const row of block.rows) {
      lines.push(this.serializeRow(row, block.fields, widths));
    }

    // Summary separator and rows
    if (block.summaryRows.length > 0) {
      lines.push("---");
      for (const row of block.summaryRows) {
        lines.push(this.serializeRow(row, block.fields, widths));
      }
    }

    return lines.join("\n");
  }

  private calculateWidths(block: Block): number[] {
    const widths: number[] = block.fields.map(f => f.length);

    for (const row of [...block.rows, ...block.summaryRows]) {
      for (let i = 0; i < block.fields.length; i++) {
        const value = row[block.fields[i]];
        const str = this.serializeValue(value, isFloatField(row, block.fields[i]));
        widths[i] = Math.max(widths[i], str.length);
      }
    }

    return widths;
  }

  private serializeRow(row: Row, fields: string[], widths: number[]): string {
    const values: string[] = [];

    for (let i = 0; i < fields.length; i++) {
      let str = this.serializeValue(row[fields[i]], isFloatField(row, fields[i]));
      if (this.alignColumns && widths.length > 0 && i < fields.length - 1) {
        str = str.padEnd(widths[i]);
      }
      values.push(str);
    }

    return values.join(this.delimiter);
  }

  private serializeValue(value: Value, isFloat = false): string {
    if (value === null || value === undefined) {
      return "null";
    }
    if (typeof value === "boolean") {
      return value ? "true" : "false";
    }
    if (typeof value === "number") {
      return formatNumber(value, isFloat);
    }
    if (typeof value === "bigint") {
      return value.toString();
    }
    if (value instanceof Reference) {
      validateReference(value);
      return value.toIson();
    }
    // String
    return this.serializeString(value);
  }

  private serializeString(s: string): string {
    if (s === "") {
      return '""';
    }

    // Check if quoting is needed. '\r' and '\\' would be emitted raw and
    // corrupt on re-parse; a leading '#' would turn the token into an inline
    // comment and silently lose data; a bare 'kind.name' lookalike would be
    // mistaken for a block header on re-parse and end the block early.
    const needsQuotes =
      this.looksLikeBlockHeader(s) ||
      looksLikeSummarySeparator(s) ||
      ISON_WHITESPACE.test(s) ||
      s.includes('"') ||
      s.includes("\\") ||
      s.startsWith("#") ||
      s === "true" ||
      s === "false" ||
      s === "null" ||
      s === "~" ||
      s.startsWith(":") ||
      looksLikeNumber(s);

    if (!needsQuotes) {
      return s;
    }

    // Escape and quote
    let escaped = s
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\n/g, "\\n")
      .replace(/\t/g, "\\t")
      .replace(/\r/g, "\\r");

    return `"${escaped}"`;
  }

  /**
   * A bare token shaped like a block header — exactly one '.', both halves
   * valid identifiers (e.g. 'a.true', 'object.config') — would be re-parsed
   * as the start of a new block, so it must be quoted to stay data.
   */
  private looksLikeBlockHeader(s: string): boolean {
    return /^[a-zA-Z_][a-zA-Z0-9_-]*\.[a-zA-Z_][a-zA-Z0-9_-]*$/.test(s);
  }

  /**
   * Serialize a Document to canonical ISON string.
   * Blocks are sorted ordinal-string by kind.name, rows within each block
   * are sorted ordinal-string by the first column value, using single-space
   * delimiter and no alignment.
   */
  serializeCanonical(doc: Document): string {
    const parts: string[] = [];

    // Sort blocks ordinal-string by key (kind.name)
    const sortedBlocks = [...doc.blocks].sort((a, b) => {
      const keyA = `${a.kind}.${a.name}`;
      const keyB = `${b.kind}.${b.name}`;
      return compareOrdinal(keyA, keyB);
    });

    for (const block of sortedBlocks) {
      parts.push(this.serializeBlockCanonical(block));
    }

    return parts.join("\n\n");
  }

  private serializeBlockCanonical(block: Block): string {
    validateBlockNames(block);

    const lines: string[] = [];

    // Header
    lines.push(`${block.kind}.${block.name}`);

    // Canonical field order: 'id' first, then by UTF-8 byte order
    const sortedFields = sortFieldsCanonical(block.fields);
    lines.push(fieldsHeader(block, sortedFields));

    // Sort rows ordinal-string by the first *canonical* column. Using the
    // input order here would make row order depend on field order.
    const sortedRows = sortRowsCanonical(block.rows, sortedFields);

    // Data rows (single-space delimiter, no alignment)
    for (const row of sortedRows) {
      const values: string[] = [];
      for (const field of sortedFields) {
        const value = row[field];
        values.push(this.serializeValue(value, isFloatField(row, field)));
      }
      lines.push(values.join(' ').trimEnd());
    }

    // Summary separator and rows (if present)
    if (block.summaryRows.length > 0) {
      lines.push('---');
      for (const row of block.summaryRows) {
        const values: string[] = [];
        for (const field of block.fields) {
          const value = row[field];
          values.push(this.serializeValue(value, isFloatField(row, field)));
        }
        lines.push(values.join(' ').trimEnd());
      }
    }

    return lines.join("\n");
  }

  private sortRowsByKey(block: Block): Row[] {
    if (!block.rows || block.rows.length === 0 || !block.fields || block.fields.length === 0) {
      return block.rows;
    }

    const keyField = block.fields[0];

    return [...block.rows].sort((a, b) => {
      const keyA = a[keyField];
      const keyB = b[keyField];

      // Rows with null key sort to the end
      if (keyA === null || keyA === undefined) {
        if (keyB === null || keyB === undefined) return 0;
        return 1;
      }
      if (keyB === null || keyB === undefined) {
        return -1;
      }

      // Ordinal (lexicographic) string comparison
      const strA = String(keyA);
      const strB = String(keyB);
      return compareOrdinal(strA, strB);
    });
  }
}

// =============================================================================
// ISONL Parser/Serializer
// =============================================================================

class ISONLParser {
  private readonly largeIntegers: LargeIntegers;

  constructor(largeIntegers: LargeIntegers = "round") {
    this.largeIntegers = resolveLargeIntegers(largeIntegers);
  }

  parse(text: string): Document {
    const doc = new Document();
    const blockMap = new Map<string, Block>();
    let lineNum = 0;

    for (const line of text.split("\n")) {
      lineNum++;
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;

      const parts = this.splitByPipe(trimmed);
      if (parts.length !== 3) {
        throw new ISONSyntaxError(`Invalid ISONL line: ${line}`);
      }

      const [header, fieldsPart, valuesPart] = parts;
      const dotIndex = header.indexOf(".");
      if (dotIndex === -1) {
        throw new ISONSyntaxError(`Invalid ISONL header: ${header}`);
      }

      const kind = header.substring(0, dotIndex);
      const name = header.substring(dotIndex + 1);
      const key = `${kind}.${name}`;

      let block = blockMap.get(key);
      if (!block) {
        block = new Block(kind, name);
        const fields = fieldsPart.trim().split(/\s+/);
        for (const f of fields) {
          const colonIdx = f.indexOf(":");
          if (colonIdx !== -1) {
            const fieldName = f.substring(0, colonIdx);
            const fieldType = f.substring(colonIdx + 1);
            block.fields.push(fieldName);
            block.fieldInfo.push({ name: fieldName, type: fieldType, isComputed: fieldType === "computed" });
          } else {
            block.fields.push(f);
            block.fieldInfo.push({ name: f, type: undefined, isComputed: false });
          }
        }
        blockMap.set(key, block);
        doc.blocks.push(block);
      }

      // Parse values: drop inline comments (unquoted leading-'#' tokens),
      // then reject rows with more values than fields
      const values = stripInlineComment(this.tokenizeValues(valuesPart));
      checkExtraTokens(values, block.fields.length, lineNum);

      const row: Row = {};
      for (let i = 0; i < block.fields.length; i++) {
        row[block.fields[i]] =
          i < values.length ? this.parseValue(values[i].token, values[i].wasQuoted, lineNum) : null;
        // Remember that this cell came from float syntax; a number cannot
        // carry it and the writer needs it to emit "1.0".
        if (i < values.length && !values[i].wasQuoted &&
            FLOAT_TOKEN.test(values[i].token)) {
          markFloatField(row, block.fields[i]);
        }
      }
      block.rows.push(row);
    }

    return doc;
  }

  /**
   * Split an ISONL line on unquoted pipes.
   *
   * Quote-aware AND escape-aware: while inside quotes a backslash consumes
   * the following character as an escape pair, so a value ending in an
   * escaped backslash ("foo\\") cannot desync the quote tracking and let a
   * later '|' split the line in the wrong place.
   */
  private splitByPipe(line: string): string[] {
    const sections: string[] = [];
    let current = "";
    let inQuotes = false;
    let i = 0;

    while (i < line.length) {
      const char = line[i];

      if (inQuotes && char === "\\" && i + 1 < line.length) {
        // Consume the escape pair (both characters) so the next char is
        // never mistaken for a closing quote
        current += char + line[i + 1];
        i += 2;
        continue;
      }

      if (char === '"') {
        inQuotes = !inQuotes;
        current += char;
      } else if (char === "|" && !inQuotes) {
        sections.push(current.trim());
        current = "";
      } else {
        current += char;
      }

      i++;
    }

    // Add the last section
    sections.push(current.trim());

    return sections;
  }

  private tokenizeValues(line: string): Array<{ token: string; wasQuoted: boolean }> {
    const tokens: Array<{ token: string; wasQuoted: boolean }> = [];
    let i = 0;

    while (i < line.length) {
      while (i < line.length && (line[i] === " " || line[i] === "\t")) i++;
      if (i >= line.length) break;

      if (line[i] === '"') {
        let result = "";
        i++;
        while (i < line.length && line[i] !== '"') {
          if (line[i] === "\\" && i + 1 < line.length) {
            const next = line[i + 1];
            switch (next) {
              case "n": result += "\n"; break;
              case "t": result += "\t"; break;
              case "r": result += "\r"; break;
              case "\\": result += "\\"; break;
              case '"': result += '"'; break;
              case "|": result += "|"; break;
              default: result += next;
            }
            i += 2;
          } else {
            result += line[i++];
          }
        }
        i++; // skip closing quote
        tokens.push({ token: result, wasQuoted: true });
      } else {
        const start = i;
        while (i < line.length && line[i] !== " " && line[i] !== "\t") i++;
        tokens.push({ token: line.substring(start, i), wasQuoted: false });
      }
    }

    return tokens;
  }

  private parseValue(token: string, wasQuoted: boolean, line: number): Value {
    // Quoted tokens are always literal strings — never re-interpreted as
    // null/bool/number/reference (otherwise "123" could not round-trip)
    if (wasQuoted) return token;
    if (token === "null" || token === "~") return null;
    if (token === "true") return true;
    if (token === "false") return false;
    if (token.startsWith(":")) {
      const parts = token.substring(1).split(":");
      if (parts.length === 1) return new Reference(parts[0]);
      return new Reference(parts[1], parts[0]);
    }
    if (/^-?\d+$/.test(token)) return parseIntegerToken(token, this.largeIntegers, line);
    if (/^-?\d+\.\d+$/.test(token)) return parseFloat(token);
    return token;
  }
}

class ISONLSerializer {
  // Characters that would corrupt the line structure if they appeared raw
  // in the envelope (kind, name, or field names): pipe, quote, backslash,
  // space, tab, newline, carriage return
  private static readonly ENVELOPE_FORBIDDEN = /[|"\\ \t\n\r]/;

  /**
   * Reject kind/name/fields that cannot survive an ISONL round-trip
   */
  private validateEnvelope(block: Block): void {
    // The shared ISON name rules apply here too - a name unwritable in ISON is
    // unwritable in ISONL. ISONL then adds two of its own, for different
    // reasons: the quote, which it genuinely cannot parse in an envelope, and
    // the backslash, which it CAN parse but which is kept out of the raw
    // envelope as a deliberate guard - it is the escape character inside
    // values. See ISONCS.md, 'Where ISONL is stricter'.
    validateBlockNames(block);

    const parts: Array<[string, string]> = [["kind", block.kind], ["name", block.name]];
    for (const [label, value] of parts) {
      if (!value) {
        throw new ISONSyntaxError(`ISONL block ${label} must be non-empty`);
      }
      if (ISONLSerializer.ENVELOPE_FORBIDDEN.test(value)) {
        throw new ISONSyntaxError(
          `ISONL block ${label} '${value}' contains characters that cannot be serialized (pipe, quote, backslash, or whitespace)`
        );
      }
    }
    if (block.kind.includes(".")) {
      throw new ISONSyntaxError(`ISONL block kind '${block.kind}' must not contain '.'`);
    }
    if (block.kind.startsWith("#")) {
      throw new ISONSyntaxError(`ISONL block kind '${block.kind}' must not start with '#'`);
    }
    for (const field of block.fields) {
      if (!field) {
        throw new ISONSyntaxError("ISONL field names must be non-empty");
      }
      if (ISONLSerializer.ENVELOPE_FORBIDDEN.test(field)) {
        throw new ISONSyntaxError(
          `ISONL field name '${field}' contains characters that cannot be serialized (pipe, quote, backslash, or whitespace)`
        );
      }
    }
  }

  serialize(doc: Document): string {
    const lines: string[] = [];

    for (const block of doc.blocks) {
      this.validateEnvelope(block);
      const header = `${block.kind}.${block.name}`;
      const fields = block.fieldInfo.map(fi => fi.type ? `${fi.name}:${fi.type}` : fi.name).join(" ");

      for (const row of block.rows) {
        const values = block.fields.map(f => this.serializeValue(row[f], isFloatField(row, f))).join(" ");
        lines.push(`${header}|${fields}|${values}`);
      }
    }

    return lines.join("\n");
  }

  private serializeValue(value: Value, isFloat = false): string {
    if (value === null || value === undefined) return "null";
    if (typeof value === "boolean") return value ? "true" : "false";
    if (typeof value === "number") return formatNumber(value, isFloat);
    if (typeof value === "bigint") return value.toString();
    if (value instanceof Reference) {
      validateReference(value, REFERENCE_FORBIDDEN_ISONL);
      return value.toIson();
    }
    return this.quoteIfNeeded(value);
  }

  private quoteIfNeeded(s: string): string {
    if (s === "") return '""';

    const needsQuotes =
      ISON_WHITESPACE.test(s) ||
      s.includes("|") ||
      s.includes('"') ||
      s.includes("\\") ||
      s.startsWith("#") ||
      s === "true" ||
      s === "false" ||
      s === "null" ||
      s === "~" ||
      s.startsWith(":") ||
      looksLikeNumber(s);

    if (!needsQuotes) return s;

    const escaped = s
      .replace(/\\/g, "\\\\")
      .replace(/"/g, '\\"')
      .replace(/\n/g, "\\n")
      .replace(/\t/g, "\\t")
      .replace(/\r/g, "\\r")
      .replace(/\|/g, "\\|");
    return `"${escaped}"`;
  }

  /**
   * Serialize a Document to canonical ISONL string.
   * Blocks are sorted ordinal-string by kind.name, rows within each block
   * are sorted ordinal-string by the first column value, producing byte-identical
   * output across implementations for the same logical data.
   */
  serializeCanonical(doc: Document): string {
    const lines: string[] = [];

    // Sort blocks ordinal-string by key (kind.name)
    const sortedBlocks = [...doc.blocks].sort((a, b) => {
      const keyA = `${a.kind}.${a.name}`;
      const keyB = `${b.kind}.${b.name}`;
      return compareOrdinal(keyA, keyB);
    });

    for (const block of sortedBlocks) {
      this.validateEnvelope(block);
      const header = `${block.kind}.${block.name}`;

      // Canonical form normalizes field order here too, exactly as canonical
      // ISON does.
      const sortedFields = sortFieldsCanonical(block.fields);
      const fieldsStr = fieldsHeader(block, sortedFields);

      // Sort rows ordinal-string by the first canonical column
      const sortedRows = sortRowsCanonical(block.rows, sortedFields);

      for (const row of sortedRows) {
        const values = sortedFields.map(f => this.serializeValue(row[f], isFloatField(row, f))).join(" ");
        lines.push(`${header}|${fieldsStr}|${values}`);
      }
    }

    return lines.join("\n");
  }

  private sortRowsByKey(block: Block): Row[] {
    if (!block.rows || block.rows.length === 0 || !block.fields || block.fields.length === 0) {
      return block.rows;
    }

    const keyField = block.fields[0];

    return [...block.rows].sort((a, b) => {
      const keyA = a[keyField];
      const keyB = b[keyField];

      // Rows with null key sort to the end
      if (keyA === null || keyA === undefined) {
        if (keyB === null || keyB === undefined) return 0;
        return 1;
      }
      if (keyB === null || keyB === undefined) {
        return -1;
      }

      // Ordinal (lexicographic) string comparison
      const strA = String(keyA);
      const strB = String(keyB);
      return compareOrdinal(strA, strB);
    });
  }
}

// =============================================================================
// Public API
// =============================================================================

/**
 * Parse an ISON string into a Document
 */
export function parse(text: string, options: ParseOptions = {}): Document {
  return new Parser(text, options.largeIntegers).parse();
}

/**
 * Parse an ISON string into a Document (alias for parse)
 */
export function loads(text: string, options: ParseOptions = {}): Document {
  return parse(text, options);
}

/**
 * Options for serialization
 */
export interface DumpsOptions {
  /** Whether to align columns with padding (default: false) */
  alignColumns?: boolean;
  /** Column delimiter (default: ' ') */
  delimiter?: string;
}

/**
 * Serialize a Document to an ISON string
 */
export function dumps(doc: Document, options: DumpsOptions | boolean = {}): string {
  // Handle legacy boolean parameter for backwards compatibility
  if (typeof options === 'boolean') {
    return new Serializer(options, ' ').serialize(doc);
  }
  const { alignColumns = false, delimiter = ' ' } = options;
  return new Serializer(alignColumns, delimiter).serialize(doc);
}

/**
 * Parse an ISONL string into a Document
 */
export function loadsIsonl(text: string, options: ParseOptions = {}): Document {
  return new ISONLParser(options.largeIntegers).parse(text);
}

/**
 * Serialize a Document to an ISONL string
 */
export function dumpsIsonl(doc: Document): string {
  return new ISONLSerializer().serialize(doc);
}

/**
 * Serialize a Document to canonical ISON string.
 * Canonical form produces byte-identical output across all implementations
 * for the same logical data. Blocks are sorted ordinal-string by key (kind.name),
 * rows within each block are sorted ordinal-string by the first column value,
 * using single-space delimiter and no alignment.
 */
export function dumpsCanonical(doc: Document): string {
  return new Serializer(false, ' ').serializeCanonical(doc);
}

/**
 * Serialize a Document to canonical ISONL string.
 * Canonical form produces byte-identical output across all implementations
 * for the same logical data. Blocks and rows are sorted ordinal-string.
 */
export function dumpsCanonicalIsonl(doc: Document): string {
  return new ISONLSerializer().serializeCanonical(doc);
}

/**
 * Convert ISON text to ISONL text
 */
export function isonToIsonl(isonText: string): string {
  const doc = parse(isonText);
  return dumpsIsonl(doc);
}

/**
 * Convert ISONL text to ISON text
 */
export function isonlToIson(isonlText: string): string {
  const doc = loadsIsonl(isonlText);
  return dumps(doc);
}

/**
 * Reorder fields for optimal LLM comprehension
 * Priority: id first, then name/title/label, then data fields, then *_id references
 */
function smartOrderFields(fields: string[]): string[] {
  const idFields: string[] = [];
  const nameFields: string[] = [];
  const refFields: string[] = [];
  const otherFields: string[] = [];

  const priorityNames = new Set(['name', 'title', 'label', 'description', 'display_name', 'full_name']);

  for (const field of fields) {
    const lowerField = field.toLowerCase();
    if (lowerField === 'id') {
      idFields.push(field);
    } else if (priorityNames.has(lowerField)) {
      nameFields.push(field);
    } else if (lowerField.endsWith('_id') && lowerField !== 'id') {
      refFields.push(field);
    } else {
      otherFields.push(field);
    }
  }

  return [...idFields, ...nameFields, ...otherFields, ...refFields];
}

/**
 * Options for fromDict
 */
export interface FromDictOptions {
  /** Block kind (default: 'table') */
  kind?: string;
  /** Auto-detect and convert foreign keys to References (default: false) */
  autoRefs?: boolean;
  /** Reorder columns for optimal LLM comprehension (default: false) */
  smartOrder?: boolean;
  /** Flatten nested objects into separate tables (default: true) */
  flatten?: boolean;
}

/**
 * Create a Document from a plain JavaScript object with recursive flattening
 */
export function fromDict(
  data: Record<string, any>,
  options: FromDictOptions | string = {}
): Document {
  // Handle legacy string parameter for backwards compatibility
  const opts: FromDictOptions = typeof options === 'string'
    ? { kind: options }
    : options;

  const { kind = 'table', autoRefs = false, smartOrder = false, flatten = true } = opts;
  const doc = new Document();
  const extraBlocks: Block[] = [];
  let refCounter = 1;

  // Helper: Check if value is a nested object (not array, not null)
  const isNestedObject = (val: any): boolean => {
    return val !== null && typeof val === 'object' && !Array.isArray(val);
  };

  // Helper: Check if value is an array of objects
  const isArrayOfObjects = (val: any): boolean => {
    return Array.isArray(val) && val.length > 0 && typeof val[0] === 'object' && val[0] !== null && !Array.isArray(val[0]);
  };

  // Helper: Check if value is an array of primitives
  const isArrayOfPrimitives = (val: any): boolean => {
    return Array.isArray(val) && (val.length === 0 || typeof val[0] !== 'object');
  };

  // Helper: Check if value is an array of arrays
  const isArrayOfArrays = (val: any): boolean => {
    return Array.isArray(val) && val.length > 0 && Array.isArray(val[0]);
  };

  // Helper: Add or update an extra block
  const addToExtraBlock = (blockName: string, blockKind: string, fields: string[], row: Row) => {
    let existingBlock = extraBlocks.find(b => b.name === blockName);
    if (existingBlock) {
      // Add new fields if they don't exist
      for (const k of fields) {
        if (!existingBlock.fields.includes(k)) {
          existingBlock.fields.push(k);
          existingBlock.fieldInfo.push({ name: k, type: undefined, isComputed: false });
        }
      }
      existingBlock.rows.push(row);
    } else {
      const block = new Block(blockKind, blockName);
      block.fields = [...fields];
      block.fieldInfo = fields.map(f => ({ name: f, type: undefined, isComputed: false }));
      block.rows.push(row);
      extraBlocks.push(block);
    }
  };

  // Helper: Recursively flatten nested structures
  const flattenValue = (key: string, value: any, parentName: string, rowId: any, parentRef: Reference): { skip: boolean; value?: any } => {
    const nestedName = `${parentName}_${key}`;

    if (isNestedObject(value)) {
      // Nested object - create separate block and recurse
      const nestedRow: Row = {};
      nestedRow[`${parentName}_id`] = parentRef;

      const nestedFields = [`${parentName}_id`];

      for (const [nk, nv] of Object.entries(value)) {
        if (isNestedObject(nv) || isArrayOfObjects(nv) || isArrayOfPrimitives(nv)) {
          // Recurse for deeper nesting
          flattenValue(nk, nv, nestedName, rowId, parentRef);
        } else {
          nestedRow[nk] = nv as Value;
          nestedFields.push(nk);
        }
      }

      // Only add if there are fields beyond the reference
      if (Object.keys(nestedRow).length > 1) {
        addToExtraBlock(nestedName, 'table', nestedFields, nestedRow);
      }

      return { skip: true };

    } else if (isArrayOfObjects(value)) {
      // Array of objects - create separate table
      for (const item of value) {
        const nestedRow: Row = {};
        nestedRow[`${parentName}_id`] = parentRef;
        const nestedFields = [`${parentName}_id`];

        for (const [nk, nv] of Object.entries(item)) {
          if (isNestedObject(nv) || isArrayOfObjects(nv) || isArrayOfPrimitives(nv)) {
            // Recurse for deeper nesting
            flattenValue(nk, nv, nestedName, rowId, parentRef);
          } else {
            nestedRow[nk] = nv as Value;
            if (!nestedFields.includes(nk)) nestedFields.push(nk);
          }
        }

        if (Object.keys(nestedRow).length > 1) {
          addToExtraBlock(nestedName, 'table', nestedFields, nestedRow);
        }
      }

      return { skip: true };

    } else if (isArrayOfPrimitives(value) && value.length > 0) {
      // Array of primitives - create separate table with value column
      for (const item of value) {
        const nestedRow: Row = {};
        nestedRow[`${parentName}_id`] = parentRef;
        nestedRow['value'] = item;
        addToExtraBlock(nestedName, 'table', [`${parentName}_id`, 'value'], nestedRow);
      }

      return { skip: true };
    }

    // Not a nested structure - keep the value
    return { skip: false, value: value };
  };

  // Helper: Flatten a row, extracting nested structures
  const flattenRow = (row: any, parentName: string, rowId: any): Row => {
    const flatRow: Row = {};
    const parentRef = new Reference(String(rowId));

    for (const [key, value] of Object.entries(row)) {
      if (flatten && (isNestedObject(value) || isArrayOfObjects(value) || isArrayOfPrimitives(value))) {
        const result = flattenValue(key, value, parentName, rowId, parentRef);
        if (!result.skip) {
          flatRow[key] = result.value;
        }
        // Skip - field is flattened to separate table
      } else if (value === null || value === undefined) {
        flatRow[key] = null;
      } else {
        flatRow[key] = value as Value;
      }
    }

    return flatRow;
  };

  // Process main data
  for (const [name, content] of Object.entries(data)) {
    let blockKind: string;
    let fields: string[];
    let rows: Row[];

    if (Array.isArray(content)) {
      if (isArrayOfArrays(content)) {
        // Array of arrays - create table with generated column names
        const maxCols = Math.max(...content.map(row => row.length));

        // Generate column names: col1, col2, col3...
        fields = Array.from({ length: maxCols }, (_, i) => `col${i + 1}`);
        rows = content.map(row => {
          const obj: Row = {};
          fields.forEach((f, i) => obj[f] = row[i] !== undefined ? row[i] : null);
          return obj;
        });
        blockKind = 'table';

      } else if (content.length > 0 && typeof content[0] === 'object' && content[0] !== null) {
        // Table: array of objects
        const fieldSet = new Set<string>();
        const processedRows: Row[] = [];

        for (let i = 0; i < content.length; i++) {
          const item = content[i];
          if (typeof item === 'object' && item !== null) {
            // Determine row ID
            const rowId = item.id !== undefined ? item.id : refCounter++;

            // Flatten the row
            const flatRow = flattenRow(item, name, rowId);

            for (const key of Object.keys(flatRow)) {
              fieldSet.add(key);
            }
            processedRows.push(flatRow);
          }
        }

        fields = Array.from(fieldSet);
        rows = processedRows;
        blockKind = 'table';

      } else if (content.length > 0) {
        // Array of primitives - create a simple table
        fields = ['value'];
        rows = content.map(v => ({ value: v }));
        blockKind = 'table';
      } else {
        continue;
      }
    } else if (typeof content === 'object' && content !== null) {
      // Object: key-value pairs
      const rowId = content.id !== undefined ? content.id : name;
      const flatRow = flattenRow(content, name, rowId);
      fields = Object.keys(flatRow);
      rows = [flatRow];
      blockKind = 'object';
    } else {
      // Skip primitives at top level
      continue;
    }

    // Apply smart ordering if enabled
    if (smartOrder) {
      fields = smartOrderFields(fields);
    }

    if (fields.length > 0 && rows.length > 0) {
      const block = new Block(blockKind, name);
      block.fields = fields;
      block.fieldInfo = fields.map(f => ({ name: f, type: undefined, isComputed: false }));
      block.rows = rows;
      doc.blocks.push(block);
    }
  }

  // Add extra blocks from flattened nested structures
  for (const block of extraBlocks) {
    doc.blocks.push(block);
  }

  return doc;
}

// Type guards
export function isNull(value: Value): value is null {
  return value === null;
}

export function isBool(value: Value): value is boolean {
  return typeof value === "boolean";
}

export function isInt(value: Value): value is number | bigint {
  return typeof value === "bigint" || (typeof value === "number" && Number.isInteger(value));
}

export function isFloat(value: Value): value is number {
  return typeof value === "number";
}

export function isString(value: Value): value is string {
  return typeof value === "string";
}

export function isReference(value: Value): value is Reference {
  return value instanceof Reference;
}

// Re-export validation module
export * as validation from './validation';
