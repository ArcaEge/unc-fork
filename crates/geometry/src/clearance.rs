//! The room between two parts: how far apart they are on every side they
//! face each other, how deep they overlap, and the gap at every place where
//! they are close, to be drawn as colours.
//!
//! A part is drawn as triangles, whose flat sides cut the corner of a curve:
//! a 10 mm hole in 32 pieces is 0.02 mm too tight in the middle of each. That
//! is as much as the fits people check, so a face that is a plane, cylinder,
//! cone, sphere or torus is measured as what it is. Where the file doesn't say
//! what a face is, a plane, cylinder or sphere is looked for that all its
//! corners are on, since corners are on the true shape. Anything else is
//! measured as its triangles.

use crate::measure::{along, build, closest_on_segments, closest_on_triangle, distance, dot, sub, walk, Tree, V3};
use std::collections::{HashMap, VecDeque};

/// How far a corner may be off a surface that it is said to be on, in
/// centimetres: what single precision and a program's own rounding take off.
const ON: f64 = 5e-4;
/// Gaps closer together than this are the same, in centimetres (0.1 micron).
const SAME: f64 = 1e-5;
/// Less than this either way is no gap at all, in centimetres (5 microns).
const NONE: f64 = 5e-4;
/// How far the sides of a ball's triangles are off it at most, as a share of its
/// radius (32 degrees each, and OpenCascade's are 29): a few corners that only
/// happen to lie on one are further apart.
const BALL: f64 = 0.04;
/// How many pairs of faces have their closest place looked for more finely.
const POLISHED: usize = 300;
/// Two faces look at each other when their directions are within about 25
/// degrees of opposite.
const FACING: f64 = -0.9;
/// How many places on each part are looked out from.
const LOOKS: usize = 6000;
/// The most branches of a tree that wait to be looked at: one for each level, and
/// each level halves what is left.
const DEEP: usize = 72;
/// How many gaps are remembered, as the next piece mostly has the same corners.
const REMEMBERED: usize = 1 << 16;
/// How many times the place where a colour ends is looked for nearer.
const CUTS: usize = 20;
/// The most pieces that a part's colours are made of.
const PIECES: usize = 60_000;

fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn length(a: V3) -> f64 {
    dot(a, a).sqrt()
}
fn scaled(a: V3, s: f64) -> V3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
fn unit(a: V3) -> V3 {
    let l = length(a);
    if l > 0.0 {
        scaled(a, 1.0 / l)
    } else {
        a
    }
}
fn middle(a: V3, b: V3) -> V3 {
    [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0, (a[2] + b[2]) / 2.0]
}

// ---------- what a face is ----------

#[derive(Clone, Copy, Debug)]
pub enum Surface {
    Plane { point: V3, normal: V3 },
    Cylinder { point: V3, axis: V3, radius: f64 },
    /// From its tip, opening along `axis`; the sine and cosine of half its angle.
    Cone { tip: V3, axis: V3, sine: f64, cosine: f64 },
    Sphere { centre: V3, radius: f64 },
    Torus { centre: V3, axis: V3, major: f64, minor: f64 },
}

/// A point's distance from an axis and the way out from it.
fn from_axis(p: V3, point: V3, axis: V3) -> (f64, f64, V3) {
    let v = sub(p, point);
    let h = dot(v, axis);
    let out = along(v, axis, -h);
    let r = length(out);
    (h, r, if r > 0.0 { scaled(out, 1.0 / r) } else { out })
}

impl Surface {
    /// How far off it a point is, and the way there: up from a plane, and
    /// outwards from anything round.
    pub fn from(&self, p: V3) -> (f64, V3) {
        match *self {
            Surface::Plane { point, normal } => (dot(sub(p, point), normal), normal),
            Surface::Cylinder { point, axis, radius } => {
                let (_, r, out) = from_axis(p, point, axis);
                (r - radius, out)
            }
            Surface::Cone { tip, axis, sine, cosine } => {
                let (h, r, out) = from_axis(p, tip, axis);
                (r * cosine - h * sine, along(scaled(out, cosine), axis, -sine))
            }
            Surface::Sphere { centre, radius } => {
                let v = sub(p, centre);
                (length(v) - radius, unit(v))
            }
            Surface::Torus { centre, axis, major, minor } => {
                let (h, r, out) = from_axis(p, centre, axis);
                let v = along(scaled(out, r - major), axis, h);
                (length(v) - minor, unit(v))
            }
        }
    }

    /// As `told` reads it.
    pub fn numbers(&self) -> [f64; 9] {
        let put = |kind: f64, p: V3, n: V3, one: f64, two: f64| [kind, p[0], p[1], p[2], n[0], n[1], n[2], one, two];
        match *self {
            Surface::Plane { point, normal } => put(1.0, point, normal, 0.0, 0.0),
            Surface::Cylinder { point, axis, radius } => put(2.0, point, axis, radius, 0.0),
            Surface::Cone { tip, axis, sine, cosine } => put(3.0, tip, axis, sine.atan2(cosine).to_degrees(), 0.0),
            Surface::Sphere { centre, radius } => put(4.0, centre, [0.0; 3], radius, 0.0),
            Surface::Torus { centre, axis, major, minor } => put(5.0, centre, axis, major, minor),
        }
    }

    fn fits(&self, corners: &[V3]) -> bool {
        corners.iter().all(|&p| self.from(p).0.abs() < ON)
    }
}

/// What the file says of a face: a kind and eight numbers, a point, an axis
/// or normal, and a radius or two (a cone's: half its angle, in degrees).
pub fn told(n: &[f64], corners: &[V3]) -> Option<Surface> {
    let point = [n[1], n[2], n[3]];
    let axis = unit([n[4], n[5], n[6]]);
    let found = match n[0] as u32 {
        1 => Surface::Plane { point, normal: axis },
        2 => Surface::Cylinder { point, axis, radius: n[7] },
        3 => {
            // Formats give any point on the axis, and either way along it, so
            // the tip is where the corners put it.
            let (sine, cosine) = n[7].to_radians().sin_cos();
            return [axis, scaled(axis, -1.0)].into_iter().find_map(|axis| {
                let tip = corners.iter().map(|&p| {
                    let (h, r, _) = from_axis(p, point, axis);
                    h - r * cosine / sine
                });
                let tip = tip.sum::<f64>() / corners.len() as f64;
                let cone = Surface::Cone { tip: along(point, axis, tip), axis, sine, cosine };
                cone.fits(corners).then_some(cone)
            });
        }
        4 => Surface::Sphere { centre: point, radius: n[7] },
        5 => Surface::Torus { centre: point, axis, major: n[7], minor: n[8] },
        _ => return None,
    };
    found.fits(corners).then_some(found)
}

/// Solves n equations with n unknowns, or None where they don't settle it.
fn solve<const N: usize>(mut m: [[f64; N]; N], mut v: [f64; N]) -> Option<[f64; N]> {
    let size = m.iter().flatten().fold(0.0f64, |most, x| most.max(x.abs()));
    for k in 0..N {
        let top = (k..N).max_by(|&a, &b| m[a][k].abs().total_cmp(&m[b][k].abs()))?;
        if m[top][k].abs() <= size * 1e-13 {
            return None;
        }
        m.swap(k, top);
        v.swap(k, top);
        for row in 0..N {
            if row != k {
                let f = m[row][k] / m[k][k];
                for column in k..N {
                    m[row][column] -= f * m[k][column];
                }
                v[row] -= f * v[k];
            }
        }
    }
    for k in 0..N {
        v[k] /= m[k][k];
    }
    Some(v)
}

