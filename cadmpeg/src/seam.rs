//! Closed spline surfaces, which start where a face on them needs them to.
//!
//! A surface that comes round to where it began can be numbered from anywhere.
//! OpenCascade and Rhino want a face's edges inside the numbers it has.

use cadmpeg_ir::geometry::nurbs::{NurbsPoleGrid, NurbsSurface, NurbsSurfaceAxis};
use cadmpeg_ir::math::Point3;

/// A pole, times its weight, and its weight.
type Pole = [f64; 4];

/// A surface one way: a row of poles for each place along it.
struct Strip {
    degree: usize,
    knots: Vec<f64>,
    rows: Vec<Vec<Pole>>,
}

fn mix(a: &[Pole], b: &[Pole], t: f64) -> Vec<Pole> {
    a.iter().zip(b).map(|(p, q)| std::array::from_fn(|k| p[k] * (1.0 - t) + q[k] * t)).collect()
}

impl Strip {
    fn ends(&self) -> [f64; 2] {
        [self.knots[self.degree], self.knots[self.knots.len() - 1 - self.degree]]
    }

    /// Adds a knot at `t` until there are as many as the degree, so that the
    /// surface can be cut there.
    fn cut_at(&mut self, t: f64) -> Option<()> {
        let p = self.degree;
        while self.knots.iter().filter(|knot| **knot == t).count() < p {
            let span = self.knots.iter().rposition(|knot| *knot <= t)?;
            if span < p || span + p >= self.knots.len() {
                return None;
            }
            let mut rows = Vec::with_capacity(self.rows.len() + 1);
            for i in 0..=self.rows.len() {
                rows.push(if i + p <= span {
                    self.rows[i].clone()
                } else if i > span {
                    self.rows[i - 1].clone()
                } else {
                    let (from, to) = (self.knots[i], self.knots[i + p]);
                    let share = if to > from { (t - from) / (to - from) } else { 0.0 };
                    match self.rows.get(i) {
                        Some(row) => mix(&self.rows[i.checked_sub(1)?], row, share),
                        None => self.rows[i - 1].clone(),
                    }
                });
            }
            self.rows = rows;
            self.knots.insert(span + 1, t);
        }
        Some(())
    }

    /// The knots strictly between two cuts, and the rows of what is there.
    fn between(&self, from: f64, to: f64) -> Option<(Vec<f64>, Vec<Vec<Pole>>)> {
        let inside: Vec<f64> = self.knots.iter().copied().filter(|knot| *knot > from && *knot < to).collect();
        let first = self.knots.iter().rposition(|knot| *knot <= from)?.checked_sub(self.degree)?;
        let rows = self.rows.get(first..first + inside.len() + self.degree + 1)?.to_vec();
        Some((inside, rows))
    }

    /// The same surface from `start` on, once round.
    fn from(mut self, start: f64) -> Option<Self> {
        let [lo, hi] = self.ends();
        let round = hi - lo;
        let turns = ((start - lo) / round).floor();
        let near = round * 1e-9;
        let mut at = start - turns * round;
        if let Some(knot) = self.knots.iter().find(|knot| (**knot - at).abs() < near) {
            at = *knot;
        }
        let shift = start - at;
        if at - lo < near || hi - at < near {
            let shift = start - lo;
            self.knots.iter_mut().for_each(|knot| *knot += shift);
            return Some(self);
        }
        for t in [lo, at, hi] {
            self.cut_at(t)?;
        }
        let (after, mut rows) = self.between(at, hi)?;
        let (before, rest) = self.between(lo, at)?;
        // The two meet where the surface closed, if it did.
        let (end, begin) = (rows.last()?.clone(), rest.first()?);
        let scale = end.first()?[3] / begin.first()?[3];
        let size = rest.iter().flatten().flat_map(|pole| pole[..3].iter()).fold(1.0_f64, |most, x| most.max(x.abs()));
        if end.iter().zip(begin).any(|(p, q)| (0..4).any(|k| (p[k] - q[k] * scale).abs() > 1e-7 * size)) {
            return None;
        }
        rows.extend(rest.iter().skip(1).map(|row| row.iter().map(|pole| pole.map(|x| x * scale)).collect()));
        let p = self.degree;
        let mut knots = vec![at + shift; p + 1];
        knots.extend(after.iter().map(|knot| knot + shift));
        knots.extend(vec![hi + shift; p]);
        knots.extend(before.iter().map(|knot| knot + round + shift));
        knots.extend(vec![at + round + shift; p + 1]);
        Some(Self { degree: p, knots, rows })
    }
}

