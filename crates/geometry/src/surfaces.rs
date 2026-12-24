//! The surfaces that take real work to evaluate, B-splines and surfaces
//! swept, spun or rolled from a curve, kept here under a handle.

use crate::js::{add3, cross3, dot3, hypot3, jmax, jmin, length3, or, scale3, sub3, truthy, unit3, unit3_hypot, V3};
use crate::nearest::{Metric, Nearest};
use crate::winding::{pieces_for, settle_among, turning};
use std::f64::consts::PI;

#[link(wasm_import_module = "env")]
extern "C" {
    fn cos(x: f64) -> f64;
    fn sin(x: f64) -> f64;
}

const TWO_PI: f64 = 2.0 * PI;

/// Reads the scratch buffer in order.
pub struct Reader<'a> {
    pub data: &'a [f64],
    pub at: usize,
}

impl<'a> Reader<'a> {
    pub fn next(&mut self) -> f64 {
        let v = self.data[self.at];
        self.at += 1;
        v
    }
    pub fn count(&mut self) -> usize {
        self.next() as usize
    }
    pub fn take(&mut self, n: usize) -> Vec<f64> {
        let v = self.data[self.at..self.at + n].to_vec();
        self.at += n;
        v
    }
}

// ---------- surfaces kept here ----------

pub enum Surface {
    Spline(Box<Spline>),
    Grid(Box<Grid>),
}

pub static mut SURFACES: Vec<Option<Surface>> = Vec::new();
pub static mut FREE: Vec<usize> = Vec::new();

pub fn keep(surface: Surface) -> usize {
    unsafe {
        if let Some(k) = FREE.pop() {
            SURFACES[k] = Some(surface);
            k
        } else {
            SURFACES.push(Some(surface));
            SURFACES.len() - 1
        }
    }
}

/// Forgets a surface once JavaScript no longer has it.
pub fn drop_surface(handle: usize) {
    unsafe {
        if handle < SURFACES.len() && SURFACES[handle].is_some() {
            SURFACES[handle] = None;
            FREE.push(handle);
        }
    }
}

/// How many surfaces are kept (for tests).
pub fn surface_count() -> usize {
    unsafe { SURFACES.len() - FREE.len() }
}

pub fn spline(handle: usize) -> &'static mut Spline {
    unsafe {
        match SURFACES[handle].as_mut() {
            Some(Surface::Spline(s)) => s,
            _ => panic!("not a spline"),
        }
    }
}

pub fn grid(handle: usize) -> &'static mut Grid {
    unsafe {
        match SURFACES[handle].as_mut() {
            Some(Surface::Grid(g)) => g,
            _ => panic!("not a grid"),
        }
    }
}

// ---------- B-spline surfaces ----------

pub struct Spline {
    pub du: usize,
    pub dv: usize,
    pub ku: Vec<f64>,
    pub kv: Vec<f64>,
    /// Whether neither's knots ever fall.
    pub rising: bool,
    /// Control points by column (u) then row (v): x, y, z, weight, and
    /// whether the point is there at all.
    pub rows: usize,
    pub columns: usize,
    pub points: Vec<f64>,
    // Filled in by spline_setup.
    pub u0: f64,
    pub u1: f64,
    pub v0: f64,
    pub v1: f64,
    pub closed_u: bool,
    pub closed_v: bool,
    /// How far out along its normal the surface lies from the B-spline.
    pub offset: f64,
    /// How many steps the coarse grid takes along u and v.
    pub steps: [usize; 2],
    /// The coarse grid toUv starts from: u, v, x, y, z.
    pub start: Vec<f64>,
    pub start_tree: Option<Nearest>,
    pub nu: Vec<f64>,
    pub nv: Vec<f64>,
    pub left: Vec<f64>,
    pub right: Vec<f64>,
}

#[inline]
pub fn knot(knots: &[f64], k: isize) -> f64 {
    if k < 0 || k as usize >= knots.len() {
        f64::NAN
    } else {
        knots[k as usize]
    }
}

