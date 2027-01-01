//! Rounder triangles for a body that is drawn.
//!
//! Programs save, and OpenCascade makes, curved faces with some 24 flat sides
//! a turn. Their corners are on the true surface, so the sides of a hole cut
//! into it and those of a shaft fall short of it: a 12 mm hole is 0.05 mm too
//! tight in the middle of each side, as much as a good fit has room. Here
//! every side of a triangle that is too far off gets a point in its middle,
//! moved out to where the surface is, as often as it takes.
//!
//! A face that is a cylinder, cone, sphere or torus is known as one, by what
//! the file says or by its corners (as the gap check does), and the middle is
//! put on that. Of any other, the normals at a side's two ends say how the
//! surface turns between them. Where two faces meet, the middle has to be on
//! both: the curve there runs square to both faces' normals, and where those
//! are the same (a fillet's edge), it goes as the edge's own pieces do.
//! Triangles that share a side share its middle, so no cracks open.
//!
//! OpenCascade's normals are only the mean of the triangles around a corner,
//! which shades a round face wrongly along its sides. Those of a known surface
//! are put right.

use crate::clearance::{looked_for, told, Surface};
use crate::V3;
use std::collections::HashMap;
use std::hash::{BuildHasherDefault, Hasher};

/// How round is round enough, in centimetres and radians.
#[derive(Clone, Copy)]
pub struct Want {
    /// A side this far off the surface is always divided.
    pub off: f64,
    /// So is one that turns by more than `turn`, unless it is less than
    /// `least` off.
    pub turn: f64,
    pub least: f64,
    /// How many times that a side may be off, and turn, that is on no cylinder,
    /// cone, ball or ring. Those are what parts fit together with, and a blade
    /// or a handle has far more triangles to divide.
    pub free: f64,
    /// The most triangles to end up with.
    pub most: usize,
}

/// Nine numbers a triangle, and six a piece of an edge, as bodies have them.
/// `starts` and `runs` are the first triangle of each face and the first piece
/// of each edge.
#[derive(Clone, Default)]
pub struct Drawn {
    pub triangles: Vec<f32>,
    pub normals: Vec<f32>,
    pub colours: Vec<f32>,
    pub starts: Vec<u32>,
    pub edges: Vec<f32>,
    pub runs: Vec<u32>,
    /// What each face is, nine numbers as `told` takes them (0 first for
    /// unknown). Of what comes out, only the curved ones.
    pub kinds: Vec<f64>,
}

/// A side is only divided this often: 24 sides a turn become 384.
const ROUNDS: usize = 4;
/// Two normals further apart than this (60 degrees) say nothing of what is
/// between them.
const SHARP: f64 = std::f64::consts::FRAC_PI_3;
/// The sine of the angle that two faces have to meet at for the curve between
/// them to follow from their normals (10 degrees).
const CREASE: f64 = 0.17;
/// The cosine of how far a normal may be from that of the surface a face is
/// taken for (20 degrees: OpenCascade's are up to 15 off).
const ALIKE: f64 = 0.94;
/// Twice the area that a triangle of a flat face may be turned over by, in cm².
const TINY: f64 = 1e-9;
/// How far a normal has to be off for it to be worth putting right (2 degrees).
const SHADED: f64 = 0.035;

/// Corners this near to each other are one, in centimetres (0.1 micron).
const SAME: f64 = 1e-5;

type F3 = [f32; 3];

fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn add(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn scaled(a: V3, s: f64) -> V3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn length(a: V3) -> f64 {
    dot(a, a).sqrt()
}
fn unit(a: V3) -> V3 {
    let l = length(a);
    if l > 0.0 {
        scaled(a, 1.0 / l)
    } else {
        a
    }
}
fn wide(a: F3) -> V3 {
    [a[0] as f64, a[1] as f64, a[2] as f64]
}
fn narrow(a: V3) -> F3 {
    [a[0] as f32, a[1] as f32, a[2] as f32]
}

/// The tangent of a quarter of an angle, given by what the two unit vectors it
/// is between are apart. An arc's middle is half its chord times this off it.
fn quarter(apart: f64) -> f64 {
    // tan(x / 4) from sin(x / 2), by halving twice.
    let sine = (apart / 2.0).min(1.0);
    let cosine = (1.0 - sine * sine).sqrt();
    sine / (1.0 + cosine)
}
fn sharp() -> f64 {
    // What two unit vectors that far apart are apart: 2 sin(30 degrees).
    2.0 * (SHARP / 2.0).sin()
}

/// From the middle of the side from `a` to `b` to the surface, going by its
/// normals there; None where they make no sense together.
fn by_normals(e: V3, n0: V3, n1: V3) -> Option<V3> {
    let turn = sub(n1, n0);
    let apart = length(turn);
    if apart < 1e-4 {
        return Some([0.0; 3]);
    }
    let out = unit(add(n0, n1));
    if !(apart < sharp()) || dot(e, out).abs() > 0.25 * length(e) {
        return None;
    }
    Some(scaled(out, dot(e, turn) / apart / 2.0 * quarter(apart)))
}

/// The same for a side that two faces meet along, at an angle at both ends.
fn by_crease(e: V3, n: [[V3; 2]; 2]) -> Option<V3> {
    let way = |k: usize| {
        let t = unit(cross(n[0][k], n[1][k]));
        if dot(t, e) < 0.0 {
            scaled(t, -1.0)
        } else {
            t
        }
    };
    let (t0, t1) = (way(0), way(1));
    let long = length(e);
    let bend = sub(t0, t1);
    let apart = length(bend);
    if apart < 1e-4 {
        return Some([0.0; 3]);
    }
    if !(apart < sharp()) || dot(t0, e) < 0.8 * long || dot(t1, e) < 0.8 * long {
        return None;
    }
    let along = scaled(e, 1.0 / long);
    let across = sub(bend, scaled(along, dot(bend, along)));
    Some(scaled(unit(across), long / 2.0 * quarter(apart)))
}

#[derive(Default, Clone, Copy)]
struct Quick(u64);
impl Hasher for Quick {
    fn finish(&self) -> u64 {
        self.0 ^ (self.0 >> 29)
    }
    fn write(&mut self, bytes: &[u8]) {
        for &b in bytes {
            self.write_u64(b as u64);
        }
    }
    fn write_u32(&mut self, x: u32) {
        self.write_u64(x as u64);
    }
    fn write_u64(&mut self, x: u64) {
        self.0 = (self.0.rotate_left(23) ^ x).wrapping_mul(0x9e37_79b9_7f4a_7c15);
    }
    fn write_usize(&mut self, x: usize) {
        self.write_u64(x as u64);
    }
}
type Map<K, V> = HashMap<K, V, BuildHasherDefault<Quick>>;

/// A side that may be divided, its ends in the order of their numbers.
#[derive(Clone, Copy, Default)]
struct Side {
    ends: [u32; 2],
    /// The normals at both ends, of each face beside it.
    normals: [[F3; 2]; 2],
    faces: [u32; 2],
    beside: u8,
    /// Where the edge it is a piece of goes, by the pieces before and after.
    chain: Option<V3>,
    /// From its middle to where that should be, and the point there.
    move_by: V3,
    middle: Option<u32>,
}

/// The sides that may be divided, and which of them each triangle has: looked
/// up once, as there are many triangles and it is asked often.
#[derive(Default)]
struct Sides {
    list: Vec<Side>,
    numbers: Map<u64, u32>,
    of: Vec<[u32; 3]>,
}
const NO: u32 = u32::MAX;

impl Sides {
    fn take(&mut self, a: u32, b: u32) -> &mut Side {
        let number = *self.numbers.entry(key(a, b)).or_insert_with(|| {
            self.list.push(Side { ends: [a.min(b), a.max(b)], ..Default::default() });
            self.list.len() as u32 - 1
        });
        &mut self.list[number as usize]
    }
    fn middle(&self, t: usize, k: usize) -> Option<u32> {
        self.list.get(self.of[t][k] as usize).and_then(|side| side.middle)
    }
    /// Takes the middles off the sides of these triangles. Gives whether there
    /// were any.
    fn leave(&mut self, triangles: &[usize]) -> bool {
        let mut any = false;
        for &n in triangles.iter().flat_map(|&t| &self.of[t]) {
            any |= self.list.get_mut(n as usize).is_some_and(|side| side.middle.take().is_some());
        }
        any
    }
}

fn key(a: u32, b: u32) -> u64 {
    ((a.min(b) as u64) << 32) | a.max(b) as u64
}

struct Mesh {
    points: Vec<F3>,
    corners: Vec<[u32; 3]>,
    normals: Vec<[F3; 3]>,
    colours: Vec<[F3; 3]>,
    starts: Vec<u32>,
    pieces: Vec<[u32; 2]>,
    runs: Vec<u32>,
    /// What each face lies on, where that is known.
    surfaces: Vec<Option<Surface>>,
}

fn threes(list: &[f32]) -> impl Iterator<Item = [F3; 3]> + '_ {
    list.chunks_exact(9).map(|t| [[t[0], t[1], t[2]], [t[3], t[4], t[5]], [t[6], t[7], t[8]]])
}

