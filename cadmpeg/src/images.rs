//! Each edge's curve in the parameters of the surfaces it lies on, which
//! OpenCascade's own files and Rhino's have to have and unc's shapes don't.

use cadmpeg_ir::geometry::nurbs::NurbsSurface;
use cadmpeg_ir::geometry::pcurve::{Pcurve, PcurveGeometry, PcurveMetadata, PcurveNurbs, PcurveNurbsPoles};
use cadmpeg_ir::geometry::{SolvedSurfaceGeometry, SurfaceGeometry};
use cadmpeg_ir::ids::PcurveId;
use cadmpeg_ir::math::Point2;
use cadmpeg_ir::topology::{PcurveUse, Sense};
use cadmpeg_ir::CadIr;
use cadmpeg_tessellate::{DerivedPcurve, Options, Tessellator};
use std::collections::HashMap;

use crate::seam::reaching;

/// How far one can be from its edge, in millimetres.
const NEAR: f64 = 0.0005;

/// A face that goes once round has its curves between its seam's two sides: their
/// poles can be a little past those, which Rhino's writer takes for more than a
/// turn.
fn kept_to_one_turn(surface: &SolvedSurfaceGeometry, curves: &mut [(usize, DerivedPcurve)]) {
    let ways = match surface {
        SolvedSurfaceGeometry::Cylinder(_) | SolvedSurfaceGeometry::Cone(_) | SolvedSurfaceGeometry::Sphere(_) => 0..1,
        SolvedSurfaceGeometry::Torus(_) => 0..2,
        _ => 0..0,
    };
    // (And a ball's between its poles.)
    if matches!(surface, SolvedSurfaceGeometry::Sphere(_)) {
        for p in curves.iter_mut().flat_map(|(_, curve)| &mut curve.control_points) {
            p[1] = p[1].clamp(-std::f64::consts::FRAC_PI_2, std::f64::consts::FRAC_PI_2);
        }
    }
    for way in ways {
        let ends = curves.iter().flat_map(|(_, curve)| [curve.control_points.first(), curve.control_points.last()]).flatten().map(|p| p[way]);
        let (least, most) = ends.fold((f64::INFINITY, f64::NEG_INFINITY), |(least, most), x| (least.min(x), most.max(x)));
        if (most - least - std::f64::consts::TAU).abs() < 1e-6 {
            for p in curves.iter_mut().flat_map(|(_, curve)| &mut curve.control_points) {
                if p[way] > least - 0.05 && p[way] < most + 0.05 {
                    p[way] = p[way].clamp(least, most);
                }
            }
        }
    }
}

