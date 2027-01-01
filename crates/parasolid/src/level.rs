//! How far a point is from the surfaces that have no formula for it: those
//! made of splines, found by the nearest point on them, and the bounds of a
//! rolling ball, found from the two surfaces it rolls on. They put points on
//! an intersection curve between its chart's, for the exact shapes.

use crate::*;
use std::cell::Cell;

/// A surface given by its parameters.
pub struct Foot {
    surface: SurfAt,
    /// Places all over it to start from.
    seeds: Vec<([f64; 2], V3)>,
    /// How many of them are in a row along v.
    row: usize,
    /// Where the last point asked about was nearest.
    last: Cell<Option<[f64; 2]>>,
    /// Its parameters' ends, and whether it comes round to its start.
    ends: [Option<([f64; 2], bool)>; 2],
}

const SEEDS: usize = 32;

/// A curve's range, where it has one.
fn range(curve: &CurveAt) -> Option<[f64; 2]> {
    match curve {
        CurveAt::Line { .. } => None,
        CurveAt::Conic { .. } => Some([0.0, TWO_PI]),
        CurveAt::Spline(s) | CurveAt::On { flat: s, .. } => Some([s.lo, s.hi]),
    }
}

impl Foot {
    pub fn new(surface: SurfAt) -> Option<Foot> {
        let inner = |k: &[f64], degree: f64| Some([*k.get(degree as usize)?, *k.get(k.len().checked_sub(degree as usize + 1)?)?]);
        let ranges = match &surface {
            SurfAt::Spline(s) => [Some(inner(&s.ku, s.du)?), Some(inner(&s.kv, s.dv)?)],
            SurfAt::Swept { section, .. } => [Some(range(section)?), None],
            SurfAt::Spun { profile, .. } => [Some(range(profile)?), Some([0.0, TWO_PI])],
            _ => return None,
        };
        let across = |r: Option<[f64; 2]>| -> Vec<f64> { r.map_or(vec![0.0], |[a, b]| (0..=SEEDS).map(|k| a + (b - a) * k as f64 / SEEDS as f64).collect()) };
        let (us, vs) = (across(ranges[0]), across(ranges[1]));
        let mut seeds = Vec::new();
        for &u in &us {
            for &v in &vs {
                seeds.push(([u, v], surface.at(u, v).ok()?));
            }
        }
        // It comes round where each of its seeds along one end is at the other.
        let row = vs.len();
        let round = |pairs: Vec<(usize, usize)>| pairs.iter().all(|&(a, b)| meets(seeds[a].1, seeds[b].1));
        let closed = [round((0..row).map(|k| (k, k + row * (us.len() - 1))).collect()), row > 1 && round((0..us.len()).map(|k| (k * row, k * row + row - 1)).collect())];
        Some(Foot { surface, seeds, row, last: Cell::new(None), ends: [ranges[0].map(|r| (r, closed[0])), ranges[1].map(|r| (r, closed[1]))] })
    }

    fn within(&self, mut at: [f64; 2]) -> [f64; 2] {
        for (x, ends) in at.iter_mut().zip(&self.ends) {
            if let Some(([a, b], closed)) = *ends {
                *x = if closed { a + ((*x - a) % (b - a) + (b - a)) % (b - a) } else { jmin(b, jmax(a, *x)) };
            }
        }
        at
    }

    /// The place at (u, v), and how fast it goes and turns that way: S, Su, Sv,
    /// Suu, Suv, Svv.
    fn bends(&self, at: [f64; 2]) -> Option<[V3; 6]> {
        const NONE: V3 = [0.0; 3];
        match &self.surface {
            SurfAt::Spline(s) => return spline_bends(s, at),
            SurfAt::Swept { section, along } => {
                if let Some([p, d, e]) = curve_bends(section, at[0]) {
                    return Some([add3(p, scale3(*along, at[1])), d, *along, e, NONE, NONE]);
                }
            }
            _ => {}
        }
        // Told from places beside it, to one side only where the other is
        // past its end.
        let steps = self.surface.steps();
        let place = |s: f64, t: f64| {
            let to = self.within([at[0] + s * steps[0], at[1] + t * steps[1]]);
            self.surface.at(to[0], to[1]).ok().map(|p| (p, to))
        };
        let q = place(0.0, 0.0)?.0;
        let slope = |k: usize| -> Option<V3> {
            let one = |s: f64| if k == 0 { place(s, 0.0) } else { place(0.0, s) };
            let ((a, from), (b, to)) = (one(-1.0)?, one(1.0)?);
            let wide = if self.ends[k].is_some_and(|e| e.1) { 2.0 * steps[k] } else { to[k] - from[k] };
            Some(scale3(sub3(b, a), 1.0 / wide))
        };
        const FAR: f64 = 100.0;
        let two = |s: f64, t: f64| Some(add3(place(s, t)?.0, place(-s, -t)?.0));
        let turn = |k: usize| -> Option<V3> {
            let sum = if k == 0 { two(FAR, 0.0)? } else { two(0.0, FAR)? };
            Some(scale3(sub3(sum, scale3(q, 2.0)), (steps[k] * FAR).powi(-2)))
        };
        let across = scale3(sub3(two(FAR, FAR)?, two(FAR, -FAR)?), 0.25 / (steps[0] * steps[1] * FAR * FAR));
        Some([q, slope(0)?, slope(1)?, turn(0)?, across, turn(1)?])
    }

