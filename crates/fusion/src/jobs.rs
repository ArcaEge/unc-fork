//! Faces to mesh, each with all that its mesh is made from, so that one can
//! be meshed anywhere: here, or by another worker that hasn't read the file.
//! Either way it is the same code on the same numbers, so the same mesh.
//!
//! Between workers a job is written as 8-byte words: its key's length and
//! words (see kept.rs), then its surface's kind, length and numbers.

use crate::kept::{Face, Meshed};
use crate::place;
use std::collections::HashMap;
use std::rc::Rc;
use unc_geometry::faces::*;
use unc_geometry::mesh::{self, Helix, Shape, Surface};
use unc_geometry::V3;

/// What a face's surface is made from.
pub enum Recipe {
    /// None is written, or none that can be read.
    None,
    Plane(Option<V3>, Option<V3>, Option<V3>),
    Cone(Option<V3>, Option<V3>, Option<V3>, f64, f64),
    Sphere(Option<V3>, f64, Option<V3>, Option<V3>),
    Torus(Option<V3>, Option<V3>, Option<V3>, f64, f64),
    /// The curve, then how far out from it, along it and where its middle is.
    Helix(Helix, f64, f64, f64),
    /// Where the spline starts in the file, which is its name; its numbers,
    /// as spline_surface() takes them; and whether it was derived.
    Spline(u32, Vec<f64>, bool),
}

/// The B-spline surfaces made so far, by name.
pub type Splines = HashMap<u32, SplineSurface>;

impl Recipe {
    fn make(&self, splines: &mut Splines) -> R<Option<unc_geometry::faces::Face>> {
        match self {
            Recipe::None => Ok(None),
            Recipe::Plane(a, b, c) => plane_surface(*a, *b, *c).map(Some),
            Recipe::Cone(a, b, c, sine, cosine) => cone_surface(*a, *b, *c, *sine, *cosine).map(Some),
            Recipe::Sphere(a, radius, b, c) => sphere_surface(*a, radius.abs(), *b, *c).map(Some),
            Recipe::Torus(a, b, c, major, minor) => torus_surface(*a, *b, *c, *major, *minor, None).map(Some),
            Recipe::Helix(helix, out, along, middle) => Ok(Some(unc_geometry::faces::Face {
                surface: Surface {
                    shape: Shape::Helix { helix: *helix, out: *out, along: *along, middle: *middle },
                    periodic: [false, false],
                    step: [angle_step(length3(helix.major)), f64::INFINITY],
                    outside: 0.0,
                },
                describe: Describe::Spline,
                cone: None,
                derived: true,
            })),
            Recipe::Spline(name, numbers, derived) => {
                let made = splines.entry(*name).or_insert_with(|| SplineSurface { derived: *derived, ..spline_surface(numbers) });
                Ok(Some(unc_geometry::faces::Face::spline(*made)))
            }
        }
    }

    fn write(&self, out: &mut Vec<u64>) {
        let mut n: Vec<f64> = Vec::new();
        let point = |n: &mut Vec<f64>, p: &Option<V3>| {
            n.push(p.is_some() as u8 as f64);
            n.extend(p.unwrap_or_default());
        };
        let kind = match self {
            Recipe::None => 0,
            Recipe::Plane(a, b, c) => {
                [a, b, c].iter().for_each(|p| point(&mut n, p));
                1
            }
            Recipe::Cone(a, b, c, sine, cosine) => {
                [a, b, c].iter().for_each(|p| point(&mut n, p));
                n.extend([sine, cosine]);
                2
            }
            Recipe::Sphere(a, radius, b, c) => {
                [a, b, c].iter().for_each(|p| point(&mut n, p));
                n.push(*radius);
                3
            }
            Recipe::Torus(a, b, c, major, minor) => {
                [a, b, c].iter().for_each(|p| point(&mut n, p));
                n.extend([major, minor]);
                4
            }
            Recipe::Helix(h, out, along, middle) => {
                for v in [h.centre, h.major, h.minor, h.pitch, h.axis] {
                    n.extend(v);
                }
                n.extend([h.taper, *out, *along, *middle]);
                5
            }
            Recipe::Spline(name, numbers, derived) => {
                n.extend([*name as f64, *derived as u8 as f64]);
                n.extend(numbers);
                6
            }
        };
        out.extend([kind, n.len() as u64]);
        out.extend(n.iter().map(|x| x.to_bits()));
    }

