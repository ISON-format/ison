/**
 * Integer tokens beyond ±(2^53−1): a JavaScript Number cannot hold them, so
 * the reader needs a choice between rounding (the 1.x default), refusing, and
 * exact BigInt. Mirrors ison-ts/src/integers.test.ts.
 */

const ISON = require('../src/ison-parser.js');
const { Block, Document, ISONSyntaxError } = ISON;

let passed = 0;
let failed = 0;

function assert(condition, message) {
    if (!condition) throw new Error(message || 'Assertion failed');
}

function assertEqual(actual, expected, message) {
    if (actual !== expected) {
        throw new Error(`${message || 'Assertion failed'}\n  Expected: ${String(expected)} (${typeof expected})\n  Got: ${String(actual)} (${typeof actual})`);
    }
}

function assertThrows(fn, ErrorType, includes) {
    try {
        fn();
    } catch (e) {
        assert(e instanceof ErrorType, `expected ${ErrorType.name}, got ${e && e.name}: ${e && e.message}`);
        if (includes) assert(e.message.includes(includes), `message ${JSON.stringify(e.message)} should include ${includes}`);
        return e;
    }
    throw new Error('expected a throw');
}

function test(name, fn) {
    try {
        fn();
        console.log(`[PASS] ${name}`);
        passed++;
    } catch (e) {
        console.log(`[FAIL] ${name}: ${e.message}`);
        failed++;
    }
}

const SAFE_MAX = '9007199254740991';
const BEYOND = [
    '9007199254740992',
    '9007199254740993',
    '-9007199254740992',
    '-9007199254740993',
    '9223372036854775807',
    '-9223372036854775808',
    '1234567890123456789012345',
];

const doc1 = (a, b) => `nodes.p\nid n\n${a} ${b}`;
const bigDoc = (tok) => {
    const b = new Block('table', 't', ['id', 'n'], [{ id: BigInt(tok), n: 1 }]);
    const d = new Document();
    d.blocks.push(b);
    return d;
};

// ---- round (default) ---------------------------------------------------------

test('round is the default and keeps 1.x behaviour', () => {
    const row = ISON.loads(doc1('9007199254740993', '9007199254740993')).blocks[0].rows[0];
    assertEqual(row.id, 9007199254740992);
    assertEqual(row.n, 9007199254740992);
});

test('an explicit round does the same', () => {
    const row = ISON.loads(doc1('9007199254740993', '1'), { largeIntegers: 'round' }).blocks[0].rows[0];
    assertEqual(row.id, 9007199254740992);
});

// ---- error -------------------------------------------------------------------

for (const tok of BEYOND) {
    test(`error: refuses ${tok}, naming the token and the line`, () => {
        const e = assertThrows(() => ISON.loads(doc1('1', tok), { largeIntegers: 'error' }), ISONSyntaxError, tok);
        assertEqual(e.line, 3, 'line');
    });
}

test('error: accepts ±(2^53−1) exactly', () => {
    const row = ISON.loads(doc1(SAFE_MAX, '-' + SAFE_MAX), { largeIntegers: 'error' }).blocks[0].rows[0];
    assertEqual(row.id, 9007199254740991);
    assertEqual(row.n, -9007199254740991);
});

test('error: leaves floats and quoted strings alone', () => {
    const row = ISON.loads(doc1('100000000000000000000.0', '"9007199254740993"'), { largeIntegers: 'error' }).blocks[0].rows[0];
    assertEqual(row.id, 1e20);
    assertEqual(row.n, '9007199254740993');
});

test('error: applies to ISONL', () => {
    assertThrows(
        () => ISON.loadsISONL('table.t|id n|1 9007199254740993', { largeIntegers: 'error' }),
        ISONSyntaxError, '9007199254740993'
    );
});

test('negative zero: an integer -0 token is the integer 0, written 0', () => {
    const d = ISON.loads(doc1('-0', '-00'));
    assert(Object.is(d.blocks[0].rows[0].id, 0), 'id should be +0');
    assert(Object.is(d.blocks[0].rows[0].n, 0), 'n should be +0');
    assertEqual(ISON.dumpsCanonical(d), 'nodes.p\nid n\n0 0');
});

test('negative zero: the float -0.0 keeps its sign', () => {
    assertEqual(ISON.dumpsCanonical(ISON.loads(doc1('1', '-0.0'))), 'nodes.p\nid n\n1 -0.0');
});