impl Mesh {
    fn from(body: &Drawn) -> Mesh {
        let count = body.triangles.len() / 9;
        let mut numbers: Map<[u32; 3], u32> = HashMap::with_capacity_and_hasher(count, Default::default());
        let mut points: Vec<F3> = Vec::with_capacity(count);
        // Two faces may have the same corner as 0 and as 1e-17.
        let mut number = |p: F3| {
            *numbers.entry(p.map(|x| ((x as f64 / SAME).round() as f32 + 0.0).to_bits())).or_insert_with(|| {
                points.push(p);
                points.len() as u32 - 1
            })
        };
        let corners = threes(&body.triangles).map(|t| t.map(&mut number)).collect();
        let pieces = body.edges.chunks_exact(6).map(|s| [number([s[0], s[1], s[2]]), number([s[3], s[4], s[5]])]).collect();
        // (A reader that turns millimetres into centimetres can leave normals a
        // tenth as long.)
        let normals = threes(&body.normals).map(|t| t.map(|n| narrow(unit(wide(n))))).collect();
        Mesh { points, corners, normals, colours: threes(&body.colours).collect(), starts: body.starts.clone(), pieces, runs: body.runs.clone(), surfaces: vec![None; body.starts.len()] }
    }

    fn triangles_of(&self, face: usize) -> std::ops::Range<usize> {
        let end = |k: usize| self.starts.get(k).map_or(self.corners.len(), |&s| (s as usize).min(self.corners.len()));
        end(face)..end(face + 1).max(end(face))
    }

    /// Finds out what the faces are, and puts the normals of the curved ones
    /// right. Gives whether any was far enough off to show.
    fn know(&mut self, kinds: &[f64]) -> bool {
        let mut shown = false;
        for face in 0..self.starts.len() {
            let own = self.triangles_of(face);
            let Some(&[first, ..]) = self.normals[own.clone()].first() else { continue };
            if self.normals[own.clone()].iter().flatten().all(|&n| n == first) {
                self.surfaces[face] = Some(Surface::Plane { point: self.at(self.corners[own.start][0]), normal: unit(wide(first)) });
                continue;
            }
            let (mut corners, mut flat, mut areas) = (Vec::new(), Vec::new(), Vec::new());
            for t in own.clone() {
                let [a, b, c] = self.corners[t].map(|p| self.at(p));
                let n = cross(sub(b, a), sub(c, a));
                let twice = length(n);
                if twice > 0.0 && twice.is_finite() {
                    corners.extend([a, b, c]);
                    flat.push(scaled(n, 1.0 / twice));
                    areas.push(twice);
                }
            }
            if corners.is_empty() {
                continue;
            }
            let found = kinds.get(face * 9..face * 9 + 9).and_then(|n| told(n, &corners)).or_else(|| looked_for(&corners, &flat, &areas));
            let Some(surface) = found else { continue };
            // (Flat, with normals that are only the same but for rounding.)
            if let Surface::Plane { point, normal } = surface {
                let along = dot(normal, unit(wide(first)));
                if along.abs() > ALIKE {
                    self.surfaces[face] = Some(Surface::Plane { point, normal: scaled(normal, along.signum()) });
                }
                continue;
            }
            // Its way out is the normals', or against all of them.
            let mut right = Vec::with_capacity(own.len());
            let (mut with, mut against) = (true, true);
            for t in own.clone() {
                right.push([0, 1, 2].map(|k| {
                    let (way, given) = (surface.from(self.at(self.corners[t][k])).1, unit(wide(self.normals[t][k])));
                    // (A cone's tip has no way out of its own.)
                    if length(way) < 0.5 {
                        return None;
                    }
                    let along = dot(way, given);
                    with &= along > ALIKE;
                    against &= along < -ALIKE;
                    Some(way)
                }));
            }
            if !with && !against {
                continue;
            }
            self.surfaces[face] = Some(surface);
            for (t, ways) in own.zip(right) {
                for k in 0..3 {
                    if let Some(way) = ways[k] {
                        let way = if with { way } else { scaled(way, -1.0) };
                        shown |= length(sub(way, unit(wide(self.normals[t][k])))) > SHADED;
                        self.normals[t][k] = narrow(way);
                    }
                }
            }
        }
        shown
    }