/// The direction that all of a face's normals are most square to: the smallest
/// axis of their spread, by Jacobi's rotations.
fn square_to(normals: &[V3]) -> V3 {
    let mut m = [[0.0; 3]; 3];
    for n in normals {
        for i in 0..3 {
            for j in 0..3 {
                m[i][j] += n[i] * n[j];
            }
        }
    }
    let mut turn = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    for _ in 0..24 {
        for (p, q) in [(0, 1), (0, 2), (1, 2)] {
            if m[p][q].abs() < 1e-300 {
                continue;
            }
            let theta = (m[q][q] - m[p][p]) / (2.0 * m[p][q]);
            let t = if theta < 0.0 { -1.0 } else { 1.0 } / (theta.abs() + (theta * theta + 1.0).sqrt());
            let c = 1.0 / (t * t + 1.0).sqrt();
            let s = t * c;
            for k in 0..3 {
                let (a, b) = (m[k][p], m[k][q]);
                m[k][p] = c * a - s * b;
                m[k][q] = s * a + c * b;
            }
            for k in 0..3 {
                let (a, b) = (m[p][k], m[q][k]);
                m[p][k] = c * a - s * b;
                m[q][k] = s * a + c * b;
            }
            for row in &mut turn {
                let (a, b) = (row[p], row[q]);
                row[p] = c * a - s * b;
                row[q] = s * a + c * b;
            }
        }
    }
    let least = (0..3).min_by(|&a, &b| m[a][a].total_cmp(&m[b][b])).unwrap_or(0);
    unit([turn[0][least], turn[1][least], turn[2][least]])
}

/// A plane, cylinder, sphere or cone that every corner of a face is on.
pub fn looked_for(corners: &[V3], normals: &[V3], areas: &[f64]) -> Option<Surface> {
    let largest = (0..areas.len()).max_by(|&a, &b| areas[a].total_cmp(&areas[b]))?;
    let plane = Surface::Plane { point: corners[largest * 3], normal: normals[largest] };
    if plane.fits(corners) {
        return Some(plane);
    }
    // A few pieces on a curve say nothing: two flat ones share a cylinder too.
    if normals.len() < 6 {
        return None;
    }
    let from = corners[0];
    let axis = square_to(normals);
    let x = unit(cross(axis, if axis[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] }));
    let y = cross(axis, x);
    // The circle nearest all corners, seen along the axis.
    let (mut m, mut v) = ([[0.0; 3]; 3], [0.0; 3]);
    let (mut m4, mut v4) = ([[0.0; 4]; 4], [0.0; 4]);
    for &p in corners {
        let d = sub(p, from);
        let row = [dot(d, x), dot(d, y), 1.0];
        let square = row[0] * row[0] + row[1] * row[1];
        for i in 0..3 {
            for j in 0..3 {
                m[i][j] += row[i] * row[j];
            }
            v[i] += row[i] * square;
        }
        let row = [d[0], d[1], d[2], 1.0];
        for i in 0..4 {
            for j in 0..4 {
                m4[i][j] += row[i] * row[j];
            }
            v4[i] += row[i] * dot(d, d);
        }
    }
    let cylinder = solve(m, v).and_then(|[a, b, c]| {
        let radius = (c + (a * a + b * b) / 4.0).sqrt();
        Some(Surface::Cylinder { point: along(along(from, x, a / 2.0), y, b / 2.0), axis, radius }).filter(|s| radius.is_finite() && s.fits(corners))
    });
    let sphere = || {
        let [a, b, c, d] = solve(m4, v4)?;
        let radius = (d + (a * a + b * b + c * c) / 4.0).sqrt();
        let sphere = Surface::Sphere { centre: [from[0] + a / 2.0, from[1] + b / 2.0, from[2] + c / 2.0], radius };
        (radius.is_finite() && sphere.fits(corners) && corners.chunks_exact(3).all(|t| (0..3).all(|k| -sphere.from(middle(t[k], t[(k + 1) % 3])).0 < radius * BALL))).then_some(sphere)
    };
    // (A cone first: where it goes from one rim to the other in one piece, its
    // corners are on a ball too, which bulges far from it.)
    cylinder.or_else(|| cone_through(corners, normals)).or_else(sphere)
}

/// The cone that every corner of a face is on. Each of its flat pieces lies
/// along two straight lines to the tip, and so goes through it.
fn cone_through(corners: &[V3], normals: &[V3]) -> Option<Surface> {
    let from = corners[0];
    let (mut m, mut v) = ([[0.0; 3]; 3], [0.0; 3]);
    for (t, n) in normals.iter().enumerate() {
        let away = dot(sub(corners[t * 3], from), *n);
        for i in 0..3 {
            for j in 0..3 {
                m[i][j] += n[i] * n[j];
            }
            v[i] += n[i] * away;
        }
    }
    let tip = along(from, solve(m, v)?, 1.0);
    // All the ways out from the tip are at the same angle to the axis.
    let (mut m, mut v) = ([[0.0; 3]; 3], [0.0; 3]);
    for &p in corners {
        let way = unit(sub(p, tip));
        for i in 0..3 {
            for j in 0..3 {
                m[i][j] += way[i] * way[j];
            }
            v[i] += way[i];
        }
    }
    let axis = solve(m, v)?;
    let cosine = 1.0 / length(axis);
    if !(cosine > 0.0 && cosine < 1.0) {
        return None;
    }
    let cone = Surface::Cone { tip, axis: unit(axis), sine: (1.0 - cosine * cosine).sqrt(), cosine };
    cone.fits(corners).then_some(cone)
}

struct Face {
    surface: Option<Surface>,
    /// 1 where the surface's own way out is out of the part, -1 where it is
    /// into it (a hole), 0 where that can't be told.
    out: f64,
    /// The furthest its triangles are off the surface.
    off: f64,
    /// Whether its body is closed, so that there is an inside.
    closed: bool,
}

pub struct Part {
    /// Nine numbers a triangle, facing out.
    triangles: Vec<f64>,
    normals: Vec<V3>,
    /// How far out along its normal each triangle's plane is.
    levels: Vec<f64>,
    faces: Vec<Face>,
    /// The face each triangle is of.
    face: Vec<u32>,
    tree: Tree,
    /// Those whose triangles are off their surface, and the furthest any is.
    bent: Tree,
    off: f64,
    bodies: usize,
    /// A corner of each body, to tell whether one is inside another part.
    seeds: Vec<V3>,
    lo: V3,
    hi: V3,
}

/// Where a line meets a part: how far along, on which triangle, and whether
/// it goes in there.
#[derive(Clone, Copy)]
struct Hit {
    at: f64,
    triangle: usize,
}

impl Part {
    fn corner(&self, triangle: usize, k: usize) -> V3 {
        let at = triangle * 9 + k * 3;
        [self.triangles[at], self.triangles[at + 1], self.triangles[at + 2]]
    }
    fn corners(&self, triangle: usize) -> [V3; 3] {
        [self.corner(triangle, 0), self.corner(triangle, 1), self.corner(triangle, 2)]
    }
    fn face_of(&self, triangle: usize) -> &Face {
        &self.faces[self.face[triangle] as usize]
    }
    fn size(&self) -> f64 {
        distance(self.lo, self.hi)
    }

    /// A part from the scratch buffer, laid out as `read` has it.
    pub fn from(data: &[f64]) -> Part {
        Part::read(data, &mut 0)
    }