/// `surface` numbered so that it has all of `reach`, the least and the most that
/// a face on it goes to each way; or none if it can't.
pub fn reaching(surface: &NurbsSurface, reach: [[f64; 2]; 2]) -> Option<NurbsSurface> {
    let rows = |across: bool| -> Vec<Vec<Pole>> {
        let pole = |u: usize, v: usize| {
            let p = surface.pole(u, v).map_or(Point3::new(f64::NAN, 0.0, 0.0), |p| p.get());
            let w = surface.weight(u, v).map_or(1.0, |weight| weight.get());
            [p.x * w, p.y * w, p.z * w, w]
        };
        let (n, m) = if across { (surface.v_count(), surface.u_count()) } else { (surface.u_count(), surface.v_count()) };
        (0..n).map(|i| (0..m).map(|j| if across { pole(j, i) } else { pole(i, j) }).collect()).collect()
    };
    let turned = |rows: Vec<Vec<Pole>>| -> Vec<Vec<Pole>> { (0..rows[0].len()).map(|j| rows.iter().map(|row| row[j]).collect()).collect() };
    let fitted = |strip: Strip, [least, most]: [f64; 2]| -> Option<Strip> {
        let [lo, hi] = strip.ends();
        // (The poles that `reach` is of can be a little off their curve.)
        let near = (hi - lo) * 1e-3;
        if least >= lo - near && most <= hi + near {
            return Some(strip);
        }
        if most - least > hi - lo + near {
            return None;
        }
        strip.from(least)
    };
    let u = fitted(Strip { degree: surface.u_degree() as usize, knots: surface.u_knots().as_slice().to_vec(), rows: rows(false) }, reach[0])?;
    let v = fitted(Strip { degree: surface.v_degree() as usize, knots: surface.v_knots().as_slice().to_vec(), rows: turned(u.rows) }, reach[1])?;
    let rows = turned(v.rows);
    let points = rows.iter().map(|row| row.iter().map(|p| Point3::new(p[0] / p[3], p[1] / p[3], p[2] / p[3])).collect()).collect();
    let weights: Vec<Vec<f64>> = rows.iter().map(|row| row.iter().map(|p| p[3]).collect()).collect();
    let plain = weights.iter().flatten().all(|w| *w == 1.0);
    let grid = NurbsPoleGrid::from_lanes(points, (!plain).then_some(weights)).ok()?;
    let axis = |degree, knots| NurbsSurfaceAxis::new(degree, knots, false);
    NurbsSurface::new(axis(surface.u_degree(), u.knots), axis(surface.v_degree(), v.knots), grid, surface.normal_reversed()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tube of a square's rounded outline, closed one way.
    fn tube(knots: Vec<f64>, round: &[[f64; 2]]) -> NurbsSurface {
        let points = round.iter().map(|[x, y]| vec![Point3::new(*x, *y, 0.0), Point3::new(*x, *y, 5.0)]).collect();
        let grid = NurbsPoleGrid::from_lanes(points, None).unwrap();
        NurbsSurface::new(NurbsSurfaceAxis::new(2, knots, false), NurbsSurfaceAxis::new(1, vec![0.0, 0.0, 1.0, 1.0], false), grid, false).unwrap()
    }

    fn point(surface: &NurbsSurface, u: f64) -> [f64; 2] {
        let knots = surface.u_knots().as_slice();
        let k = knots.iter().rposition(|knot| *knot <= u).unwrap().min(surface.u_count() - 1);
        let mut d: Vec<[f64; 2]> = (k - 2..=k).map(|i| surface.pole(i, 0).unwrap().get()).map(|p| [p.x, p.y]).collect();
        for r in 1..=2 {
            for j in (r..=2).rev() {
                let i = k - 2 + j;
                let t = (u - knots[i]) / (knots[i + 3 - r] - knots[i]);
                d[j] = [0, 1].map(|c| d[j - 1][c] * (1.0 - t) + d[j][c] * t);
            }
        }
        d[2]
    }

    #[test]
    fn a_closed_surface_starts_where_it_is_asked_to() {
        let corners = [[-1.0, -1.0], [1.0, -1.0], [1.0, 1.0], [-1.0, 1.0], [-1.0, -1.0], [1.0, -1.0]];
        let made = tube((-2..=6).map(f64::from).collect(), &corners);
        for start in [-4.0, -1.5, 2.0, 0.25, 9.0] {
            let moved = reaching(&made, [[start, start + 4.0], [0.0, 1.0]]).unwrap();
            for step in 0..40 {
                let u = start + f64::from(step) * 0.1 + 0.001;
                let (a, b) = (point(&made, u.rem_euclid(4.0)), point(&moved, u));
                assert!((a[0] - b[0]).abs() < 1e-9 && (a[1] - b[1]).abs() < 1e-9, "{start} {u} {a:?} {b:?}");
            }
        }
    }

    #[test]
    fn an_open_surface_does_not() {
        let made = tube(vec![0.0, 0.0, 0.0, 1.0, 1.0, 1.0], &[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]]);
        assert!(reaching(&made, [[0.5, 1.2], [0.0, 1.0]]).is_none());
        assert!(reaching(&made, [[0.2, 0.8], [0.0, 1.0]]).is_some());
    }
}