/// Fills `n` with the basis functions at t and
/// returns the first one's index.
pub fn basis(knots: &[f64], degree: usize, t: f64, n: &mut [f64], left: &mut [f64], right: &mut [f64]) -> isize {
    let len = knots.len() as isize;
    let d = degree as isize;
    let t = jmin(knot(knots, len - d - 1), jmax(knot(knots, d), t));
    let mut span = d;
    while span < len - d - 2 && t >= knot(knots, span + 1) {
        span += 1;
    }
    basis_in(span, knots, degree, t, n, left, right)
}

/// Whether knots never fall, as they shouldn't: a file's own can do anything.
fn rising(knots: &[f64]) -> bool {
    knots.windows(2).all(|k| k[0] <= k[1])
}

/// basis() for knots that are rising(), whose span is found by halves. A
/// thread's surface has hundreds.
fn basis_rising(knots: &[f64], degree: usize, t: f64, n: &mut [f64], left: &mut [f64], right: &mut [f64]) -> isize {
    let len = knots.len();
    if len < 2 * degree + 3 {
        return basis(knots, degree, t, n, left, right);
    }
    let t = jmin(knots[len - degree - 1], jmax(knots[degree], t));
    let span = degree + knots[degree + 1..len - degree - 1].partition_point(|&k| t >= k);
    basis_in(span as isize, knots, degree, t, n, left, right)
}

fn basis_in(span: isize, knots: &[f64], degree: usize, t: f64, n: &mut [f64], left: &mut [f64], right: &mut [f64]) -> isize {
    n[0] = 1.0;
    for j in 1..=degree {
        let ji = j as isize;
        left[j] = t - knot(knots, span + 1 - ji);
        right[j] = knot(knots, span + ji) - t;
        let mut saved = 0.0;
        for r in 0..j {
            let denominator = right[r + 1] + left[j - r];
            let temp = if truthy(denominator) { n[r] / denominator } else { 0.0 };
            n[r] = saved + right[r + 1] * temp;
            saved = left[j - r] * temp;
        }
        n[j] = saved;
    }
    span - degree as isize
}

impl Spline {
    pub fn eval(&mut self, u: f64, v: f64) -> V3 {
        let basis = if self.rising { basis_rising } else { basis };
        let first_u = basis(&self.ku, self.du, u, &mut self.nu, &mut self.left, &mut self.right);
        let first_v = basis(&self.kv, self.dv, v, &mut self.nv, &mut self.left, &mut self.right);
        let (mut x, mut y, mut z, mut w) = (0.0, 0.0, 0.0, 0.0);
        for i in 0..=self.du {
            let column = first_u + i as isize;
            if column < 0 || column as usize >= self.columns {
                continue;
            }
            for j in 0..=self.dv {
                let row = first_v + j as isize;
                if row < 0 || row as usize >= self.rows {
                    continue;
                }
                let at = (column as usize * self.rows + row as usize) * 5;
                let c = &self.points[at..at + 5];
                if c[4] == 0.0 {
                    continue;
                }
                let f = self.nu[i] * self.nv[j] * c[3];
                x += c[0] * f;
                y += c[1] * f;
                z += c[2] * f;
                w += f;
            }
        }
        if truthy(w) {
            [x / w, y / w, z / w]
        } else {
            [x, y, z]
        }
    }

    pub fn to_u(&self, u: f64) -> f64 {
        if self.closed_u {
            ((u - self.u0) / (self.u1 - self.u0)) * TWO_PI
        } else {
            u
        }
    }
    pub fn to_v(&self, v: f64) -> f64 {
        if self.closed_v {
            ((v - self.v0) / (self.v1 - self.v0)) * TWO_PI
        } else {
            v
        }
    }
    pub fn from_u(&self, u: f64) -> f64 {
        if !self.closed_u {
            return u;
        }
        let t = (((u / TWO_PI) % 1.0) + 1.0) % 1.0;
        self.u0 + (self.u1 - self.u0) * t
    }
    pub fn from_v(&self, v: f64) -> f64 {
        if !self.closed_v {
            return v;
        }
        let t = (((v / TWO_PI) % 1.0) + 1.0) % 1.0;
        self.v0 + (self.v1 - self.v0) * t
    }

    pub fn hu(&self) -> f64 {
        or((self.u1 - self.u0) * 1e-5, 1e-6)
    }
    pub fn hv(&self) -> f64 {
        or((self.v1 - self.v0) * 1e-5, 1e-6)
    }

