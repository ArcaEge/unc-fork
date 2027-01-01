//! What a Parasolid file (.x_t, .x_b) holds beyond the shapes in it: its
//! bodies and assemblies with where their instances are, and the names,
//! colours and densities that programs attach to them.
//!
//! Those are attributes: an ATTRIBUTE node has an owner, a definition with a
//! name (such as SDL/TYSA_COLOUR, one that Parasolid's makers lay down) and
//! fields, each a node with a list of values.

use crate::*;

/// What is attached to one node.
#[derive(Clone, Default)]
struct Tags {
    /// How good the name is, for a node with several, and the name.
    name: Option<(u8, Name)>,
    colour: Option<(u8, V3)>,
    /// kg/m3.
    density: Option<f64>,
    /// From 0 to 1.
    clear: Option<f64>,
}

#[derive(Clone)]
enum Name {
    /// One byte a letter, or UTF-8.
    Bytes(Vec<u8>),
    /// UTF-16.
    Wide(Vec<f64>),
}

/// The attributes that name something, the best first.
const NAMES: [&[u8]; 5] = [b"SDL/TYSA_UNAME", b"SDL/TYSA_NAME", b"ATTRIB_XPARASOLID_NAME", b"SWIMPLICITBODYNAME_ID", b"AdamsObjectName"];

/// What there is in a file. (lib.rs reads its nodes, and meshes the faces.)
pub struct Contents {
    tags: HashMap<u64, Tags>,
    /// The bodies: those with faces first, as mesh_bodies has them, then
    /// those that are only edges.
    bodies: Vec<(f64, Vec<f64>)>,
    /// The edges that no face has, by body.
    wires: HashMap<u64, Vec<f64>>,
    /// How far across the bodies are that are meshed in pieces.
    sizes: std::cell::RefCell<HashMap<usize, f64>>,
}

/// The kinds of surface a face can be measured by, as kernels/parasolid.js
/// knows them.
const KINDS: [&[u8]; 5] = [b"PLANE", b"CYLINDER", b"CONE", b"SPHERE", b"TORUS"];

pub(crate) struct Ids {
    definition: u32,
    identifier: u32,
    string: u32,
    owner: u32,
    fields: u32,
    values: u32,
    part: u32,
    transform: u32,
    assembly: u32,
    rotation: u32,
    translation: u32,
    scale: u32,
}

impl Ids {
    pub(crate) fn new(n: &mut Names) -> Ids {
        Ids {
            definition: n.id(b"definition"),
            identifier: n.id(b"identifier"),
            string: n.id(b"string"),
            owner: n.id(b"owner"),
            fields: n.id(b"fields"),
            values: n.id(b"values"),
            part: n.id(b"part"),
            transform: n.id(b"transform"),
            assembly: n.id(b"assembly"),
            rotation: n.id(b"rotation_matrix"),
            translation: n.id(b"translation_vector"),
            scale: n.id(b"scale"),
        }
    }
}

pub fn contents(nodes: &Nodes, names: &mut Names) -> Contents {
    let g = Get { nodes, f: F::new(names), fine: false };
    let own = Ids::new(names);
    let mut bodies = faces_by_body(&g);
    // Edges with no face beside them belong to a wire.
    let mut wires: HashMap<u64, Vec<f64>> = HashMap::new();
    for (index, edge) in nodes.iter() {
        if !g.kind(edge, b"EDGE") {
            continue;
        }
        let mut fin = g.at(edge, g.f.halfedge);
        let first = fin.map(|n| n as *const Node);
        let mut bare = true;
        for _ in 0..64 {
            let Some(at) = fin else { break };
            if g.at(at, g.f.lp).is_some_and(|l| g.kind(l, b"LOOP")) {
                bare = false;
                break;
            }
            fin = g.at(at, g.f.other);
            if fin.map(|n| n as *const Node) == first {
                break;
            }
        }
        let owner = g.num(edge, own.owner);
        if let (true, Some(body)) = (bare, owner.filter(|&o| g.node(Some(o)).is_some_and(|n| g.kind(n, b"BODY")))) {
            let list = wires.entry(key(body)).or_default();
            if list.is_empty() && !bodies.iter().any(|(b, _)| *b == body) {
                bodies.push((body, Vec::new()));
            }
            list.push(index);
        }
    }
    Contents { tags: tags_of(&g, &own), bodies, wires, sizes: Default::default() }
}

