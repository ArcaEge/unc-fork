import assert from 'node:assert/strict';
import { test } from 'node:test';
import { localText } from '../src/core/local-text.js';

const bytes = (...parts) => Uint8Array.from(parts.flatMap((part) => (typeof part === 'string' ? [...part].map((c) => c.charCodeAt(0)) : part)));

test('names are read as what the program that wrote them used', () => {
    assert.equal(localText(new TextEncoder().encode('Größe 默认')), 'Größe 默认');
    assert.equal(localText(bytes('Nut(', [0xc4, 0xac, 0xc8, 0xcf], ')')), 'Nut(默认)');
    assert.equal(localText(bytes('Fr', [0xe4], 'steil')), 'Frästeil');
    assert.equal(localText(bytes('Gr', [0xf6, 0xdf], 'e')), 'Größe');
    assert.equal(localText(bytes('plate')), 'plate');
});
