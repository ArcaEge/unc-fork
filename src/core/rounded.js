// A body's mesh made rounder, for drawing. Programs save round faces with some
// 24 flat sides a turn, and a shaft and its hole drawn so look closer than they
// are, or go through each other, where the gap check finds room.

import { rounder } from '../kernels/shared.js';

// How far a round face may be drawn off where it is, in centimetres (0.01 mm):
// a tenth of a close fit. Nor does it turn by more than 8 degrees from one side
// to the next, unless that is hardly off (2 microns), so that small holes are
// round up close too.
const OFF = 0.001;
const TURN = (8 * Math.PI) / 180;
const LEAST = 0.0002;

// The body with more triangles where it curves, or null where it is as round as
// that already or has no normals to go by. `freeform` is how far those faces may
// be off that are no cylinder, cone, ball or ring: a big design can have a great
// many triangles in them, and parts seldom fit together there. `most` is how many triangles it may
// end up with; where a finer mesh would have more, it is less fine. The body
// stays as it is: { triangles, normals, colors, faceStarts, faceSurfaces, edges,
// edgeStarts } are new, with the same faces and edges in the same order.
export function rounded(body, { off = OFF, freeform = off, most = Infinity } = {}) {
    const { triangles, normals } = body;
    const count = triangles?.length / 9;
    if (!count || !Number.isInteger(count) || normals?.length !== triangles.length) return null;
    return rounder(body, { off, turn: TURN, least: Math.min(off, LEAST), free: Math.max(1, freeform / off), most: Math.min(most, 2 ** 31) });
}