    /// Reads one part: its bodies' count, then for each its triangles' count
    /// and its faces', the triangles (nine numbers each), the faces' first
    /// triangles, and what each face is (nine numbers, 0 first for unknown).
    fn read(data: &[f64], at: &mut usize) -> Part {
        let mut take = |n: usize| {
            let part = &data[*at..*at + n];
            *at += n;
            part
        };
        let mut part = Part { triangles: Vec::new(), normals: Vec::new(), levels: Vec::new(), faces: Vec::new(), face: Vec::new(), tree: Tree { nodes: Vec::new(), order: Vec::new() }, bent: Tree { nodes: Vec::new(), order: Vec::new() }, off: 0.0, bodies: 0, seeds: Vec::new(), lo: [f64::INFINITY; 3], hi: [f64::NEG_INFINITY; 3] };
        part.bodies = take(1)[0] as usize;
        for _ in 0..part.bodies {
            let count = take(1)[0] as usize;
            let faces = take(1)[0] as usize;
            let triangles = take(count * 9);
            let starts = take(faces);
            let kinds = take(faces * 9);
            let before = part.face.len();
            part.add(triangles, starts, kinds);
            if part.face.len() > before {
                part.seeds.push(part.corner(before, 0));
            }
        }
        let count = part.face.len();
        for t in 0..count {
            for p in part.corners(t) {
                for m in 0..3 {
                    part.lo[m] = part.lo[m].min(p[m]);
                    part.hi[m] = part.hi[m].max(p[m]);
                }
            }
        }
        part.tree = build(&part.triangles, count, 3);
        let bent: Vec<usize> = (0..count).filter(|&t| part.face_of(t).off > SAME && part.face_of(t).surface.is_some()).collect();
        let corners: Vec<f64> = bent.iter().flat_map(|&t| &part.triangles[t * 9..t * 9 + 9]).copied().collect();
        part.bent = build(&corners, bent.len(), 3);
        for k in &mut part.bent.order {
            *k = bent[*k];
        }
        part.off = bent.iter().map(|&t| part.face_of(t).off).fold(0.0, f64::max);
        part
    }

    fn add(&mut self, triangles: &[f64], starts: &[f64], kinds: &[f64]) {
        let point = |k: usize| [triangles[k * 3], triangles[k * 3 + 1], triangles[k * 3 + 2]];
        let count = triangles.len() / 9;
        if count == 0 {
            return;
        }
        // All the sides of a closed body add up to nothing, and which way
        // round they go says which side of them is out.
        let mut sum = [0.0; 3];
        let mut whole = 0.0;
        let mut volume = 0.0;
        let origin = point(0);
        for t in 0..count {
            let (a, b, c) = (point(t * 3), point(t * 3 + 1), point(t * 3 + 2));
            let n = cross(sub(b, a), sub(c, a));
            sum = along(sum, n, 1.0);
            whole += length(n);
            volume += dot(sub(a, origin), n);
        }
        let closed = length(sum) <= whole * 1e-3 && volume != 0.0;
        let turned = closed && volume < 0.0;
        for f in 0..starts.len() {
            let first = (starts[f].max(0.0) as usize).min(count);
            let last = if f + 1 < starts.len() { (starts[f + 1].max(0.0) as usize).min(count) } else { count };
            let mut corners = Vec::new();
            let mut normals = Vec::new();
            let mut areas = Vec::new();
            for t in first..last {
                let (a, mut b, mut c) = (point(t * 3), point(t * 3 + 1), point(t * 3 + 2));
                if turned {
                    std::mem::swap(&mut b, &mut c);
                }
                let n = cross(sub(b, a), sub(c, a));
                let twice = length(n);
                // (One with no size, or numbers that aren't any, is nowhere.)
                if !(twice > 0.0) || !twice.is_finite() {
                    continue;
                }
                corners.extend([a, b, c]);
                normals.push(scaled(n, 1.0 / twice));
                areas.push(twice);
            }
            if corners.is_empty() {
                continue;
            }
            let surface = told(&kinds[f * 9..f * 9 + 9], &corners).or_else(|| looked_for(&corners, &normals, &areas));
            let (mut out, mut off) = (0.0, 0.0f64);
            if let Some(surface) = surface {
                for t in 0..normals.len() {
                    let (a, b, c) = (corners[t * 3], corners[t * 3 + 1], corners[t * 3 + 2]);
                    let centre = scaled(along(along(a, b, 1.0), c, 1.0), 1.0 / 3.0);
                    out += dot(surface.from(centre).1, normals[t]) * areas[t];
                    for p in [centre, middle(a, b), middle(b, c), middle(c, a)] {
                        off = off.max(surface.from(p).0.abs());
                    }
                }
            }
            let id = self.faces.len() as u32;
            self.faces.push(Face { surface: surface.filter(|_| out != 0.0), out: out.signum(), off, closed });
            self.face.extend(std::iter::repeat_n(id, normals.len()));
            self.triangles.extend(corners.iter().flatten());
            self.levels.extend(normals.iter().zip(corners.chunks_exact(3)).map(|(&n, corner)| dot(corner[0], n)));
            self.normals.extend(normals);
        }
    }

    /// A point on a flat face, which is drawn a little past the edge of a hole
    /// in it: there, the place on the edge.
    fn edged(&self, p: V3) -> V3 {
        match self.curve_at(p) {
            Some((over, way, _)) if over > SAME => along(p, way, -over),
            _ => p,
        }
    }

    /// A point on a triangle, put on the surface it stands for, and the way
    /// out there.
    fn on(&self, triangle: usize, p: V3) -> (V3, V3) {
        let face = self.face_of(triangle);
        let p = if face.off <= SAME { self.edged(p) } else { p };
        match face.surface {
            Some(surface) => {
                let (d, way) = surface.from(p);
                (along(p, way, -d), scaled(way, face.out))
            }
            None => (p, self.normals[triangle]),
        }
    }

    /// The nearest of its triangles to a point, within `reach`, the place
    /// on it and how far that is.
    fn nearest(&self, p: V3, reach: f64) -> Option<(usize, V3, f64)> {
        self.nearest_in(&self.tree, p, reach)
    }

    fn nearest_in(&self, tree: &Tree, p: V3, reach: f64) -> Option<(usize, V3, f64)> {
        if tree.nodes.is_empty() {
            return None;
        }
        // (All of these distances are squared.)
        let mut best = reach * reach;
        let mut found = None;
        let far = |k: usize| {
            let n = &tree.nodes[k];
            let mut sum = 0.0;
            for m in 0..3 {
                let d = (n.lo[m] - p[m]).max(p[m] - n.hi[m]).max(0.0);
                sum += d * d;
            }
            sum
        };
        let mut stack = [(0.0, 0usize); DEEP];
        stack[0] = (far(0), 0);
        let mut waiting = 1;
        while waiting > 0 {
            waiting -= 1;
            let (gap, k) = stack[waiting];
            if gap > best || (gap == best && found.is_some()) {
                continue;
            }
            let node = &tree.nodes[k];
            if node.leaf {
                for &t in &tree.order[node.left..node.right] {
                    // Its plane alone may be too far. (With room for rounding.)
                    let up = ((dot(p, self.normals[t]) - self.levels[t]).abs() - 1e-9).max(0.0);
                    if up * up > best * 1.000001 + 1e-20 {
                        continue;
                    }
                    let [a, b, c] = self.corners(t);
                    let q = closest_on_triangle(p, a, b, c);
                    let way = sub(p, q);
                    let d = dot(way, way);
                    if d < best || (found.is_none() && d <= best) {
                        best = d;
                        found = Some((t, q));
                    }
                }
                continue;
            }
            let (left, right) = ((far(node.left), node.left), (far(node.right), node.right));
            let (near, other) = if left.0 <= right.0 { (left, right) } else { (right, left) };
            stack[waiting] = other;
            stack[waiting + 1] = near;
            waiting += 2;
        }
        found.map(|(t, q)| (t, q, best.sqrt()))
    }