    /// The surface's own point: the B-spline's, moved out by `offset`.
    pub fn place(&mut self, u: f64, v: f64) -> V3 {
        let p = self.eval(u, v);
        if self.offset == 0.0 {
            return p;
        }
        let n = self.normal(u, v);
        add3(p, scale3(n, self.offset))
    }

    pub fn derivatives(&mut self, u: f64, v: f64) -> (V3, V3, V3) {
        self.slopes(u, v, Spline::eval)
    }

    pub fn slopes(&mut self, u: f64, v: f64, at: fn(&mut Spline, f64, f64) -> V3) -> (V3, V3, V3) {
        let (hu, hv) = (self.hu(), self.hv());
        let p = at(self, u, v);
        let su = if u + hu <= self.u1 {
            scale3(sub3(at(self, u + hu, v), p), 1.0 / hu)
        } else {
            scale3(sub3(p, at(self, u - hu, v)), 1.0 / hu)
        };
        let sv = if v + hv <= self.v1 {
            scale3(sub3(at(self, u, v + hv), p), 1.0 / hv)
        } else {
            scale3(sub3(p, at(self, u, v - hv)), 1.0 / hv)
        };
        (p, su, sv)
    }

    pub fn normal(&mut self, u: f64, v: f64) -> V3 {
        let (_, mut su, mut sv) = self.derivatives(u, v);
        let mut n = cross3(su, sv);
        if hypot3(n[0], n[1], n[2]) < 1e-12 {
            let (u0, u1, v0, v1) = (self.u0, self.u1, self.v0, self.v1);
            let du = jmin(u1, jmax(u0, u + (u1 - u0) * (if u < (u0 + u1) / 2.0 { 1e-3 } else { -1e-3 })));
            let dv = jmin(v1, jmax(v0, v + (v1 - v0) * (if v < (v0 + v1) / 2.0 { 1e-3 } else { -1e-3 })));
            let d = self.derivatives(du, dv);
            su = d.1;
            sv = d.2;
            n = cross3(su, sv);
        }
        unit3_hypot(n)
    }

    pub fn to_uv(&mut self, point: V3) -> (f64, f64) {
        if self.start.is_empty() {
            let [nu, nv] = self.steps;
            let mut start = Vec::with_capacity((nu + 1) * (nv + 1) * 5);
            for i in 0..=nu {
                for j in 0..=nv {
                    let u = self.u0 + ((self.u1 - self.u0) * i as f64) / nu as f64;
                    let v = self.v0 + ((self.v1 - self.v0) * j as f64) / nv as f64;
                    let p = self.place(u, v);
                    start.extend_from_slice(&[u, v, p[0], p[1], p[2]]);
                }
            }
            self.start_tree = Some(Nearest::new(start.chunks_exact(5).map(|g| [g[2], g[3], g[4]]).collect(), Metric::Hypot));
            self.start = start;
        }
        let best = self.start_tree.as_ref().unwrap().find(point);
        let (u, v) = if self.steps == [16, 16] {
            self.settle(best, point)
        } else {
            let start = std::mem::take(&mut self.start);
            let measure = |k: usize| length3(sub3([start[k * 5 + 2], start[k * 5 + 3], start[k * 5 + 4]], point));
            let found = settle_among(
                start.len() / 5,
                self.steps[1] + 1,
                measure,
                |k| {
                    let (u, v) = self.settle_from((start[k * 5], start[k * 5 + 1]), point);
                    (u, v, length3(sub3(self.place(u, v), point)))
                },
                best,
            );
            self.start = start;
            found
        };
        (self.to_u(u), self.to_v(v))
    }

    pub fn settle(&mut self, start: usize, point: V3) -> (f64, f64) {
        self.settle_from((self.start[start * 5], self.start[start * 5 + 1]), point)
    }

