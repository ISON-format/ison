/**
 * Floats are written in plain decimal, never with an exponent: no ISON reader
 * takes "1e+21" or "8.95e-14" as a number, so a float written that way came
 * back as a string. Mirrors ison-ts/src/float_format.test.ts.
 */

const ISON = require('../src/ison-parser.js');

let passed = 0;
let failed = 0;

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

function assertEqual(actual, expected, message) {
    if (actual !== expected) {
        throw new Error(`${message || 'Assertion failed'}\n  Expected: ${JSON.stringify(expected)}\n  Got: ${JSON.stringify(actual)}`);
    }
}

const CASES = [
    [1e21, '1000000000000000000000.0'],
    [1e20, '100000000000000000000.0'],
    [8.95e-14, '0.0000000000000895'],
    [1.5e-7, '0.00000015'],
    [1e-6, '0.000001'],
    [-2.5e-7, '-0.00000025'],
    [1.7976931348623157e308, '17976931348623157' + '0'.repeat(292) + '.0'],
    [5e-324, '0.' + '0'.repeat(323) + '5'],
    [1.0, '1.0'],
    [0.1, '0.1'],
    [0.30000000000000004, '0.30000000000000004'],
    [123456789.12345679, '123456789.12345679'],
];

const WRITERS = [
    ['dumps', (d) => ISON.dumps(d)],
    ['dumpsCanonical', ISON.dumpsCanonical],
    ['dumpsISONL', ISON.dumpsISONL],
    ['dumpsCanonicalISONL', ISON.dumpsCanonicalISONL],
];

for (const [value, text] of CASES) {
    test(`${text.slice(0, 30)} is plain decimal and reads back as the same float`, () => {
        const doc = ISON.loads(`table.t\nid v\n1 ${text}`);
        assertEqual(doc.blocks[0].rows[0].v, value, 'value');
        for (const [name, write] of WRITERS) {
            const out = write(doc);
            assertEqual(out.endsWith(text), true, `${name} ends with the plain decimal`);
            assertEqual(/\d[eE][+-]?\d/.test(out), false, `${name} has no exponent`);
        }
    });
}

test('a number built in code that is not a float is written without a point', () => {
    const doc = new ISON.Document();
    doc.blocks.push(new ISON.Block('table', 't', ['id', 'v'], [{ id: 1, v: 1e21 }, { id: 2, v: 1.5e-7 }]));
    const out = ISON.dumpsCanonical(doc);
    assertEqual(out, 'table.t\nid v\n1 1000000000000000000000\n2 0.00000015');
});

test('an exponent token stays a string', () => {
    assertEqual(ISON.loads('table.t\nid v\n1 1e21').blocks[0].rows[0].v, '1e21');
});

// A JavaScript number has one zero type: -0 is the float -0.0, so it is
// written with its sign. An integer token "-0" reads as +0.
test('the float -0.0 survives a round trip', () => {
    const doc = ISON.loads('table.t\nid v\n1 -0.0');
    assertEqual(Object.is(doc.blocks[0].rows[0].v, -0), true);
    assertEqual(ISON.dumpsCanonical(doc), 'table.t\nid v\n1 -0.0');
});

test('the integer token -0 reads as 0 and is written as 0', () => {
    const doc = ISON.loads('table.t\nid v\n1 -0');
    assertEqual(Object.is(doc.blocks[0].rows[0].v, 0), true);
    assertEqual(ISON.dumpsCanonical(doc), 'table.t\nid v\n1 0');
});

test('a -0 built in code is the float -0.0', () => {
    const doc = ISON.loads('table.t\nid v\n1 1');
    doc.blocks[0].rows[0].v = -0;
    assertEqual(ISON.dumpsCanonical(doc), 'table.t\nid v\n1 -0.0');
});

console.log('\n' + '='.repeat(50));
console.log(`Tests: ${passed + failed} | Passed: ${passed} | Failed: ${failed}`);
console.log('='.repeat(50));
if (failed > 0) process.exit(1);
