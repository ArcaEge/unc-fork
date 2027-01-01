// LZMA inside a zip, which 7-Zip can use, and xz, which JT files have in them.

import assert from 'node:assert/strict';
import test from 'node:test';
import { unxz } from '../src/core/lzma.js';
import { unzipEntry } from '../src/core/zip.js';

// The same made-up bytes twice, packed with the usual settings and with others:
// forty lines of points, three million zeros, the lines again and "end".
const PACKED = [
    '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',
].map((text) => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0)));
const lines = Array.from({ length: 40 }, (_, k) => `#${k + 1}=POINT(${((k + 1) * 7) % 13}.5,-${(k + 1) % 4}.25);\n`).join('');
const SIZE = lines.length * 2 + 3000003;
const entry = (raw, size = SIZE) => ({ method: 14, raw, size });

test('unpacks LZMA, whatever its settings', async () => {
    for (const raw of PACKED) {
        const out = await unzipEntry(entry(raw));
        assert.equal(out.length, SIZE);
        const text = new TextDecoder().decode(out);
        assert.ok(text.startsWith(lines) && text.endsWith(`\0${lines}end`));
        assert.equal(text.slice(lines.length, -lines.length - 3).replaceAll('\0', ''), '');
    }
});

test('says when LZMA data is damaged', async () => {
    const [raw] = PACKED;
    const damaged = { message: /damaged/ };
    await assert.rejects(unzipEntry(entry(raw.slice(0, -40))), damaged);
    await assert.rejects(unzipEntry(entry(raw.slice(0, 10))), damaged);
    await assert.rejects(unzipEntry(entry(raw, SIZE + 1)), damaged);
    await assert.rejects(unzipEntry(entry(raw, 4000000000)), damaged);
    await assert.rejects(unzipEntry(entry(Uint8Array.from(raw, (byte, k) => (k === 300 ? byte ^ 4 : byte)))), damaged);
});

test('names a compression it has no reader for', async () => {
    await assert.rejects(unzipEntry({ method: 12, raw: new Uint8Array(1), size: 1 }), { message: /bzip2.*unzip it first/ });
});

// The squares up to 399's, each with a word after it, packed by xz.
const XZ = '/Td6WFoAAATm1rRGAgAhARYAAAB0L+Wj4BDwA4ldABgICobR0FG7Qd8K2DcuuBQGjgEcnQOU2fjR7ENsGkwYpdaDgj35ldIWl3vtCK+v1oxRobZNquG1nJT0UWB18DKiqUdgvK1C4MX95gbL9rhhXTEvWtxAAxxHWnQiKz5E7jKUvCveuC5vX3XFLM2RECuWe+Dp7IbfEROZSaqY3uDWuIebN0UQqDIXusuRmUi8OSyq+lKH6/DbZ4LLbmefd/weVpJzO5/r7PcfF7G5u4wf/AWODSw2/68f6xBPbEy/5yMCQpfAGfdN+X4rNmotFFTfN9Slg6L64dKzg1TAUL0ikc9NNS6bmlIfp/XKHHV0NCsjRyS9AgvUAFIgEJa5C3q0I38cxh0V70lZY1SQ5vZj1uHBWXFFkE7lZUnxjBQBmM5CygQHlt7qltsNl4yQymEp0Tc7YgXPapWrN084BxjcoP8+pCVFjTWCghhSQfH8Q55QQobFVQu+rMdrYoC77heaJ6dPP9KWM98sr8WIWWsJjyQXSu4HQfdzsIW5kCd3vW7336sICRNA0Aley4T6asRV7UEEmr5apI1Wp8HWHTMDdlVIIAWnLg+JINSfN7fgafk9OLMJY50Zu2WaugXUagRPfdFd6ZuUYlIeqaBHK+XiYueim/YcfYRsxxbaGL1RZPbrBWLT1DvV4M6ILJFb/skbmx65sRqt82nYYZ7lNVkXqnYgW8wKHesXf45SIn3ihw9O0IiZYCwSTqGTT0AIUqKlWf3KyK316vKg/b1a5aKoEvCQqFrl+jH08o2YUrJlTILT0VOX0Diu177WMd5Q7mkJGv2ex6Ui5sIGg/MZOVem1wZQdU1uXwd/i8fF5cJ3bE90P2eTWZEU1v89OtLIWS7nq4mBtvnu6NajV9MCFGtd9DMj6Xg/r9WYtB6kIPLJOYe38Wx8g37auGv6E4woCQxqmyI8aQU8RhRvBLd+gXs1PwiVpTBfyfdE9HFI9qkFrEiwqZ471fx/KJOPSIxCTtS4upXrKuV4cdRCk9RWPno5/tuFDugRWTFOyovvJxpnI9bQp5QVXwMflt9XwE6v4l5M7Z/pgWvpgf1XaDB8fCSz80TtDMuhWz0Up4qtrO0skUUe5G0otwBnn2GMfjSeME3dJwA7fnQ/i4a/6QVgpxV6qEHGI1MDRpimvGzMVuuSdQ39Bpi4y0FW3Oj8WzrcZ+y4wkBEjSslLE9Il7wYu+bUo3hL/PyYFV4AAAAAAPtSSnwxTTNZAAGlB/EhAACF1fE/scRn+wIAAAAABFla';

test('unpacks an .xz', async () => {
    const packed = Uint8Array.from(atob(XZ), (c) => c.charCodeAt(0));
    const wanted = Array.from({ length: 400 }, (_, k) => `${k * k} pegs\n`).join('');
    assert.equal(new TextDecoder().decode(await unxz(packed, 1e6)), wanted);
    await assert.rejects(unxz(packed, 100), /damaged/);
    await assert.rejects(unxz(packed.subarray(0, 300), 1e6), /damaged/);
    await assert.rejects(unxz(packed.fill(255, 100, 140), 1e6));
});