    /// Calls `see` with everywhere a line meets it between `from` and what
    /// `see` answers, which is how far along it still matters.
    fn meets(&self, p: V3, way: V3, from: f64, to: f64, see: &mut dyn FnMut(Hit) -> f64) {
        if self.tree.nodes.is_empty() {
            return;
        }
        let mut to = to;
        let over = way.map(|v| 1.0 / v);
        let through = |k: usize, to: f64| {
            let n = &self.tree.nodes[k];
            let (mut a, mut b) = (from, to);
            for m in 0..3 {
                if way[m] == 0.0 {
                    if p[m] < n.lo[m] || p[m] > n.hi[m] {
                        return None;
                    }
                    continue;
                }
                let s = (n.lo[m] - p[m]) * over[m];
                let e = (n.hi[m] - p[m]) * over[m];
                a = a.max(s.min(e));
                b = b.min(s.max(e));
            }
            // (Room for a flat box's own rounding.)
            (a <= b + 1e-9).then_some(a)
        };
        let mut stack = [(0.0, 0usize); DEEP];
        let mut waiting = 0;
        if let Some(at) = through(0, to) {
            stack[0] = (at, 0);
            waiting = 1;
        }
        while waiting > 0 {
            waiting -= 1;
            let (at, k) = stack[waiting];
            if at > to + 1e-9 {
                continue;
            }
            let node = &self.tree.nodes[k];
            if node.leaf {
                for &t in &self.tree.order[node.left..node.right] {
                    if let Some(at) = self.crosses(p, way, t) {
                        if at >= from && at <= to {
                            to = to.min(see(Hit { at, triangle: t }));
                        }
                    }
                }
                continue;
            }
            let left = through(node.left, to).map(|at| (at, node.left));
            let right = through(node.right, to).map(|at| (at, node.right));
            let (near, other) = match (left, right) {
                (Some(l), Some(r)) if l.0 <= r.0 => (left, right),
                _ => (right, left),
            };
            for one in [other, near].into_iter().flatten() {
                stack[waiting] = one;
                waiting += 1;
            }
        }
    }

    /// Where a line meets one triangle (Moller and Trumbore's way).
    fn crosses(&self, p: V3, way: V3, triangle: usize) -> Option<f64> {
        let [a, b, c] = self.corners(triangle);
        let (ab, ac) = (sub(b, a), sub(c, a));
        let h = cross(way, ac);
        let det = dot(ab, h);
        if det == 0.0 {
            return None;
        }
        let s = sub(p, a);
        let u = dot(s, h) / det;
        let q = cross(s, ab);
        let v = dot(way, q) / det;
        if u < -1e-9 || v < -1e-9 || u + v > 1.0 + 1e-9 {
            return None;
        }
        Some(dot(ac, q) / det)
    }

    /// The first place a line meets it.
    fn first(&self, p: V3, way: V3, from: f64, to: f64) -> Option<Hit> {
        let mut found: Option<Hit> = None;
        self.meets(p, way, from, to, &mut |hit| {
            if found.is_none_or(|best| hit.at < best.at) {
                found = Some(hit);
            }
            found.map_or(to, |best| best.at)
        });
        found
    }

    /// Whether a point is inside any of its closed bodies. Lines out of it
    /// leave them once more than they enter; three that agree aren't all
    /// going through a seam between two faces.
    fn holds(&self, p: V3) -> bool {
        if (0..3).any(|m| p[m] < self.lo[m] || p[m] > self.hi[m]) {
            return false;
        }
        [[0.5377, 0.6821, 0.4956], [-0.7213, 0.3489, 0.5983], [0.2347, -0.5519, 0.8002]].into_iter().all(|way| {
            let mut out = 0i32;
            self.meets(p, way, 0.0, f64::INFINITY, &mut |hit| {
                if self.face_of(hit.triangle).closed {
                    out += if dot(self.normals[hit.triangle], way) > 0.0 { 1 } else { -1 };
                }
                f64::INFINITY
            });
            out > 0
        })
    }

    /// The curved face whose triangles are so near a point that it may be
    /// between them and the curve: how far off the curve the point is (less
    /// than nothing inside), the way out, and how far off the triangles are.
    fn curve_at(&self, p: V3) -> Option<(f64, V3, f64)> {
        let (triangle, _, d) = self.nearest_in(&self.bent, p, self.off + SAME)?;
        let face = self.face_of(triangle);
        let (gap, way) = face.surface.filter(|_| d <= face.off + SAME)?.from(p);
        Some((gap * face.out, scaled(way, face.out), face.off))
    }

    /// The gap from a point to it, with the nearest of its triangles, the place
    /// on that and how far it is: less than nothing where the point is inside.
    /// `side` is less or more than nothing where it is known to be in or out.
    fn gap(&self, p: V3, triangle: usize, q: V3, straight: f64, side: f64) -> f64 {
        let face = self.face_of(triangle);
        // How far the surface itself is, where that is the one that is near
        // (and not its edge).
        let exact = face.surface.map(|surface| surface.from(p).0 * face.out).filter(|exact| (exact.abs() - straight).abs() <= face.off + SAME);
        // Past the end of a curved face, as over the rim of a shaft, the surface
        // goes on and the face doesn't: it is as far along as it is past it.
        let past = |way: V3| {
            let off = sub(p, q);
            let round = cross(self.normals[triangle], way);
            let size = length(round);
            if size > 1e-6 { dot(off, round).abs() / size } else { length(along(off, way, -dot(off, way))) }
        };
        let exact = match face.surface {
            Some(surface) if face.off > SAME && straight > SAME => {
                exact.map(|exact| {
                    let past = past(surface.from(p).1);
                    // (Flat sides of a ball don't all lean along one line.)
                    if past > if matches!(surface, Surface::Cylinder { .. }) { SAME } else { straight * 0.15 } { exact.hypot(past).copysign(exact) } else { exact }
                })
            }
            _ => exact,
        };
        // (On the surface itself, rounding has it on either side.)
        if let Some(exact) = exact.filter(|exact| exact.abs() <= SAME) {
            return exact;
        }
        let edge = if face.off <= SAME { self.edged(q) } else { q };
        let far = if edge != q { distance(p, edge) } else { exact.map_or(straight, f64::abs) };
        if !face.closed {
            return far;
        }
        // Straight out from the middle of a triangle, that says which side it is
        // on. Off an edge, or in what may be several bodies, it takes a look
        // all the way out.
        let curve = if straight <= self.off + SAME { self.curve_at(p) } else { None };
        let up = dot(sub(p, q), self.normals[triangle]);
        let inside = if side != 0.0 { side < 0.0 } else if self.bodies == 1 && straight > SAME && up.abs() > straight * 0.999999 { up < 0.0 } else { self.holds(p) };
        // Between a curve and the triangles it is drawn with, those have a
        // point on the wrong side of it.
        if let Some((gap, way, off)) = curve {
            if inside {
                return if gap > -SAME { gap } else { -far.min(-gap) };
            }
            // Over a flat face that is drawn short of its round edge.
            if let Some(over) = self.over(along(p, way, -(off * 2.0 + 1e-4)), p).filter(|_| gap <= SAME) {
                return over;
            }
            if gap < 0.0 && self.holds(along(p, way, -(off * 2.0 + 1e-4))) {
                return -far.min(-gap);
            }
        }
        if inside { -far } else { far }
    }

    /// How far `p` is over the flat face that is straight under (or at) `beside`,
    /// a place next to it, if there is one that near.
    fn over(&self, beside: V3, p: V3) -> Option<f64> {
        let (triangle, _, d) = self.nearest(beside, distance(beside, p) * 4.0)?;
        let face = self.face_of(triangle);
        let Some(Surface::Plane { .. }) = face.surface else { return None };
        let up = |p: V3| face.surface.map_or(0.0, |plane| plane.from(p).0 * face.out);
        Some(up(p)).filter(|&over| over >= -SAME && (up(beside).abs() - d).abs() <= SAME)
    }
}

// ---------- the sides ----------

/// A place where the two parts face each other.
struct Look {
    gap: f64,
    from: V3,
    /// From the part looked out from, square to its face.
    way: V3,
    own: u32,
    other: u32,
}