    /// Steps from a place on the surface to the nearest point on it.
    pub fn settle_from(&mut self, (mut u, mut v): (f64, f64), point: V3) -> (f64, f64) {
        let (u0, u1, v0, v1) = (self.u0, self.u1, self.v0, self.v1);
        for _ in 0..16 {
            let (p, su, sv) = if self.offset == 0.0 { self.derivatives(u, v) } else { self.slopes(u, v, Spline::place) };
            let r = sub3(point, p);
            let a = dot3(su, su);
            let b = dot3(su, sv);
            let c = dot3(sv, sv);
            let det = a * c - b * b;
            if det.abs() < 1e-18 {
                break;
            }
            let ru = dot3(r, su);
            let rv = dot3(r, sv);
            let du = (c * ru - b * rv) / det;
            let dv = (a * rv - b * ru) / det;
            u = jmin(u1, jmax(u0, u + du));
            v = jmin(v1, jmax(v0, v + dv));
            if du.abs() < (u1 - u0) * 1e-9 && dv.abs() < (v1 - v0) * 1e-9 {
                break;
            }
        }
        (u, v)
    }
}

/// A B-spline surface from numbers: du, dv, the u knots' count and knots,
/// the v knots' count and knots, the number of columns and rows, then each
/// column's points (x, y, z, weight, 1 if there).
pub fn spline_from(data: &[f64]) -> usize {
    let mut r = Reader { data, at: 0 };
    let du = r.count();
    let dv = r.count();
    let nku = r.count();
    let ku = r.take(nku);
    let nkv = r.count();
    let kv = r.take(nkv);
    let columns = r.count();
    let rows = r.count();
    let points = r.take(columns * rows * 5);
    let size = du.max(dv) + 2;
    keep(Surface::Spline(Box::new(Spline {
        du,
        dv,
        rising: rising(&ku) && rising(&kv),
        ku,
        kv,
        rows,
        columns,
        points,
        u0: 0.0,
        u1: 0.0,
        v0: 0.0,
        v1: 0.0,
        closed_u: false,
        closed_v: false,
        offset: 0.0,
        steps: [16, 16],
        start: Vec::new(),
        start_tree: None,
        nu: vec![0.0; size],
        nv: vec![0.0; size],
        left: vec![0.0; size],
        right: vec![0.0; size],
    })))
}

/// The surface's domain and whether it closes on itself, as splineSurface
/// worked them out.
pub fn spline_setup(handle: usize, u0: f64, u1: f64, v0: f64, v1: f64, closed_u: u32, closed_v: u32) {
    let s = spline(handle);
    s.u0 = u0;
    s.u1 = u1;
    s.v0 = v0;
    s.v1 = v1;
    s.closed_u = closed_u != 0;
    s.closed_v = closed_v != 0;
    s.start.clear();
    s.start_tree = None;
}

/// How finely a spline surface that winds past itself is searched.
pub fn spline_steps(handle: usize, steps: [usize; 2]) {
    spline(handle).steps = steps;
}

/// Moves a spline or grid surface out along its normal.
pub fn offset_surface(handle: usize, offset: f64) {
    unsafe {
        match SURFACES[handle].as_mut() {
            Some(Surface::Spline(s)) => {
                s.offset = offset;
                s.start.clear();
                s.start_tree = None;
            }
            Some(Surface::Grid(g)) => {
                g.offset = offset;
                g.build();
            }
            _ => {}
        }
    }
}

pub fn read_v3(r: &mut Reader) -> V3 {
    [r.next(), r.next(), r.next()]
}

// ---------- surfaces from a grid of points (ps.rs's sweeps, spins and blends) ----------

pub const SWEEP: u32 = 0;
pub const SPIN: u32 = 1;
pub const BLEND: u32 = 2;
pub const CM: f64 = 100.0;
pub const N: usize = 48;

pub struct Grid {
    pub kind: u32,
    /// The curve the surface is made from: section, profile (heights and
    /// distances, two numbers a point) or spine, and its running lengths.
    pub dim: usize,
    pub points: Vec<f64>,
    pub lengths: Vec<f64>,
    /// Sweep: the direction. Spin: origin, axis, x, y. Blend: the frames
    /// along the spine (two vectors a point) and the radius.
    pub extra: Vec<f64>,
    pub frames: Vec<f64>,
    pub radius: f64,
    pub u0: f64,
    pub u1: f64,
    pub v0: f64,
    pub v1: f64,
    pub u_periodic: bool,
    pub v_periodic: bool,
    /// How far out along its normal the surface lies, in centimetres.
    pub offset: f64,
    /// How many steps the grid takes along the curve.
    pub columns: usize,
    pub grid_uv: Vec<f64>,
    pub grid_at: Vec<V3>,
    pub grid_tree: Option<Nearest>,
    pub du: f64,
    pub dv: f64,
}

