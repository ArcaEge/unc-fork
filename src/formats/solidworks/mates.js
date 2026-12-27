// An assembly's mates, as joints.

import { strings } from './sections.js';

// Contents/Config-0-MatesList holds every mate: its name (SolidWorks names
// a mate for its type, "Concentric3", unless someone renames it), the two
// components it joins ("nosecone-1@Assem1"), and for each side the
// component's placement and then the mated face's geometry in the assembly's coordinates
// (metres): a point and a direction, the axis of a cylinder (then its
// radius) or a plane's normal. A mate this can't read is left out.
//
// A placement starts nine bytes after the end of its component's name. The
// byte before it is 1 when the component is turned: a 3x3 rotation, a
// translation and a scale of 1, all doubles. It is 0 when it isn't, and then
// the rotation is left out.
const MATE_TYPES = /^(Concentric|Coincident|Distance|Lock)\d+$/;
const PLACED = 9;
const TURNED = 104;
const UNTURNED = 32;

export function readMates(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const double = (at) => view.getFloat64(at, true);
    const isUnit = (at) => {
        const x = double(at); const y = double(at + 8); const z = double(at + 16);
        return Number.isFinite(x + y + z) && Math.abs(x * x + y * y + z * z - 1) < 1e-9;
    };
    const isOffset = (at) => {
        for (let k = 0; k < 3; k++) { const t = double(at + k * 8); if (!Number.isFinite(t) || Math.abs(t) > 1e3) return false; }
        return Math.abs(double(at + 24) - 1) < 1e-9;
    };
    const isPlacement = (at) => {
        if (!isUnit(at) || !isUnit(at + 24) || !isUnit(at + 48)) return false;
        const dot = (a, b) => double(a) * double(b) + double(a + 8) * double(b + 8) + double(a + 16) * double(b + 16);
        if (Math.abs(dot(at, at + 24)) > 1e-6 || Math.abs(dot(at, at + 48)) > 1e-6) return false;
        return isOffset(at + 72);
    };
    const isGeometry = (at) => {
        for (let k = 0; k < 3; k++) { const p = double(at + k * 8); if (!Number.isFinite(p) || Math.abs(p) > 1e3) return false; }
        return isUnit(at + 24);
    };
    const list = strings(bytes);
    const mates = list.map((s, k) => ({ ...s, k })).filter((s) => MATE_TYPES.test(s.text));
    const out = [];
    mates.forEach((mate, m) => {
        const end = m + 1 < mates.length ? mates[m + 1].at : bytes.length;
        const start = mate.at + 4 + mate.text.length * 2;
        const sides = [];
        // Where each placement is, and how long.
        const blocks = [];
        for (const s of list.slice(mate.k + 1)) {
            if (s.at >= end) break;
            const name = s.text.split('@')[0];
            if (!s.text.includes('@') || sides.includes(name)) continue;
            sides.push(name);
            const at = s.at + 4 + s.text.length * 2 + PLACED;
            if (sides.length <= 2 && at + UNTURNED <= end && bytes[at - 1] === 0 && isOffset(at)) blocks.push({ at, size: UNTURNED });
        }
        if (sides.length < 2) return;
        // The first side's placement, then the first point and direction
        // after it that isn't another placement.
        for (let at = start, left = 8; at + TURNED <= end && left > 0; at++) {
            if (isPlacement(at)) { blocks.push({ at, size: TURNED }); at += TURNED - 1; left--; }
        }
        if (!blocks.length) return;
        blocks.sort((a, b) => a.at - b.at);
        const inBlock = (at) => blocks.some((b) => at >= b.at && at < b.at + b.size);
        let geometry = null;
        for (let at = blocks[0].at + blocks[0].size; at + 56 <= end; at++) {
            if (inBlock(at) || !isGeometry(at)) continue;
            const radius = double(at + 48);
            geometry = {
                point: [double(at), double(at + 8), double(at + 16)],
                direction: [double(at + 24), double(at + 32), double(at + 40)],
                radius: Number.isFinite(radius) && radius > 1e-9 && radius < 100 ? radius : null,
            };
            break;
        }
        const type = mate.text.replace(/\d+$/, '').toLowerCase();
        if (!geometry && type !== 'lock') return;
        out.push({ name: mate.text, type, a: sides[0], b: sides[1], ...geometry });
    });
    return out;
}

// The mates between each pair of components, worked out as one joint:
// concentric mates on one axis make a cylindrical joint, a plane across
// that axis turns it into a revolute one, and so on; mates that leave no
// motion make it fastened. In centimetres, as designs are.
export function jointsOf(mates) {
    const pairs = new Map();
    for (const mate of mates) {
        const key = [mate.a, mate.b].sort().join('|');
        if (!pairs.has(key)) pairs.set(key, { a: mate.a, b: mate.b, mates: [] });
        pairs.get(key).mates.push(mate);
    }
    const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
    const cross = (u, v) => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const sub = (u, v) => [u[0] - v[0], u[1] - v[1], u[2] - v[2]];
    const norm = (u) => Math.hypot(...u);
    const parallel = (u, v) => Math.abs(Math.abs(dot(u, v)) - 1) < 1e-6;
    const across = (n) => {
        const other = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
        const c = cross(n, other);
        return c.map((v) => v / norm(c));
    };
    const joints = [];
    for (const { a, b, mates: list } of pairs.values()) {
        const names = list.map((mate) => mate.name).join(', ');
        const axes = [];
        const planes = [];
        let fastened = list.some((mate) => mate.type === 'lock');
        for (const mate of list) {
            if (mate.type === 'concentric') {
                const same = axes.some((axis) => parallel(axis.direction, mate.direction)
                    && norm(cross(sub(mate.point, axis.point), axis.direction)) < 1e-5);
                if (!same) axes.push(mate);
            } else if (mate.type === 'coincident' || mate.type === 'distance') {
                if (!planes.some((plane) => parallel(plane.direction, mate.direction))) planes.push(mate);
            }
        }
        let type = null;
        let frame = null;
        if (fastened || axes.length >= 2) {
            type = 'fastened';
            frame = axes[0] || planes[0] || list.find((mate) => mate.point) || null;
        } else if (axes.length === 1) {
            const axis = axes[0];
            const across = planes.filter((plane) => parallel(plane.direction, axis.direction));
            const along = planes.filter((plane) => Math.abs(dot(plane.direction, axis.direction)) < 1e-6);
            if (planes.length > across.length + along.length || along.length > 1 || (along.length && across.length)) type = 'fastened';
            else if (along.length) type = 'slider';
            else if (across.length) type = 'revolute';
            else type = 'cylindrical';
            frame = axis;
        } else if (planes.length === 1) {
            type = 'planar';
            frame = planes[0];
        } else if (planes.length === 2) {
            type = 'slider';
            const z = cross(planes[0].direction, planes[1].direction);
            frame = { point: planes[0].point, direction: z.map((v) => v / norm(z)) };
        } else if (planes.length >= 3) {
            type = 'fastened';
            frame = planes[0];
        }
        if (!type || !frame) continue;
        joints.push({
            name: names, type, a, b,
            origin: frame.point.map((v) => v * 100),
            z: frame.direction,
            x: across(frame.direction),
        });
    }
    return joints;
}