/// Looks out of a triangle at `p`, square to its face, for the other part.
fn look(one: &Part, two: &Part, triangle: usize, p: V3) -> Option<Look> {
    let (p, way) = one.on(triangle, p);
    let own_off = one.face_of(triangle).off + SAME;
    // Back through the part to its far side. The other part is only in it if
    // it starts before that.
    let clear = own_off * 2.0 + 1e-4;
    let back = scaled(way, -1.0);
    let thick = one.first(p, back, clear, f64::INFINITY).map_or(0.0, |hit| hit.at);
    let ahead = two.first(p, way, 0.0, f64::INFINITY);
    let behind = two.first(p, back, 0.0, thick);
    let facing = |hit: &Hit| {
        let there = along(p, way, hit.at);
        let (_, other) = two.on(hit.triangle, there);
        dot(other, way) < FACING
    };
    let ahead = ahead.filter(facing);
    let behind = behind.map(|hit| Hit { at: -hit.at, ..hit }).filter(facing).filter(|hit| {
        // Deeper than drawing it as triangles accounts for, the place has to be
        // inside the other part whichever way it is looked at.
        let face = two.face_of(hit.triangle);
        face.closed && (-hit.at <= face.off + clear || two.holds(along(p, back, clear)))
    });
    let hit = match (ahead, behind) {
        (Some(a), Some(b)) => if a.at <= -b.at { a } else { b },
        (a, b) => a.or(b)?,
    };
    let face = two.face_of(hit.triangle);
    let along_it = hit.at * -dot(two.normals[hit.triangle], way);
    // The surface goes on where the face doesn't, and the far wall of a round
    // slot has a near one: it is only what was hit where it is as far.
    let gap = face
        .surface
        .map(|surface| surface.from(p).0 * face.out)
        .filter(|gap| (gap - along_it).abs() <= face.off + own_off + hit.at.abs() * 0.15)
        .unwrap_or(along_it);
    // Something of its own in between: it doesn't face the other part here.
    if hit.at > clear && one.first(p, way, clear, hit.at - face.off - SAME).is_some() {
        return None;
    }
    let own = one.face[triangle];
    Some(Look { gap, from: p, way, own, other: two.face[hit.triangle] })
}

/// Goes downhill from a look to where its two faces are closest: a round part
/// touches a flat one along a line, which looks from here and there miss.
fn polish(one: &Part, two: &Part, look: &mut Look, step: f64) {
    // (Where another face is nearer, that one has a look of its own.)
    let other = look.other;
    let gap = |p: V3, reach: f64| {
        let (t, q, d) = two.nearest(p, reach)?;
        (two.face[t] == other).then(|| two.gap(p, t, q, d, 0.0))
    };
    let mut step = step;
    for _ in 0..40 {
        if step < 1e-5 || look.gap <= 0.0 {
            return;
        }
        let u = unit(cross(look.way, if look.way[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] }));
        let v = cross(look.way, u);
        let mut best: Option<(f64, V3, V3)> = None;
        for (x, y) in [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0), (0.7, 0.7), (0.7, -0.7), (-0.7, 0.7), (-0.7, -0.7)] {
            let beside = along(along(look.from, u, x * step), v, y * step);
            // Still on the same face.
            let Some((t, q, _)) = one.nearest(beside, step * 0.5 + one.off) else { continue };
            if one.face[t] != look.own {
                continue;
            }
            let (p, way) = one.on(t, q);
            let Some(gap) = gap(p, look.gap) else { continue };
            if gap < best.map_or(look.gap - SAME * 0.01, |(least, ..)| least) {
                best = Some((gap, p, way));
            }
        }
        match best {
            Some((gap, p, way)) => {
                look.gap = gap;
                look.from = p;
                look.way = way;
            }
            None => step *= 0.4,
        }
    }
}

/// Splits triangles until their sides are shorter than `step`, passing over
/// what is outside the box, and gives the middles of the pieces.
fn places(part: &Part, lo: V3, hi: V3, step: f64) -> Vec<(usize, V3)> {
    let mut found = Vec::new();
    // Every face gets a look, however small it is.
    let mut seen = vec![false; part.faces.len()];
    let mut due = 0.0;
    let mut stack = Vec::new();
    for triangle in 0..part.face.len() {
        stack.push(part.corners(triangle));
        while let Some([a, b, c]) = stack.pop() {
            if (0..3).any(|m| a[m].min(b[m]).min(c[m]) > hi[m] || a[m].max(b[m]).max(c[m]) < lo[m]) {
                continue;
            }
            let sides = [distance(a, b), distance(b, c), distance(c, a)];
            let longest = sides[0].max(sides[1]).max(sides[2]);
            if longest <= step {
                // By its size, so that a fine mesh isn't looked out of more.
                let twice = length(cross(sub(b, a), sub(c, a)));
                let face = part.face[triangle] as usize;
                due += twice / (step * step * 0.35);
                if !seen[face] || due >= 1.0 {
                    seen[face] = true;
                    due = (due - 1.0).clamp(0.0, 1.0);
                    found.push((triangle, scaled(along(along(a, b, 1.0), c, 1.0), 1.0 / 3.0)));
                }
                continue;
            }
            stack.extend(halves(a, b, c, sides, longest).0);
        }
    }
    found
}

type Triangle = [V3; 3];
/// A triangle cut across its longest side: the two, and which corner was
/// opposite.
fn halves(a: V3, b: V3, c: V3, sides: [f64; 3], longest: f64) -> ([Triangle; 2], usize) {
    if sides[0] == longest {
        let m = middle(a, b);
        ([[a, m, c], [m, b, c]], 2)
    } else if sides[1] == longest {
        let m = middle(b, c);
        ([[b, m, a], [m, c, a]], 0)
    } else {
        let m = middle(c, a);
        ([[c, m, b], [m, a, b]], 1)
    }
}

// ---------- the colours ----------

/// A corner of a piece, and the gap there.
type Corner = (V3, f64);

/// Cuts a piece along where its gap is `step`: what is under it, and the rest.
/// `at` gives the gap at a place on it, told whether that is out (1), in (-1) or
/// not known (0).
fn cut(piece: &[Corner], step: f64, at: &dyn Fn(V3, f64) -> f64) -> [Vec<Corner>; 2] {
    let mut sides = [Vec::new(), Vec::new()];
    for (k, &(p, gap)) in piece.iter().enumerate() {
        let (q, next) = piece[(k + 1) % piece.len()];
        sides[usize::from(gap >= step)].push((p, gap));
        if gap == step {
            sides[0].push((p, gap));
        }
        if (gap < step) == (next < step) || gap == step || next == step {
            continue;
        }
        // From the end that is under it, so that the piece beside this one has
        // its cut in the same place.
        let (from, to) = if gap < step { (p, q) } else { (q, p) };
        let way = sub(to, from);
        // How far along it, and how far over the step.
        let (mut low, mut high) = ((0.0, gap.min(next) - step), (1.0, gap.max(next) - step));
        let side = if gap.min(next) > 0.0 { 1.0 } else if gap.max(next) < 0.0 { -1.0 } else { 0.0 };
        let mut before = 0.0;
        for turn in 1..=CUTS {
            // By how the gap goes, and by halves now and then for where it
            // bends. (An end that stays counts for less each time.)
            let share = if turn % 3 == 0 { (low.0 + high.0) / 2.0 } else { low.0 + (high.0 - low.0) * (-low.1 / (high.1 - low.1)).clamp(0.02, 0.98) };
            let over = at(along(from, way, share), side) - step;
            if over < 0.0 {
                low = (share, over);
                high.1 *= if before < 0.0 { 0.5 } else { 1.0 };
            } else {
                high = (share, over);
                low.1 *= if before > 0.0 { 0.5 } else { 1.0 };
            }
            before = if over < 0.0 { -1.0 } else { 1.0 };
            if over.abs() < SAME || (high.0 - low.0) * length(way) < SAME * 10.0 {
                break;
            }
        }
        let place = along(from, way, if before < 0.0 { low.0 } else { high.0 });
        sides.iter_mut().for_each(|side| side.push((place, step)));
    }
    sides
}