    /// The nearest place to `p` found from a start, and its normal there.
    fn from(&self, p: V3, start: [f64; 2]) -> Option<([f64; 2], V3, V3)> {
        let mut at = self.within(start);
        for _ in 0..40 {
            let [q, pu, pv, puu, puv, pvv] = self.bends(at)?;
            let r = sub3(p, q);
            let (uu, uv, vv) = (dot3(pu, pu), dot3(pu, pv), dot3(pv, pv));
            let (ru, rv) = (dot3(r, pu), dot3(r, pv));
            if !(uu * vv - uv * uv > 1e-12 * uu * vv) {
                return None;
            }
            // How it bends there matters as much as which way it goes, for a
            // point that is further off than it bends round in.
            let bent = [uu - dot3(r, puu), uv - dot3(r, puv), vv - dot3(r, pvv)];
            let [uu, uv, vv] = if bent[0] > 0.0 && bent[0] * bent[2] - bent[1] * bent[1] > 1e-6 * uu * vv { bent } else { [uu, uv, vv] };
            let whole = uu * vv - uv * uv;
            let step = [(ru * vv - rv * uv) / whole, (rv * uu - ru * uv) / whole];
            let next = self.within([at[0] + step[0], at[1] + step[1]]);
            let moved = length3(add3(scale3(pu, step[0]), scale3(pv, step[1])));
            let stuck = (0..2).all(|k| (next[k] - at[k]).abs() < 1e-14);
            if moved < 1e-12 || stuck {
                return Some((at, q, unit3(cross3(pu, pv))));
            }
            at = next;
        }
        None
    }

    fn nearest(&self, p: V3) -> Option<(V3, V3)> {
        // A swept surface goes on along its line, so it is started from
        // level with the point.
        let along = if let SurfAt::Swept { along, .. } = &self.surface { Some(*along) } else { None };
        let far: Vec<(f64, [f64; 2])> = self
            .seeds
            .iter()
            .map(|&([u, v], q)| {
                let mut r = sub3(p, q);
                let mut at = [u, v];
                if let Some(d) = along {
                    at[1] = dot3(r, d) / dot3(d, d);
                    r = sub3(r, scale3(d, at[1]));
                }
                (dot3(r, r), at)
            })
            .collect();
        // Each seed nearer than those beside it is somewhere to start, as a
        // thin wall's two sides both are.
        let (row, rows) = (self.row, far.len() / self.row);
        let mut starts: Vec<(f64, [f64; 2])> = (0..far.len())
            .filter(|&k| {
                let (i, j) = (k / row, k % row);
                let beside = [(i > 0).then(|| k - row), (i + 1 < rows).then(|| k + row), (j > 0).then(|| k - 1), (j + 1 < row).then(|| k + 1)];
                beside.into_iter().flatten().all(|n| far[k].0 <= far[n].0)
            })
            .map(|k| far[k])
            .collect();
        starts.sort_by(|a, b| a.0.total_cmp(&b.0));
        starts.truncate(4);
        let from = self.last.get().into_iter().chain(starts.into_iter().map(|s| s.1));
        let mut best: Option<(f64, ([f64; 2], V3, V3))> = None;
        for start in from {
            if let Some(found) = self.from(p, start) {
                let far = distance3(found.1, p);
                if best.as_ref().is_none_or(|b| far < b.0) {
                    best = Some((far, found));
                }
            }
        }
        let (at, q, n) = best?.1;
        self.last.set(Some(at));
        Some((q, n))
    }

    pub fn at(&self, p: V3) -> f64 {
        self.nearest(p).map_or(f64::NAN, |(q, n)| dot3(sub3(p, q), n))
    }

    pub fn slope(&self, p: V3) -> V3 {
        self.nearest(p).map_or([f64::NAN; 3], |(_, n)| n)
    }
}

const MOST: usize = 12;