fn tags_of(g: &Get, own: &Ids) -> HashMap<u64, Tags> {
    let mut out: HashMap<u64, Tags> = HashMap::new();
    for (_, node) in g.nodes.iter() {
        if !g.kind(node, b"ATTRIBUTE") {
            continue;
        }
        let owner = g.num(node, own.owner).filter(|&k| unc_geometry::truthy(k));
        let title = g.at(node, own.definition).and_then(|d| g.at(d, own.identifier)).and_then(|i| i.get(own.string));
        let (Some(owner), Some(title)) = (owner, title.and_then(Val::text)) else { continue };
        let rank = NAMES.iter().position(|n| *n == title);
        let colour = match title {
            b"SDL/TYSA_COLOUR_2" => 1,
            b"SDL/TYSA_COLOUR" => 2,
            _ => 0,
        };
        if rank.is_none() && colour == 0 && !matches!(title, b"SDL/TYSA_DENSITY" | b"SDL/TYSA_TRANSLUCENCY" | b"SDL/TYSA_TRANSLUCENCY_2") {
            continue;
        }
        // Its first field that is set. (One field alone is a number, as the
        // reader has it, and so is a list of one.)
        let fields: &[f64] = match node.get(own.fields) {
            Some(Val::Num(x)) => std::slice::from_ref(x),
            Some(value) => value.numbers().unwrap_or(&[]),
            None => &[],
        };
        let Some(values) = fields.iter().find_map(|&k| g.node(Some(k))).and_then(|n| n.get(own.values)) else { continue };
        let numbers: &[f64] = match values {
            Val::Num(x) => std::slice::from_ref(x),
            _ => values.numbers().unwrap_or(&[]),
        };
        let tags = out.entry(key(owner)).or_default();
        if let Some(rank) = rank {
            let name = match values.text() {
                Some(s) if s.iter().any(|&b| b > 32) => Name::Bytes(s.to_vec()),
                _ if !numbers.is_empty() => Name::Wide(numbers.to_vec()),
                _ => continue,
            };
            if tags.name.as_ref().is_none_or(|(k, _)| rank < *k as usize) {
                tags.name = Some((rank as u8, name));
            }
        } else if colour > 0 {
            if numbers.len() >= 3 && numbers[..3].iter().all(|v| (0.0..=1.0).contains(v)) && tags.colour.is_none_or(|(k, _)| colour < k) {
                tags.colour = Some((colour, v3_of(numbers)));
            }
        } else if title.ends_with(b"DENSITY") {
            tags.density = numbers.first().copied().filter(|v| *v > 0.0 && *v < 1e5);
        } else {
            // From 0 to 1, or to 100 in whole numbers.
            tags.clear = numbers.first().map(|v| if *v > 1.0 { v / 100.0 } else { *v }).filter(|v| (0.0..=1.0).contains(v));
        }
    }
    out
}

impl Contents {
    pub fn count(&self) -> usize {
        self.bodies.len()
    }

    fn put_name(&self, node: f64, out: &mut Vec<f64>) {
        match self.tags.get(&key(node)).and_then(|t| t.name.as_ref()) {
            Some((_, Name::Bytes(b))) => {
                out.extend([1.0, b.len() as f64]);
                out.extend(b.iter().map(|&b| b as f64));
            }
            Some((_, Name::Wide(w))) => {
                out.extend([2.0, w.len() as f64]);
                out.extend(w);
            }
            None => out.extend([0.0, 0.0]),
        }
    }

