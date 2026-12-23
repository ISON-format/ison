/**
 * The type declarations in src/*.d.ts are written by hand, so they can drift
 * from the code. This checks the part that can be checked without a TypeScript
 * toolchain: every runtime export has a declaration, every declared value has a
 * runtime export, and every public method of an exported class is declared.
 */

const fs = require('fs');
const path = require('path');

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

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function declared(file) {
    const text = fs.readFileSync(path.join(__dirname, '..', 'src', file), 'utf8');
    const values = new Set();
    const classes = new Map();
    for (const m of text.matchAll(/^export (?:declare )?(function|const|class)\s+([A-Za-z_$][\w$]*)/gm)) {
        values.add(m[2]);
        if (m[1] === 'class') {
            const start = m.index + m[0].length;
            const end = text.indexOf('\n}', start);
            classes.set(m[2], text.slice(start, end));
        }
    }
    return { values, classes, text };
}

function check(label, moduleFile, dtsFile) {
    const runtime = require(path.join('..', 'src', moduleFile));
    const { values, classes } = declared(dtsFile);

    test(`${label}: every runtime export is declared`, () => {
        const missing = Object.keys(runtime).filter(k => k !== 'default' && !values.has(k));
        if (missing.length) throw new Error('not declared: ' + missing.join(', '));
    });

    test(`${label}: every declared value exists at runtime`, () => {
        const missing = [...values].filter(k => !(k in runtime));
        if (missing.length) throw new Error('declared but absent: ' + missing.join(', '));
    });

    test(`${label}: every public class method is declared`, () => {
        const missing = [];
        for (const [name, body] of classes) {
            const cls = runtime[name];
            if (typeof cls !== 'function') continue;
            // A subclass inherits what its ancestors declare.
            let inherited = body;
            for (let p = Object.getPrototypeOf(cls); p && p.name && classes.has(p.name); p = Object.getPrototypeOf(p)) {
                inherited += '\n' + classes.get(p.name);
            }
            const names = Object.getOwnPropertyNames(cls.prototype)
                .filter(n => n !== 'constructor' && !n.startsWith('_'));
            for (const n of names) {
                if (!new RegExp(`(^|\\s)(get |set |static )?${escapeRegExp(n)}\\s*[(:?<]`, 'm').test(inherited)) {
                    missing.push(`${name}.${n}`);
                }
            }
            for (const n of Object.getOwnPropertyNames(cls).filter(
                n => typeof cls[n] === 'function' && !['length', 'name', 'prototype'].includes(n) && !n.startsWith('_'))) {
                if (!new RegExp(`static\\s+${escapeRegExp(n)}\\s*[(<]`).test(body)) missing.push(`${name}.${n} (static)`);
            }
        }
        if (missing.length) throw new Error('not declared: ' + missing.join(', '));
    });
}

check('ison-parser', 'ison-parser.js', 'ison-parser.d.ts');
check('validation', 'validation.js', 'validation.d.ts');

test('the default export lists every function', () => {
    const { text } = declared('ison-parser.d.ts');
    const block = text.slice(text.indexOf('declare const ISON'), text.indexOf('export default ISON'));
    const runtime = require('../src/ison-parser.js');
    const missing = Object.keys(runtime).filter(k => !new RegExp(`\\b${escapeRegExp(k)}\\b`).test(block));
    if (missing.length) throw new Error('missing from the default export: ' + missing.join(', '));
});

console.log('\n' + '='.repeat(50));
console.log(`Tests: ${passed + failed} | Passed: ${passed} | Failed: ${failed}`);
console.log('='.repeat(50));
if (failed > 0) process.exit(1);
