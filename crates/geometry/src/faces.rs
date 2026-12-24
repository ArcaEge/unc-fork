//! What a face lies on: planes, cylinders and cones, spheres, tori and
//! B-spline surfaces, each as the mesher takes it and as the page is told.

use crate::js::{hypot, jmax, jmin, or, truthy, V3};
use crate::mesh::{self, Shape, Surface};
use std::f64::consts::PI;

#[link(wasm_import_module = "env")]
extern "C" {
    fn acos(x: f64) -> f64;
    fn atan(x: f64) -> f64;
}

const TWO_PI: f64 = 2.0 * PI;

/// Where JavaScript would have thrown.
pub struct Thrown;
pub type R<T> = Result<T, Thrown>;

// ---------- vectors (which measure as Math.hypot does) ----------

pub fn sub3(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
pub fn add3(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
pub fn scale3(a: V3, s: f64) -> V3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
pub fn dot3(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn cross3(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
pub fn length3(a: V3) -> f64 {
    hypot(&[a[0], a[1], a[2]])
}
pub fn unit3(a: V3) -> V3 {
    let l = or(length3(a), 1.0);
    [a[0] / l, a[1] / l, a[2] / l]
}
pub fn distance3(a: V3, b: V3) -> f64 {
    length3(sub3(a, b))
}
pub fn across(n: V3) -> V3 {
    let other = if n[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] };
    unit3(cross3(n, other))
}
/// A value that may be missing (JavaScript's undefined), as a vector one
/// is about to use: missing throws.
pub fn need(v: Option<V3>) -> R<V3> {
    v.ok_or(Thrown)
}


#[derive(Clone, Copy)]
pub struct SplineSurface {
    pub handle: usize,
    pub periodic: [bool; 2],
    pub step: [f64; 2],
    pub poles: [f64; 8],
    pub derived: bool,
}

// ---------- surfaces as the mesher takes them ----------

/// How far apart grid lines go round an arc of this radius (angleStep).
pub fn angle_step(radius: f64) -> f64 {
    let r = radius.abs();
    if !(r > 0.004) {
        return PI / 24.0;
    }
    jmin(PI / 24.0, jmax(PI / 96.0, 2.0 * unsafe { acos(1.0 - 0.004 / r) }))
}

/// What a face lies on, as a page measuring it is told.
#[derive(Clone, Copy)]
pub enum Describe {
    None,
    Plane { point: V3, normal: V3 },
    Cylinder { point: V3, axis: V3, radius: f64 },
    Cone { point: V3, axis: V3, angle: f64 },
    Sphere { point: V3, radius: f64 },
    Torus { point: V3, axis: V3, major: f64, minor: f64 },
    Spline,
}

impl Describe {
    pub fn moved(self, m: &Move) -> R<Describe> {
        let origin = m.at([0.0, 0.0, 0.0])?;
        let dir = |v: V3| -> R<V3> { Ok(unit3(sub3(m.at(v)?, origin))) };
        Ok(match self {
            Describe::Plane { point, normal } => Describe::Plane { point: m.at(point)?, normal: dir(normal)? },
            Describe::Cylinder { point, axis, radius } => Describe::Cylinder { point: m.at(point)?, axis: dir(axis)?, radius },
            Describe::Cone { point, axis, angle } => Describe::Cone { point: m.at(point)?, axis: dir(axis)?, angle },
            Describe::Sphere { point, radius } => Describe::Sphere { point: m.at(point)?, radius },
            Describe::Torus { point, axis, major, minor } => Describe::Torus { point: m.at(point)?, axis: dir(axis)?, major, minor },
            other => other,
        })
    }
}

/// A body's transform: a point times the 3x3, scaled, plus the
/// translation. Rows may be missing, which throws when used.
pub struct Move {
    pub x: Option<V3>,
    pub y: Option<V3>,
    pub z: Option<V3>,
    pub t: Option<V3>,
    pub scale: f64,
}

impl Move {
    pub fn at(&self, p: V3) -> R<V3> {
        let (x, y, z) = (need(self.x)?, need(self.y)?, need(self.z)?);
        let q = [0, 1, 2].map(|j| p[0] * x[j] + p[1] * y[j] + p[2] * z[j]);
        Ok(add3(scale3(q, self.scale), need(self.t)?))
    }
}

/// A face's surface: what the mesher takes, what a page measuring it is told, and
/// for a cone what it needs to fit itself to the face's boundary.
pub struct Face {
    pub surface: Surface,
    pub describe: Describe,
    pub cone: Option<V3>,
    /// Worked out here from a definition, so only trusted where the face's
    /// boundary lies on it.
    pub derived: bool,
}

impl Face {
    /// A B-spline surface's face.
    pub fn spline(s: SplineSurface) -> Face {
        Face {
            surface: Surface { shape: Shape::Spline { handle: s.handle, poles: s.poles }, periodic: s.periodic, step: s.step, outside: 0.0 },
            describe: Describe::Spline,
            cone: None,
            derived: s.derived,
        }
    }

    /// A surface of any other kind (a grid surface's), told nothing.
    pub fn other(surface: Surface) -> Face {
        Face { surface, describe: Describe::None, cone: None, derived: false }
    }

    pub fn describe(&self) -> Describe {
        match (&self.surface.shape, self.describe) {
            (Shape::Cone { centre, axis, radius, slope, .. }, _) => {
                if slope.abs() < 1e-9 {
                    Describe::Cylinder { point: *centre, axis: *axis, radius: radius.abs() }
                } else {
                    Describe::Cone { point: add3(*centre, scale3(*axis, -radius / slope)), axis: *axis, angle: unsafe { atan(slope.abs()) } * 180.0 / PI }
                }
            }
            (_, d) => d,
        }
    }

    /// coneSurface's fit: r = radius + slope * h by least squares over the
    /// boundary; spec() then takes the new radius.
    pub fn fit(&mut self, points: &[V3]) {
        if self.cone.is_none() {
            return;
        }
        if let Shape::Cone { centre, axis, radius, slope, .. } = &mut self.surface.shape {
            let (mut sh, mut sr, mut shh, mut shr) = (0.0, 0.0, 0.0, 0.0);
            let (mut low, mut high) = (f64::INFINITY, f64::NEG_INFINITY);
            for &p in points {
                let q = sub3(p, *centre);
                let h = dot3(q, *axis);
                let r = length3(sub3(q, scale3(*axis, h)));
                low = low.min(h);
                high = high.max(h);
                sh += h;
                sr += r;
                shh += h * h;
                shr += h * r;
            }
            let n = points.len() as f64;
            let spread = n * shh - sh * sh;
            // Points all at one height (one circle, round a drilled hole's
            // tip) don't say how the cone widens, only how wide it is there.
            let level = spread.abs() <= (n * sr.abs() / n * 1e-4).powi(2);
            if n > 2.0 && spread.abs() > 1e-12 && !level {
                *slope = (n * shr - sh * sr) / spread;
                // A cylinder's boundary, a hair off round, fits a cone whose tip
                // is a kilometre away, which its face doesn't run to.
                if (*slope * (high - low)).abs() < (sr / n).abs() * 1e-4 {
                    *slope = 0.0;
                }
                *radius = (sr - *slope * sh) / n;
            } else if truthy(n) {
                *radius = (sr - *slope * sh) / n;
            }
            self.surface.step[0] = angle_step(jmax(radius.abs(), 1e-6));
        }
    }
}

/// planeSurface.
pub fn plane_surface(origin: Option<V3>, raw_normal: Option<V3>, raw_u: Option<V3>) -> R<Face> {
    let raw_u = match raw_u {
        Some(u) => u,
        None => across(unit3(need(raw_normal)?)),
    };
    let n = unit3(need(raw_normal)?);
    let u = unit3(raw_u);
    let v = cross3(n, u);
    let origin = need(origin)?;
    Ok(Face {
        surface: Surface { shape: Shape::Plane { origin, n, u, v }, periodic: [false, false], step: [f64::INFINITY, f64::INFINITY], outside: 0.0 },
        describe: Describe::Plane { point: origin, normal: n },
        cone: None,
        derived: false,
    })
}

/// coneSurface.
pub fn cone_surface(centre: Option<V3>, raw_axis: Option<V3>, major: Option<V3>, sine: f64, cosine: f64) -> R<Face> {
    let axis = unit3(need(raw_axis)?);
    let major = need(major)?;
    let a = unit3(major);
    let b = cross3(axis, a);
    let radius = length3(major);
    let slope = if truthy(cosine) { sine / cosine } else { 0.0 };
    let centre = need(centre)?;
    Ok(Face {
        surface: Surface {
            shape: Shape::Cone { centre, axis, a, b, radius, slope },
            periodic: [true, false],
            step: [angle_step(jmax(radius.abs(), 1e-6)), f64::INFINITY],
            outside: 0.0,
        },
        describe: Describe::None,
        cone: Some(centre),
        derived: false,
    })
}

/// sphereSurface.
pub fn sphere_surface(centre: Option<V3>, radius: f64, raw_a: Option<V3>, raw_pole: Option<V3>) -> R<Face> {
    let pole = unit3(need(raw_pole)?);
    let raw_a = need(raw_a)?;
    let a = unit3(sub3(raw_a, scale3(pole, dot3(raw_a, pole))));
    let b = cross3(pole, a);
    let step = angle_step(radius);
    let centre = need(centre)?;
    Ok(Face {
        surface: Surface { shape: Shape::Sphere { centre, radius, a, b, pole }, periodic: [true, false], step: [step, step], outside: 0.0 },
        describe: Describe::Sphere { point: centre, radius },
        cone: None,
        derived: false,
    })
}

/// The angle round its tube at which a lemon or apple torus (one whose tube
/// crosses the axis, as a revolved arc's does) meets the axis: a pole a face
/// can end at.
pub fn lemon_pole(major: f64, minor: f64) -> Option<f64> {
    (major.abs() < minor.abs()).then(|| unsafe { acos(-major / minor.abs()) })
}

/// torusSurface.
pub fn torus_surface(centre: Option<V3>, raw_normal: Option<V3>, raw_a: Option<V3>, major: f64, minor: f64, lemon: Option<f64>) -> R<Face> {
    let n = unit3(need(raw_normal)?);
    let a = match raw_a {
        Some(raw_a) => unit3(sub3(raw_a, scale3(n, dot3(raw_a, n)))),
        None => across(n),
    };
    let b = cross3(n, a);
    let centre = need(centre)?;
    Ok(Face {
        surface: Surface {
            shape: Shape::Torus { centre, n, a, b, major, minor, lemon },
            periodic: [true, true],
            step: [angle_step(major.abs() + minor.abs()), jmin(PI / 12.0, angle_step(minor))],
            outside: 0.0,
        },
        describe: Describe::Torus { point: centre, axis: n, major, minor: minor.abs() },
        cone: None,
        derived: false,
    })
}

/// sphereThrough: the sphere through a vertex blend's boundary, when one
/// fits to within 1% of its radius.
pub fn sphere_through(points: &[V3]) -> R<Option<Face>> {
    let Some(fit) = mesh::fit_sphere(points) else { return Ok(None) };
    if fit.worst > fit.radius * 0.01 || fit.radius > fit.span * 20.0 {
        return Ok(None);
    }
    let out = unit3(sub3(fit.c, fit.centre));
    let pole = across(out);
    sphere_surface(Some(fit.centre), fit.radius, Some(out), Some(pole)).map(Some)
}

/// splineSurface, from the numbers kernels.spline() took.
pub fn spline_surface(numbers: &[f64]) -> SplineSurface {
    let handle = crate::spline_from(numbers);
    let du = numbers[0];
    let dv = numbers[1];
    let nku = numbers[2] as usize;
    let ku = &numbers[3..3 + nku];
    let nkv = numbers[3 + nku] as usize;
    let kv = &numbers[4 + nku..4 + nku + nkv];
    let index = |k: &[f64], i: f64| -> f64 {
        if i >= 0.0 && i.fract() == 0.0 && (i as usize) < k.len() {
            k[i as usize]
        } else {
            f64::NAN
        }
    };
    let u0 = index(ku, du);
    let u1 = index(ku, ku.len() as f64 - du - 1.0);
    let v0 = index(kv, dv);
    let v1 = index(kv, kv.len() as f64 - dv - 1.0);
    let raw = |u: f64, v: f64| crate::spline(handle).eval(u, v);
    let size = {
        let mut lo = [f64::INFINITY; 3];
        let mut hi = [f64::NEG_INFINITY; 3];
        for i in 0..=4 {
            for j in 0..=4 {
                let p = raw(u0 + ((u1 - u0) * i as f64) / 4.0, v0 + ((v1 - v0) * j as f64) / 4.0);
                for k in 0..3 {
                    lo[k] = jmin(lo[k], p[k]);
                    hi[k] = jmax(hi[k], p[k]);
                }
            }
        }
        jmax(1e-9, distance3(lo, hi))
    };
    let same = |a: V3, b: V3| distance3(a, b) < size * 1e-6;
    let samples = [0.0, 0.13, 0.37, 0.5, 0.71, 1.0];
    let closed_u = samples.iter().all(|&t| same(raw(u0, v0 + (v1 - v0) * t), raw(u1, v0 + (v1 - v0) * t)));
    let closed_v = samples.iter().all(|&t| same(raw(u0 + (u1 - u0) * t, v0), raw(u0 + (u1 - u0) * t, v1)));
    let pinched = |point: &dyn Fn(f64) -> V3| {
        let first = point(0.0);
        samples.iter().all(|&t| same(point(t), first))
    };
    let pole_v = if closed_u {
        [pinched(&|t| raw(u0 + (u1 - u0) * t, v0)), pinched(&|t| raw(u0 + (u1 - u0) * t, v1))]
    } else {
        [false, false]
    };
    let pole_u = if closed_v {
        [pinched(&|t| raw(u0, v0 + (v1 - v0) * t)), pinched(&|t| raw(u1, v0 + (v1 - v0) * t))]
    } else {
        [false, false]
    };
    let to_u = |u: f64| if closed_u { ((u - u0) / (u1 - u0)) * TWO_PI } else { u };
    let to_v = |v: f64| if closed_v { ((v - v0) / (v1 - v0)) * TWO_PI } else { v };
    crate::spline_setup(handle, u0, u1, v0, v1, closed_u as u32, closed_v as u32);
    // How far the surface bends along each parameter, by its control
    // points: a thread's flank or a spring's wire goes round many times.
    let points = &numbers[6 + nku + nkv..];
    let (columns, rows) = (numbers[4 + nku + nkv] as usize, numbers[5 + nku + nkv] as usize);
    let control = |i: usize, j: usize| -> V3 {
        let at = (i * rows + j) * 5;
        [points[at], points[at + 1], points[at + 2]]
    };
    let bend_u = (0..rows).map(|j| crate::turning((0..columns).map(move |i| control(i, j)))).fold(0.0, f64::max);
    let bend_v = (0..columns).map(|i| crate::turning((0..rows).map(move |j| control(i, j)))).fold(0.0, f64::max);
    let cells = |bend: f64, closed: bool| crate::pieces_for(bend, if closed { 48.0 } else { 16.0 });
    let (cells_u, cells_v) = (cells(bend_u, closed_u), cells(bend_v, closed_v));
    // Cells are all one size, so a rounded corner between flat sides needs
    // them smaller than its bend shared out along the whole surface would.
    let finer = |axis: usize, cells: f64| -> f64 {
        let s = crate::spline(handle);
        let ends = [[u0, u1], [v0, v1]];
        let mut at = |t: f64, side: f64| {
            let along = ends[axis][0] + (ends[axis][1] - ends[axis][0]) * t;
            let other = ends[1 - axis][0] + (ends[1 - axis][1] - ends[1 - axis][0]) * side;
            if axis == 0 { s.eval(along, other) } else { s.eval(other, along) }
        };
        let mut n = cells;
        while n < cells * 4.0 && n < 1024.0 {
            let mut coarse = false;
            for side in [0.0, 0.5, 1.0] {
                let mut a = at(0.0, side);
                let mut k = 1.0;
                while k <= n && !coarse {
                    let b = at(k / n, side);
                    let off = length3(sub3(at((k - 0.5) / n, side), scale3(add3(a, b), 0.5)));
                    // More than 0.04 mm off, and a turn of over 7.5 degrees.
                    coarse = off > 0.004 && off > distance3(a, b) * crate::TURN / 8.0;
                    a = b;
                    k += 1.0;
                }
            }
            if !coarse {
                break;
            }
            n *= 2.0;
        }
        n
    };
    let search = |cells: f64| if cells > 48.0 { cells as usize } else { 16 };
    crate::spline_steps(handle, [search(cells_u), search(cells_v)]);
    let (cells_u, cells_v) = (finer(0, cells_u), finer(1, cells_v));
    // A thread's flank is made of straight lines, and goes round so many times
    // that sixteen pieces along each would be most of a design's triangles.
    let straight = |degree: f64, points: usize| degree == 1.0 && points == 2;
    let few = |degree: f64, points: usize, round: f64, cells: f64| if straight(degree, points) && round > 48.0 { 2.0 } else { cells };
    let (cells_u, cells_v) = (few(du, columns, cells_v, cells_u), few(dv, rows, cells_u, cells_v));
    let flag = |b: bool| if b { 1.0 } else { 0.0 };
    SplineSurface {
        handle,
        periodic: [closed_u, closed_v],
        step: [if closed_u { TWO_PI } else { u1 - u0 } / cells_u, if closed_v { TWO_PI } else { v1 - v0 } / cells_v],
        poles: [flag(pole_v[0]), to_v(v0), flag(pole_v[1]), to_v(v1), flag(pole_u[0]), to_u(u0), flag(pole_u[1]), to_u(u1)],
        derived: false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A strip of so many eighths of a turn between two helices, made of
    /// straight lines from one to the other.
    fn flank(eighths: usize) -> SplineSurface {
        let along = eighths + 1;
        let mut n = vec![1.0, 1.0, 4.0, 0.0, 0.0, 1.0, 1.0, along as f64 + 2.0, 0.0];
        n.extend((0..along).map(|k| k as f64));
        n.extend([along as f64 - 1.0, 2.0, along as f64]);
        for radius in [1.0, 1.2] {
            for k in 0..along {
                let t = k as f64 / 8.0 * TWO_PI;
                n.extend([radius * t.cos(), radius * t.sin(), t * 0.05, 1.0, 1.0]);
            }
        }
        spline_surface(&n)
    }

    #[test]
    fn a_threads_flank_has_few_pieces_across_and_many_round() {
        let [short, long] = [flank(2), flank(80)];
        assert_eq!(short.step[0], 1.0 / 16.0);
        assert_eq!(long.step[0], 1.0 / 2.0);
        assert!(80.0 / long.step[1] > 470.0);
    }
}
