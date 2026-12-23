import assert from 'node:assert/strict';
import { test } from 'node:test';
import { guidsIn } from '../src/formats/fusion/undrawn.js';

const utf16 = (text) => [...text].flatMap((letter) => [letter.charCodeAt(0), 0]);

test('GUIDs are all found in one go, wherever they are', () => {
    const [a, b, odd] = ['0A1B2C3D-0000-4000-8000-00000000000A', '0a1b2c3d-1111-4000-8000-00000000000b', 'not-a-guid'];
    const missing = 'FFFFFFFF-0000-4000-8000-00000000000A';
    const bytes = Uint8Array.from([...utf16(a), 45, 0, 7, ...utf16(b), 1, ...utf16(odd), ...utf16(a), ...utf16(b).slice(0, 60)]);
    assert.deepEqual([...guidsIn(bytes, [a, b, odd, missing])], [[a, [0, 168]], [b, [75]], [odd, [148]], [missing, []]]);
});