/// A piece cut at each of `ends`: what is under the first of them, from there to
/// the second and so on, and what is over the last.
fn cuts(mut piece: Vec<Corner>, ends: &[f64], at: &dyn Fn(V3, f64) -> f64) -> Vec<Vec<Corner>> {
    let mut parts = Vec::with_capacity(ends.len() + 1);
    for &end in ends {
        let [under, over] = cut(&piece, end, at);
        parts.push(under);
        piece = over;
    }
    parts.push(piece);
    parts
}

/// The pieces of `one` that are within `room` of `two` or inside it, with the
/// gap at each corner. Pieces are halved until the gap goes evenly across them,
/// and with `steps` the last of them are cut along those.
fn close(one: &Part, two: &Part, how: &How, size: f64, out: &mut Vec<f32>) {
    let How { room, detail, steps, .. } = *how;
    let coarse = size / (24.0 * detail.sqrt());
    let fine = size / (160.0 * detail);
    // A colour's end is what there is to see, so that is followed further.
    let finest = if steps.is_empty() { fine } else { size / (160.0 * detail.sqrt()) };
    let most = (PIECES as f64 * detail) as usize;
    let mut ends: Vec<f64> = steps.iter().copied().filter(|&step| step < room).collect();
    ends.sort_by(f64::total_cmp);
    if !ends.is_empty() {
        ends.push(room);
    }
    let band = |gap: f64| ends.iter().take_while(|&&end| end <= gap).count();
    struct Piece {
        triangle: usize,
        corners: Triangle,
        gaps: [f64; 3],
    }
    let far = room * 4.0;
    // The place asked for is mostly beside the last one: what was nearest there
    // says how far there is to look at most.
    let before = std::cell::Cell::new(None::<usize>);
    let nearest = |p: V3, reach: f64| {
        let reach = before.get().map_or(reach, |t| {
            let [a, b, c] = two.corners(t);
            reach.min(distance(p, closest_on_triangle(p, a, b, c)) * (1.0 + 1e-9) + 1e-12)
        });
        let found = two.nearest(p, reach);
        before.set(found.map(|(t, _, _)| t).or(before.get()));
        found
    };
    let asked = std::cell::RefCell::new(HashMap::new());
    // Inside or outside by more than anyone asks: as good as one number.
    // `known` is the gap somewhere else and how far away that is: over less than
    // the gap itself, nothing goes from out to in.
    let at = |triangle: usize, p: V3, known: (f64, f64)| {
        let key = (one.face[triangle], p.map(f64::to_bits));
        if let Some(&gap) = asked.borrow().get(&key) {
            return gap;
        }
        let (p, _) = one.on(triangle, p);
        let side = if known.0.abs() > known.1 * 1.01 + (one.off + two.off) * 2.0 + SAME { known.0 } else { 0.0 };
        let gap = match nearest(p, far) {
            Some((t, q, d)) => two.gap(p, t, q, d, side),
            None if side < 0.0 || (side == 0.0 && two.holds(p)) => -far,
            None => far,
        };
        let mut asked = asked.borrow_mut();
        if asked.len() >= REMEMBERED {
            asked.clear();
        }
        asked.insert(key, gap);
        gap
    };
    // Whether the two face each other at a place where they all but touch. (The
    // foot of a wall that stands on the other part doesn't.)
    let facing = |triangle: usize, p: V3| {
        let (p, way) = one.on(triangle, p);
        nearest(p, NONE * 9.0).is_some_and(|(t, q, _)| dot(two.on(t, q).1, way) < FACING)
    };
    let mut give = |part: &[Corner]| {
        for k in 2..part.len() {
            for (p, gap) in [part[0], part[k - 1], part[k]] {
                out.extend([p[0] as f32, p[1] as f32, p[2] as f32, gap as f32]);
            }
        }
    };
    let mut queue = VecDeque::new();
    let (lo, hi) = (two.lo.map(|v| v - room), two.hi.map(|v| v + room));
    for triangle in 0..one.face.len() {
        let corners = one.corners(triangle);
        if (0..3).any(|m| corners.iter().all(|p| p[m] > hi[m]) || corners.iter().all(|p| p[m] < lo[m])) {
            continue;
        }
        queue.push_back((Piece { triangle, corners, gaps: [f64::NAN; 3] }, 0));
    }
    let mut pieces = 0;
    // A place, how far around it there is nothing of `two`, and whether it is in it.
    let mut open = ([0.0; 3], 0.0, false);
    while let Some((mut piece, depth)) = queue.pop_front() {
        let [a, b, c] = piece.corners;
        let centre = scaled(along(along(a, b, 1.0), c, 1.0), 1.0 / 3.0);
        let reach = distance(centre, a).max(distance(centre, b)).max(distance(centre, c));
        let off = one.face_of(piece.triangle).off;
        // Nothing of it can be nearer than its middle less its own size.
        if !piece.gaps.iter().any(|&gap| gap < room) {
            let (on, _) = one.on(piece.triangle, centre);
            let needed = room + reach + off * 2.0;
            // As far as there is nothing of the other part around a place, all of
            // it is in that part or none is.
            if distance(on, open.0) + needed < open.1 {
                if !open.2 {
                    continue;
                }
            } else {
                let clear = nearest(on, needed * 4.0).map_or(needed * 4.0, |(_, _, d)| d);
                if clear > needed {
                    open = (on, clear, two.holds(on));
                    if !open.2 {
                        continue;
                    }
                }
            }
        }
        for k in 0..3 {
            if piece.gaps[k].is_nan() {
                // (The first of them tells it for the rest.)
                let known = if k == 0 { (0.0, 0.0) } else { (piece.gaps[k - 1], distance(piece.corners[k], piece.corners[k - 1])) };
                piece.gaps[k] = at(piece.triangle, piece.corners[k], known);
            }
        }
        let sides = [distance(a, b), distance(b, c), distance(c, a)];
        let longest = sides[0].max(sides[1]).max(sides[2]);
        let [ga, gb, gc] = piece.gaps;
        let across = if sides[0] == longest { (a, b, ga, gb) } else if sides[1] == longest { (b, c, gb, gc) } else { (c, a, gc, ga) };
        let full = pieces + queue.len() >= most;
        let last = longest <= finest || full || depth > 40;
        let halfway = || at(piece.triangle, middle(across.0, across.1), if across.2.abs() > across.3.abs() { (across.2, longest / 2.0) } else { (across.3, longest / 2.0) });
        let half = if last { 0.0 } else { halfway() };
        let split = || {
            let ([first, second], opposite) = halves(a, b, c, sides, longest);
            let (half, own) = (halfway(), piece.gaps[opposite]);
            [(first, [across.2, half, own]), (second, [half, across.3, own])].map(|(corners, gaps)| (Piece { triangle: piece.triangle, corners, gaps }, depth + 1))
        };
        // Whether there is room for pieces smaller than most are, of this share.
        let smaller = |share: f64| !ends.is_empty() && !full && depth <= 40 && longest > finest * share;
        let corners = || -> Vec<Corner> { piece.corners.into_iter().zip(piece.gaps).collect() };
        // A curve touches in a point or along a line, which has no width to
        // colour: there, the pieces that it goes through are the contact, and
        // are made as small as they get.
        let closest = (0..3).min_by(|&j, &k| piece.gaps[j].abs().total_cmp(&piece.gaps[k].abs())).unwrap_or(0);
        let least = piece.gaps[closest].abs();
        let apart = (0..3).max_by(|&j, &k| piece.gaps[j].abs().total_cmp(&piece.gaps[k].abs())).filter(|&k| piece.gaps[k].abs() >= NONE);
        let within = |p: V3| at(piece.triangle, p, (0.0, 0.0)).abs() < NONE;
        // (Wider than that, it ends where it ends, which is where it is cut.)
        let wide = if ends.is_empty() { finest * 3.0 } else { finest * 0.5 };
        let goes_on = |on: V3, from: V3| {
            let ahead = scaled(unit(sub(on, from)), wide);
            // Along a line it goes on two ways at most, and where a shaft leaves
            // its hole it does on all of one side.
            within(along(on, ahead, 1.0)) || {
                let aside = cross(one.normals[piece.triangle], ahead);
                let ways = [(-1.0, 0.0), (0.0, 1.0), (0.0, -1.0), (0.7, 0.7), (0.7, -0.7), (-0.7, 0.7), (-0.7, -0.7)];
                ways.into_iter().filter(|&(x, y)| within(along(along(on, ahead, x), aside, y))).take(3).count() > 2
            }
        };
        // Where the gap goes from open to overlapping, it passes through touching
        // on the way. That has a width, if a thin one, and ends where it is cut.
        let passes = |on: V3, k: usize| {
            let (from, apart) = (piece.corners[k], piece.gaps[k]);
            let other = |gap: f64| gap.abs() >= NONE && (gap < 0.0) != (apart < 0.0);
            piece.gaps.iter().any(|&gap| other(gap)) || {
                let ahead = scaled(unit(sub(on, from)), wide);
                let aside = cross(one.normals[piece.triangle], ahead);
                let ways = [(1.0, 0.0), (0.7, 0.7), (0.7, -0.7), (0.0, 1.0), (0.0, -1.0)];
                ways.into_iter().any(|(x, y)| other(at(piece.triangle, along(along(on, ahead, x), aside, y), (0.0, 0.0))))
            }
        };
        // Whether a piece that is cut has one colour in each of its parts.
        let here = |p: V3, side: f64| at(piece.triangle, p, (side * f64::MAX, 0.0));
        let right = |parts: &[Vec<Corner>]| {
            // (A narrow colour, as touching is, would show that much less.)
            let hair = |k: usize| {
                let narrow = [k.checked_sub(1), Some(k + 1)].into_iter().flatten().filter_map(|other| ends.get(other)).map(|end| (end - ends[k]).abs()).filter(|&wide| wide > SAME);
                narrow.fold((finest * 0.05).min(2e-3), |least, wide| least.min(wide * 0.25))
            };
            parts.iter().zip(0..).all(|(part, k)| {
                let alike = |p: V3, side: f64| {
                    let gap = here(p, side);
                    (k == 0 || gap > ends[k - 1] - hair(k - 1)) && (k == ends.len() || gap < ends[k] + hair(k))
                };
                part.len() < 3
                    || (alike(scaled(part.iter().fold([0.0; 3], |sum, corner| along(sum, corner.0, 1.0)), 1.0 / part.len() as f64), 0.0)
                        && (0..part.len()).all(|j| alike(middle(part[j].0, part[(j + 1) % part.len()].0), if part[j].1 > 0.0 && part[(j + 1) % part.len()].1 > 0.0 { 1.0 } else { 0.0 })))
            })
        };
        // Straight across it, but for less than would show.
        let straight = |gap: f64, wanted: f64| (gap - wanted).abs() < (gap.abs() * 0.05).clamp(2e-4, 1e-3);
        let even = || {
            let (wanted, whole) = ((across.2 + across.3) / 2.0, (ga + gb + gc) / 3.0);
            let small = longest <= finest * 2.0;
            if small && straight(half, wanted) {
                return true;
            }
            let middling = at(piece.triangle, centre, (ga, distance(centre, a)));
            let plain = straight(half, wanted) && straight(middling, whole);
            if ends.is_empty() {
                return plain;
            }
            // Drawn in steps, it only has to be alike, if it bends no further.
            let (least, most) = [ga, gb, gc, half, middling].iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(l, m), &gap| (l.min(gap), m.max(gap)));
            let bend = ((half - wanted).abs() + (middling - whole).abs()) * 2.0;
            // (There may be a slot under the middle of a big one.)
            let others = || [middle(a, b), middle(b, c), middle(c, a), middle(centre, a), middle(centre, b), middle(centre, c)];
            band(least) == band(most)
                && (plain || longest <= fine || ends.iter().all(|&end| least - bend > end || most + bend < end))
                && (small || others().into_iter().all(|p| band(at(piece.triangle, p, (0.0, 0.0))) == band(least)))
        };
        if last {
            let touching = if least >= NONE * 8.0 {
                None
            } else if least < NONE {
                Some(piece.corners[closest])
            } else {
                [centre, middle(a, b), middle(b, c), middle(c, a)].into_iter().find(|&p| within(p))
            };
            let line = match (touching, apart) {
                (Some(on), Some(k)) if longest <= finest => facing(piece.triangle, on) && !goes_on(on, piece.corners[k]) && !passes(on, k),
                _ => false,
            };
            if line && smaller(0.25) {
                queue.extend(split());
                continue;
            }
            let gaps = if line { [0.0; 3] } else { piece.gaps };
            if gaps.iter().all(|&gap| gap >= room) {
                continue;
            }
            let whole: Vec<Corner> = piece.corners.into_iter().zip(gaps).collect();
            // (Smaller than asked for, as the part is drawn so finely, it goes
            // evenly enough across it. So it does where there are too many.)
            if ends.is_empty() || longest < finest * if full { 1.0 } else { 0.25 } || gaps.iter().all(|&gap| band(gap) == band(gaps[0])) {
                pieces += 1;
                give(&whole);
            } else {
                let parts = cuts(whole, &ends, &here);
                // (An edge of the other part may bend the end of a colour in it.)
                if smaller(0.5) && !right(&parts) {
                    queue.extend(split());
                    continue;
                }
                pieces += 1;
                for part in parts.iter().take(ends.len()) {
                    give(part);
                }
            }
            continue;
        }
        // (Apart by as much all over, as two flat sides are, they don't touch.)
        let grazes = || match apart {
            Some(k) if least < NONE * 8.0 && piece.gaps[k].abs() - least > NONE => {
                let on = piece.corners[closest];
                // (As it bends, it may come nearer in between.)
                let bend = || (half - (across.2 + across.3) / 2.0).abs().max((at(piece.triangle, centre, (ga, distance(centre, a))) - (ga + gb + gc) / 3.0).abs());
                facing(piece.triangle, on) && (if least < NONE { !goes_on(on, piece.corners[k]) } else { least - bend() * 2.0 < NONE }) && !passes(on, k)
            }
            _ => false,
        };
        if longest <= coarse {
            if ends.is_empty() {
                if even() {
                    if ga.min(gb).min(gc) < room {
                        pieces += 1;
                        give(&corners());
                    }
                    continue;
                }
            } else if !grazes() {
                if band(ga) == band(gb) && band(gb) == band(gc) {
                    if even() {
                        if ga.min(gb).min(gc) < room {
                            pieces += 1;
                            give(&corners());
                        }
                        continue;
                    }
                } else {
                    // Cut where the colours end, if those ends are as straight as
                    // the cuts and nothing else is in between.
                    let parts = cuts(corners(), &ends, &here);
                    if right(&parts) {
                        pieces += 1;
                        parts.iter().take(ends.len()).for_each(|part| give(part));
                        continue;
                    }
                }
            }
        }
        queue.extend(split());
    }
}

