<p align="center">
  <img src="https://raw.githubusercontent.com/ISON-format/ison/main/images/ison_logo_git.png" alt="ISON Logo">
</p>


# ison-ts

[![npm version](https://badge.fury.io/js/ison-ts.svg)](https://badge.fury.io/js/ison-ts)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.0+-blue.svg)](https://www.typescriptlang.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Tests](https://img.shields.io/badge/tests-23%20passed-brightgreen.svg)]()

A TypeScript implementation of the ISON (Interchange Simple Object Notation) parser.

ISON is a minimal, LLM-friendly data serialization format optimized for:
- Graph databases
- Multi-agent systems
- RAG pipelines
- Token-efficient AI/ML workflows

## Features

- **Full TypeScript Support**: Complete type definitions
- **Zero Dependencies**: No external runtime dependencies
- **Full ISON Support**: Tables, objects, references, type annotations
- **ISONL Streaming**: Line-based format for large datasets
- **JSON Export**: Convert ISON to JSON
- **Built-in Validation**: Zod-like schema validation (see below)
- **Browser & Node.js**: Works in both environments

## Installation

```bash
npm install ison-ts
# or
yarn add ison-ts
# or
pnpm add ison-ts
```

## Quick Start

```typescript
import { parse, dumps, fromDict, Reference } from 'ison-ts';

// Parse ISON text
const isonText = `
table.users
id:int name:string email active:bool
1 Alice alice@example.com true
2 Bob bob@example.com false
`;

const doc = parse(isonText);

// Access blocks
const users = doc.getBlock('users');
console.log(`Users: ${users.size()}`);

// Access values with type checking
for (const row of users.rows) {
    console.log(`${row.id}: ${row.name} (${row.active ? 'active' : 'inactive'})`);
}

// Convert to JSON
const json = doc.toJson();

// Serialize back to ISON
const isonOutput = dumps(doc);
```

## API Reference

### Parsing

```typescript
import { parse, loads, loadsIsonl } from 'ison-ts';

// Parse from string
const doc = parse(text);
const doc = loads(text);  // Alias

// Parse ISONL
const doc = loadsIsonl(isonlText);
```

### Serialization

```typescript
import { dumps, dumpsIsonl } from 'ison-ts';

// To ISON string
const ison = dumps(doc);
const ison = dumps(doc, false);  // No column alignment

// To ISONL
const isonl = dumpsIsonl(doc);

// To JSON
const json = doc.toJson();
const json = doc.toJson(4);  // Custom indent
```

### Creating Documents

```typescript
import { fromDict, Document, Block } from 'ison-ts';

// From plain object
const data = {
    products: [
        { id: 1, name: 'Widget', price: 29.99 },
        { id: 2, name: 'Gadget', price: 49.99 }
    ]
};
const doc = fromDict(data);

// Programmatically
const doc = new Document();
const block = new Block('table', 'users');
block.fields = ['id', 'name'];
block.fieldInfo = [
    { name: 'id', type: 'int', isComputed: false },
    { name: 'name', type: 'string', isComputed: false }
];
block.rows = [
    { id: 1, name: 'Alice' },
    { id: 2, name: 'Bob' }
];
doc.blocks.push(block);
```

### Document Access

```typescript
const doc = parse(text);

// Check if block exists
if (doc.has('users')) {
    const users = doc.getBlock('users');

    // Block properties
    users.kind;       // 'table', 'object', 'meta'
    users.name;       // 'users'
    users.size();     // Row count
    users.fields;     // Field names

    // Access rows
    for (const row of users.rows) {
        // Row is Record<string, Value>
    }
}
```

### Type Checking

```typescript
import {
    isNull, isBool, isInt, isFloat, isString, isReference,
    Value, Reference
} from 'ison-ts';

const value: Value = row.someField;

if (isNull(value)) { /* null */ }
if (isBool(value)) { /* boolean */ }
if (isInt(value)) { /* integer */ }
if (isFloat(value)) { /* number */ }
if (isString(value)) { /* string */ }
if (isReference(value)) {
    const ref: Reference = value;
    ref.id;              // Referenced ID
    ref.type;            // Optional type/namespace
    ref.isRelationship(); // true if UPPERCASE type
    ref.toIson();        // ':type:id' or ':id'
}
```

### References

```typescript
import { Reference } from 'ison-ts';

// Simple reference :42
const ref = new Reference('42');
ref.toIson();  // ':42'

// Namespaced reference :user:101
const ref = new Reference('101', 'user');
ref.getNamespace();  // 'user'
ref.isRelationship(); // false

// Relationship reference :MEMBER_OF:10
const ref = new Reference('10', 'MEMBER_OF');
ref.isRelationship();     // true
ref.relationshipType();   // 'MEMBER_OF'
```

### Field Info

```typescript
// Access type annotations
for (const fi of block.fieldInfo) {
    fi.name;        // Field name
    fi.type;        // Optional type annotation
    fi.isComputed;  // true if type is 'computed'
}

// Query field types
const type = block.getFieldType('price');  // string | undefined
const computed = block.getComputedFields(); // string[]
```

### ISONL Format

ISONL is a line-based streaming format where each line is self-contained:

```
table.users|id name email|1 Alice alice@example.com
table.users|id name email|2 Bob bob@example.com
```

```typescript
import { isonToIsonl, isonlToIson } from 'ison-ts';

// Convert between formats
const isonl = isonToIsonl(isonText);
const ison = isonlToIson(isonlText);
```

## Integers Beyond 2^53

A JavaScript Number holds an integer exactly only up to `9007199254740991`. By default a larger integer token is rounded to the nearest double, so `9007199254740993` and `9007199254740992` read as the same value. If your data can hold such ids, choose what the reader does:

```typescript
import { loads, dumpsCanonical } from 'ison-ts';

const doc = loads(text, { largeIntegers: 'bigint' });  // also loadsIsonl(text, options)
doc.blocks[0].rows[0].id;   // 9007199254740993n
```

- `"round"` (default): today's behaviour.
- `"error"`: throws `ISONSyntaxError` naming the token and its line.
- `"bigint"`: returns an exact `BigInt`. Integers within ±(2^53−1) stay plain Numbers, so only the values that need it change type. Writers emit a `bigint` as its exact digits.

Floats, quoted strings and references are unaffected. `toJson()` refuses a `bigint`, since JSON cannot carry it; use `toDict()` or convert it first.

## Usage with LLMs

### OpenAI Integration

```typescript
import OpenAI from 'openai';
import { fromDict, dumps } from 'ison-ts';

const openai = new OpenAI();

async function queryWithContext(question: string, contextData: object) {
    const isonContext = dumps(fromDict(contextData));

    const response = await openai.chat.completions.create({
        model: 'gpt-4',
        messages: [{
            role: 'user',
            content: `Context:\n${isonContext}\n\nQuestion: ${question}`
        }]
    });

    return response.choices[0].message.content;
}
```

### Anthropic Claude Integration

```typescript
import Anthropic from '@anthropic-ai/sdk';
import { fromDict, dumps } from 'ison-ts';

const anthropic = new Anthropic();

async function queryWithContext(question: string, contextData: object) {
    const isonContext = dumps(fromDict(contextData));

    const message = await anthropic.messages.create({
        model: 'claude-3-5-sonnet-20241022',
        max_tokens: 1024,
        messages: [{
            role: 'user',
            content: `Context:\n${isonContext}\n\nQuestion: ${question}`
        }]
    });

    return message.content[0].text;
}
```

## ISON Format Quick Reference

```
# Comment

table.users                    # Block header: kind.name
id:int name:string active:bool # Field definitions with optional types
1 Alice true                   # Data rows
2 "Bob Smith" false           # Quoted strings for spaces
3 ~ null                       # null values (~ or null)

table.orders
id user_id product
1 :1 Widget                    # :1 = reference to id 1
2 :user:42 Gadget             # :user:42 = namespaced reference
3 :MEMBER_OF:10 Thing          # :MEMBER_OF:10 = relationship reference

object.config                  # Single-row object block
key value
debug true
---                            # Summary separator
Total 100                      # Summary row
```

## Test Results

All tests passing:

```
 ✓ src/index.test.ts (23 tests)

 Test Files  1 passed (1)
      Tests  23 passed (23)
```

Test coverage includes:
- Basic parsing and serialization
- Type annotations and inference
- References (simple, namespaced, relationship)
- ISONL streaming format
- JSON conversion
- Error handling

Run tests with:
```bash
npm test
```

## Built-in Validation (Zod-like)

ison-ts includes a built-in validation module with a Zod-like API:

```typescript
import { validation } from 'ison-ts';
const { i, document, ValidationError } = validation;

// Define schemas
const UserSchema = i.table('users', {
  id: i.int(),
  name: i.string().min(1).max(100),
  email: i.string().email(),
  active: i.boolean().default(true),
});

const OrderSchema = i.table('orders', {
  id: i.string(),
  user_id: i.ref(),
  total: i.number().positive(),
});

// Create document schema
const DocSchema = document({
  users: UserSchema,
  orders: OrderSchema,
});

// Parse and validate
const doc = parse(isonText);
const validated = DocSchema.parse(doc.toDict());

// Safe parse (no throw)
const result = DocSchema.safeParse(data);
if (!result.success) {
  console.log(result.error.errors);
}
```

Features:
- **String validation**: `min()`, `max()`, `email()`, `url()`, `regex()`
- **Number validation**: `min()`, `max()`, `int()`, `positive()`, `negative()`
- **Reference validation**: ISON reference support
- **Object/Array schemas**: With extend, pick, omit
- **Custom refinements**: `refine(fn, message)`
- **Type inference**: `InferType<typeof Schema>`

> **Note:** The standalone `isonantic-ts` package is deprecated. Use `ison-ts/validation` instead.

## Links

- [Documentation](https://www.ison.dev) | [www.getison.com](https://www.getison.com)
- [Specification](https://www.ison.dev/spec.html)
- [JavaScript Package](https://www.npmjs.com/package/ison-parser)
- [GitHub](https://github.com/ISON-format/ison)

## License

MIT License