/// Which of a spline's points bear on `t`, how much each does, and how fast
/// that changes and turns.
fn weights(degree: f64, knots: &[f64], count: usize, t: f64) -> Option<(usize, [[f64; MOST]; 3])> {
    let d = degree as usize;
    if d as f64 != degree || d == 0 || d >= MOST || count < d + 1 || knots.len() != count + d + 1 {
        return None;
    }
    let t = jmin(knots[count], jmax(knots[d], t));
    let span = knots[d + 1..count].partition_point(|&k| k <= t) + d;
    // Each degree's from the one below; the last two below give how it goes.
    let raise = |low: &[f64; MOST], q: usize| -> [f64; MOST] {
        let mut out = [0.0; MOST];
        for j in 0..q {
            let (a, b) = (knots[span + 1 + j - q], knots[span + 1 + j]);
            let part = if b > a { low[j] / (b - a) } else { 0.0 };
            out[j] += (b - t) * part;
            out[j + 1] += (t - a) * part;
        }
        out
    };
    let change = |low: &[f64; MOST], q: usize| -> [f64; MOST] {
        let mut out = [0.0; MOST];
        for j in 0..q {
            let (a, b) = (knots[span + 1 + j - q], knots[span + 1 + j]);
            let part = if b > a { q as f64 * low[j] / (b - a) } else { 0.0 };
            out[j] -= part;
            out[j + 1] += part;
        }
        out
    };
    let mut below = [[0.0; MOST]; 2];
    let mut now = [0.0; MOST];
    now[0] = 1.0;
    for q in 1..=d {
        below = [now, below[0]];
        now = raise(&now, q);
    }
    let first = change(&below[0], d);
    let second = if d > 1 { change(&change(&below[1], d - 1), d) } else { [0.0; MOST] };
    Some((span - d, [now, first, second]))
}

/// A curve's place at `t`, and how fast it goes and turns.
fn curve_bends(curve: &CurveAt, t: f64) -> Option<[V3; 3]> {
    match curve {
        CurveAt::Conic { centre, x, y, a, b } => {
            let (c, s) = unsafe { (cos(t), sin(t)) };
            let (x, y) = (scale3(*x, *a), scale3(*y, *b));
            let out = add3(scale3(x, c), scale3(y, s));
            Some([add3(*centre, out), add3(scale3(x, -s), scale3(y, c)), scale3(out, -1.0)])
        }
        CurveAt::Spline(s) => {
            let (from, w) = weights(s.n.degree, &s.n.knots, s.n.points.len(), t)?;
            let mut sums = [([0.0; 3], 0.0); 3];
            for (k, sum) in sums.iter_mut().enumerate() {
                for j in 0..=s.n.degree as usize {
                    let (p, weight) = &s.n.points[from + j];
                    let part = w[k][j] * weight;
                    *sum = (add3(sum.0, scale3(v3_of(p), part)), sum.1 + part);
                }
            }
            let [(a, w), (a1, w1), (a2, w2)] = sums;
            let p = scale3(a, 1.0 / w);
            let d = scale3(sub3(a1, scale3(p, w1)), 1.0 / w);
            Some([p, d, scale3(sub3(sub3(a2, scale3(d, 2.0 * w1)), scale3(p, w2)), 1.0 / w)])
        }
        _ => None,
    }
}

fn spline_bends(s: &SplineSurf, [u, v]: [f64; 2]) -> Option<[V3; 6]> {
    let (at_u, wu) = weights(s.du, &s.ku, s.rows.len(), u)?;
    let (at_v, wv) = weights(s.dv, &s.kv, s.rows.first()?.len(), v)?;
    // S, Su, Sv, Suu, Suv, Svv, each times its weight.
    const ORDERS: [(usize, usize); 6] = [(0, 0), (1, 0), (0, 1), (2, 0), (1, 1), (0, 2)];
    let mut sums = [([0.0; 3], 0.0); 6];
    for i in 0..=s.du as usize {
        let mut line = [([0.0; 3], 0.0); 3];
        for (k, sum) in line.iter_mut().enumerate() {
            for j in 0..=s.dv as usize {
                let (p, weight) = s.rows[at_u + i][at_v + j];
                let part = wv[k][j] * weight;
                *sum = (add3(sum.0, scale3(p, part)), sum.1 + part);
            }
        }
        for (sum, (a, b)) in sums.iter_mut().zip(ORDERS) {
            *sum = (add3(sum.0, scale3(line[b].0, wu[a][i])), sum.1 + line[b].1 * wu[a][i]);
        }
    }
    let [(a, w), (au, wu), (av, wv), (auu, wuu), (auv, wuv), (avv, wvv)] = sums;
    let less = |a: V3, parts: &[(V3, f64)]| scale3(parts.iter().fold(a, |a, &(p, w)| sub3(a, scale3(p, w))), 1.0 / w);
    let p = scale3(a, 1.0 / w);
    let (pu, pv) = (less(au, &[(p, wu)]), less(av, &[(p, wv)]));
    Some([p, pu, pv, less(auu, &[(pu, 2.0 * wu), (p, wuu)]), less(auv, &[(pv, wu), (pu, wv), (p, wuv)]), less(avv, &[(pv, 2.0 * wv), (p, wvv)])])
}