/// Whether a triangle is all on one side of another's plane, and at least
/// `reach` from it: nothing on the two is nearer than that.
fn beyond(corners: &Triangle, on: V3, normal: V3, reach: f64) -> bool {
    let up = corners.map(|p| dot(sub(p, on), normal));
    up.iter().all(|&d| d >= reach) || up.iter().all(|&d| d <= -reach)
}

/// The closest that two parts that don't touch come, if that is less than
/// `best`: triangles as they are drawn.
fn closest(one: &Part, two: &Part, best: f64) -> Option<(f64, V3, V3)> {
    let mut best = best;
    let mut found = None;
    walk(&one.tree, &two.tree, &mut best, &mut |x, y, best| {
        let (a, b) = (one.corners(x), two.corners(y));
        if beyond(&a, b[0], two.normals[y], *best) || beyond(&b, a[0], one.normals[x], *best) {
            return;
        }
        let mut keep = |p: V3, q: V3| {
            let d = distance(p, q);
            if d < *best {
                *best = d;
                found = Some((d, p, q));
            }
        };
        for p in a {
            keep(p, closest_on_triangle(p, b[0], b[1], b[2]));
        }
        for q in b {
            keep(closest_on_triangle(q, a[0], a[1], a[2]), q);
        }
        for i in 0..3 {
            for j in 0..3 {
                let (p, q) = closest_on_segments(a[i], a[(i + 1) % 3], b[j], b[(j + 1) % 3]);
                keep(p, q);
            }
        }
    });
    found
}