    fn read(kind: u64, n: &[f64]) -> Option<Recipe> {
        let v = |k: usize| -> V3 { [n[k], n[k + 1], n[k + 2]] };
        let point = |k: usize| (n[4 * k] != 0.0).then(|| v(4 * k + 1));
        let least = match kind {
            0 => 0,
            1 => 12,
            2 | 4 => 14,
            3 => 13,
            5 => 19,
            _ => 4,
        };
        if n.len() < least {
            return None;
        }
        Some(match kind {
            0 => Recipe::None,
            1 => Recipe::Plane(point(0), point(1), point(2)),
            2 => Recipe::Cone(point(0), point(1), point(2), n[12], n[13]),
            3 => Recipe::Sphere(point(0), n[12], point(1), point(2)),
            4 => Recipe::Torus(point(0), point(1), point(2), n[12], n[13]),
            5 => Recipe::Helix(Helix { centre: v(0), major: v(3), minor: v(6), pitch: v(9), axis: v(12), taper: n[15] }, n[16], n[17], n[18]),
            6 => Recipe::Spline(n[0] as u32, n[2..].to_vec(), n[1] != 0.0),
            _ => return None,
        })
    }
}

pub struct Job {
    pub key: Vec<u64>,
    pub recipe: Recipe,
}

/// A face's key: all that its mesh is made from (see kept.rs), its boundary
/// and its body's transform written out in full. `reversed` is whether it
/// faces against its surface's normal.
pub fn key_of(file: u32, surface: [u64; 2], reversed: bool, mv: &Option<Move>, loops: &[Vec<V3>]) -> Vec<u64> {
    let points: usize = loops.iter().map(|ring| 1 + 3 * ring.len()).sum();
    let mut key = Vec::with_capacity(points + 21);
    key.push(file as u64);
    key.extend(surface);
    key.push(mv.is_some() as u64 | (reversed as u64) << 1);
    write_move(mv, &mut key);
    for ring in loops {
        key.push(ring.len() as u64);
        key.extend(ring.iter().flatten().map(|x| x.to_bits()));
    }
    key
}

pub fn write_move(mv: &Option<Move>, out: &mut Vec<u64>) {
    let Some(m) = mv else { return };
    for row in [m.x, m.y, m.z, m.t] {
        out.push(row.is_some() as u64);
        out.extend(row.unwrap_or_default().map(f64::to_bits));
    }
    out.push(m.scale.to_bits());
}

/// The transform and the boundary a key was made from.
fn read_key(key: &[u64]) -> Option<(Option<Move>, Vec<Vec<V3>>)> {
    let mut at = 4;
    let mut mv = None;
    if *key.get(3)? & 1 != 0 {
        let row = |k: usize| (key[k] != 0).then(|| [1, 2, 3].map(|j| f64::from_bits(key[k + j])));
        key.get(20)?;
        mv = Some(Move { x: row(4), y: row(8), z: row(12), t: row(16), scale: f64::from_bits(key[20]) });
        at = 21;
    }
    let mut loops = Vec::new();
    while at < key.len() {
        let n = key[at] as usize;
        let ring = key.get(at + 1..(at + 1).checked_add(n.checked_mul(3)?)?)?;
        loops.push(ring.chunks_exact(3).map(|p| [0, 1, 2].map(|j| f64::from_bits(p[j]))).collect());
        at += 1 + 3 * n;
    }
    Some((mv, loops))
}

impl Job {
    /// About how much work it is: a B-spline surface's faces take many times
    /// as long as the others.
    pub fn weight(&self) -> usize {
        self.key.len() * if matches!(self.recipe, Recipe::Spline(..)) { 8 } else { 1 } + 64
    }

    /// The face's triangles, placed, and what it lies on.
    pub fn mesh(&self, splines: &mut Splines) -> R<Face> {
        let (mv, loops) = read_key(&self.key).ok_or(Thrown)?;
        let flat: Vec<V3> = loops.iter().flatten().copied().collect();
        let mut face = self.recipe.make(splines)?;
        // One the boundary doesn't lie on (to 0.01 mm) was misread.
        if face.as_ref().is_some_and(|f| f.derived && !flat.iter().all(|&p| f.surface.holds(p, 1e-3))) {
            face = None;
        }
        if face.is_none() {
            face = sphere_through(&flat)?;
        }
        if let Some(f) = face.as_mut() {
            // Which of the two parts its boundary cuts a ball or a ring into is
            // the face. (One with a radius below zero faces inwards.)
            let size = match self.recipe {
                Recipe::Sphere(_, radius, ..) => radius,
                Recipe::Torus(.., minor) => minor,
                _ => 0.0,
            };
            if size != 0.0 && !matches!(f.surface.shape, Shape::Plane { .. }) {
                f.surface.outside = if (size < 0.0) != (self.key[3] & 2 != 0) { -1.0 } else { 1.0 };
            }
            f.fit(&flat);
        }
        let piece = mesh::mesh_face(face.as_ref().map(|f| &f.surface), &loops).map_err(|_| Thrown)?;
        Ok(match piece {
            None => None,
            Some(p) => Some(Rc::new(Meshed {
                triangles: place(&mv, &p.positions, false)?,
                normals: place(&mv, &p.normals, true)?,
                lies_on: face.as_ref().map(|f| f.describe()).unwrap_or(Describe::None),
            })),
        })
    }