    /// As numbers. How many bodies there are, and for each its node, its
    /// faces, its bare edges, its name (0 none, 1 in bytes, 2 in UTF-16; how
    /// long; each), its density and how clear it is (or -1). Then how many
    /// assemblies, each its node and name. Then the instances, each its
    /// node, the assembly it is in, the part or assembly it is of, its name
    /// and where it is: 16 numbers, column by column, in metres.
    pub fn numbers(&self, nodes: &Nodes, names: &mut Names) -> Vec<f64> {
        let own = Ids::new(names);
        let g = Get { nodes, f: F::new(names), fine: false };
        let mut out = vec![self.bodies.len() as f64];
        for (body, faces) in &self.bodies {
            let tags = self.tags.get(&key(*body));
            out.extend([*body, faces.len() as f64, self.wires.get(&key(*body)).map_or(0, |w| w.len()) as f64]);
            self.put_name(*body, &mut out);
            out.push(tags.and_then(|t| t.density).unwrap_or(-1.0));
            out.push(tags.and_then(|t| t.clear).unwrap_or(-1.0));
        }
        let of = |kind: &[u8]| nodes.iter().filter(|(_, n)| g.kind(n, kind)).collect::<Vec<_>>();
        let assemblies = of(b"ASSEMBLY");
        let instances = of(b"INSTANCE");
        out.push(assemblies.len() as f64);
        for (node, _) in &assemblies {
            out.push(*node);
            self.put_name(*node, &mut out);
        }
        out.push(instances.len() as f64);
        for (node, n) in instances {
            out.extend([node, g.num(n, own.assembly).unwrap_or(0.0), g.num(n, own.part).unwrap_or(0.0)]);
            self.put_name(node, &mut out);
            out.extend(place_of(&g, &own, g.at(n, own.transform)));
        }
        out
    }

    /// The `k`-th body: its faces meshed and its edges, with `out` taking
    /// how many edges there are, which each is and how many numbers it has in
    /// `edges` (line segments, in centimetres), and for each face its colour
    /// (or -1 three times) and surface (a kind and 8 numbers, in centimetres).
    /// Or only those of its faces that are in `piece`, with the edges round
    /// them: a body of tens of thousands is shared out among workers.
    #[allow(clippy::too_many_arguments)]
    pub fn body(&self, nodes: &Nodes, names: &mut Names, k: usize, piece: Option<std::ops::Range<usize>>, edges: &mut Vec<f32>, out: &mut Vec<f64>) -> Option<BodyMesh> {
        let g = Get { nodes, f: F::new(names), fine: false };
        let (body, faces) = self.bodies.get(k)?;
        let some = match &piece {
            Some(range) => faces.get(range.start..range.end.min(faces.len()))?,
            None => faces,
        };
        let (made, mut runs) = mesh_faces(&g, *body, some);
        // (Edges with no face go with the first.)
        for &index in self.wires.get(&key(*body)).filter(|_| piece.as_ref().is_none_or(|range| range.start == 0)).into_iter().flatten() {
            let run = edge_run(&g, g.node(Some(index))).ok().flatten();
            runs.push((index, run.map(|r| r.points).unwrap_or_default()));
        }
        runs.retain(|(_, points)| points.len() > 1 && points.iter().flatten().all(|v| v.is_finite()));
        // The same for every piece, so that it doesn't show where one ends.
        let size = match piece {
            Some(_) => *self.sizes.borrow_mut().entry(k).or_insert_with(|| size_of(faces.iter().flat_map(|&face| corners(&g, face)))),
            None => size_of(runs.iter().flat_map(|(_, points)| points.iter().copied())),
        };
        let off = size * 5e-5;
        out.push(runs.len() as f64);
        for (index, points) in &runs {
            let points = &thinned(points, off);
            out.extend([*index, (points.len() - 1) as f64 * 6.0]);
            for pair in points.windows(2) {
                edges.extend(pair.iter().flatten().map(|v| (v * CM) as f32));
            }
        }
        for &face in &made.face_nodes {
            let colour = self.tags.get(&key(face)).and_then(|t| t.colour).or_else(|| self.tags.get(&key(*body)).and_then(|t| t.colour));
            out.extend(colour.map_or([-1.0; 3], |(_, c)| c));
            out.extend(surface_numbers(&g, g.node(Some(face)).and_then(|n| g.at(n, g.f.surface))));
        }
        Some(made)
    }
}

/// From one corner of the box round some points to the other.
fn size_of(points: impl Iterator<Item = V3>) -> f64 {
    let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
    for p in points {
        for k in 0..3 {
            (lo[k], hi[k]) = (jmin(lo[k], p[k]), jmax(hi[k], p[k]));
        }
    }
    length3(sub3(hi, lo))
}

/// Where the edges round a face meet.
fn corners(g: &Get, face: f64) -> Vec<V3> {
    let mut out = Vec::new();
    if let Some(face) = g.node(Some(face)) {
        face_loops(g, face, false, &mut |edge| {
            out.extend(g.node(Some(edge)).into_iter().flat_map(|e| edge_ends(g, e)).filter_map(|v| point_of(g, v)).filter(|p| p.iter().all(|x| x.is_finite())));
            0
        });
    }
    out
}