/// How to measure two parts: how near is near enough for the colours, how
/// finely those are cut up (1 for the finest), and how near the two have to come
/// for anything to be told of them.
pub struct How<'a> {
    pub room: f64,
    pub detail: f64,
    pub reach: f64,
    /// The gaps where one colour ends and the next begins, if that is all that
    /// is drawn of them.
    pub steps: &'a [f64],
}

/// Whether any two triangles come within `reach` of each other, or cross.
fn near(one: &Part, two: &Part, reach: f64) -> bool {
    let mut best = reach;
    let mut found = false;
    walk(&one.tree, &two.tree, &mut best, &mut |x, y, best| {
        if found {
            return;
        }
        let (a, b) = (one.corners(x), two.corners(y));
        if beyond(&a, b[0], two.normals[y], reach) || beyond(&b, a[0], one.normals[x], reach) {
            return;
        }
        let through = |part: &Part, triangle: usize, sides: &[V3; 3]| {
            (0..3).any(|k| part.crosses(sides[k], sub(sides[(k + 1) % 3], sides[k]), triangle).is_some_and(|at| (0.0..=1.0).contains(&at)))
        };
        let close = |p: V3, q: V3| distance(p, q) < reach;
        found = a.iter().any(|&p| close(p, closest_on_triangle(p, b[0], b[1], b[2])))
            || b.iter().any(|&q| close(q, closest_on_triangle(q, a[0], a[1], a[2])))
            || through(two, y, &a)
            || through(one, x, &b)
            || (0..9).any(|k| {
                let (i, j) = (k / 3, k % 3);
                let (p, q) = closest_on_segments(a[i], a[(i + 1) % 3], b[j], b[(j + 1) % 3]);
                close(p, q)
            });
        if found {
            // Nothing is nearer than that, so the rest is passed over.
            *best = -1.0;
        }
    });
    found
}

/// Whether two parts come within `reach`, or one is inside the other.
fn meet(one: &Part, two: &Part, reach: f64) -> bool {
    if (0..3).any(|m| one.lo[m] - two.hi[m] > reach || two.lo[m] - one.hi[m] > reach) {
        return false;
    }
    near(one, two, reach + one.off + two.off + SAME) || one.seeds.iter().any(|&p| two.holds(p)) || two.seeds.iter().any(|&p| one.holds(p))
}

/// Measures two parts. False, with nothing written, where they don't come
/// within `how.reach` of each other. Otherwise writes to `result`:
///
/// - the closest gap (-1 for none that is nearer than a side's) and its two
///   points
/// - each part's faces' count and for each its kind and eight numbers, as they
///   were read or found, and whether it is a hole's (-1), 0 where not known
/// - how many looks there are and for each the gap, the place, the way out
///   there, the two faces, and which part it is from (0 or 1)
/// - how many triangles of each part are in `floats`: x, y, z and the gap for
///   each of their corners
pub fn clearance(one: &Part, two: &Part, how: &How, result: &mut Vec<f64>, floats: &mut Vec<f32>) -> bool {
    result.clear();
    floats.clear();
    let room = how.room;
    if how.reach.is_finite() && !meet(one, two, how.reach) {
        return false;
    }
    let parts = [one, two];
    let size = parts[0].size().min(parts[1].size());
    let mut looks = Vec::new();
    if size.is_finite() && size > 0.0 {
        for k in 0..2 {
            let (one, two) = (parts[k], parts[1 - k]);
            // Around a big part, only what is about the small one matters: the
            // rest is looked at from there.
            let apart = (0..3).map(|m| (one.lo[m] - two.hi[m]).max(two.lo[m] - one.hi[m])).fold(0.0, f64::max);
            let lo = two.lo.map(|v| v - apart - size * 0.5);
            let hi = two.hi.map(|v| v + apart + size * 0.5);
            let mut step = size / 36.0;
            let mut from = places(one, lo, hi, step);
            while from.len() > LOOKS * 2 {
                step *= (from.len() as f64 / LOOKS as f64).sqrt().clamp(1.2, 3.0);
                let fewer = places(one, lo, hi, step);
                if fewer.len() >= from.len() {
                    break;
                }
                from = fewer;
            }
            for (triangle, p) in from {
                if let Some(look) = look(one, two, triangle, p) {
                    looks.push((look, k));
                }
            }
            // Two flat faces are as far apart all over.
            let flat = |part: &Part, face: u32| matches!(part.faces[face as usize].surface, Some(Surface::Plane { .. }));
            let mut least: std::collections::BTreeMap<(u32, u32), usize> = Default::default();
            for (at, (look, from)) in looks.iter().enumerate() {
                if *from == k && look.gap > 0.0 && !(flat(one, look.own) && flat(two, look.other)) {
                    let best = least.entry((look.own, look.other)).or_insert(at);
                    if look.gap < looks[*best].0.gap {
                        *best = at;
                    }
                }
            }
            let mut least: Vec<usize> = least.into_values().collect();
            least.sort_by(|&a, &b| looks[a].0.gap.total_cmp(&looks[b].0.gap));
            for at in least.into_iter().take(POLISHED) {
                polish(one, two, &mut looks[at].0, step);
            }
        }
    }
    let least = looks.iter().map(|(look, _)| look.gap).fold(f64::INFINITY, f64::min);
    // Curves drawn as triangles come out a little nearer than they are.
    let slack = parts.iter().map(|part| part.faces.iter().map(|f| if matches!(f.surface, Some(Surface::Plane { .. })) { 0.0 } else { f.off }).fold(0.0, f64::max)).sum::<f64>();
    let nearer = if least > slack { closest(one, two, least - slack - SAME) } else { None };
    match nearer {
        Some((gap, p, q)) => {
            result.push(gap);
            result.extend(p);
            result.extend(q);
        }
        None => result.extend([-1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
    }
    for part in &parts {
        result.push(part.faces.len() as f64);
        for face in &part.faces {
            let mut n = [0.0; 10];
            if let Some(surface) = face.surface {
                n[..9].copy_from_slice(&surface.numbers());
            }
            n[9] = face.out;
            result.extend(n);
        }
    }
    result.push(looks.len() as f64);
    for (look, k) in &looks {
        result.push(look.gap);
        result.extend(look.from);
        result.extend(look.way);
        result.extend([look.own as f64, look.other as f64, *k as f64]);
    }
    for k in 0..2 {
        let before = floats.len();
        if size.is_finite() && size > 0.0 && room > 0.0 {
            close(parts[k], parts[1 - k], how, size, floats);
        }
        result.push(((floats.len() - before) / 12) as f64);
    }
    true
}