    /// The point nearest `p` that is on every one of these faces whose surface
    /// is known, and whether that is all of them. None where there is none near.
    fn on(&self, faces: &[u32], mut p: V3) -> Option<(V3, bool)> {
        let known = || faces.iter().filter_map(|&f| self.surfaces.get(f as usize).copied().flatten());
        let count = known().count();
        let mut off = 0.0f64;
        for _ in 0..if count > 1 { 30 } else { 1 } {
            off = 0.0;
            for surface in known() {
                let (d, way) = surface.from(p);
                p = sub(p, scaled(way, d));
                off = off.max(d.abs());
            }
            if off < SAME / 10.0 {
                break;
            }
        }
        (count < 2 || off < SAME * 10.0).then_some((p, count == faces.len()))
    }

    fn at(&self, p: u32) -> V3 {
        wide(self.points[p as usize])
    }

    /// How each piece of an edge bulges, going by the ones before and after it.
    fn chains(&self, mut found: impl FnMut(u32, u32, V3)) {
        for (k, &start) in self.runs.iter().enumerate() {
            let end = self.runs.get(k + 1).map_or(self.pieces.len(), |&e| e as usize);
            let Some(run) = self.pieces.get(start as usize..end) else { continue };
            if run.len() < 3 {
                continue;
            }
            // How the edge bends from one piece to the next: 1 / its radius,
            // and the way to its middle.
            let bend = |one: [u32; 2], two: [u32; 2]| -> Option<V3> {
                if one[1] != two[0] {
                    return None;
                }
                let (u, v) = (sub(self.at(one[1]), self.at(one[0])), sub(self.at(two[1]), self.at(two[0])));
                let (lu, lv) = (length(u), length(v));
                if lu == 0.0 || lv == 0.0 {
                    return None;
                }
                let turn = sub(scaled(v, 1.0 / lv), scaled(u, 1.0 / lu));
                (length(turn) < sharp()).then(|| scaled(turn, 2.0 / (lu + lv)))
            };
            let last = run.len() - 1;
            let closed = run[last][1] == run[0][0];
            for (k, &piece) in run.iter().enumerate() {
                let before = if k > 0 { Some(run[k - 1]) } else { closed.then(|| run[last]) };
                let after = if k < last { Some(run[k + 1]) } else { closed.then(|| run[0]) };
                let bends = [before.map(|one| bend(one, piece)), after.map(|two| bend(piece, two))];
                // A sharp corner at either end: the edge isn't one curve.
                let Some(known) = bends.iter().flatten().copied().collect::<Option<Vec<V3>>>() else { continue };
                let size = |v: &V3| length(*v);
                let Some(&least) = known.iter().min_by(|a, b| size(a).total_cmp(&size(b))) else { continue };
                if known.iter().any(|&other| dot(other, least) < 0.9 * size(&other) * size(&least)) {
                    continue;
                }
                let e = sub(self.at(piece[1]), self.at(piece[0]));
                found(piece[0], piece[1], scaled(least, -dot(e, e) / 8.0));
            }
        }
    }