/// The points of a run that it takes to stay within `off` of all of it. The
/// curves of small lettering have hundreds within a pixel, and a graphics card
/// can put such short lines in front of what they are behind.
fn thinned(points: &[V3], off: f64) -> Vec<V3> {
    // (Few enough at a time that looking over them again costs little.)
    const MOST: usize = 32;
    let mut out = vec![points[0]];
    let mut from = 0;
    for to in 2..points.len() {
        let along = sub3(points[to], points[from]);
        let long = length3(along);
        let near = |p: &V3| {
            let q = sub3(*p, points[from]);
            let at = if long > 0.0 { jmax(0.0, jmin(1.0, dot3(q, along) / (long * long))) } else { 0.0 };
            length3(sub3(q, scale3(along, at))) <= off
        };
        if to - from > MOST || !points[from + 1..to].iter().all(near) {
            from = to - 1;
            out.push(points[from]);
        }
    }
    out.push(points[points.len() - 1]);
    out
}

/// A transform as 16 numbers, column by column: x' = (R x + t) s.
fn place_of(g: &Get, own: &Ids, transform: Option<&Node>) -> [f64; 16] {
    let mut m = [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    let Some(t) = transform else { return m };
    let scale = g.num(t, own.scale).filter(|s| *s > 0.0).unwrap_or(1.0);
    if let Some(r) = g.nums(t, own.rotation).filter(|r| r.len() == 9) {
        for row in 0..3 {
            for column in 0..3 {
                m[column * 4 + row] = r[row * 3 + column] * scale;
            }
        }
    }
    if let Some(v) = g.v3(t, own.translation) {
        for row in 0..3 {
            m[12 + row] = v[row] * scale;
        }
    }
    if m.iter().all(|v| v.is_finite()) { m } else { [1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0] }
}

/// A face's surface for measuring: its kind (0 for one with no formula), a
/// point, an axis or normal, and a radius or two (a cone's: half its angle).
fn surface_numbers(g: &Get, surface: Option<&Node>) -> [f64; 9] {
    let mut out = [0.0; 9];
    let Some(s) = surface else { return out };
    let Some(kind) = KINDS.iter().position(|k| g.kind(s, k)) else { return out };
    let f = &g.f;
    let num = |field: u32| g.num(s, field).unwrap_or(0.0);
    let point = g.v3(s, if kind < 3 { f.pvec } else { f.centre }).unwrap_or([0.0; 3]);
    let axis = g.v3(s, if kind == 0 { f.normal } else { f.axis }).unwrap_or([0.0; 3]);
    let sizes = match kind {
        0 => [0.0, 0.0],
        2 => [unsafe { atan2(num(f.sin_half_angle), num(f.cos_half_angle)) }, 0.0],
        4 => [num(f.major_radius) * CM, num(f.minor_radius).abs() * CM],
        _ => [num(f.radius).abs() * CM, 0.0],
    };
    out[0] = kind as f64 + 1.0;
    for k in 0..3 {
        out[1 + k] = point[k] * CM;
        out[4 + k] = axis[k];
    }
    out[7] = sizes[0];
    out[8] = sizes[1];
    out
}

/// How many faces are meshes inside Parasolid itself, which this doesn't read.
pub fn meshes(nodes: &Nodes, names: &mut Names) -> usize {
    let g = Get { nodes, f: F::new(names), fine: false };
    nodes.iter().filter(|(_, n)| g.kind(n, b"FACE") && g.at(n, g.f.surface).is_some_and(|s| g.kind(s, b"MESH"))).count()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_run_is_drawn_with_no_more_points_than_it_takes() {
        let ring = |n: usize| (0..=n).map(|k| { let t = 2.0 * PI * k as f64 / n as f64; [t.cos(), t.sin(), 0.0] }).collect::<Vec<V3>>();
        // One that is coarse already stays as it is.
        assert_eq!(thinned(&ring(48), 1e-4), ring(48));
        let few = thinned(&ring(2000), 1e-3);
        assert!(few.len() > 60 && few.len() < 90, "{} points", few.len());
        assert_eq!((few[0], few[few.len() - 1]), (ring(2000)[0], ring(2000)[2000]));
        let line = [[0.0; 3], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0]];
        assert_eq!(thinned(&line, 1e-6), [line[0], line[2]]);
        assert_eq!(thinned(&line[..2], 1e-6), line[..2]);
    }
}