test('negative zero: same in every largeIntegers mode and in ISONL', () => {
    for (const mode of ['round', 'error', 'bigint']) {
        assertEqual(ISON.dumpsCanonical(ISON.loads(doc1('-0', '1'), { largeIntegers: mode })), 'nodes.p\nid n\n0 1');
    }
    assertEqual(ISON.dumpsISONL(ISON.loadsISONL('table.t|id|-0')), 'table.t|id|0');
});

test('an unknown mode is refused, not silently treated as round', () => {
    assertThrows(() => ISON.loads(doc1('1', '2'), { largeIntegers: 'exact' }), Error, 'largeIntegers');
});

// ---- bigint ------------------------------------------------------------------

for (const tok of BEYOND) {
    test(`bigint: reads ${tok} exactly`, () => {
        const row = ISON.loads(doc1(tok, tok), { largeIntegers: 'bigint' }).blocks[0].rows[0];
        assertEqual(row.id, BigInt(tok));
        assertEqual(row.n, BigInt(tok));
    });
}

test('bigint: ±(2^53−1) stays an ordinary number', () => {
    const row = ISON.loads(doc1(SAFE_MAX, '-' + SAFE_MAX), { largeIntegers: 'bigint' }).blocks[0].rows[0];
    assertEqual(row.id, 9007199254740991);
    assertEqual(row.n, -9007199254740991);
});

test('bigint: adjacent large ids stay distinct', () => {
    const rows = ISON.loads(
        'nodes.p\nid\n9007199254740992\n9007199254740993\n9007199254740994',
        { largeIntegers: 'bigint' }
    ).blocks[0].rows;
    assertEqual(rows[0].id, 9007199254740992n);
    assertEqual(rows[1].id, 9007199254740993n);
    assertEqual(rows[2].id, 9007199254740994n);
});

test('bigint: floats are unaffected', () => {
    const row = ISON.loads(doc1('100000000000000000000.0', '1.5'), { largeIntegers: 'bigint' }).blocks[0].rows[0];
    assertEqual(row.id, 1e20);
});

test('reference ids are exact text in every mode', () => {
    const row = ISON.loads(doc1(':9007199254740993', ':user:9007199254740993')).blocks[0].rows[0];
    assertEqual(String(row.id.id), '9007199254740993');
    assertEqual(String(row.n.id), '9007199254740993');
});

const BIGINT_WRITERS = [
    ['dumps', (d) => ISON.dumps(d), ISON.loads],
    ['dumpsCanonical', ISON.dumpsCanonical, ISON.loads],
    ['dumpsISONL', ISON.dumpsISONL, ISON.loadsISONL],
    ['dumpsCanonicalISONL', ISON.dumpsCanonicalISONL, ISON.loadsISONL],
];

for (const [name, write, read] of BIGINT_WRITERS) {
    for (const tok of BEYOND) {
        test(`${name}: writes ${tok} bare and reads it back as the same integer`, () => {
            const out = write(bigDoc(tok));
            assert(out.includes(tok), `${JSON.stringify(out)} should contain ${tok}`);
            assert(!out.includes(`"${tok}"`), 'must not be quoted');
            assertEqual(read(out, { largeIntegers: 'bigint' }).blocks[0].rows[0].id, BigInt(tok));
        });
    }
}

test('canonical bytes of exact integers are their digits (ison-py output)', () => {
    const d = ISON.loads(doc1('9007199254740993', '-9223372036854775808'), { largeIntegers: 'bigint' });
    assertEqual(ISON.dumpsCanonical(d), 'nodes.p\nid n\n9007199254740993 -9223372036854775808');
});

// ---- toDict / toJSON ---------------------------------------------------------

test('toDict passes a bigint through', () => {
    const d = ISON.loads(doc1('9007199254740993', '1'), { largeIntegers: 'bigint' });
    assertEqual(d.toDict().p[0].id, 9007199254740993n);
});

test('toJSON refuses a bigint with a message that says what to do', () => {
    const d = ISON.loads(doc1('9007199254740993', '1'), { largeIntegers: 'bigint' });
    assertThrows(() => d.toJSON(), ISON.ISONError, '9007199254740993');
});

console.log('\n' + '='.repeat(50));
console.log(`Tests: ${passed + failed} | Passed: ${passed} | Failed: ${failed}`);
console.log('='.repeat(50));
if (failed > 0) process.exit(1);