    /// Divides every side that is too far off, once. Gives whether there was
    /// any; not where that would be more than `most` triangles.
    fn round(&mut self, want: &Want) -> bool {
        let too_far = |off: f64, turn: f64, share: f64| off > want.off * share || (off > want.least * share && turn > want.turn * share);
        let turn_of = |a: F3, b: F3| length(sub(wide(a), wide(b)));
        let mut sides = Sides::default();
        // Those that may be: a face beside one says at least half of it.
        for face in 0..self.starts.len() {
            let share = 0.5 * self.room(face, want);
            for t in self.triangles_of(face) {
                let (corners, normals) = (self.corners[t], self.normals[t]);
                for k in 0..3 {
                    let (i, j) = (k, (k + 1) % 3);
                    if normals[i] == normals[j] || corners[i] == corners[j] {
                        continue;
                    }
                    let (a, b) = (self.at(corners[i]), self.at(corners[j]));
                    let off = match self.surfaces[face] {
                        Some(surface) => Some(surface.from(scaled(add(a, b), 0.5)).0.abs()),
                        None => by_normals(sub(b, a), wide(normals[i]), wide(normals[j])).map(length),
                    };
                    if off.is_some_and(|off| too_far(off, turn_of(normals[i], normals[j]), share)) {
                        sides.take(corners[i], corners[j]);
                    }
                }
            }
        }
        self.chains(|a, b, by| {
            let long = length(sub(self.at(b), self.at(a)));
            if too_far(length(by), length(by) * 8.0 / long, 0.5) {
                sides.take(a, b).chain = Some(by);
            } else if let Some(&n) = sides.numbers.get(&key(a, b)) {
                sides.list[n as usize].chain = Some(by);
            }
        });
        if sides.list.is_empty() {
            return false;
        }
        sides.of = self.corners.iter().map(|c| [0, 1, 2].map(|k| sides.numbers.get(&key(c[k], c[(k + 1) % 3])).copied().unwrap_or(NO))).collect();
        for face in 0..self.starts.len() {
            for t in self.triangles_of(face) {
                let (corners, normals) = (self.corners[t], self.normals[t]);
                for k in 0..3 {
                    if let Some(side) = sides.list.get_mut(sides.of[t][k] as usize) {
                        let (i, j) = if corners[k] < corners[(k + 1) % 3] { (k, (k + 1) % 3) } else { ((k + 1) % 3, k) };
                        if side.beside < 2 {
                            side.normals[side.beside as usize] = [normals[i], normals[j]];
                            side.faces[side.beside as usize] = face as u32;
                        }
                        side.beside = side.beside.saturating_add(1);
                    }
                }
            }
        }
        for side in &mut sides.list {
            let [a, b] = side.ends.map(|p| self.at(p));
            let long = length(sub(b, a));
            // More than two faces at one side say nothing of where it goes.
            if side.beside == 0 || side.beside > 2 {
                continue;
            }
            let half = scaled(add(a, b), 0.5);
            let guess = side.bulge(sub(b, a));
            let Some((middle, all)) = self.on(&side.faces[..side.beside as usize], guess.map_or(half, |by| add(half, by))) else { continue };
            if guess.is_none() && !all {
                continue;
            }
            let by = sub(middle, half);
            let off = length(by);
            let turn = side.normals[..side.beside as usize].iter().map(|n| turn_of(n[0], n[1])).fold(off * 8.0 / long, f64::max);
            let share = side.faces[..side.beside as usize].iter().map(|&face| self.room(face as usize, want)).fold(want.free, f64::min);
            if off < 0.2 * long && too_far(off, turn, share) {
                side.move_by = by;
                side.middle = Some(0);
            }
        }
        let known = self.points.len();
        loop {
            // A middle may not turn a triangle beside it over. (In a flat face
            // the triangles can be laid another way.)
            loop {
                let mut turned = Vec::new();
                for face in (0..self.starts.len()).filter(|&face| !self.is_flat(face)) {
                    turned.extend(self.triangles_of(face).filter(|&t| !self.stands(t, &sides)));
                }
                if !sides.leave(&turned) {
                    break;
                }
            }
            let more: usize = (0..self.corners.len()).map(|t| (0..3).filter(|&k| sides.middle(t, k).is_some()).count()).sum();
            if more == 0 || self.corners.len() + more > want.most {
                return false;
            }
            for side in &mut sides.list {
                if side.middle.is_some() {
                    side.middle = Some(self.points.len() as u32);
                    let [a, b] = side.ends.map(|p| self.at(p));
                    self.points.push(narrow(add(scaled(add(a, b), 0.5), side.move_by)));
                }
            }
            let (mut made, from) = self.divide(&sides, more);
            std::mem::swap(&mut made.points, &mut self.points);
            let turned: Vec<usize> = (0..made.starts.len()).filter(|&face| self.is_flat(face)).flat_map(|face| made.lay_flat(face)).map(|t| from[t] as usize).collect();
            if !turned.is_empty() && sides.leave(&turned) {
                made.points.truncate(known);
                self.points = made.points;
                continue;
            }
            *self = made;
            return true;
        }
    }