pub fn segment_of(lengths: &[f64], s: f64) -> usize {
    let mut lo: isize = 0;
    let mut hi: isize = lengths.len() as isize - 2;
    while lo < hi {
        let mid = (lo + hi + 1) >> 1;
        if lengths[mid as usize] <= s {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    lo.max(0) as usize
}

impl Grid {
    pub fn polyline_at(&self, s: f64, out: &mut [f64; 3]) -> usize {
        let k = segment_of(&self.lengths, s);
        let span = or(self.lengths[k + 1] - self.lengths[k], 1.0);
        let f = (s - self.lengths[k]) / span;
        let d = self.dim;
        for m in 0..d {
            let x = self.points[k * d + m];
            out[m] = x + (self.points[(k + 1) * d + m] - x) * f;
        }
        k
    }

    pub fn at(&self, a: f64, b: f64) -> V3 {
        let mut c = [0.0; 3];
        match self.kind {
            SWEEP => {
                self.polyline_at(a, &mut c);
                let along = [self.extra[0], self.extra[1], self.extra[2]];
                add3(c, scale3(along, b))
            }
            SPIN => {
                self.polyline_at(a, &mut c);
                let (h, r) = (c[0], c[1]);
                let e = &self.extra;
                let origin = [e[0], e[1], e[2]];
                let axis = [e[3], e[4], e[5]];
                let x = [e[6], e[7], e[8]];
                let y = [e[9], e[10], e[11]];
                let (cb, sb) = unsafe { (cos(b), sin(b)) };
                add3(origin, add3(scale3(axis, h), add3(scale3(x, r * cb), scale3(y, r * sb))))
            }
            _ => {
                self.polyline_at(a, &mut c);
                let k = segment_of(&self.lengths, a);
                let f = jmin(1.0, jmax(0.0, (a - self.lengths[k]) / or(self.lengths[k + 1] - self.lengths[k], 1.0)));
                let fr = &self.frames;
                let f0 = |m: usize, q: usize| -> V3 {
                    let at = m * 6 + q * 3;
                    [fr[at], fr[at + 1], fr[at + 2]]
                };
                let aa = unit3(add3(scale3(f0(k, 0), 1.0 - f), scale3(f0(k + 1, 0), f)));
                let bb = unit3(add3(scale3(f0(k, 1), 1.0 - f), scale3(f0(k + 1, 1), f)));
                let (cb, sb) = unsafe { (cos(b), sin(b)) };
                add3(c, add3(scale3(aa, self.radius * cb), scale3(bb, self.radius * sb)))
            }
        }
    }

    pub fn to_u(&self, u: f64) -> f64 {
        if self.u_periodic {
            ((u - self.u0) / (self.u1 - self.u0)) * TWO_PI
        } else {
            u
        }
    }
    pub fn to_v(&self, v: f64) -> f64 {
        if self.v_periodic {
            ((v - self.v0) / (self.v1 - self.v0)) * TWO_PI
        } else {
            v
        }
    }
    pub fn from_u(&self, u: f64) -> f64 {
        if self.u_periodic {
            self.u0 + (self.u1 - self.u0) * ((((u / TWO_PI) % 1.0) + 1.0) % 1.0)
        } else {
            u
        }
    }
    pub fn from_v(&self, v: f64) -> f64 {
        if self.v_periodic {
            self.v0 + (self.v1 - self.v0) * ((((v / TWO_PI) % 1.0) + 1.0) % 1.0)
        } else {
            v
        }
    }

    pub fn point(&self, u: f64, v: f64) -> V3 {
        scale3(self.at(self.from_u(u), self.from_v(v)), CM)
    }

    /// Where a turned curve's ends meet its axis, if they do (to 0.01 um):
    /// the low end's parameter and the high end's.
    pub fn tips(&self) -> [Option<f64>; 2] {
        if self.kind != SPIN || self.offset != 0.0 {
            return [None, None];
        }
        let out = |k: usize| self.points[k * self.dim + 1].abs() * CM;
        let last = self.points.len() / self.dim - 1;
        [(out(0) < 1e-6).then(|| self.to_u(self.u0)), (out(last) < 1e-6).then(|| self.to_u(self.u1))]
    }

    /// The surface's own point: `point`, moved out by `offset`.
    pub fn place(&self, u: f64, v: f64) -> V3 {
        let p = self.point(u, v);
        if self.offset == 0.0 {
            return p;
        }
        add3(p, scale3(self.normal_at(u, v), self.offset))
    }

    pub fn build(&mut self) {
        self.du = or((self.to_u(self.u1) - self.to_u(self.u0)) * 1e-5, 1e-6);
        self.dv = or((self.to_v(self.v1) - self.to_v(self.v0)) * 1e-5, 1e-6);
        let columns = self.columns;
        let count = (columns + 1) * (N + 1);
        let mut grid_uv = Vec::with_capacity(2 * count);
        let mut grid_at = Vec::with_capacity(count);
        for i in 0..=columns {
            for j in 0..=N {
                let u = self.to_u(self.u0 + ((self.u1 - self.u0) * i as f64) / columns as f64);
                let v = self.to_v(self.v0 + ((self.v1 - self.v0) * j as f64) / N as f64);
                grid_uv.extend_from_slice(&[u, v]);
                grid_at.push(self.place(u, v));
            }
        }
        self.grid_uv = grid_uv;
        self.grid_tree = Some(Nearest::new(grid_at.clone(), Metric::Squared));
        self.grid_at = grid_at;
    }

    pub fn normal_at(&self, u: f64, v: f64) -> V3 {
        let (du, dv) = (self.du, self.dv);
        let across = |u: f64| {
            cross3(
                sub3(self.point(u + du, v), self.point(u - du, v)),
                sub3(self.point(u, v + dv), self.point(u, v - dv)),
            )
        };
        // At the tip of a turned curve every v is one point: the normal is
        // the one just beside it.
        for (tip, beside) in self.tips().into_iter().zip([du * 100.0, -du * 100.0]) {
            if tip.is_some_and(|tip| (u - tip).abs() < du) {
                return unit3(across(u + beside));
            }
        }
        unit3(across(u))
    }

    pub fn to_uv(&self, p: V3) -> (f64, f64) {
        let best = self.grid_tree.as_ref().unwrap().find(p);
        if self.columns == N {
            return self.settle(best, p);
        }
        settle_among(
            self.grid_at.len(),
            N + 1,
            |k| length3(sub3(self.grid_at[k], p)),
            |k| {
                let (u, v) = self.settle(k, p);
                (u, v, length3(sub3(self.place(u, v), p)))
            },
            best,
        )
    }

    /// Steps from a place on the grid to the nearest point on the surface.
    pub fn settle(&self, start: usize, p: V3) -> (f64, f64) {
        let mut u = self.grid_uv[2 * start];
        let mut v = self.grid_uv[2 * start + 1];
        let (du, dv) = (self.du, self.dv);
        let (tu0, tu1, tv0, tv1) = (self.to_u(self.u0), self.to_u(self.u1), self.to_v(self.v0), self.to_v(self.v1));
        for _ in 0..12 {
            let q = self.place(u, v);
            let pu = scale3(sub3(self.place(u + du, v), self.place(u - du, v)), 1.0 / (2.0 * du));
            let pv = scale3(sub3(self.place(u, v + dv), self.place(u, v - dv)), 1.0 / (2.0 * dv));
            let r = sub3(p, q);
            let a = dot3(pu, pu);
            let b = dot3(pu, pv);
            let c = dot3(pv, pv);
            let det = a * c - b * b;
            if det.abs() < 1e-18 {
                break;
            }
            let x = dot3(r, pu);
            let y = dot3(r, pv);
            let su = (c * x - b * y) / det;
            let sv = (a * y - b * x) / det;
            u += su;
            v += sv;
            if !self.u_periodic {
                u = jmin(jmax(u, tu0 - (tu1 - tu0)), tu1 + (tu1 - tu0));
            }
            if !self.v_periodic {
                v = jmin(jmax(v, tv0 - (tv1 - tv0)), tv1 + (tv1 - tv0));
            }
            if su.abs() < 1e-12 && sv.abs() < 1e-12 {
                break;
            }
        }
        (u, v)
    }
}

/// A surface from a grid of points: its kind
/// (0 sweep, 1 spin, 2 blend), u0, u1, v0, v1, whether u and v wrap, the
/// curve's point size and count, its points, its running lengths, then
/// the sweep direction (3), the spin's origin, axis, x and y (12) or the
/// blend's radius and frames (1 + 6 a point).
pub fn grid_from(data: &[f64]) -> usize {
    let mut r = Reader { data, at: 0 };
    let kind = r.next() as u32;
    let (u0, u1, v0, v1) = (r.next(), r.next(), r.next(), r.next());
    let u_periodic = r.next() != 0.0;
    let v_periodic = r.next() != 0.0;
    let dim = r.count();
    let n = r.count();
    let points = r.take(n * dim);
    let lengths = r.take(n);
    let (extra, frames, radius) = match kind {
        SWEEP => (r.take(3), Vec::new(), 0.0),
        SPIN => (r.take(12), Vec::new(), 0.0),
        BLEND => {
            let radius = r.next();
            (Vec::new(), r.take(n * 6), radius)
        }
        _ => panic!("unknown grid surface"),
    };
    let turned = turning(points.chunks_exact(dim).map(|p| [p[0], p[1], p.get(2).copied().unwrap_or(0.0)]));
    let mut g = Grid {
        kind,
        offset: 0.0,
        // More only where the curve goes round more than once.
        columns: pieces_for(turned, N as f64) as usize,
        grid_at: Vec::new(),
        dim,
        points,
        lengths,
        extra,
        frames,
        radius,
        u0,
        u1,
        v0,
        v1,
        u_periodic,
        v_periodic,
        grid_uv: Vec::new(),
        grid_tree: None,
        du: 0.0,
        dv: 0.0,
    };
    g.build();
    keep(Surface::Grid(Box::new(g)))
}

/// How many cells a grid surface takes along its curve, at least `least`.
pub fn grid_cells(handle: usize, least: f64) -> f64 {
    let g = grid(handle);
    pieces_for(turning(g.points.chunks_exact(g.dim).map(|p| [p[0], p[1], p.get(2).copied().unwrap_or(0.0)])), least)
}

/// toUv then normalAt (a grid surface's normal before its sign).
pub fn grid_normal_of(handle: usize, p: V3) -> V3 {
    let g = grid(handle);
    let (u, v) = g.to_uv(p);
    g.normal_at(u, v)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_span_found_by_halves_is_the_one_found_in_order() {
        let list = |knots: &[f64], degree: usize, by: fn(&[f64], usize, f64, &mut [f64], &mut [f64], &mut [f64]) -> isize| {
            (-3..60).map(|k| k as f64 / 8.0).chain([f64::NAN]).map(|t| {
                let (mut n, mut left, mut right) = (vec![0.0; degree + 2], vec![0.0; degree + 2], vec![0.0; degree + 2]);
                (by(knots, degree, t, &mut n, &mut left, &mut right), n.iter().map(|x| x.to_bits()).collect::<Vec<_>>())
            }).collect::<Vec<_>>()
        };
        let knots: [(&[f64], usize); 5] = [
            (&[0.0, 0.0, 1.0, 1.0], 1),
            (&[0.0, 0.0, 0.0, 1.0, 2.0, 2.0, 3.5, 5.0, 5.0, 5.0], 2),
            (&[0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0], 1),
            (&[0.0, 0.0, 0.0, 0.0, 6.0, 6.0, 6.0, 6.0], 3),
            (&[0.0, 1.0], 1),
        ];
        for (k, degree) in knots {
            assert!(rising(k));
            assert!(list(k, degree, basis) == list(k, degree, basis_rising), "{k:?}");
        }
        assert!(!rising(&[0.0, 2.0, 1.0]) && !rising(&[0.0, f64::NAN, 1.0]));
    }
}