/// Where a rolling ball touches one of the two surfaces it rolls on: from a
/// point there, its middle is `up` along that one's normal, and must be as
/// far from the other as it rolls.
pub struct Bound {
    own: Level,
    other: Level,
    up: f64,
    away: f64,
}

impl Bound {
    /// `bound` is where a curve with this chart is, on the surface `beside`.
    pub fn of(g: &Get, bound: &Node, beside: Option<f64>, chart: &[V3]) -> Option<Bound> {
        let f = &g.f;
        let blend = g.at(bound, f.blend)?;
        let on = g.nums(blend, f.surface)?;
        let radius = g.nums(blend, f.range)?.first()?.abs();
        let own = on.iter().position(|&k| Some(k) == beside)?;
        let level = |k: usize| Level::of(g, g.node(on.get(k).copied()));
        // Which sides it rolls on is told by the chart.
        for (up, away) in [(radius, radius), (radius, -radius), (-radius, radius), (-radius, -radius)] {
            let bound = Bound { own: level(own)?, other: level(1 - own)?, up, away };
            if chart.iter().all(|&p| bound.at(p).abs() < 1e-6) {
                return Some(bound);
            }
        }
        None
    }

    pub fn at(&self, p: V3) -> f64 {
        self.other.at(add3(p, scale3(self.own.slope(p), self.up))) - self.away
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A tube 1 across and 3 up, 4 to 1: a flattened one, as a blade is.
    fn blade() -> Foot {
        let section = CurveAt::Conic { centre: [0.0; 3], x: [1.0, 0.0, 0.0], y: [0.0, 1.0, 0.0], a: 1.0, b: 0.05 };
        Foot::new(SurfAt::Swept { section: Box::new(section), along: [0.0, 0.0, 3.0] }).unwrap()
    }

    #[test]
    fn a_point_is_measured_from_the_near_side_of_a_thin_wall() {
        let blade = blade();
        for (y, sign) in [(0.08, 1.0), (-0.08, -1.0), (0.03, 1.0), (-0.2, -1.0)] {
            let p = [0.0, y, 7.0];
            let n = blade.slope(p);
            assert!((n[1] - sign).abs() < 1e-9, "{n:?}");
            assert!((blade.at(p) - (y * sign - 0.05)).abs() < 1e-9);
        }
    }

    #[test]
    fn a_point_far_off_a_tight_edge_is_found() {
        // Its edge bends round in 0.0025, and this is 400 times further off.
        let blade = blade();
        assert!((blade.at([2.0, 0.0, 1.0]) - 1.0).abs() < 1e-9);
        let p = [1.5, 0.4, -2.0];
        let (at, n) = blade.nearest(p).unwrap();
        assert!(length3(cross3(unit3(sub3(p, at)), n)) < 1e-6);
    }

    #[test]
    fn a_spline_goes_and_turns_as_it_is_seen_to() {
        let points: Vec<(Vec<f64>, f64)> = [[0.0, 0.0, 0.0, 1.0], [1.0, 2.0, 0.0, 0.5], [3.0, 1.0, 1.0, 2.0], [4.0, 0.0, 0.0, 1.0], [5.0, 3.0, 2.0, 1.0]].iter().map(|p| (p[..3].to_vec(), p[3])).collect();
        let n = Nurbs { degree: 3.0, knots: vec![0.0, 0.0, 0.0, 0.0, 0.4, 1.0, 1.0, 1.0, 1.0], points };
        let curve = CurveAt::Spline(SplineCurve { n, wide: 3, rising: true, lo: 0.0, hi: 1.0 });
        for t in [0.1, 0.39, 0.4, 0.7, 0.95] {
            let [p, d, e] = curve_bends(&curve, t).unwrap();
            let h = 1e-4;
            let (a, b) = (curve.at(t - h).ok().unwrap(), curve.at(t + h).ok().unwrap());
            assert!(distance3(p, curve.at(t).ok().unwrap()) < 1e-12);
            assert!(distance3(d, scale3(sub3(b, a), 0.5 / h)) < 1e-3);
            if t != 0.4 {
                assert!(distance3(e, scale3(add3(sub3(a, p), sub3(b, p)), 1.0 / (h * h))) < 1e-2);
            }
        }
    }
}