    /// How much further off than is wanted the sides of a face may be.
    fn room(&self, face: usize, want: &Want) -> f64 {
        if self.surfaces[face].is_some() && !self.is_flat(face) {
            1.0
        } else {
            want.free
        }
    }

    fn is_flat(&self, face: usize) -> bool {
        matches!(self.surfaces[face], Some(Surface::Plane { .. }))
    }

    /// Lays the triangles of a flat face another way where one is turned over,
    /// by giving pairs of them their other diagonal. A rim that goes round
    /// past a corner near it does that. Gives those that stay turned over.
    fn lay_flat(&mut self, face: usize) -> Vec<usize> {
        let own = self.triangles_of(face);
        let Some(&first) = self.normals.get(own.start) else { return Vec::new() };
        let n = wide(first[0]);
        let size = |mesh: &Mesh, c: [u32; 3]| {
            let [a, b, c] = c.map(|p| mesh.at(p));
            dot(cross(sub(b, a), sub(c, a)), n)
        };
        let sizes: Vec<f64> = own.clone().map(|t| size(self, self.corners[t])).collect();
        let way = if sizes.iter().sum::<f64>() < 0.0 { -1.0 } else { 1.0 };
        let mut turned: Vec<usize> = own.clone().filter(|&t| sizes[t - own.start] * way < -TINY).collect();
        if turned.is_empty() {
            return turned;
        }
        let mut beside: Map<u64, [u32; 2]> = Default::default();
        for t in own.clone() {
            for k in 0..3 {
                let pair = beside.entry(key(self.corners[t][k], self.corners[t][(k + 1) % 3])).or_insert([u32::MAX; 2]);
                if pair[0] == u32::MAX {
                    pair[0] = t as u32;
                } else {
                    pair[1] = t as u32;
                }
            }
        }
        let mut left = Vec::new();
        let mut tries = turned.len() * 20 + 100;
        while let Some(t) = turned.pop() {
            let now = size(self, self.corners[t]) * way;
            if now >= -TINY {
                continue;
            }
            tries -= 1;
            // The neighbour with which the smaller of the two gets largest.
            let mut best: Option<(f64, usize, [usize; 4])> = None;
            for k in 0..3 {
                let (i, j, far) = (k, (k + 1) % 3, (k + 2) % 3);
                let side = key(self.corners[t][i], self.corners[t][j]);
                let Some(&[one, two]) = beside.get(&side) else { continue };
                let other = if one as usize == t { two } else { one } as usize;
                if other == t || !own.contains(&other) {
                    continue;
                }
                let Some(across) = (0..3).find(|&m| !self.corners[t][..].iter().enumerate().any(|(at, &p)| at != far && p == self.corners[other][m])) else { continue };
                let (c, d) = (self.corners[t][far], self.corners[other][across]);
                if c == d || beside.contains_key(&key(c, d)) {
                    continue;
                }
                let least = (size(self, [self.corners[t][i], d, c]) * way).min(size(self, [d, self.corners[t][j], c]) * way);
                if least > now.min(size(self, self.corners[other]) * way) && best.is_none_or(|(most, ..)| least > most) {
                    best = Some((least, other, [i, j, far, across]));
                }
            }
            let Some((_, other, [i, j, far, across])) = best.filter(|_| tries > 0) else {
                left.push(t);
                continue;
            };
            let (p, q, c, d) = (self.corners[t][i], self.corners[t][j], self.corners[t][far], self.corners[other][across]);
            let n = [self.normals[t][i], self.normals[t][j], self.normals[t][far], self.normals[other][across]];
            (self.corners[t], self.corners[other]) = ([p, d, c], [d, q, c]);
            (self.normals[t], self.normals[other]) = ([n[0], n[3], n[2]], [n[3], n[1], n[2]]);
            if !self.colours.is_empty() {
                let n = [self.colours[t][i], self.colours[t][j], self.colours[t][far], self.colours[other][across]];
                (self.colours[t], self.colours[other]) = ([n[0], n[3], n[2]], [n[3], n[1], n[2]]);
            }
            beside.remove(&key(p, q));
            beside.insert(key(c, d), [t as u32, other as u32]);
            for (side, was, is) in [(key(p, d), other, t), (key(q, c), t, other)] {
                if let Some(pair) = beside.get_mut(&side) {
                    for one in pair {
                        if *one as usize == was {
                            *one = is as u32;
                            break;
                        }
                    }
                }
            }
            turned.extend([t, other]);
        }
        left
    }

