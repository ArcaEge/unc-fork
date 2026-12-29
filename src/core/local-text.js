// Text that some program wrote as whatever its computer used: UTF-8 today, and
// before that a code of its own for each part of the world. Nothing says which,
// so it is told by how the bytes that aren't ASCII lie.

const decoded = (bytes, code) => { try { return new TextDecoder(code, { fatal: true }).decode(bytes); } catch { return null; } };

export function localText(bytes) {
    const text = decoded(bytes, 'utf-8');
    if (text !== null) return text;
    // Chinese has two bytes to a character, both high. Western letters with
    // accents mostly stand alone.
    const runs = [];
    for (let k = 0, run = 0; k <= bytes.length; k++) {
        if (bytes[k] > 0xa0) run++;
        else if (run) { runs.push(run); run = 0; }
    }
    const chinese = runs.every((run) => run % 2 === 0) && (runs.length > 1 || runs[0] > 2) ? decoded(bytes, 'gb18030') : null;
    return chinese ?? new TextDecoder('windows-1252').decode(bytes);
}
