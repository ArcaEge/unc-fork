// Which way up a STEP or Parasolid file stands. Neither has a place to say, and
// each program writes the coordinates it works in, so this is worked out from
// the program its header names and from the shape.

// Programs that stand a new part on its Y axis. Their files come either way up,
// as many people model on another plane.
const Y_UP = /solidworks|swstep|autodesk inventor|\bcreo\b|pro\/engineer/i;

// 'y' or 'z' for the programs a file's header names and its bodies.
//
// Parts are drawn lying on their biggest flat sides, so what is compared is how
// much of the surface faces along each axis. A program that works with Z up is
// only doubted when the shape is a slab plainly standing on its edge: Fusion
// exports a design as it stands in Fusion, which can be either, and there a
// panel or a wall often does stand.
//
// `so` is what nothing() gave, for bodies that come a few at a time: each call
// adds its bodies to those before.
export function guessUpAxis(programs, bodies, so = nothing()) {
    const { facing, size } = flatness(bodies, so);
    const lead = facing[1] - facing[2];
    if (Y_UP.test(programs)) return lead > 0.05 ? 'y' : 'z';
    return lead > 0.4 && size[1] <= size[2] ? 'y' : 'z';
}

export const nothing = () => ({ facing: [0, 0, 0], low: [Infinity, Infinity, Infinity], high: [-Infinity, -Infinity, -Infinity], total: 0 });

// The share of the surface that faces along each axis, and the size along it.
function flatness(bodies, so) {
    const { facing, low, high } = so;
    let { total } = so;
    for (const { triangles: t } of bodies) {
        for (let i = 0; i + 8 < t.length; i += 9) {
            const [ax, ay, az] = [t[i + 3] - t[i], t[i + 4] - t[i + 1], t[i + 5] - t[i + 2]];
            const [bx, by, bz] = [t[i + 6] - t[i], t[i + 7] - t[i + 1], t[i + 8] - t[i + 2]];
            const normal = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
            const area = Math.hypot(...normal);
            if (area > 0) {
                total += area;
                const k = normal.findIndex((value) => Math.abs(value) > 0.999 * area);
                if (k >= 0) facing[k] += area;
            }
        }
        for (let i = 0; i < t.length; i++) {
            if (t[i] < low[i % 3]) low[i % 3] = t[i];
            if (t[i] > high[i % 3]) high[i % 3] = t[i];
        }
    }
    so.total = total;
    return { facing: facing.map((area) => area / (total || 1)), size: high.map((value, k) => value - low[k]) };
}