    /// Whether the pieces of a triangle still face the way it does.
    fn stands(&self, t: usize, sides: &Sides) -> bool {
        if (0..3).all(|k| sides.middle(t, k).is_none()) {
            return true;
        }
        let p = self.corners[t].map(|c| self.at(c));
        let middles = [0, 1, 2].map(|k| sides.list.get(sides.of[t][k] as usize).filter(|side| side.middle.is_some()).map(|side| add(scaled(add(p[k], p[(k + 1) % 3]), 0.5), side.move_by)));
        let facing = |a: V3, b: V3, c: V3| cross(sub(b, a), sub(c, a));
        let whole = facing(p[0], p[1], p[2]);
        if length(whole) < 1e-12 {
            return true;
        }
        let place = |n: usize| if n < 3 { p[n] } else { middles[n - 3].unwrap() };
        pieces_of(middles.map(|m| m.is_some()), |a, b| {
            let (a, b) = (place(a), place(b));
            dot(sub(a, b), sub(a, b))
        })
        .iter()
        .all(|t| dot(facing(place(t[0]), place(t[1]), place(t[2])), whole) > 0.0)
    }

    /// The mesh with those middles, but for its points, and which triangle each
    /// of its own is a piece of.
    fn divide(&self, sides: &Sides, more: usize) -> (Mesh, Vec<u32>) {
        let total = self.corners.len() + more;
        let mut corners = Vec::with_capacity(total);
        let mut normals = Vec::with_capacity(total);
        let mut colours = Vec::with_capacity(if self.colours.is_empty() { 0 } else { total });
        let mut from = Vec::with_capacity(total);
        let mut starts = Vec::with_capacity(self.starts.len());
        let mut face = 0;
        for t in 0..self.corners.len() {
            while face < self.starts.len() && self.starts[face] as usize <= t {
                starts.push(corners.len() as u32);
                face += 1;
            }
            let c = self.corners[t];
            let middles = [0, 1, 2].map(|k| sides.middle(t, k));
            if middles.iter().all(Option::is_none) {
                corners.push(c);
                from.push(t as u32);
                normals.push(self.normals[t]);
                if let Some(&own) = self.colours.get(t) {
                    colours.push(own);
                }
                continue;
            }
            let number = |n: usize| if n < 3 { c[n] } else { middles[n - 3].unwrap() };
            let between = |of: &[F3; 3], n: usize| if n < 3 { wide(of[n]) } else { scaled(add(wide(of[n - 3]), wide(of[(n - 2) % 3])), 0.5) };
            let apart = |a: usize, b: usize| {
                let e = sub(self.at(number(a)), self.at(number(b)));
                dot(e, e)
            };
            // The normal half way is the mean of the ends', unless the surface
            // says better.
            let surface = self.surfaces.get(face.wrapping_sub(1)).copied().flatten();
            let normal = |n: usize| {
                let mean = unit(between(&self.normals[t], n));
                match surface.map(|s| s.from(self.at(number(n))).1).filter(|way| dot(*way, mean).abs() > 0.5) {
                    Some(way) if dot(way, mean) < 0.0 => scaled(way, -1.0),
                    Some(way) => way,
                    None => mean,
                }
            };
            for piece in pieces_of(middles.map(|m| m.is_some()), apart) {
                corners.push(piece.map(number));
                from.push(t as u32);
                normals.push(piece.map(|n| if n < 3 { self.normals[t][n] } else { narrow(normal(n)) }));
                if let Some(own) = self.colours.get(t) {
                    colours.push(piece.map(|n| narrow(between(own, n))));
                }
            }
        }
        while face < self.starts.len() {
            starts.push(corners.len() as u32);
            face += 1;
        }
        let mut pieces = Vec::with_capacity(self.pieces.len() * 2);
        let mut runs = Vec::with_capacity(self.runs.len());
        let mut run = 0;
        for (k, &[a, b]) in self.pieces.iter().enumerate() {
            while run < self.runs.len() && self.runs[run] as usize <= k {
                runs.push(pieces.len() as u32);
                run += 1;
            }
            match sides.numbers.get(&key(a, b)).and_then(|&n| sides.list[n as usize].middle) {
                Some(m) => pieces.extend([[a, m], [m, b]]),
                None => pieces.push([a, b]),
            }
        }
        while run < self.runs.len() {
            runs.push(pieces.len() as u32);
            run += 1;
        }
        (Mesh { points: Vec::new(), corners, normals, colours, starts, pieces, runs, surfaces: self.surfaces.clone() }, from)
    }