    pub fn write(&self, out: &mut Vec<u64>) {
        out.push(self.key.len() as u64);
        out.extend(&self.key);
        self.recipe.write(out);
    }

    /// The same, but for where in its file it is.
    pub fn write_alike(&self, out: &mut Vec<u64>) {
        let from = out.len();
        self.write(out);
        // The key starts with the file and where the surface is in it, and a
        // spline's numbers with where it is.
        out[from + 1..from + 4].fill(0);
        if matches!(self.recipe, Recipe::Spline(..)) {
            out[from + 1 + self.key.len() + 2] = 0;
        }
    }

    /// The job at the start of `words`, and what follows it.
    fn read(words: &[u64]) -> Option<(Job, &[u64])> {
        let (&n, rest) = words.split_first()?;
        let (key, rest) = rest.split_at_checked(n as usize)?;
        let (&kind, rest) = rest.split_first()?;
        let (&n, rest) = rest.split_first()?;
        let (numbers, rest) = rest.split_at_checked(n as usize)?;
        let numbers: Vec<f64> = numbers.iter().map(|&x| f64::from_bits(x)).collect();
        Some((Job { key: key.to_vec(), recipe: Recipe::read(kind, &numbers)? }, rest))
    }
}

/// How many numbers go before each face's floats in an answer: 0 for one
/// that failed, 1 for one with nothing to draw or 2; how many floats its
/// triangles and its normals are; and what it lies on.
const HEAD: usize = 12;

/// Meshes the jobs written in `packed`. The answer is each one's HEAD
/// numbers, then all their triangles and normals.
pub fn mesh_apart(packed: &[u8]) -> Vec<u8> {
    let words: Vec<u64> = packed.chunks_exact(8).map(|b| u64::from_le_bytes(b.try_into().unwrap())).collect();
    let mut rest = &words[..];
    let mut heads: Vec<f64> = Vec::new();
    let mut faces: Vec<Rc<Meshed>> = Vec::new();
    let mut splines = Splines::new();
    while let Some((job, after)) = Job::read(rest) {
        rest = after;
        match job.mesh(&mut splines) {
            Err(_) => heads.extend([0.0; HEAD]),
            Ok(None) => heads.extend([1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]),
            Ok(Some(face)) => {
                heads.extend([2.0, face.triangles.len() as f64, face.normals.len() as f64]);
                heads.extend(numbers_of(&face.lies_on));
                faces.push(face);
            }
        }
    }
    drop_splines(&splines);
    let floats: usize = faces.iter().map(|f| f.triangles.len() + f.normals.len()).sum();
    let mut out = Vec::with_capacity(heads.len() * 8 + floats * 4);
    out.extend(heads.iter().flat_map(|x| x.to_le_bytes()));
    for face in &faces {
        for list in [&face.triangles, &face.normals] {
            out.extend(list.iter().flat_map(|x| x.to_le_bytes()));
        }
    }
    out
}

/// The faces of an answer to `count` jobs: None where one failed.
pub fn read_answer(answer: &[u8], count: usize) -> Option<Vec<Option<Face>>> {
    let (heads, mut floats) = answer.split_at_checked(count.checked_mul(HEAD * 8)?)?;
    let heads: Vec<f64> = heads.chunks_exact(8).map(|b| f64::from_le_bytes(b.try_into().unwrap())).collect();
    let mut take = |n: f64| -> Option<Vec<f32>> {
        let (list, rest) = floats.split_at_checked((n as usize).checked_mul(4)?)?;
        floats = rest;
        Some(list.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect())
    };
    heads
        .chunks_exact(HEAD)
        .map(|h| {
            Some(match h[0] as u8 {
                0 => None,
                1 => Some(None),
                _ => Some(Some(Rc::new(Meshed { triangles: take(h[1])?, normals: take(h[2])?, lies_on: describe_from(&h[3..])? }))),
            })
        })
        .collect()
}

pub fn drop_splines(splines: &Splines) {
    for s in splines.values() {
        unc_geometry::drop_surface(s.handle);
    }
}

