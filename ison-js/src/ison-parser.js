/**
 * ISON v1.0 Reference Parser (JavaScript)
 * Interchange Simple Object Notation
 *
 * A minimal, LLM-friendly data serialization format optimized for
 * graph databases, multi-agent systems, and RAG pipelines.
 *
 * Usage:
 *   // Parse from string
 *   const doc = ISON.loads(isonString);
 *
 *   // Serialize to ISON
 *   const isonString = ISON.dumps(doc);
 *
 *   // Convert to JSON
 *   const jsonObj = doc.toDict();
 *
 * Author: Mahesh Vaikri
 * Version: 1.3.0
 */

(function(global) {
    'use strict';

    // =============================================================================
    // Data Structures
    // =============================================================================

    /**
     * Represents a reference to another record.
     * Syntax variants:
     *   :10              - Simple reference (id only)
     *   :user:101        - Namespaced reference (type:id)
     *   :MEMBER_OF:10    - Relationship-typed reference (relationship:target)
     */
    class Reference {
        constructor(id, type = null) {
            this.id = id;
            this.type = type;
        }

        toString() {
            if (this.type) {
                return `Reference(${this.type}:${this.id})`;
            }
            return `Reference(${this.id})`;
        }

        toISON() {
            if (this.type) {
                return `:${this.type}:${this.id}`;
            }
            return `:${this.id}`;
        }

        isRelationship() {
            return this.type !== null && this.type === this.type.toUpperCase();
        }

        get relationshipType() {
            if (this.isRelationship()) {
                return this.type;
            }
            return null;
        }

        get namespace() {
            if (this.type && !this.isRelationship()) {
                return this.type;
            }
            return null;
        }

        toJSON() {
            return this.toISON();
        }
    }

    /**
     * Represents field metadata including optional type annotation.
     * Syntax: field_name:type or field_name (untyped)
     */
    class FieldInfo {
        constructor(name, type = null, isComputed = false) {
            this.name = name;
            this.type = type;
            this.isComputed = isComputed;
        }

        static parse(fieldStr) {
            if (fieldStr.includes(':')) {
                const parts = fieldStr.split(':');
                const name = parts[0];
                const typeHint = parts.slice(1).join(':').toLowerCase();
                const isComputed = typeHint === 'computed';
                return new FieldInfo(name, typeHint, isComputed);
            }
            return new FieldInfo(fieldStr);
        }

        toString() {
            if (this.type) {
                return `FieldInfo(${this.name}:${this.type})`;
            }
            return `FieldInfo(${this.name})`;
        }
    }

    /**
     * Represents an ISON block (object, table, meta, etc.)
     */
    class Block {
        constructor(kind, name, fields, rows, fieldInfo = [], summary = null) {
            this.kind = kind;
            this.name = name;
            this.fields = fields;
            this.rows = rows;
            this.fieldInfo = fieldInfo;
            this.summary = summary;
        }

        toString() {
            return `Block(${this.kind}.${this.name}, ${this.rows.length} rows)`;
        }

        /**
         * Try to parse a string as JSON (for arrays/objects encoded as strings)
         */
        static _tryParseJSON(value) {
            if (typeof value !== 'string') return value;
            const trimmed = value.trim();
            // Only try to parse if it looks like JSON array or object
            if ((trimmed.startsWith('[') && trimmed.endsWith(']')) ||
                (trimmed.startsWith('{') && trimmed.endsWith('}'))) {
                try {
                    return JSON.parse(trimmed);
                } catch (e) {
                    return value; // Return original if parse fails
                }
            }
            return value;
        }

        /**
         * Recursively process row values to restore JSON-encoded arrays/objects
         */
        static _processRowValues(row) {
            const result = {};
            for (const [key, value] of Object.entries(row)) {
                result[key] = Block._tryParseJSON(value);
            }
            return result;
        }

        toDict() {
            // Process rows to restore JSON-encoded values
            const processedRows = this.rows.map(row => Block._processRowValues(row));

            if (this.kind === 'object' && processedRows.length === 1) {
                return { [this.name]: processedRows[0] };
            }
            return { [this.name]: processedRows };
        }

        getFieldType(fieldName) {
            for (const fi of this.fieldInfo) {
                if (fi.name === fieldName) {
                    return fi.type;
                }
            }
            return null;
        }

        getComputedFields() {
            return this.fieldInfo
                .filter(fi => fi.isComputed)
                .map(fi => fi.name);
        }
    }

    /**
     * Represents a complete ISON document
     */
    class Document {
        constructor(blocks = []) {
            this.blocks = blocks;
        }

        getBlock(name) {
            for (const block of this.blocks) {
                if (block.name === name) {
                    return block;
                }
            }
            return null;
        }

        toDict() {
            const result = {};
            for (const block of this.blocks) {
                const blockDict = block.toDict();
                Object.assign(result, blockDict);
            }
            return result;
        }

        toJSON(indent = 2) {
            return JSON.stringify(this.toDict(), (_key, value) => {
                if (typeof value === 'bigint') {
                    // JSON has no BigInt, and a Number would round it: refuse
                    // rather than write different data.
                    throw new ISONError(
                        `cannot write the BigInt ${value} to JSON without losing it: ` +
                        `convert it first (toString() keeps every digit), or use toDict()`
                    );
                }
                return value;
            }, indent);
        }
    }

    // =============================================================================
    // Parser Errors
    // =============================================================================

    class ISONError extends Error {
        constructor(message) {
            super(message);
            this.name = 'ISONError';
        }
    }

    class ISONSyntaxError extends ISONError {
        constructor(message, line = 0, col = 0) {
            super(`Line ${line}, Col ${col}: ${message}`);
            this.name = 'ISONSyntaxError';
            this.line = line;
            this.col = col;
        }
    }

    /**
     * A block or field name has no unambiguous ISON encoding.
     *
     * Raised at serialization, not construction: a Document may hold any name
     * in memory, but writing one that cannot be read back would produce a file
     * that silently parses as different data.
     */
    class ISONNameError extends ISONError {
        constructor(message) {
            super(message);
            this.name = 'ISONNameError';
        }
    }

    // Whitespace that some ISON reader strips or splits on.
    //
    // Every reader trims each line before reading it, with its language's own
    // Unicode-aware trim, so whitespace at either end of a line is lost. A
    // value holding any of these characters is therefore quoted, and a name
    // holding one is refused. The set is the union across the seven
    // implementations, so that all of them quote the same values and emit the
    // same bytes: Unicode White_Space (Rust, Go and C# trim exactly this; it
    // includes U+0085, which String.prototype.trim here does not), plus
    // U+001C..U+001F, which Python's str.strip removes, plus U+FEFF, which
    // String.prototype.trim removes.
    const ISON_WHITESPACE =
        /[\t\n\v\f\r \u001c-\u001f\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]/;

    // Whether a bare value would be read as the '---' summary separator. This
    // reader, ison-py, ison-cs and ison-cpp take any line starting with '---'
    // as the separator; ison-rust, ison-ts and ison-go only a line that is
    // exactly '---'. A value is quoted if any reader would misread it.
    function looksLikeSummarySeparator(s) {
        return s.startsWith('---');
    }

    // Whether a bare string would be taken for a number by some reader, and
    // so must be quoted. This is the grammar of Python's float(), which is
    // what the reference implementation (ison-py) quotes on; every writer
    // follows it so that all of them emit the same bytes:
    //
    //   [sign] digits ["." [digits]] [exponent]   or   [sign] "." digits [exponent]
    //   [sign] "nan" | "inf" | "infinity"         (any case)
    //
    // where digits may hold single "_" separators between digits and any
    // Unicode decimal digit (Nd), and exponent is "e"/"E", an optional sign
    // and digits. That includes forms no ISON reader turns into a number
    // ("1e5", "+1", "1.", "nan", "1_000"): quoting them keeps the bytes
    // identical, and means a reader that later accepts such a literal cannot
    // turn a string into a number. Hex ("0x1F") is not part of the grammar and
    // stays bare.
    const NUMBER_DIGITS = '\\p{Nd}(?:_?\\p{Nd})*';
    const NUMBER_LOOKALIKE = new RegExp(
        `^[+-]?(?:(?:${NUMBER_DIGITS})?\\.${NUMBER_DIGITS}|${NUMBER_DIGITS}\\.?)(?:[eE][+-]?${NUMBER_DIGITS})?$` +
        '|^[+-]?(?:nan|inf|infinity)$',
        'iu'
    );

    function looksLikeNumber(s) {
        return NUMBER_LOOKALIKE.test(s);
    }

    // =============================================================================
    // Name validation
    // =============================================================================
    //
    // Names from loads() are safe by construction - the parser could not have
    // produced them otherwise - with one exception: a header can carry
    // whitespace other than space and tab in a name ('t\u3000 id',
    // 'id a\u00a0b'), and that name is refused below. These rules exist for
    // the other path: a Document built in code whose names never had to
    // survive a parse.
    //
    // Each forbidden character is one the reader gives a meaning to:
    //
    //   whitespace   as ISON_WHITESPACE defines it. Space and tab separate the
    //                field header, so 'first name' reads back as two fields;
    //                newline and CR end the header line. Other whitespace at a
    //                name's edge parses, but every reader trims the line, so
    //                it is lost when that name lands last on the header line -
    //                and canonical sorting, not the author, decides which name
    //                that is. Edge whitespace must therefore be refused.
    //                Internal whitespace is refused too, for a simple rule and
    //                because the ison-ts ISONL reader splits fields on \s+.
    //   ':'          separates a field name from its type ('id:int')
    //   '|'          the ISONL field delimiter
    //   '#'          a comment, but only line-initial - 'a#b' is unambiguous
    //                and stays legal, so this is a prefix rule
    //
    // '.' is deliberately absent for field names: dotted keys address nested
    // values and flat keys containing dots round-trip correctly.
    const FIELD_FORBIDDEN_CHARS = [':', '|'];

    const CHAR_NAMES = {
        ' ': 'a space', '\t': 'a tab', '\n': 'a newline', '\r': 'a carriage return',
    };

    function describeChar(ch) {
        if (CHAR_NAMES[ch]) return CHAR_NAMES[ch];
        if (ISON_WHITESPACE.test(ch)) {
            return `whitespace U+${ch.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
        }
        return JSON.stringify(ch);
    }

    /** The first character of `value` that a name may not hold, or null. */
    function firstForbidden(value, extra = []) {
        for (const ch of value) {
            if (ISON_WHITESPACE.test(ch) || extra.includes(ch)) return ch;
        }
        return null;
    }

    /** Reject a field name that cannot be written and read back unchanged. */
    function validateFieldName(name) {
        const ch = firstForbidden(name, FIELD_FORBIDDEN_CHARS);
        if (ch !== null) {
            throw new ISONNameError(
                `field name ${JSON.stringify(name)} contains ${describeChar(ch)}, ` +
                `which has no unambiguous ISON encoding`
            );
        }
        if (name.startsWith('#')) {
            throw new ISONNameError(
                `field name ${JSON.stringify(name)} starts with '#', which begins a ` +
                `comment; '#' elsewhere in a name is fine`
            );
        }
        if (!name) {
            throw new ISONNameError('field name is empty');
        }
    }

    /** Reject a block header that cannot be written and read back unchanged. */
    function validateBlockName(kind, name) {
        for (const [label, value] of [['kind', kind], ['name', name]]) {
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
        // The header splits on the first '.', so a dot in the kind would move
        // the boundary and rename the block. A dot in the name survives.
        if (kind.includes('.')) {
            throw new ISONNameError(
                `block kind ${JSON.stringify(kind)} contains '.', which separates kind from name`
            );
        }
    }

    /** Validate every name a block will emit. */
    function validateBlockNames(block) {
        validateBlockName(block.kind, block.name);
        for (const field of block.fields) {
            validateFieldName(field);
        }
    }

    // A reference emits as ':type:id' with no quoting. Every other value type
    // passes through the quoting rules, so a string holding a space is quoted
    // and survives; a reference has no such escape and the raw characters land
    // in the row. Whitespace therefore splits the row into extra columns, and a
    // newline ends it early - which truncates the reference silently.
    //
    // Each form rejects exactly what it cannot parse, and nothing more. That is
    // what keeps the invariant that anything obtained by parsing can be written
    // back: a reference the reader could produce is always one the writer
    // accepts.
    //
    //   ISON    whitespace only
    //   ISONL   whitespace and '|', because ISONL ends the field at a pipe
    //
    // '|' is deliberately NOT rejected for ISON: ':p:a|b' parses there and
    // reads back correctly, so refusing to write it would make a valid file
    // readable but not writable.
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
    const REFERENCE_FORBIDDEN_ISON = ['\t', '\n', '\r', ' '];
    const REFERENCE_FORBIDDEN_ISONL = [...REFERENCE_FORBIDDEN_ISON, '|'];

    /** Reject a reference that cannot be written and read back unchanged. */
    function validateReference(ref, forbidden = REFERENCE_FORBIDDEN_ISON) {
        for (const [label, value] of [['id', ref.id], ['type', ref.type]]) {
            if (value === null || value === undefined) continue;
            for (const ch of forbidden) {
                if (String(value).includes(ch)) {
                    throw new ISONNameError(
                        `reference ${label} ${JSON.stringify(value)} contains ${describeChar(ch)}; ` +
                        `a reference is written as ':type:id' with no quoting, so it has no ` +
                        `unambiguous ISON encoding`
                    );
                }
            }
            const text = String(value);
            for (const [edge, ch] of [['starts', text.charAt(0)], ['ends', text.charAt(text.length - 1)]]) {
                if (ch && ISON_WHITESPACE.test(ch)) {
                    throw new ISONNameError(
                        `reference ${label} ${JSON.stringify(text)} ${edge} with ${describeChar(ch)}; ` +
                        `every reader trims the line, so whitespace at the edge of a reference part ` +
                        `has no unambiguous ISON encoding`
                    );
                }
            }
        }
        if (!ref.id) {
            throw new ISONNameError('reference id is empty');
        }
    }

    /**
     * Render a number in ISON's canonical numeric form.
     *
     * ISON has one integer-valued number: a float that happens to be integral
     * renders as an integer. JavaScript gets this for free -- 1.0 and 1 are the
     * same value here, which is precisely why the format defines it that way.
     *
     * Negative zero is the exception, and the only one. It is integral but has
     * no integer form, and String(-0) is "0", which silently discards a sign
     * JavaScript is perfectly capable of holding: Object.is(-0, 0) is false.
     * Emitting "-0.0" keeps it, and keeps these bytes identical to the other
     * six implementations.
     */
    /**
     * Fields whose value was parsed from float syntax.
     *
     * A JavaScript Number cannot distinguish the float 1.0 from the integer 1
     * -- Object.is(1.0, 1) is true -- but the *parser* can: the token matched
     * FLOAT_PATTERN rather than INTEGER_PATTERN. Discarding that made ISON
     * corrupt data in transport, turning a float sent by one system into an
     * integer at the next, silently. So it is kept.
     *
     * Stored as a non-enumerable Symbol property on the row object, which means
     * row.v is still a plain number and Object.keys, JSON.stringify and spread
     * are all unaffected. It rides on the row's identity, so it survives the
     * canonical row sort.
     *
     * It records only what was parsed. A row built in code holds whatever
     * JavaScript holds: `{v: 1.0}` is an integer here, and is written as one,
     * because that is what it is.
     */
    const FLOAT_FIELDS = Symbol('isonFloatFields');

    function markFloatField(row, field) {
        if (!row[FLOAT_FIELDS]) {
            Object.defineProperty(row, FLOAT_FIELDS, {
                value: new Set(), enumerable: false, writable: true, configurable: true,
            });
        }
        row[FLOAT_FIELDS].add(field);
    }

    function isFloatField(row, field) {
        return !!(row && row[FLOAT_FIELDS] && row[FLOAT_FIELDS].has(field));
    }

    /**
     * Render a number in ISON's canonical numeric form.
     *
     * `isFloat` says whether this value is known to be a float. When it is, an
     * integral value keeps its ".0" so it reads back as a float. Negative zero
     * is always written "-0.0": String(-0) is "0", which drops a sign
     * JavaScript is perfectly capable of holding (Object.is(-0, 0) is false).
     */
    function formatNumber(value, isFloat) {
        if (Object.is(value, -0)) {
            return '-0.0';
        }
        const s = expandExponent(String(value));
        if (isFloat && !s.includes('.')) {
            return s + '.0';
        }
        return s;
    }

    // Expand an exponent form ('1e+21', '8.95e-14') to plain decimal. No ISON
    // reader takes an exponent as a number, so a float written that way came
    // back as a string. String(number) already gives the shortest digits that
    // round-trip; this only moves the decimal point, so every port writes the
    // same bytes (ison-py does the same with repr()).
    function expandExponent(s) {
        const m = /^(-?)(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
        if (!m) {
            return s;
        }
        const sign = m[1];
        const intPart = m[2];
        const frac = m[3] || '';
        const digits = intPart + frac;
        const point = intPart.length + parseInt(m[4], 10);
        if (point <= 0) {
            return `${sign}0.${'0'.repeat(-point)}${digits}`;
        }
        if (point >= digits.length) {
            return `${sign}${digits}${'0'.repeat(point - digits.length)}`;
        }
        return `${sign}${digits.slice(0, point)}.${digits.slice(point)}`;
    }

    // =============================================================================
    // Tokenizer
    // =============================================================================

    class Tokenizer {
        static ESCAPE_MAP = {
            '"': '"',
            '\\': '\\',
            'n': '\n',
            't': '\t',
            'r': '\r',
            '|': '|',
        };

        constructor(line, lineNum = 0) {
            this.line = line;
            this.lineNum = lineNum;
            this.pos = 0;
            this.tokens = [];
            this.tokenInfo = []; // Track if each token was quoted
        }

        tokenize() {
            this.tokens = [];
            this.tokenInfo = [];
            this.pos = 0;

            while (this.pos < this.line.length) {
                this._skipWhitespace();
                if (this.pos >= this.line.length) {
                    break;
                }

                const char = this.line[this.pos];

                if (char === '"') {
                    this.tokens.push(this._readQuotedString());
                    this.tokenInfo.push(true);
                } else {
                    this.tokens.push(this._readUnquotedToken());
                    this.tokenInfo.push(false);
                }
            }

            return this.tokens;
        }

        getTokenInfo() {
            return this.tokenInfo;
        }

        _skipWhitespace() {
            while (this.pos < this.line.length && (this.line[this.pos] === ' ' || this.line[this.pos] === '\t')) {
                this.pos++;
            }
        }

        _readQuotedString() {
            const startPos = this.pos;
            this.pos++; // Skip opening quote
            const result = [];

            while (this.pos < this.line.length) {
                const char = this.line[this.pos];

                if (char === '"') {
                    this.pos++; // Skip closing quote
                    return result.join('');
                }

                if (char === '\\') {
                    this.pos++;
                    if (this.pos >= this.line.length) {
                        throw new ISONSyntaxError(
                            'Unexpected end of line after backslash',
                            this.lineNum,
                            this.pos
                        );
                    }
                    const escapeChar = this.line[this.pos];
                    if (Tokenizer.ESCAPE_MAP[escapeChar] !== undefined) {
                        result.push(Tokenizer.ESCAPE_MAP[escapeChar]);
                    } else {
                        result.push(escapeChar);
                    }
                } else {
                    result.push(char);
                }

                this.pos++;
            }

            throw new ISONSyntaxError(
                'Unterminated quoted string',
                this.lineNum,
                startPos
            );
        }

        _readUnquotedToken() {
            const start = this.pos;
            while (this.pos < this.line.length && this.line[this.pos] !== ' ' && this.line[this.pos] !== '\t') {
                this.pos++;
            }
            return this.line.slice(start, this.pos);
        }
    }

    // =============================================================================
    // Type Inference
    // =============================================================================

    // What a reader does with an integer token outside +/-(2^53-1), which a
    // JavaScript Number cannot hold exactly:
    //   'round'  (default) read it as a Number, rounding to the nearest double.
    //            This is the 1.x behaviour, and it is silent: 9007199254740993
    //            and 9007199254740992 become the same value.
    //   'error'  throw an ISONSyntaxError naming the token and its line.
    //   'bigint' return an exact BigInt. Integers inside the safe range are
    //            still plain Numbers, so only the values that need it change type.
    // Floats, quoted strings and references are not affected in any mode. No
    // int64 limit is applied: the parser's job is to not lose digits.
    const LARGE_INTEGER_MODES = ['round', 'error', 'bigint'];
    const MAX_SAFE_DIGITS = String(Number.MAX_SAFE_INTEGER);

    function resolveLargeIntegers(options) {
        const mode = options && options.largeIntegers !== undefined ? options.largeIntegers : 'round';
        if (!LARGE_INTEGER_MODES.includes(mode)) {
            throw new ISONError(
                `invalid largeIntegers option ${JSON.stringify(mode)}; ` +
                `expected one of ${LARGE_INTEGER_MODES.map(m => `'${m}'`).join(', ')}`
            );
        }
        return mode;
    }

    function isBeyondSafeInteger(token) {
        const digits = token.startsWith('-') ? token.substring(1) : token;
        const trimmed = digits.replace(/^0+(?=[0-9])/, '');
        if (trimmed.length !== MAX_SAFE_DIGITS.length) {
            return trimmed.length > MAX_SAFE_DIGITS.length;
        }
        return trimmed > MAX_SAFE_DIGITS;
    }

    // Read an integer token (matching INTEGER_PATTERN) according to the mode.
    function parseIntegerToken(token, mode, line) {
        if (mode !== 'round' && isBeyondSafeInteger(token)) {
            if (mode === 'bigint') {
                return BigInt(token);
            }
            throw new ISONSyntaxError(
                `integer ${token} is outside \u00b1(2^53-1) and cannot be held exactly by a ` +
                `JavaScript Number; quote it as a string, or read with ` +
                `{ largeIntegers: 'bigint' }`,
                line,
                0
            );
        }
        // An integer has no negative zero: '-0' is the integer 0, as in ison-py.
        // parseInt gives -0, which would then be written as the float '-0.0'.
        const n = parseInt(token, 10);
        return n === 0 ? 0 : n;
    }

    class TypeInferrer {
        static INTEGER_PATTERN = /^-?[0-9]+$/;
        static FLOAT_PATTERN = /^-?[0-9]+\.[0-9]+$/;
        static REFERENCE_PATTERN = /^:(.+)$/;

        static infer(token, wasQuoted = false, largeIntegers = 'round', line = 0) {
            // Quoted strings are always strings
            if (wasQuoted) {
                return token;
            }

            // Boolean
            if (token === 'true') {
                return true;
            }
            if (token === 'false') {
                return false;
            }

            // Null
            // Both spellings are spec'd; '~' is the token-cheap form.
            if (token === 'null' || token === '~') {
                return null;
            }

            // Integer
            if (TypeInferrer.INTEGER_PATTERN.test(token)) {
                return parseIntegerToken(token, largeIntegers, line);
            }

            // Float
            if (TypeInferrer.FLOAT_PATTERN.test(token)) {
                return parseFloat(token);
            }

            // Reference
            const refMatch = token.match(TypeInferrer.REFERENCE_PATTERN);
            if (refMatch) {
                const refValue = refMatch[1];
                if (refValue.includes(':')) {
                    const parts = refValue.split(':');
                    return new Reference(parts.slice(1).join(':'), parts[0]);
                }
                return new Reference(refValue);
            }

            // Default: string
            return token;
        }
    }

    // =============================================================================
    // Parser
    // =============================================================================

    class Parser {
        constructor(text, options = {}) {
            this.largeIntegers = resolveLargeIntegers(options);
            this.text = text;
            this.lines = text.split('\n');
            this.lineNum = 0;
            this.document = new Document();
        }

        parse() {
            while (this.lineNum < this.lines.length) {
                this._skipEmptyAndComments();
                if (this.lineNum >= this.lines.length) {
                    break;
                }

                const block = this._parseBlock();
                if (block) {
                    this.document.blocks.push(block);
                }
            }

            return this.document;
        }

        _currentLine() {
            if (this.lineNum < this.lines.length) {
                return this.lines[this.lineNum];
            }
            return '';
        }

        _skipEmptyAndComments() {
            while (this.lineNum < this.lines.length) {
                const line = this._currentLine().trim();
                if (line === '' || line.startsWith('#')) {
                    this.lineNum++;
                } else {
                    break;
                }
            }
        }

        _parseBlock() {
            // Parse header
            const headerLine = this._currentLine().trim();
            if (!headerLine.includes('.')) {
                throw new ISONSyntaxError(
                    `Invalid block header: '${headerLine}' (expected 'kind.name')`,
                    this.lineNum + 1,
                    0
                );
            }

            const [kind, ...nameParts] = headerLine.split('.');
            const name = nameParts.join('.');
            this.lineNum++;

            // Parse fields
            this._skipEmptyAndComments();
            if (this.lineNum >= this.lines.length) {
                throw new ISONSyntaxError(
                    `Block '${kind}.${name}' missing field definitions`,
                    this.lineNum + 1,
                    0
                );
            }

            const fieldsLine = this._currentLine();
            const tokenizer = new Tokenizer(fieldsLine, this.lineNum + 1);
            const rawFields = tokenizer.tokenize();
            this.lineNum++;

            // Parse field info
            const fieldInfoList = [];
            const fields = [];
            for (const rawField of rawFields) {
                const fi = FieldInfo.parse(rawField);
                fieldInfoList.push(fi);
                fields.push(fi.name);
            }

            // Parse data rows
            const rows = [];
            let summary = null;

            while (this.lineNum < this.lines.length) {
                const line = this._currentLine();
                const stripped = line.trim();

                // Stop at blank line
                if (stripped === '') {
                    break;
                }

                // Skip comments
                if (stripped.startsWith('#')) {
                    this.lineNum++;
                    continue;
                }

                // Check for summary separator
                if (stripped.startsWith('---')) {
                    this.lineNum++;
                    while (this.lineNum < this.lines.length) {
                        const summaryLine = this._currentLine().trim();
                        if (summaryLine && !summaryLine.startsWith('#')) {
                            summary = summaryLine;
                            this.lineNum++;
                            break;
                        } else if (summaryLine === '') {
                            break;
                        }
                        this.lineNum++;
                    }
                    continue;
                }

                // Check for new block header
                if (stripped.includes('.') && stripped.split(/\s+/).length === 1) {
                    if (this._looksLikeHeader(stripped)) {
                        break;
                    }
                }

                const row = this._parseDataRow(fields, line);
                rows.push(row);
                this.lineNum++;
            }

            return new Block(kind, name, fields, rows, fieldInfoList, summary);
        }

        _looksLikeHeader(line) {
            if (!line.includes('.')) {
                return false;
            }
            const parts = line.split('.');
            if (parts.length !== 2) {
                return false;
            }
            const [kind, name] = parts;
            const idPattern = /^[a-zA-Z_][a-zA-Z0-9_-]*$/;
            return idPattern.test(kind) && idPattern.test(name);
        }

        _parseDataRow(fields, line) {
            const tokenizer = new Tokenizer(line, this.lineNum + 1);
            let rawTokens = tokenizer.tokenize();
            const tokenInfo = tokenizer.getTokenInfo();

            let values = [];
            for (let i = 0; i < rawTokens.length; i++) {
                const typedValue = TypeInferrer.infer(rawTokens[i], tokenInfo[i], this.largeIntegers, this.lineNum + 1);
                values.push(typedValue);
            }

            const keep = Parser._stripInlineComment(rawTokens, tokenInfo);
            rawTokens = rawTokens.slice(0, keep);
            values = values.slice(0, keep);
            Parser._checkExtraTokens(rawTokens, fields.length, this.lineNum + 1);

            // Build row dictionary
            const row = {};
            for (let i = 0; i < fields.length; i++) {
                const fieldName = fields[i];
                const value = i < values.length ? values[i] : null;

                // Handle dot-path fields
                if (fieldName.includes('.')) {
                    this._setNestedValue(row, fieldName, value);
                } else {
                    row[fieldName] = value;
                }

                // Remember that this cell came from float syntax. A Number
                // cannot carry it and the writer needs it to emit "1.0".
                if (i < rawTokens.length &&
                    typeof value === 'number' &&
                    TypeInferrer.FLOAT_PATTERN.test(rawTokens[i])) {
                    markFloatField(row, fieldName);
                }
            }

            return row;
        }

        /**
         * Return the number of leading tokens that are data: an unquoted
         * token starting with '#' begins an inline comment, ignoring it and
         * everything after it. Quoted tokens are always data.
         */
        static _stripInlineComment(rawTokens, quotedFlags) {
            for (let i = 0; i < rawTokens.length; i++) {
                if (!quotedFlags[i] && rawTokens[i].startsWith('#')) {
                    return i;
                }
            }
            return rawTokens.length;
        }

        /**
         * Reject rows with more values than fields instead of silently
         * truncating them.
         */
        static _checkExtraTokens(rawTokens, fieldCount, lineNum) {
            if (rawTokens.length <= fieldCount) {
                return;
            }
            throw new ISONSyntaxError(
                `Row has ${rawTokens.length} values but only ${fieldCount} ` +
                `fields (extra value: ${JSON.stringify(rawTokens[fieldCount])})`,
                lineNum,
                0
            );
        }

        _setNestedValue(obj, path, value) {
            const parts = path.split('.');
            let current = obj;

            for (let i = 0; i < parts.length - 1; i++) {
                const part = parts[i];
                if (!(part in current)) {
                    current[part] = {};
                }
                current = current[part];
            }

            current[parts[parts.length - 1]] = value;
        }
    }

    // =============================================================================
    // Serializer
    // =============================================================================

    class Serializer {
        static dumps(doc, alignColumns = true) {
            const blocksOutput = [];

            for (const block of doc.blocks) {
                const blockStr = Serializer._serializeBlock(block, alignColumns);
                blocksOutput.push(blockStr);
            }

            return blocksOutput.join('\n\n');
        }

        static _serializeBlock(block, alignColumns) {
            validateBlockNames(block);

            const lines = [];

            // Header
            lines.push(`${block.kind}.${block.name}`);

            // Fields (with type annotations if present)
            if (block.fieldInfo && block.fieldInfo.length > 0) {
                const fieldStrs = block.fieldInfo.map(fi => {
                    if (fi.type) {
                        return `${fi.name}:${fi.type}`;
                    }
                    return fi.name;
                });
                lines.push(fieldStrs.join(' '));
            } else {
                lines.push(block.fields.join(' '));
            }

            // Calculate column widths
            let colWidths = null;
            if (alignColumns && block.rows.length > 0) {
                colWidths = Serializer._calculateColumnWidths(block);
            }

            // Data rows
            for (const row of block.rows) {
                const values = [];
                for (let i = 0; i < block.fields.length; i++) {
                    const field = block.fields[i];
                    const value = Serializer._getNestedValue(row, field);
                    let strValue = Serializer._valueToISON(value, isFloatField(row, field));

                    if (colWidths) {
                        strValue = strValue.padEnd(colWidths[i]);
                    }

                    values.push(strValue);
                }
                lines.push(values.join(' ').trimEnd());
            }

            // Summary row
            if (block.summary) {
                lines.push('---');
                lines.push(block.summary);
            }

            return lines.join('\n');
        }

        static _calculateColumnWidths(block) {
            const widths = block.fields.map(f => f.length);

            for (const row of block.rows) {
                for (let i = 0; i < block.fields.length; i++) {
                    const field = block.fields[i];
                    const value = Serializer._getNestedValue(row, field);
                    const strValue = Serializer._valueToISON(value, isFloatField(row, field));
                    widths[i] = Math.max(widths[i], strValue.length);
                }
            }

            return widths;
        }

        /**
         * Get a value from a nested object using a dot-path.
         *
         * A field name containing '.' is a dot path, so `a.b` normally reads
         * `obj.a.b`. When that path is absent but the literal key `'a.b'` is
         * present, the flat key wins instead of the row emitting null. Both
         * forms cannot be present unless the caller built both, so the
         * fallback is unambiguous, and without it a flat key holding a dot
         * silently loses its value at write time.
         */
        static _getNestedValue(obj, path) {
            if (!path.includes('.')) {
                return (obj && typeof obj === 'object' && path in obj) ? obj[path] : null;
            }

            const parts = path.split('.');
            let current = obj;

            for (const part of parts) {
                if (current && typeof current === 'object' && part in current) {
                    current = current[part];
                } else {
                    // Dot path missed - fall back to the literal key.
                    if (obj && typeof obj === 'object' && path in obj) {
                        return obj[path];
                    }
                    return null;
                }
            }

            return current;
        }

        static _valueToISON(value, isFloat = false) {
            if (value === null || value === undefined) {
                return 'null';
            }

            if (typeof value === 'boolean') {
                return value ? 'true' : 'false';
            }

            if (value instanceof Reference) {
                validateReference(value);
                return value.toISON();
            }

            if (typeof value === 'number') {
                return formatNumber(value, isFloat);
            }

            if (typeof value === 'bigint') {
                return value.toString();
            }

            if (typeof value === 'string') {
                return Serializer._quoteIfNeeded(value);
            }

            // Handle arrays - JSON encode them as a string
            if (Array.isArray(value)) {
                const jsonStr = JSON.stringify(value);
                return Serializer._quoteIfNeeded(jsonStr);
            }

            // Handle nested objects - JSON encode them as a string
            if (typeof value === 'object') {
                const jsonStr = JSON.stringify(value);
                return Serializer._quoteIfNeeded(jsonStr);
            }

            // Fallback
            return Serializer._quoteIfNeeded(String(value));
        }

        static _quoteIfNeeded(s) {
            if (!s) {
                return '""';
            }

            // '\r' and '\\' would be emitted raw and corrupt on re-parse; a
            // leading '#' would turn the line into a comment (or an inline
            // comment) and silently lose data. A bare value matching
            // 'kind.name' would be mistaken for a block header on re-parse.
            const needsQuote = (
                ISON_WHITESPACE.test(s) ||
                s.includes('"') ||
                s.includes('\\') ||
                s.startsWith('#') ||
                s === 'true' ||
                s === 'false' ||
                s === 'null' ||
                s === '~' ||
                s.startsWith(':') ||
                Serializer._looksLikeNumber(s) ||
                Serializer._looksLikeBlockHeader(s) ||
                looksLikeSummarySeparator(s)
            );

            if (needsQuote) {
                let escaped = s.replace(/\\/g, '\\\\');
                escaped = escaped.replace(/"/g, '\\"');
                escaped = escaped.replace(/\n/g, '\\n');
                escaped = escaped.replace(/\t/g, '\\t');
                escaped = escaped.replace(/\r/g, '\\r');
                return `"${escaped}"`;
            }

            return s;
        }

        static _looksLikeNumber(s) {
            return looksLikeNumber(s);
        }

        // Mirrors Parser._looksLikeHeader: a lone token of this shape at the
        // start of a row would be parsed as a new block header
        static _looksLikeBlockHeader(s) {
            const parts = s.split('.');
            if (parts.length !== 2) {
                return false;
            }
            const idPattern = /^[a-zA-Z_][a-zA-Z0-9_-]*$/;
            return idPattern.test(parts[0]) && idPattern.test(parts[1]);
        }

        /**
         * Serialize a Document to canonical ISON string.
         *
         * Canonical form sorts blocks and rows ordinal-string on their keys,
         * uses single-space delimiter and no alignment, producing byte-identical
         * output across implementations for the same logical data.
         *
         * Blocks are sorted ordinal-string by key (kind.name).
         * Rows within each block are sorted ordinal-string by first column value.
         * Rows with null in the key column sort after rows with values.
         *
         * @param {Document} doc - Document to serialize
         * @returns {string} Canonical ISON formatted string (deterministic, sorted)
         */
        static dumpsCanonical(doc) {
            const blocksOutput = [];

            // Sort blocks ordinal-string by key (kind.name)
            const sortedBlocks = [...doc.blocks].sort((a, b) => {
                const keyA = `${a.kind}.${a.name}`;
                const keyB = `${b.kind}.${b.name}`;
                return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
            });

            for (const block of sortedBlocks) {
                const blockStr = Serializer._serializeBlockCanonical(block);
                blocksOutput.push(blockStr);
            }

            return blocksOutput.join('\n\n');
        }

        /**
         * Serialize a single block in canonical form (sorted rows and fields, no alignment).
         * @private
         * @param {Block} block - Block to serialize
         * @returns {string} Canonical ISON block
         */
        static _serializeBlockCanonical(block) {
            validateBlockNames(block);

            const lines = [];

            // Header
            lines.push(`${block.kind}.${block.name}`);

            // Sort fields: id first (if present), then alphabetically by UTF-8 bytes
            const sortedFields = Serializer._sortFieldsCanonical(block.fields);

            // Fields (with type annotations if present)
            if (block.fieldInfo && block.fieldInfo.length > 0) {
                const fieldStrs = [];
                for (const fieldName of sortedFields) {
                    // Find field_info for this field
                    const fi = block.fieldInfo.find(f => f.name === fieldName);
                    if (fi) {
                        if (fi.type) {
                            fieldStrs.push(`${fi.name}:${fi.type}`);
                        } else {
                            fieldStrs.push(fi.name);
                        }
                    } else {
                        fieldStrs.push(fieldName);
                    }
                }
                lines.push(fieldStrs.join(' '));
            } else {
                lines.push(sortedFields.join(' '));
            }

            // Sort rows ordinal-string by first column value (using canonical field order)
            const sortedRows = Serializer._sortRowsByKeyCanonical(block, sortedFields);

            // Data rows (no alignment, single-space delimiter)
            for (const row of sortedRows) {
                const values = [];
                for (const field of sortedFields) {
                    const value = Serializer._getNestedValue(row, field);
                    const strValue = Serializer._valueToISON(value, isFloatField(row, field));
                    values.push(strValue);
                }
                lines.push(values.join(' ').trimEnd());
            }

            // Summary row (if present) — goes to canonical form as-is
            if (block.summary) {
                lines.push('---');
                lines.push(block.summary);
            }

            return lines.join('\n');
        }

        /**
         * Sort fields for canonical form: id first, then alphabetically by UTF-8 bytes.
         *
         * Rationale:
         * - Canonical form must be order-independent across implementations
         * - Python dict insertion-order preservation masks unordered iteration in
         *   Rust HashMap and Go map, causing cross-language byte-identity to fail
         * - Sorting fields explicitly ensures byte-identical output regardless of
         *   how the parser discovered them
         * - 'id' hoisted first (anchor for :type:id references); remaining fields
         *   sorted by UTF-8 byte comparison (ordinal, not Unicode code point)
         *
         * @private
         * @param {Array} fields - Array of field names to sort
         * @returns {Array} Sorted field names (id first if present, then UTF-8 ordered)
         */
        static _sortFieldsCanonical(fields) {
            const encoder = new TextEncoder();

            // Partition fields: id vs others
            const idFields = fields.filter(f => f === 'id');
            const otherFields = fields.filter(f => f !== 'id');

            // Sort other fields by UTF-8 bytes (not by Unicode code points)
            // Using bytes comparison ensures the same rule across all implementations
            const sortedOthers = otherFields.sort((a, b) => {
                const aBytes = encoder.encode(a);
                const bBytes = encoder.encode(b);

                // Compare byte-by-byte
                for (let i = 0; i < Math.min(aBytes.length, bBytes.length); i++) {
                    if (aBytes[i] !== bBytes[i]) {
                        return aBytes[i] - bBytes[i];
                    }
                }

                // If all compared bytes are equal, shorter comes first
                return aBytes.length - bBytes.length;
            });

            // Return: id first (if present), then sorted others
            return [...idFields, ...sortedOthers];
        }

        /**
         * Sort rows ordinal-string by first column value (key), using canonical field order.
         *
         * The row key must be built from the *canonical* field order, not the input
         * order, or row sorting depends on field order.
         *
         * @private
         * @param {Block} block - Block whose rows to sort
         * @param {Array} sortedFields - Pre-sorted field names (canonical order)
         * @returns {Array} Sorted array of row objects
         */
        static _sortRowsByKeyCanonical(block, sortedFields) {
            if (!block.rows || block.rows.length === 0 || !sortedFields || sortedFields.length === 0) {
                return block.rows;
            }

            // Compare on EVERY canonical column, not just the first. Keying on
            // the first column alone leaves ties resolved by input order, so
            // the same logical data serializes to different bytes depending on
            // how the rows were built -- which defeats content addressing and
            // prefix stability.
            //
            // Values compare as UTF-8 bytes, matching _sortFieldsCanonical.
            // JavaScript string comparison is UTF-16 code units, which orders
            // astral characters differently: "Ａ" (U+FF21) encodes to EF BF A1
            // and must precede "😀" (U+1F600) at F0 9F 98 80, but in UTF-16 the
            // emoji's lead surrogate D83D sorts below FF21.
            const encoder = new TextEncoder();

            const compareBytes = (a, b) => {
                const min = Math.min(a.length, b.length);
                for (let i = 0; i < min; i++) {
                    if (a[i] !== b[i]) return a[i] - b[i];
                }
                return a.length - b.length;
            };

            const sortedRows = [...block.rows].sort((rowA, rowB) => {
                for (const field of sortedFields) {
                    const va = Serializer._getNestedValue(rowA, field);
                    const vb = Serializer._getNestedValue(rowB, field);

                    // Nulls sort last at EVERY position, not only the key column.
                    const aIsNull = va === null || va === undefined;
                    const bIsNull = vb === null || vb === undefined;
                    if (aIsNull && bIsNull) continue;
                    if (aIsNull) return 1;
                    if (bIsNull) return -1;

                    const cmp = compareBytes(encoder.encode(String(va)),
                                             encoder.encode(String(vb)));
                    if (cmp !== 0) return cmp;
                }
                return 0;
            });

            return sortedRows;
        }

        /**
         * Sort rows ordinal-string by first column value (key).
         * Rows with null in the key column sort to the end.
         * @private
         * @param {Block} block - Block whose rows to sort
         * @returns {Array} Sorted array of row objects
         */
        static _sortRowsByKey(block) {
            if (!block.rows || block.rows.length === 0 || !block.fields || block.fields.length === 0) {
                return block.rows;
            }

            const keyField = block.fields[0];

            const sortedRows = [...block.rows].sort((rowA, rowB) => {
                const keyValueA = Serializer._getNestedValue(rowA, keyField);
                const keyValueB = Serializer._getNestedValue(rowB, keyField);

                // Rows with null key sort to the end
                const aIsNull = keyValueA === null || keyValueA === undefined;
                const bIsNull = keyValueB === null || keyValueB === undefined;

                if (aIsNull && bIsNull) return 0;
                if (aIsNull) return 1;  // a goes after b
                if (bIsNull) return -1; // b goes after a

                // Ordinal (lexicographic) string comparison
                const strA = String(keyValueA);
                const strB = String(keyValueB);
                return strA < strB ? -1 : strA > strB ? 1 : 0;
            });

            return sortedRows;
        }
    }

    // =============================================================================
    // Public API
    // =============================================================================

    /**
     * Parse an ISON string into a Document.
     * @param {string} text - ISON formatted string
     * @returns {Document} Document object containing parsed blocks
     * @throws {ISONSyntaxError} If parsing fails
     */
    function loads(text, options = {}) {
        const parser = new Parser(text, options);
        return parser.parse();
    }

    /**
     * Serialize a Document to ISON string.
     *
     * Defaults to unaligned output for token efficiency, matching every other
     * ISON implementation. Pass true to pad columns for readability.
     *
     * @param {Document} doc - Document to serialize
     * @param {boolean} alignColumns - Whether to align columns for readability
     * @returns {string} ISON formatted string
     */
    function dumps(doc, alignColumns = false) {
        return Serializer.dumps(doc, alignColumns);
    }

    /**
     * Create an ISON Document from a plain JavaScript object.
     * @param {Object} data - Object with block names as keys
     * @param {Object} options - Conversion options
     * @param {boolean} options.flatten - Flatten nested objects into separate tables (default: true)
     * @param {boolean} options.autoRefs - Auto-generate references for relationships (default: true)
     * @returns {Document} Document object
     */
    function fromDict(data, options = {}) {
        const opts = {
            flatten: options.flatten !== false,
            autoRefs: options.autoRefs !== false
        };

        const doc = new Document();
        const extraBlocks = []; // For flattened nested structures
        let refCounter = 1;

        // Helper: Check if value is a nested object (not array, not null)
        const isNestedObject = (val) => {
            return val !== null && typeof val === 'object' && !Array.isArray(val);
        };

        // Helper: Check if value is an array of objects
        const isArrayOfObjects = (val) => {
            return Array.isArray(val) && val.length > 0 && typeof val[0] === 'object' && val[0] !== null;
        };

        // Helper: Check if value is an array of primitives
        const isArrayOfPrimitives = (val) => {
            return Array.isArray(val) && (val.length === 0 || typeof val[0] !== 'object');
        };

        // Helper: Add or update an extra block
        const addToExtraBlock = (blockName, blockKind, fields, row) => {
            let existingBlock = extraBlocks.find(b => b.name === blockName);
            if (existingBlock) {
                // Add new fields if they don't exist
                for (const k of fields) {
                    if (!existingBlock.fields.includes(k)) {
                        existingBlock.fields.push(k);
                    }
                }
                existingBlock.rows.push(row);
            } else {
                extraBlocks.push(new Block(blockKind, blockName, [...fields], [row]));
            }
        };

        // Helper: Recursively flatten nested structures
        const flattenValue = (key, value, parentName, rowId, parentRef) => {
            const nestedName = `${parentName}_${key}`;

            if (isNestedObject(value)) {
                // Nested object - create separate block and recurse
                const nestedRow = {};
                nestedRow[`${parentName}_id`] = parentRef;

                const nestedFields = [`${parentName}_id`];

                for (const [nk, nv] of Object.entries(value)) {
                    if (isNestedObject(nv) || isArrayOfObjects(nv) || isArrayOfPrimitives(nv)) {
                        // Recurse for deeper nesting
                        flattenValue(nk, nv, nestedName, rowId, parentRef);
                    } else {
                        nestedRow[nk] = nv;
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
                    const nestedRow = {};
                    nestedRow[`${parentName}_id`] = parentRef;
                    const nestedFields = [`${parentName}_id`];

                    for (const [nk, nv] of Object.entries(item)) {
                        if (isNestedObject(nv) || isArrayOfObjects(nv) || isArrayOfPrimitives(nv)) {
                            // Recurse for deeper nesting
                            flattenValue(nk, nv, nestedName, rowId, parentRef);
                        } else {
                            nestedRow[nk] = nv;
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
                    const nestedRow = {};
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
        const flattenRow = (row, parentName, rowId) => {
            const flatRow = {};
            const parentRef = new Reference(rowId);

            for (const [key, value] of Object.entries(row)) {
                if (opts.flatten && (isNestedObject(value) || isArrayOfObjects(value) || isArrayOfPrimitives(value))) {
                    const result = flattenValue(key, value, parentName, rowId, parentRef);
                    if (!result.skip) {
                        flatRow[key] = result.value;
                    }
                    // Skip - field is flattened to separate table
                } else if (value === null || value === undefined) {
                    flatRow[key] = null;
                } else {
                    flatRow[key] = value;
                }
            }

            return flatRow;
        };

        // Process main data
        for (const [name, content] of Object.entries(data)) {
            let blockKind, fields, rows;

            if (Array.isArray(content)) {
                if (content.length > 0 && Array.isArray(content[0])) {
                    // Array of arrays - create table with generated column names
                    const maxCols = Math.max(...content.map(row => row.length));

                    // Generate column names: col1, col2, col3...
                    fields = Array.from({ length: maxCols }, (_, i) => `col${i + 1}`);
                    rows = content.map(row => {
                        const obj = {};
                        fields.forEach((f, i) => obj[f] = row[i] !== undefined ? row[i] : null);
                        return obj;
                    });
                    blockKind = 'table';

                } else if (content.length > 0 && typeof content[0] === 'object' && content[0] !== null) {
                    // Table: array of objects
                    const fieldSet = new Set();
                    const processedRows = [];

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

            if (fields.length > 0 && rows.length > 0) {
                const block = new Block(blockKind, name, fields, rows);
                doc.blocks.push(block);
            }
        }

        // Add extra blocks from flattened nested structures
        for (const block of extraBlocks) {
            doc.blocks.push(block);
        }

        return doc;
    }

    /**
     * Convert JSON to ISON string.
     * @param {string|Object} json - JSON string or object
     * @param {Object} options - Conversion options
     * @param {boolean} options.flatten - Flatten nested objects (default: true)
     * @param {boolean} options.autoRefs - Auto-generate references (default: true)
     * @param {boolean} options.alignColumns - Align columns in output (default: true)
     * @returns {string} ISON formatted string
     */
    function jsonToISON(json, options = {}) {
        const data = typeof json === 'string' ? JSON.parse(json) : json;
        const doc = fromDict(data, options);
        const alignColumns = options.alignColumns !== false;
        return dumps(doc, alignColumns);
    }

    /**
     * Convert ISON string to JSON object.
     * @param {string} isonText - ISON formatted string
     * @returns {Object} JavaScript object
     */
    function isonToJSON(isonText) {
        const doc = loads(isonText);
        return doc.toDict();
    }

    // =============================================================================
    // ISONL (ISON Lines) Support
    // =============================================================================

    /**
     * Represents a single ISONL record (one line)
     */
    class ISONLRecord {
        constructor(kind, name, fields, values, fieldInfo = []) {
            this.kind = kind;
            this.name = name;
            this.fields = fields;
            this.values = values;
            this.fieldInfo = fieldInfo;
        }

        toString() {
            return `ISONLRecord(${this.kind}.${this.name}, ${JSON.stringify(this.values)})`;
        }

        toBlockKey() {
            return `${this.kind}.${this.name}`;
        }
    }

    /**
     * Parser for ISONL (ISON Lines) format
     */
    class ISONLParser {
        static ESCAPE_MAP = {
            '"': '"',
            '\\': '\\',
            'n': '\n',
            't': '\t',
            'r': '\r',
            '|': '|',
        };

        constructor(options = {}) {
            this.largeIntegers = resolveLargeIntegers(options);
            this.lineNum = 0;
        }

        /**
         * Parse a single ISONL line.
         * Format: kind.name|field1 field2 field3|value1 value2 value3
         * @param {string} line - The ISONL line to parse
         * @param {number} lineNum - Line number for error reporting
         * @returns {ISONLRecord|null} ISONLRecord or null if line is empty/comment
         */
        parseLine(line, lineNum = 0) {
            this.lineNum = lineNum;
            line = line.trim();

            // Skip empty lines and comments
            if (!line || line.startsWith('#')) {
                return null;
            }

            // Split by pipe - must have exactly 3 sections
            const sections = this._splitByPipe(line);

            if (sections.length !== 3) {
                throw new ISONSyntaxError(
                    `ISONL line must have exactly 3 pipe-separated sections, got ${sections.length}`,
                    lineNum,
                    0
                );
            }

            const [header, fieldsStr, valuesStr] = sections;

            // Parse header (kind.name)
            if (!header.includes('.')) {
                throw new ISONSyntaxError(
                    `Invalid ISONL header: '${header}' (expected 'kind.name')`,
                    lineNum,
                    0
                );
            }
            const [kind, ...nameParts] = header.split('.');
            const name = nameParts.join('.');

            // Parse fields, including any type annotations. Without this an
            // annotated envelope written by another implementation would be
            // read as fields literally named 'id:int', corrupting row keys.
            const fieldsTokenizer = new Tokenizer(fieldsStr, lineNum);
            const rawFields = fieldsTokenizer.tokenize();
            const fieldInfo = rawFields.map(rf => FieldInfo.parse(rf));
            const fields = fieldInfo.map(fi => fi.name);

            // Parse values
            const valuesTokenizer = new Tokenizer(valuesStr, lineNum);
            let rawValues = valuesTokenizer.tokenize();
            const tokenInfo = valuesTokenizer.getTokenInfo();

            // Infer types for values
            let typedValues = [];
            for (let i = 0; i < rawValues.length; i++) {
                typedValues.push(TypeInferrer.infer(rawValues[i], tokenInfo[i], this.largeIntegers, lineNum));
            }

            const keep = Parser._stripInlineComment(rawValues, tokenInfo);
            rawValues = rawValues.slice(0, keep);
            typedValues = typedValues.slice(0, keep);
            Parser._checkExtraTokens(rawValues, fields.length, lineNum);

            // Zip fields and values
            const valuesDict = {};
            for (let i = 0; i < fields.length; i++) {
                valuesDict[fields[i]] = i < typedValues.length ? typedValues[i] : null;
            }

            return new ISONLRecord(kind, name, fields, valuesDict, fieldInfo);
        }

        /**
         * Split line by unquoted pipe characters
         */
        _splitByPipe(line) {
            const sections = [];
            let current = [];
            let inQuotes = false;
            let i = 0;

            while (i < line.length) {
                const char = line[i];

                if (inQuotes && char === '\\' && i + 1 < line.length) {
                    // Consume the escape pair so an escaped backslash before a
                    // closing quote ("foo\\") can't desync the quote tracking
                    current.push(char);
                    current.push(line[i + 1]);
                    i += 2;
                    continue;
                }

                if (char === '"') {
                    inQuotes = !inQuotes;
                    current.push(char);
                } else if (char === '|' && !inQuotes) {
                    sections.push(current.join('').trim());
                    current = [];
                } else {
                    current.push(char);
                }

                i++;
            }

            // Add the last section
            sections.push(current.join('').trim());

            return sections;
        }

        /**
         * Parse multiple ISONL lines from a string.
         * @param {string} text - Multi-line ISONL string
         * @returns {ISONLRecord[]} List of ISONLRecord objects
         */
        parseString(text) {
            const records = [];
            const lines = text.split('\n');

            for (let i = 0; i < lines.length; i++) {
                const record = this.parseLine(lines[i], i + 1);
                if (record) {
                    records.push(record);
                }
            }

            return records;
        }

        /**
         * Parse ISONL string and convert to ISON Document.
         * Groups records by block header and creates ISON blocks.
         * @param {string} text - ISONL formatted string
         * @returns {Document} Document object
         */
        parseToDocument(text) {
            const records = this.parseString(text);
            return this._recordsToDocument(records);
        }

        _recordsToDocument(records) {
            const blocksMap = new Map();

            for (const record of records) {
                const key = record.toBlockKey();
                if (!blocksMap.has(key)) {
                    blocksMap.set(key, []);
                }
                blocksMap.get(key).push(record);
            }

            const doc = new Document();

            for (const [key, recs] of blocksMap) {
                const [kind, ...nameParts] = key.split('.');
                const name = nameParts.join('.');
                // Use fields from first record
                const fields = recs[0].fields;
                const rows = recs.map(r => r.values);

                const block = new Block(kind, name, fields, rows, recs[0].fieldInfo);
                doc.blocks.push(block);
            }

            return doc;
        }
    }

    /**
     * Serializer for ISONL format
     */
    class ISONLSerializer {
        /**
         * Build the ISONL field section, preserving type annotations.
         *
         * Dropping annotations makes an ISON -> ISONL -> ISON round trip lossy
         * and diverges from the implementations that emit them.
         * @param {Block} block
         * @param {string[]} fieldNames - field names in the desired order
         * @returns {string}
         */
        static _fieldsHeader(block, fieldNames) {
            if (!block.fieldInfo || block.fieldInfo.length === 0) {
                return fieldNames.join(' ');
            }
            return fieldNames.map(name => {
                const fi = block.fieldInfo.find(f => f.name === name);
                return fi && fi.type ? `${fi.name}:${fi.type}` : name;
            }).join(' ');
        }

        // Characters that would corrupt the line structure if they appeared
        // raw in the envelope (kind, name, or field names)
        static ENVELOPE_FORBIDDEN = ['|', '"', '\\', ' ', '\t', '\n', '\r'];

        /**
         * Reject kind/name/fields that cannot survive an ISONL round-trip
         */
        static _validateEnvelope(block) {
            // The shared ISON name rules apply here too - a name unwritable in
            // ISON is unwritable in ISONL. ISONL then adds two of its own, for
            // different reasons: the quote, which it genuinely cannot parse in an
            // envelope, and the backslash, which it CAN parse but which is kept
            // out of the raw envelope as a deliberate guard - it is the escape
            // character inside values. See ISONCS.md, 'Where ISONL is stricter'.
            validateBlockNames(block);

            for (const [label, value] of [['kind', block.kind], ['name', block.name]]) {
                if (!value) {
                    throw new ISONError(`ISONL block ${label} must be non-empty`);
                }
                if (ISONLSerializer.ENVELOPE_FORBIDDEN.some(c => value.includes(c))) {
                    throw new ISONError(
                        `ISONL block ${label} ${JSON.stringify(value)} contains characters that ` +
                        `cannot be serialized (pipe, quote, backslash, or whitespace)`
                    );
                }
            }
            if (block.kind.includes('.')) {
                throw new ISONError(
                    `ISONL block kind ${JSON.stringify(block.kind)} must not contain '.'`
                );
            }
            if (block.kind.startsWith('#')) {
                throw new ISONError(
                    `ISONL block kind ${JSON.stringify(block.kind)} must not start with '#'`
                );
            }
            for (const field of block.fields) {
                if (!field) {
                    throw new ISONError('ISONL field names must be non-empty');
                }
                if (ISONLSerializer.ENVELOPE_FORBIDDEN.some(c => field.includes(c))) {
                    throw new ISONError(
                        `ISONL field name ${JSON.stringify(field)} contains characters that ` +
                        `cannot be serialized (pipe, quote, backslash, or whitespace)`
                    );
                }
            }
        }

        /**
         * Serialize a Document to ISONL string.
         * Each row becomes a separate line.
         * @param {Document} doc - Document to serialize
         * @returns {string} ISONL formatted string
         */
        static dumps(doc) {
            const lines = [];

            for (const block of doc.blocks) {
                ISONLSerializer._validateEnvelope(block);
                const header = `${block.kind}.${block.name}`;
                const fieldsStr = ISONLSerializer._fieldsHeader(block, block.fields);

                for (const row of block.rows) {
                    const values = [];
                    for (const field of block.fields) {
                        const value = row[field];
                        values.push(ISONLSerializer._valueToISONL(value, isFloatField(row, field)));
                    }

                    const valuesStr = values.join(' ');
                    lines.push(`${header}|${fieldsStr}|${valuesStr}`);
                }
            }

            return lines.join('\n');
        }

        static _valueToISONL(value, isFloat = false) {
            if (value === null || value === undefined) {
                return 'null';
            }

            if (typeof value === 'boolean') {
                return value ? 'true' : 'false';
            }

            if (value instanceof Reference) {
                validateReference(value, REFERENCE_FORBIDDEN_ISONL);
                return value.toISON();
            }

            if (typeof value === 'number') {
                return formatNumber(value, isFloat);
            }

            if (typeof value === 'bigint') {
                return value.toString();
            }

            if (typeof value === 'string') {
                return ISONLSerializer._quoteIfNeeded(value);
            }

            if (Array.isArray(value) || typeof value === 'object') {
                const jsonStr = JSON.stringify(value);
                return ISONLSerializer._quoteIfNeeded(jsonStr);
            }

            return ISONLSerializer._quoteIfNeeded(String(value));
        }

        static _quoteIfNeeded(s) {
            if (!s) {
                return '""';
            }

            const needsQuote = (
                ISON_WHITESPACE.test(s) ||
                s.includes('"') ||
                s.includes('\\') ||
                s.includes('|') ||
                s.startsWith('#') ||
                s === 'true' ||
                s === 'false' ||
                s === 'null' ||
                s === '~' ||
                s.startsWith(':') ||
                looksLikeNumber(s)
            );

            if (needsQuote) {
                let escaped = s.replace(/\\/g, '\\\\');
                escaped = escaped.replace(/"/g, '\\"');
                escaped = escaped.replace(/\n/g, '\\n');
                escaped = escaped.replace(/\t/g, '\\t');
                escaped = escaped.replace(/\r/g, '\\r');
                escaped = escaped.replace(/\|/g, '\\|');
                return `"${escaped}"`;
            }

            return s;
        }

        /**
         * Sort fields for canonical form: id first, then alphabetically by UTF-8 bytes.
         *
         * Rationale:
         * - Canonical form must be order-independent across implementations
         * - Python dict insertion-order preservation masks unordered iteration in
         *   Rust HashMap and Go map, causing cross-language byte-identity to fail
         * - Sorting fields explicitly ensures byte-identical output regardless of
         *   how the parser discovered them
         * - 'id' hoisted first (anchor for :type:id references); remaining fields
         *   sorted by UTF-8 byte comparison (ordinal, not Unicode code point)
         *
         * @private
         * @param {Array} fields - Array of field names to sort
         * @returns {Array} Sorted field names (id first if present, then UTF-8 ordered)
         */
        static _sortFieldsCanonical(fields) {
            const encoder = new TextEncoder();

            // Partition fields: id vs others
            const idFields = fields.filter(f => f === 'id');
            const otherFields = fields.filter(f => f !== 'id');

            // Sort other fields by UTF-8 bytes (not by Unicode code points)
            // Using bytes comparison ensures the same rule across all implementations
            const sortedOthers = otherFields.sort((a, b) => {
                const aBytes = encoder.encode(a);
                const bBytes = encoder.encode(b);

                // Compare byte-by-byte
                for (let i = 0; i < Math.min(aBytes.length, bBytes.length); i++) {
                    if (aBytes[i] !== bBytes[i]) {
                        return aBytes[i] - bBytes[i];
                    }
                }

                // If all compared bytes are equal, shorter comes first
                return aBytes.length - bBytes.length;
            });

            // Return: id first (if present), then sorted others
            return [...idFields, ...sortedOthers];
        }

        /**
         * Serialize a Document to canonical ISONL string.
         *
         * Canonical form produces byte-identical output across all implementations
         * for the same logical data. Blocks are sorted ordinal-string by key
         * (kind.name), rows within each block are sorted ordinal-string by the
         * first column value (conventionally 'id'). Fields are sorted: 'id' first,
         * then alphabetically by UTF-8 bytes.
         *
         * @param {Document} doc - Document to serialize
         * @returns {string} Canonical ISONL formatted string (deterministic, sorted)
         */
        static dumpsCanonical(doc) {
            const lines = [];

            // Sort blocks ordinal-string by key (kind.name)
            const sortedBlocks = [...doc.blocks].sort((a, b) => {
                const keyA = `${a.kind}.${a.name}`;
                const keyB = `${b.kind}.${b.name}`;
                return keyA < keyB ? -1 : keyA > keyB ? 1 : 0;
            });

            for (const block of sortedBlocks) {
                ISONLSerializer._validateEnvelope(block);
                const header = `${block.kind}.${block.name}`;

                // Sort fields: id first (if present), then alphabetically by UTF-8 bytes
                const sortedFields = ISONLSerializer._sortFieldsCanonical(block.fields);
                const fieldsStr = ISONLSerializer._fieldsHeader(block, sortedFields);

                // Sort rows on the full canonical tuple, matching canonical
                // ISON. This shares Serializer._sortRowsByKeyCanonical rather
                // than carrying a second copy -- the duplicate is how the
                // first-column-only sort survived here after ISON was fixed.
                const sortedRows = (sortedFields && sortedFields.length > 0)
                    ? Serializer._sortRowsByKeyCanonical(block, sortedFields)
                    : block.rows;

                for (const row of sortedRows) {
                    const values = [];
                    for (const field of sortedFields) {
                        const value = row[field];
                        values.push(ISONLSerializer._valueToISONL(value, isFloatField(row, field)));
                    }

                    const valuesStr = values.join(' ');
                    lines.push(`${header}|${fieldsStr}|${valuesStr}`);
                }
            }

            return lines.join('\n');
        }
    }

    /**
     * Parse an ISONL string into a Document.
     * @param {string} text - ISONL formatted string
     * @returns {Document} Document object containing parsed blocks
     */
    function loadsISONL(text, options = {}) {
        const parser = new ISONLParser(options);
        return parser.parseToDocument(text);
    }

    /**
     * Serialize a Document to ISONL string.
     * @param {Document} doc - Document to serialize
     * @returns {string} ISONL formatted string
     */
    function dumpsISONL(doc) {
        return ISONLSerializer.dumps(doc);
    }

    /**
     * Convert ISON format to ISONL format.
     * @param {string} isonText - ISON formatted string
     * @returns {string} ISONL formatted string
     */
    function isonToISONL(isonText) {
        const doc = loads(isonText);
        return dumpsISONL(doc);
    }

    /**
     * Convert ISONL format to ISON format.
     * @param {string} isonlText - ISONL formatted string
     * @returns {string} ISON formatted string
     */
    function isonlToISON(isonlText) {
        const doc = loadsISONL(isonlText);
        return dumps(doc);
    }

    /**
     * Stream parse ISONL from an array of lines.
     * Generator function that yields ISONLRecord objects one at a time.
     * @param {string[]} lines - Array of ISONL lines
     * @yields {ISONLRecord} ISONLRecord objects
     */
    function* isonlStream(lines) {
        const parser = new ISONLParser();
        for (let i = 0; i < lines.length; i++) {
            const record = parser.parseLine(lines[i], i + 1);
            if (record) {
                yield record;
            }
        }
    }

    /**
     * Serialize a Document to canonical ISON string.
     *
     * Canonical form produces byte-identical output across all implementations
     * for the same logical data. Blocks are sorted ordinal-string by key
     * (kind.name), rows within each block are sorted ordinal-string by the
     * first column value (conventionally 'id'), using single-space delimiter
     * and no alignment.
     *
     * @param {Document} doc - Document to serialize
     * @returns {string} Canonical ISON formatted string (deterministic, sorted)
     */
    function dumpsCanonical(doc) {
        return Serializer.dumpsCanonical(doc);
    }

    /**
     * Serialize a Document to canonical ISONL string.
     *
     * Canonical form produces byte-identical output across all implementations
     * for the same logical data. Blocks are sorted ordinal-string by key
     * (kind.name), rows within each block are sorted ordinal-string by the
     * first column value (conventionally 'id').
     *
     * @param {Document} doc - Document to serialize
     * @returns {string} Canonical ISONL formatted string (deterministic, sorted)
     */
    function dumpsCanonicalISONL(doc) {
        return ISONLSerializer.dumpsCanonical(doc);
    }

    // =============================================================================
    // Export
    // =============================================================================

    const ISON = {
        // Classes
        Reference,
        FieldInfo,
        Block,
        Document,
        ISONError,
        ISONSyntaxError,
        ISONNameError,
        ISONLRecord,
        ISONLParser,
        ISONLSerializer,

        // ISON Functions
        loads,
        dumps,
        dumpsCanonical,
        fromDict,
        jsonToISON,
        isonToJSON,

        // ISONL Functions
        loadsISONL,
        dumpsISONL,
        dumpsCanonicalISONL,
        isonToISONL,
        isonlToISON,
        isonlStream,

        // Version
        version: '1.3.0'
    };

    // Export for different environments
    if (typeof module !== 'undefined' && module.exports) {
        // Node.js / CommonJS
        module.exports = ISON;
    } else if (typeof define === 'function' && define.amd) {
        // AMD
        define(function() { return ISON; });
    } else {
        // Browser global
        global.ISON = ISON;
    }

})(typeof window !== 'undefined' ? window : global);