    fn out(self) -> Drawn {
        let points = self.points;
        Drawn {
            kinds: self.surfaces.iter().flat_map(|s| s.filter(|s| !matches!(s, Surface::Plane { .. })).map_or([0.0; 9], |s| s.numbers())).collect(),
            triangles: self.corners.iter().flatten().flat_map(|&p| points[p as usize]).collect(),
            normals: self.normals.into_iter().flatten().flatten().collect(),
            colours: self.colours.into_iter().flatten().flatten().collect(),
            starts: self.starts,
            edges: self.pieces.iter().flatten().flat_map(|&p| points[p as usize]).collect(),
            runs: self.runs,
        }
    }
}

/// A triangle whose sides (from corner 0, 1 and 2) may have a middle (3, 4 and
/// 5), as pieces. Where there is a choice, across the shorter way.
fn pieces_of(has: [bool; 3], apart: impl Fn(usize, usize) -> f64) -> Vec<[usize; 3]> {
    match has.iter().filter(|&&h| h).count() {
        0 => vec![[0, 1, 2]],
        1 => {
            let k = has.iter().position(|&h| h).unwrap();
            let (a, b, c) = (k, (k + 1) % 3, (k + 2) % 3);
            vec![[a, 3 + k, c], [3 + k, b, c]]
        }
        2 => {
            // The corner between the two sides is cut off, and the rest is
            // four-sided.
            let k = has.iter().position(|&h| !h).unwrap();
            let (a, b, c) = (k, (k + 1) % 3, (k + 2) % 3);
            let (right, left) = (3 + b, 3 + c);
            let rest = if apart(a, right) < apart(b, left) { [[a, b, right], [a, right, left]] } else { [[a, b, left], [b, right, left]] };
            vec![[right, c, left], rest[0], rest[1]]
        }
        _ => vec![[0, 3, 5], [3, 1, 4], [5, 4, 2], [3, 4, 5]],
    }
}

impl Side {
    fn bulge(&self, e: V3) -> Option<V3> {
        let n = self.normals.map(|pair| pair.map(wide));
        if self.beside == 2 {
            let meets = |k: usize| length(cross(n[0][k], n[1][k])) > CREASE;
            if meets(0) && meets(1) {
                return by_crease(e, n);
            }
        }
        let beside = self.beside as usize;
        let mut by = [0.0; 3];
        for pair in &n[..beside] {
            by = add(by, scaled(by_normals(e, pair[0], pair[1])?, 1.0 / beside as f64));
        }
        // Within the surface it goes as the edge does.
        if let Some(chain) = self.chain {
            let out = unit(add(n[0][0], n[0][1]));
            by = add(by, sub(chain, scaled(out, dot(chain, out))));
        }
        Some(by)
    }
}

/// A body as round as is wanted, or None where it already is.
pub fn rounder(body: &Drawn, want: &Want) -> Option<Drawn> {
    if body.normals.len() != body.triangles.len() || !(body.colours.is_empty() || body.colours.len() == body.triangles.len()) {
        return None;
    }
    // Most bodies of flat faces are told by their normals alone.
    if threes(&body.normals).all(|n| n[0] == n[1] && n[1] == n[2]) {
        return None;
    }
    let mut mesh = Mesh::from(body);
    let mut any = mesh.know(&body.kinds);
    for _ in 0..ROUNDS {
        if !mesh.round(want) {
            break;
        }
        any = true;
    }
    any.then(|| mesh.out())
}