/// Gives the coedges of every curved face theirs, over the same run as their
/// edge has of its own curve. A closed spline surface is made to start where its
/// face does. Gives what is wrong with the faces where one can't be told.
pub fn add(ir: &mut CadIr) -> Result<Vec<String>, String> {
    let mut made: Vec<(usize, DerivedPcurve)> = Vec::new();
    let mut wrong: Vec<String> = Vec::new();
    let mut moved: Vec<(usize, NurbsSurface)> = Vec::new();
    {
        let at: HashMap<&str, usize> = ir.geometry.coedges.iter().enumerate().map(|(k, one)| (one.id.as_str(), k)).collect();
        let flat: HashMap<&str, bool> = ir
            .geometry
            .surfaces
            .iter()
            .map(|one| (one.id.as_str(), matches!(one.geometry, SurfaceGeometry::Solved(SolvedSurfaceGeometry::Plane(_)))))
            .collect();
        let places: HashMap<&str, usize> = ir.geometry.surfaces.iter().enumerate().map(|(k, one)| (one.id.as_str(), k)).collect();
        let options = Options { chord: 1.0, angle: 0.5, pcurve_tolerance: Some(NEAR), ..Options::default() };
        let mut tessellator = Tessellator::new(ir, options);
        for face in &ir.geometry.faces {
            if flat.get(face.surface.as_str()).copied().unwrap_or(false) {
                continue;
            }
            let mesh = match tessellator.face(&face.id) {
                Ok(mesh) => mesh,
                Err(why) => {
                    wrong.push(format!("face {} has no curves on its surface: {}", face.id, why.reason()));
                    continue;
                }
            };
            let mut curves: Vec<_> = mesh.coedges.into_iter().filter_map(|one| Some((*at.get(one.coedge.as_str())?, one.derived?))).collect();
            let place = places.get(face.surface.as_str()).copied();
            if let Some(SurfaceGeometry::Solved(surface)) = place.map(|k| &ir.geometry.surfaces[k].geometry) {
                kept_to_one_turn(surface, &mut curves);
            }
            if let Some((place, SurfaceGeometry::Solved(SolvedSurfaceGeometry::Nurbs(surface)))) = place.map(|k| (k, &ir.geometry.surfaces[k].geometry)) {
                let mut reach = [[f64::INFINITY, f64::NEG_INFINITY]; 2];
                for (way, [least, most]) in reach.iter_mut().enumerate() {
                    for p in curves.iter().flat_map(|(_, curve)| &curve.control_points) {
                        *least = least.min(p[way]);
                        *most = most.max(p[way]);
                    }
                }
                if !curves.is_empty() {
                    match reaching(surface, reach) {
                        Some(new) if new != *surface => moved.push((place, new)),
                        Some(_) => {}
                        None => wrong.push(format!("face {} goes past the ends of its surface", face.id)),
                    }
                }
            }
            made.extend(curves);
        }
    }
    // (Each face has a surface of its own.)
    for (place, surface) in moved {
        ir.geometry.surfaces[place].geometry = SurfaceGeometry::Solved(SolvedSurfaceGeometry::Nurbs(surface));
    }
    let edges: HashMap<String, usize> = ir.geometry.edges.iter().enumerate().map(|(k, one)| (one.id.to_string(), k)).collect();
    for (k, (which, curve)) in made.into_iter().enumerate() {
        let coedge = &mut ir.geometry.coedges[which];
        let Some(range) = edges.get(coedge.edge.as_str()).and_then(|&at| ir.geometry.edges[at].param_range()) else { continue };
        let [lo, hi] = range.get();
        // (It goes the way the face takes its edge, from 0 to 1.)
        let backwards = coedge.sense == Sense::Reversed;
        let mut points: Vec<Point2> = curve.control_points.iter().map(|p| Point2::new(p[0], p[1])).collect();
        let mut knots: Vec<f64> = curve.knots.iter().map(|t| lo + (hi - lo) * if backwards { 1.0 - t } else { *t }).collect();
        if backwards {
            points.reverse();
            knots.reverse();
        }
        // The ends are the edge's to the last digit.
        for (knot, t) in knots.iter_mut().zip(if backwards { curve.knots.iter().rev().map(|t| 1.0 - t).collect::<Vec<_>>() } else { curve.knots.clone() }) {
            if t <= 0.0 {
                *knot = lo;
            } else if t >= 1.0 {
                *knot = hi;
            }
        }
        let poles = PcurveNurbsPoles::from_lanes(points, None).map_err(|error| error.to_string())?;
        let nurbs = PcurveNurbs::new(DerivedPcurve::DEGREE as u32, knots, poles, false).map_err(|error| error.to_string())?;
        let id = PcurveId::compose(&cadmpeg_ir::identity_namespace!("unc", "design", "pcurve"), k);
        coedge.pcurves = vec![PcurveUse::over(id.clone(), [lo, hi], backwards).map_err(|error| error.to_string())?];
        ir.geometry.pcurves.push(Pcurve { id, geometry: PcurveGeometry::Nurbs { nurbs }, metadata: PcurveMetadata::general(None, None, None) });
    }
    ir.finalize();
    Ok(wrong)
}