/// What a face lies on as nine numbers: its kind, then a point, a direction
/// and two sizes, NaN where there is none.
pub fn numbers_of(what: &Describe) -> [f64; 9] {
    use Describe as D;
    let nan = f64::NAN;
    match *what {
        D::None => [0.0, nan, nan, nan, nan, nan, nan, nan, nan],
        D::Plane { point: p, normal: n } => [1.0, p[0], p[1], p[2], n[0], n[1], n[2], nan, nan],
        D::Cylinder { point: p, axis: a, radius } => [2.0, p[0], p[1], p[2], a[0], a[1], a[2], radius, nan],
        D::Cone { point: p, axis: a, angle } => [3.0, p[0], p[1], p[2], a[0], a[1], a[2], angle, nan],
        D::Sphere { point: p, radius } => [4.0, p[0], p[1], p[2], nan, nan, nan, radius, nan],
        D::Torus { point: p, axis: a, major, minor } => [5.0, p[0], p[1], p[2], a[0], a[1], a[2], major, minor],
        D::Spline => [6.0, nan, nan, nan, nan, nan, nan, nan, nan],
    }
}

fn describe_from(n: &[f64]) -> Option<Describe> {
    use Describe as D;
    let (point, axis) = ([n[1], n[2], n[3]], [n[4], n[5], n[6]]);
    Some(match n[0] as u8 {
        0 => D::None,
        1 => D::Plane { point, normal: axis },
        2 => D::Cylinder { point, axis, radius: n[7] },
        3 => D::Cone { point, axis, angle: n[7] },
        4 => D::Sphere { point, radius: n[7] },
        5 => D::Torus { point, axis, major: n[7], minor: n[8] },
        6 => D::Spline,
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn packed(jobs: &[Job]) -> Vec<u8> {
        let mut words = Vec::new();
        jobs.iter().for_each(|job| job.write(&mut words));
        words.iter().flat_map(|w| w.to_le_bytes()).collect()
    }

    fn square(z: f64) -> Vec<Vec<V3>> {
        vec![vec![[0.0, 0.0, z], [1.0, 0.0, z], [1.0, 1.0, z], [0.0, 1.0, z]]]
    }

    #[test]
    fn a_face_meshed_apart_is_the_same() {
        let turned = Some(Move { x: Some([0.0, 1.0, 0.0]), y: Some([-1.0, 0.0, 0.0]), z: Some([0.0, 0.0, 1.0]), t: Some([5.0, 0.1, 0.0]), scale: 1.5 });
        let jobs: Vec<Job> = [
            (Recipe::Plane(Some([0.0, 0.0, 2.0]), Some([0.0, 0.0, 1.0]), None), &None, square(2.0)),
            (Recipe::Plane(Some([0.0, 0.0, 0.3]), Some([0.0, 0.0, 1.0]), Some([1.0, 0.0, 0.0])), &turned, square(0.3)),
            (Recipe::None, &turned, square(1.0)),
            // Missing its normal, so it fails.
            (Recipe::Plane(Some([0.0; 3]), None, None), &None, square(0.0)),
            (Recipe::None, &None, vec![]),
        ]
        .into_iter()
        .map(|(recipe, mv, loops)| Job { key: key_of(1, [2, 3], false, mv, &loops), recipe })
        .collect();
        let answer = read_answer(&mesh_apart(&packed(&jobs)), jobs.len()).unwrap();
        for (job, apart) in jobs.iter().zip(&answer) {
            match (job.mesh(&mut Splines::new()), apart) {
                (Err(_), None) | (Ok(None), Some(None)) => {}
                (Ok(Some(a)), Some(Some(b))) => {
                    assert!(!a.triangles.is_empty());
                    assert_eq!(a.triangles, b.triangles);
                    assert_eq!(a.normals, b.normals);
                    assert_eq!(numbers_of(&a.lies_on).map(f64::to_bits), numbers_of(&b.lies_on).map(f64::to_bits));
                }
                _ => panic!("one failed and the other didn't"),
            }
        }
        assert!(answer[3].is_none());
    }

    #[test]
    fn a_damaged_message_is_refused() {
        let job = Job { key: key_of(1, [2, 3], false, &None, &square(0.0)), recipe: Recipe::None };
        let whole = packed(&[job]);
        assert!(mesh_apart(&whole[..whole.len() - 8]).is_empty());
        let answer = mesh_apart(&whole);
        assert!(read_answer(&answer[..answer.len() - 4], 1).is_none());
        assert!(read_answer(&answer, 2).is_none());
    }
}
