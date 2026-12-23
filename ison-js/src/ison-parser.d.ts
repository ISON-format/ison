/**
 * Type declarations for ison-parser (ISON / ISONL reader and writer).
 *
 * Written by hand from src/ison-parser.js; keep them in step when the API
 * changes.
 */

/** A cell value. `bigint` appears only when read with `largeIntegers: 'bigint'`. */
export type Value = null | boolean | number | bigint | string | Reference;

/** A row: field name to value. */
export type Row = Record<string, Value>;

/**
 * What a reader does with an integer token outside ±(2^53−1), which a
 * JavaScript Number cannot hold exactly.
 *
 * - `'round'` (default): read it as a Number, rounding to the nearest double.
 * - `'error'`: throw an `ISONSyntaxError` naming the token and its line.
 * - `'bigint'`: return an exact `BigInt`. Integers inside the safe range stay
 *   plain Numbers.
 *
 * Floats, quoted strings and references are not affected in any mode.
 */
export type LargeIntegers = 'round' | 'error' | 'bigint';

export interface ParseOptions {
    /** How to read an integer token beyond ±(2^53−1) (default: 'round') */
    largeIntegers?: LargeIntegers;
}

export interface FromDictOptions {
    /** Flatten nested objects into separate tables (default: true) */
    flatten?: boolean;
    /** Auto-generate references for relationships (default: true) */
    autoRefs?: boolean;
}

export interface JsonToIsonOptions extends FromDictOptions {
    /** Align columns in the output (default: true) */
    alignColumns?: boolean;
}

export class Reference {
    constructor(id: string, type?: string | null);
    id: string;
    type: string | null;
    toString(): string;
    toISON(): string;
    toJSON(): string;
    isRelationship(): boolean;
    readonly relationshipType: string | null;
    readonly namespace: string | null;
}

export class FieldInfo {
    constructor(name: string, type?: string | null, isComputed?: boolean);
    name: string;
    type: string | null;
    isComputed: boolean;
    static parse(fieldStr: string): FieldInfo;
    toString(): string;
}

export class Block {
    constructor(
        kind: string,
        name: string,
        fields: string[],
        rows: Row[],
        fieldInfo?: FieldInfo[],
        summary?: Row[] | null
    );
    kind: string;
    name: string;
    fields: string[];
    rows: Row[];
    fieldInfo: FieldInfo[];
    summary: Row[] | null;
    toString(): string;
    toDict(): Record<string, unknown[]>;
    getFieldType(fieldName: string): string | null;
    getComputedFields(): string[];
}

export class Document {
    constructor(blocks?: Block[]);
    blocks: Block[];
    getBlock(name: string): Block | null;
    toDict(): Record<string, unknown[]>;
    /** Throws `ISONError` if a value is a `bigint`: JSON cannot carry it. */
    toJSON(indent?: number): string;
}

export class ISONError extends Error {
    constructor(message: string);
}

export class ISONSyntaxError extends ISONError {
    constructor(message: string, line?: number, col?: number);
    line: number;
    col: number;
}

/** A block or field name has no unambiguous ISON encoding. */
export class ISONNameError extends ISONError {
    constructor(message: string);
}

export class ISONLRecord {
    constructor(kind: string, name: string, fields: string[], values: Value[], fieldInfo?: FieldInfo[]);
    kind: string;
    name: string;
    fields: string[];
    values: Value[];
    fieldInfo: FieldInfo[];
    toString(): string;
    toBlockKey(): string;
}

export class ISONLParser {
    constructor(options?: ParseOptions);
    parseLine(line: string, lineNum?: number): ISONLRecord | null;
    parseString(text: string): ISONLRecord[];
    parseToDocument(text: string): Document;
}

export class ISONLSerializer {
    static dumps(doc: Document): string;
    static dumpsCanonical(doc: Document): string;
}

/** Parse an ISON string into a Document. */
export function loads(text: string, options?: ParseOptions): Document;
/** Serialize a Document to ISON. Unaligned unless `alignColumns` is true. */
export function dumps(doc: Document, alignColumns?: boolean): string;
/** Serialize a Document to canonical ISON (ISONCS): sorted, byte-identical across ports. */
export function dumpsCanonical(doc: Document): string;
export function fromDict(data: Record<string, unknown>, options?: FromDictOptions): Document;
export function jsonToISON(json: string | Record<string, unknown>, options?: JsonToIsonOptions): string;
export function isonToJSON(isonText: string): Record<string, unknown[]>;

/** Parse an ISONL string into a Document. */
export function loadsISONL(text: string, options?: ParseOptions): Document;
export function dumpsISONL(doc: Document): string;
export function dumpsCanonicalISONL(doc: Document): string;
export function isonToISONL(isonText: string): string;
export function isonlToISON(isonlText: string): string;
/** Stream-parse ISONL lines, yielding one record per non-empty line. */
export function isonlStream(lines: string[]): Generator<ISONLRecord, void, undefined>;

export const version: string;

declare const ISON: {
    Reference: typeof Reference;
    FieldInfo: typeof FieldInfo;
    Block: typeof Block;
    Document: typeof Document;
    ISONError: typeof ISONError;
    ISONSyntaxError: typeof ISONSyntaxError;
    ISONNameError: typeof ISONNameError;
    ISONLRecord: typeof ISONLRecord;
    ISONLParser: typeof ISONLParser;
    ISONLSerializer: typeof ISONLSerializer;
    loads: typeof loads;
    dumps: typeof dumps;
    dumpsCanonical: typeof dumpsCanonical;
    fromDict: typeof fromDict;
    jsonToISON: typeof jsonToISON;
    isonToJSON: typeof isonToJSON;
    loadsISONL: typeof loadsISONL;
    dumpsISONL: typeof dumpsISONL;
    dumpsCanonicalISONL: typeof dumpsCanonicalISONL;
    isonToISONL: typeof isonToISONL;
    isonlToISON: typeof isonlToISON;
    isonlStream: typeof isonlStream;
    version: string;
};

export default ISON;
