/**
 * Type declarations for ison-parser/validation (Zod-like schemas for ISON).
 *
 * Written by hand from src/validation.js; keep them in step when the API
 * changes.
 */

export const version: string;

/** One failed check: the field path, what is wrong, and the offending value. */
export interface FieldError {
    field: string;
    message: string;
    value?: unknown;
}

export class ISONanticError extends Error {
    constructor(message: string);
}

export class ValidationError extends ISONanticError {
    constructor(errors: FieldError[], message?: string);
    errors: FieldError[];
    /** One `field: message` per line. */
    format(): string;
}

export type SafeParseResult<T> =
    | { success: true; data: T }
    | { success: false; error: ValidationError };

export type Infer<S> = S extends { parse(value: unknown): infer T } ? T : never;

export class Schema<T = unknown> {
    /** Accept null/undefined. */
    optional(): this;
    /** Use `value` when the input is null/undefined (implies optional). */
    default(value: T): this;
    describe(desc: string): this;
    refine(validator: (value: T) => boolean, message?: string): this;
    /** Throws `ValidationError` on failure. */
    parse(value: unknown): T;
    safeParse(value: unknown): SafeParseResult<T>;
}

export class StringSchema extends Schema<string> {
    min(length: number): this;
    max(length: number): this;
    length(len: number): this;
    email(): this;
    url(): this;
    regex(pattern: RegExp): this;
}

export class NumberSchema extends Schema<number> {
    min(value: number): this;
    max(value: number): this;
    int(): this;
    positive(): this;
    negative(): this;
}

export class BooleanSchema extends Schema<boolean> {}

export class NullSchema extends Schema<null> {}

export class ReferenceSchema extends Schema<import('./ison-parser').Reference> {
    /** Require the reference to name this namespace/type. */
    type(refType: string): this;
}

export type Shape = Record<string, Schema<any>>;
export type InferShape<S extends Shape> = { [K in keyof S]: Infer<S[K]> };

export class ObjectSchema<S extends Shape = Shape> extends Schema<InferShape<S>> {
    constructor(shape: S);
    extend<E extends Shape>(shape: E): ObjectSchema<S & E>;
    pick<K extends keyof S>(...keys: K[]): ObjectSchema<Pick<S, K>>;
    omit<K extends keyof S>(...keys: K[]): ObjectSchema<Omit<S, K>>;
}

export class ArraySchema<I extends Schema<any> = Schema<any>> extends Schema<Array<Infer<I>>> {
    constructor(itemSchema: I);
    min(length: number): this;
    max(length: number): this;
    length(len: number): this;
}

export class TableSchema<S extends Shape = Shape> extends Schema<Array<InferShape<S>>> {
    constructor(name: string, shape: S);
    blockName: string;
}

export class DocumentSchema<S extends Record<string, Schema<any>> = Record<string, Schema<any>>> {
    constructor(shape: S);
    parse(doc: import('./ison-parser').Document): InferShape<S>;
    safeParse(doc: import('./ison-parser').Document): SafeParseResult<InferShape<S>>;
}

/** Schema builder, `i.string()`, `i.table('users', { ... })`, ... */
export const i: {
    string(): StringSchema;
    number(): NumberSchema;
    int(): NumberSchema;
    float(): NumberSchema;
    boolean(): BooleanSchema;
    bool(): BooleanSchema;
    null(): NullSchema;
    ref(): ReferenceSchema;
    reference(): ReferenceSchema;
    object<S extends Shape>(shape: S): ObjectSchema<S>;
    array<I extends Schema<any>>(schema: I): ArraySchema<I>;
    table<S extends Shape>(name: string, shape: S): TableSchema<S>;
    optional<T extends Schema<any>>(schema: T): T;
};

export function document<S extends Record<string, Schema<any>>>(shape: S): DocumentSchema<S>;

export interface GeneratePromptOptions {
    description?: string;
    examples?: boolean;
}

/** Prompt text telling an LLM which ISON shape to answer with. */
export function generatePrompt(schema: Schema<any>, options?: GeneratePromptOptions): string;
