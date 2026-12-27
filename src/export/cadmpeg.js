// Writes the formats that cadmpeg does: STEP, and what other CAD programs open
// as their own. unc says what each body's surfaces and edges are (solids.js),
// and cadmpeg puts that in the format. Parts that are the same are handed over
// once, and placed.

import { moduleFor } from '../kernels/cadmpeg-modules.js';
import { cadmpegRoom } from '../kernels/cadmpeg-room.js';
import { measureOf, moveBetween } from './same.js';
import { solidOf } from './solids.js';

const MM = 10;

// A writer (as FORMATS in index.js has) for cadmpeg's `target`. With `one`, the
// bodies all go in one part, where they are, as cadmpeg writes no assembly in
// that format, or in FreeCAD's one with the parts at the origin as well. `plain`, `seams` and `loose` are solidOf's.
export const writerOf = (target, { one: together = false, plain = true, seams = null, loose = false } = {}) => async (parts, { name = 'Design', up = null, onBody = () => {}, signal } = {}) => {
    const formOf = (body) => {
        const form = solidOf(body, { plain, seams, loose });
        // Only the numbers are wanted now.
        body.shape = null;
        return form;
    };
    const sorted = together
        ? await inOne(parts, { name, onBody, formOf })
        : await sameOnce(parts, { onBody, formOf });
    if (!sorted.uses.length) throw new Error('there is nothing to write');
    // What cadmpeg is told, which is worked out again where a body had to change.
    const told = () => ({
        name,
        up,
        parts: sorted.made.map(({ name: label, bodies, forms }) => ({ name: label, bodies: bodies.flatMap((body, k) => forms[k].forms.map(() => ({ name: body.name, color: body.color && [...Array.from(body.color).slice(0, 3).map((v) => Math.min(1, Math.max(0, v))), 1] }))) })),
        uses: sorted.uses.map(({ name: label, part, move }) => ({ name: label, part, place: move && [0, 1, 2].map((k) => [...move.turn.map((way) => way[k]), move.shift[k] * MM]) })),
    });
    const those = (what) => sorted.bodies.filter(({ form }) => form[what]).map(({ body }) => body);
    const done = (file, losses) => ({ pieces: [file], flat: those('flat'), refused: those('refused'), losses });
    const room = await cadmpegRoom(moduleFor('write', target));
    const stop = () => room.close();
    signal?.addEventListener('abort', stop);
    try {
        // A body that the format can't have as it is, or not all of, is written
        // with flat faces instead: a face is never left out.
        for (;;) {
            const each = sorted.made.flatMap(({ bodies, forms }) => forms.flatMap((form, k) => form.forms.map((numbers) => ({ numbers, form, body: bodies[k] }))));
            const { file, losses } = await room.write(target, told(), joined(each.map(({ numbers }) => numbers)));
            // (Surfaces that enclose nothing are all there, if not a solid.)
            const failed = losses.filter(({ severity, message }) => (severity === 'error' && !/written as a surface model/.test(message)) || /omitted face/.test(message));
            if (file.length && !failed.length) return done(file, losses);
            const which = new Set(failed.map(({ body }) => each[body]).filter((one) => one && !one.form.flat));
            // (One that no body is named for could be any's.)
            if (!which.size && !file.length) for (const one of each) if (!one.form.flat) which.add(one);
            if (!which.size) {
                if (file.length) return done(file, losses);
                throw new Error("this format can't hold these bodies", { cause: new Error(failed[0]?.message) });
            }
            for (const { form, body } of which) if (!form.flat) Object.assign(form, solidOf({ triangles: body.triangles }, { plain, seams, loose }), { refused: true });
        }
    } catch (error) {
        signal?.throwIfAborted();
        throw error;
    } finally {
        signal?.removeEventListener('abort', stop);
        room.close();
    }
};

function joined(lists) {
    const out = new Float64Array(lists.reduce((sum, list) => sum + list.length, 0));
    let at = 0;
    for (const list of lists) { out.set(list, at); at += list.length; }
    return out;
}

async function inOne(parts, { name, onBody, formOf }) {
    const bodies = parts.flatMap((part) => part.bodies);
    const forms = [];
    for (const body of bodies) {
        await onBody(body);
        forms.push(formOf(body));
    }
    return { made: [{ name: parts.length === 1 ? parts[0].name : name, bodies, forms }], uses: bodies.length ? [{ name, part: 0, move: null }] : [], bodies: bodies.map((body, k) => ({ body, form: forms[k] })) };
}

// The different parts, as { name, bodies, forms } by names and colours too, and
// where each is used; and every body with its form.
async function sameOnce(parts, { onBody, formOf }) {
    // By shape alone: how each of its bodies measures, their forms, and those of
    // `made` that have them.
    const different = [];
    const made = [];
    const uses = [];
    const bodies = [];
    for (const part of parts) {
        const measures = [];
        const forms = [];
        // Those this part can still be another of. While there are any, its
        // bodies are held on to rather than worked out.
        let alike = different.filter((one) => one.measures.length === part.bodies.length);
        for (const [k, body] of part.bodies.entries()) {
            await onBody(body);
            if (parts.length > 1) measures.push(measureOf(body));
            alike = alike.filter((one) => one.measures[k].key === measures[k].key);
            if (!alike.length) while (forms.length <= k) forms.push(formOf(part.bodies[forms.length]));
        }
        let move = null;
        let one = alike.find((other) => (move = moveBetween(other.measures, measures)));
        if (!one) {
            while (forms.length < part.bodies.length) forms.push(formOf(part.bodies[forms.length]));
            one = { measures, forms, named: new Map() };
            if (parts.length > 1 && part.bodies.length) different.push(one);
        }
        part.bodies.forEach((body, k) => { body.shape = null; bodies.push({ body, form: one.forms[k] }); });
        if (!part.bodies.length) continue;
        const key = JSON.stringify([part.name, ...part.bodies.map(({ name, color }) => [name, color && Array.from(color)])]);
        if (!one.named.has(key)) one.named.set(key, made.push({ name: part.name, bodies: part.bodies, forms: one.forms }) - 1);
        uses.push({ name: part.name, part: one.named.get(key), move });
    }
    return { made, uses, bodies };
}
