//! Fusion's exact geometry and its history. A big design's records live in a
//! few flat arrays here, where in JavaScript they were millions of small
//! objects.
//!
//! The .smbh file is Autodesk ShapeManager's binary format (an ACIS SAB
//! file, "ASM BinaryFile4" or "ASM BinaryFile8"): a list of records, each a
//! run of tagged values ending in 0x11. The records before the history are
//! the design as saved, starting with one "body" per Fusion body; after
//! them comes the modelling kernel's own undo history, one delta state per
//! operation, then the old copies of what each changed.
//!
//! Every step follows the JavaScript it replaces, operation for operation,
//! so the triangles come out the same to the last bit; helices (threads and
//! coils) and extruded curves, which it couldn't read, are the exception. Where JavaScript
//! would have thrown, a function here returns Err, and the caller does
//! what the JavaScript's caller did with the exception.

pub use jobs::{mesh_apart, numbers_of};
use jobs::{Job, Recipe, Splines};
use unc_geometry::faces::*;
use unc_geometry::mesh::Helix;
mod jobs;
mod kept;
mod shape;

use unc_geometry::{jmax, jmin, truthy, V3};
use std::collections::HashMap;
use std::f64::consts::PI;

#[link(wasm_import_module = "env")]
extern "C" {
    fn cos(x: f64) -> f64;
    fn sin(x: f64) -> f64;
    fn acos(x: f64) -> f64;
}

const TWO_PI: f64 = 2.0 * PI;

// ---------- tokens ----------

const P: u8 = 1;
const I: u8 = 2;
const D: u8 = 3;
const S: u8 = 4;
const B: u8 = 5;
const ID: u8 = 6;
const SUB: u8 = 7;
const OPEN: u8 = 8;
const CLOSE: u8 = 9;
const VEC3: u8 = 10;
const VEC2: u8 = 11;

/// One token: its tag and its value. Strings and vectors are kept apart,
/// `n` their index; a logical is 1 or 0.
#[derive(Clone, Copy)]
struct Tok {
    tag: u8,
    n: f64,
}

/// A record's tokens: a run of the file's own, or (where it took in a
/// sub-type written before) a list of them.
enum Toks {
    Run(u32, u32),
    List(Vec<u32>),
}

impl Toks {
    fn len(&self) -> usize {
        match self {
            Toks::Run(a, b) => (b - a) as usize,
            Toks::List(l) => l.len(),
        }
    }
    fn at(&self, k: usize) -> u32 {
        match self {
            Toks::Run(a, _) => a + k as u32,
            Toks::List(l) => l[k],
        }
    }
}

pub struct Sab {
    toks: Vec<Tok>,
    strs: Vec<Vec<u8>>,
    vecs: Vec<V3>,
    recs: Vec<Toks>,
    names: HashMap<Vec<u8>, u32>,
    /// Interned names compared with.
    s_ref: u32,
    s_nubs: u32,
    s_nurbs: u32,
    s_helix_curve: u32,
    s_helix_line: u32,
    s_extruded: u32,
    s_intcurve: u32,
    /// Whether each record (as saved) is a body: 0 unknown, 1 no, 2 yes.
    body: Vec<u8>,
    history: Option<History>,
    /// Spline surfaces made so far, by the token their spline starts at.
    splines: Splines,
    /// The file's name among the faces kept (see kept.rs).
    file: u32,
    /// The state being meshed bit by bit (walk() to finish()).
    walking: Option<Walk>,
}

impl Drop for Sab {
    fn drop(&mut self) {
        kept::forget(self.file);
        jobs::drop_splines(&self.splines);
    }
}

fn intern(names: &mut HashMap<Vec<u8>, u32>, strs: &mut Vec<Vec<u8>>, bytes: &[u8]) -> u32 {
    if let Some(&k) = names.get(bytes) {
        return k;
    }
    let k = strs.len() as u32;
    strs.push(bytes.to_vec());
    names.insert(bytes.to_vec(), k);
    k
}

/// readSab: every record, sub-types written again as "ref n" swapped for
/// what they point to. Err for a file that isn't one.
pub fn read(bytes: &[u8]) -> Option<Sab> {
    if bytes.len() < 15 {
        return None;
    }
    let magic = &bytes[..15];
    let wide = if magic == b"ASM BinaryFile8" {
        true
    } else if magic == b"ASM BinaryFile4" {
        false
    } else {
        return None;
    };
    // The records take ten times the file's room or more, taken a little at
    // a time, and each time the module's memory grows is slow. So it is grown
    // once, by asking for it all and letting it go to be used below.
    let mut room: Vec<u8> = Vec::new();
    let _ = room.try_reserve_exact(bytes.len().saturating_mul(9));
    drop(std::hint::black_box(room));
    let size = if wide { 8 } else { 4 };
    let mut names = HashMap::new();
    let mut strs = Vec::new();
    let mut toks: Vec<Tok> = Vec::with_capacity(bytes.len() / 6);
    let mut vecs: Vec<V3> = Vec::new();
    let mut runs: Vec<(u32, u32)> = Vec::new();
    let mut at = 15 + 4 * size;
    let mut from = 0u32;
    let len = bytes.len();
    // A read past the end stops the file there (DataView would throw;
    // such a file is cut short anyway).
    let f64_at = |k: usize| -> Option<f64> { bytes.get(k..k + 8).map(|b| f64::from_le_bytes(b.try_into().unwrap())) };
    let whole = |k: usize| -> Option<f64> {
        if wide {
            bytes.get(k..k + 8).map(|b| i64::from_le_bytes(b.try_into().unwrap()) as f64)
        } else {
            bytes.get(k..k + 4).map(|b| i32::from_le_bytes(b.try_into().unwrap()) as f64)
        }
    };
    'file: while at < len {
        let tag = bytes[at];
        at += 1;
        macro_rules! or_stop {
            ($e:expr) => {
                match $e {
                    Some(v) => v,
                    None => break 'file,
                }
            };
        }
        let mut string = |start: usize, n: usize, toks: &mut Vec<Tok>, kind: u8| -> bool {
            match bytes.get(start..start + n) {
                Some(b) => {
                    let k = intern(&mut names, &mut strs, b);
                    toks.push(Tok { tag: kind, n: k as f64 });
                    true
                }
                None => false,
            }
        };
        match tag {
            0x02 => {
                let v = *or_stop!(bytes.get(at));
                toks.push(Tok { tag: I, n: v as f64 });
                at += 1;
            }
            0x03 => {
                let v = or_stop!(bytes.get(at..at + 2)).try_into().unwrap();
                toks.push(Tok { tag: I, n: i16::from_le_bytes(v) as f64 });
                at += 2;
            }
            0x04 | 0x15 => {
                toks.push(Tok { tag: I, n: or_stop!(whole(at)) });
                at += size;
            }
            0x05 => {
                let v = or_stop!(bytes.get(at..at + 4)).try_into().unwrap();
                toks.push(Tok { tag: D, n: f32::from_le_bytes(v) as f64 });
                at += 4;
            }
            0x06 => {
                toks.push(Tok { tag: D, n: or_stop!(f64_at(at)) });
                at += 8;
            }
            0x07 | 0x0d | 0x0e => {
                let n = *or_stop!(bytes.get(at)) as usize;
                let kind = match tag {
                    0x07 => S,
                    0x0d => ID,
                    _ => SUB,
                };
                if !string(at + 1, n, &mut toks, kind) {
                    break 'file;
                }
                at += 1 + n;
            }
            0x08 => {
                let n = u16::from_le_bytes(or_stop!(bytes.get(at..at + 2)).try_into().unwrap()) as usize;
                if !string(at + 2, n, &mut toks, S) {
                    break 'file;
                }
                at += 2 + n;
            }
            0x09 | 0x12 => {
                let n = u32::from_le_bytes(or_stop!(bytes.get(at..at + 4)).try_into().unwrap()) as usize;
                if !string(at + 4, n, &mut toks, S) {
                    break 'file;
                }
                at += 4 + n;
            }
            0x0a => toks.push(Tok { tag: B, n: 1.0 }),
            0x0b => toks.push(Tok { tag: B, n: 0.0 }),
            0x0c => {
                toks.push(Tok { tag: P, n: or_stop!(whole(at)) });
                at += size;
            }
            0x0f => toks.push(Tok { tag: OPEN, n: 0.0 }),
            0x10 => toks.push(Tok { tag: CLOSE, n: 0.0 }),
            0x11 => {
                let to = toks.len() as u32;
                runs.push((from, to));
                from = to;
            }
            0x13 | 0x14 => {
                let x = or_stop!(f64_at(at));
                let y = or_stop!(f64_at(at + 8));
                let z = or_stop!(f64_at(at + 16));
                toks.push(Tok { tag: VEC3, n: vecs.len() as f64 });
                vecs.push([x, y, z]);
                at += 24;
            }
            0x16 => {
                let x = or_stop!(f64_at(at));
                let y = or_stop!(f64_at(at + 8));
                toks.push(Tok { tag: VEC2, n: vecs.len() as f64 });
                vecs.push([x, y, 0.0]);
                at += 16;
            }
            // A tag this doesn't know: stop with what is read.
            _ => break 'file,
        }
    }
    toks.truncate(from as usize);
    let s_ref = intern(&mut names, &mut strs, b"ref");
    let s_nubs = intern(&mut names, &mut strs, b"nubs");
    let s_nurbs = intern(&mut names, &mut strs, b"nurbs");
    let s_helix_curve = intern(&mut names, &mut strs, b"helix_int_cur");
    let s_helix_line = intern(&mut names, &mut strs, b"helix_spl_line");
    let s_extruded = intern(&mut names, &mut strs, b"cyl_spl_sur");
    let s_intcurve = intern(&mut names, &mut strs, b"intcurve");
    let mut sab = Sab {
        toks,
        strs,
        vecs,
        recs: Vec::new(),
        names,
        s_ref,
        s_nubs,
        s_nurbs,
        s_helix_curve,
        s_helix_line,
        s_extruded,
        s_intcurve,
        body: Vec::new(),
        history: None,
        splines: Splines::new(),
        walking: None,
        file: kept::name_file(),
    };
    sab.recs = sab.with_subtypes(&runs);
    sab.body = vec![0; sab.recs.len()];
    sab.history = sab.read_history();
    Some(sab)
}

impl Sab {
    fn is_str(&self, t: Tok, s: u32) -> bool {
        matches!(t.tag, S | ID | SUB) && t.n as u32 == s
    }
    fn is_id(&self, t: Tok, s: u32) -> bool {
        t.tag == ID && t.n as u32 == s
    }
    fn name(&self, s: &[u8]) -> Option<u32> {
        self.names.get(s).copied()
    }

    /// withSubtypes.
    fn with_subtypes(&self, runs: &[(u32, u32)]) -> Vec<Toks> {
        // Every sub-type that isn't itself a reference, nested ones
        // included, in the order they start: its record and where.
        let mut subtypes: Vec<(usize, usize)> = Vec::new();
        for (r, &(a, b)) in runs.iter().enumerate() {
            for k in a..b {
                if self.toks[k as usize].tag != OPEN {
                    continue;
                }
                if k + 1 < b && self.is_id(self.toks[(k + 1) as usize], self.s_ref) {
                    continue;
                }
                subtypes.push((r, (k - a) as usize));
            }
        }
        let mut ends: Vec<Option<usize>> = vec![None; subtypes.len()];
        let mut out = Vec::with_capacity(runs.len());
        for &(a, b) in runs {
            let tokens: Vec<u32> = (a..b).collect();
            if !self.has_ref(&tokens) {
                out.push(Toks::Run(a, b));
                continue;
            }
            let expanded = self.expand(&tokens, 0, runs, &subtypes, &mut ends);
            out.push(Toks::List(expanded));
        }
        out
    }

    fn has_ref(&self, tokens: &[u32]) -> bool {
        (0..tokens.len()).any(|k| self.toks[tokens[k] as usize].tag == OPEN && k + 1 < tokens.len() && self.is_str(self.toks[tokens[k + 1] as usize], self.s_ref))
    }

    fn closing(&self, tokens: &[u32], from: usize) -> usize {
        let mut depth = 0i64;
        for k in from..tokens.len() {
            let tag = self.toks[tokens[k] as usize].tag;
            if tag == OPEN {
                depth += 1;
            } else if tag == CLOSE {
                depth -= 1;
                if depth == 0 {
                    return k;
                }
            }
        }
        tokens.len().wrapping_sub(1)
    }

    fn expand(&self, tokens: &[u32], depth: usize, runs: &[(u32, u32)], subtypes: &[(usize, usize)], ends: &mut Vec<Option<usize>>) -> Vec<u32> {
        if depth > 8 || !self.has_ref(tokens) {
            return tokens.to_vec();
        }
        let mut out = Vec::with_capacity(tokens.len());
        let mut k = 0;
        while k < tokens.len() {
            let t = self.toks[tokens[k] as usize];
            if t.tag == OPEN && k + 1 < tokens.len() && self.is_id(self.toks[tokens[k + 1] as usize], self.s_ref) {
                // subtypes[tokens[k + 2]?.[1]]
                let target = tokens.get(k + 2).map(|&i| self.toks[i as usize]).and_then(|v| {
                    if matches!(v.tag, I | D | P) && v.n >= 0.0 && v.n.fract() == 0.0 && (v.n as usize) < subtypes.len() {
                        Some(v.n as usize)
                    } else {
                        None
                    }
                });
                if let Some(s) = target {
                    let (r, from) = subtypes[s];
                    let (a, b) = runs[r];
                    let own: Vec<u32> = (a..b).collect();
                    if ends[s].is_none() {
                        ends[s] = Some(self.closing(&own, from));
                    }
                    let to = ends[s].unwrap();
                    let slice = &own[from..(to + 1).min(own.len())];
                    let inner = self.expand(slice, depth + 1, runs, subtypes, ends);
                    out.extend_from_slice(&inner);
                }
                k = self.closing(tokens, k);
                k = k.wrapping_add(1);
                continue;
            }
            out.push(tokens[k]);
            k += 1;
        }
        out
    }

    // ---------- the history (fusion_history.js readHistory) ----------

    fn read_history(&self) -> Option<History> {
        let s_stream = self.name(b"history_stream")?;
        let start = (0..self.recs.len()).find(|&r| {
            let t = &self.recs[r];
            (0..t.len()).any(|k| self.is_id(self.toks[t.at(k) as usize], s_stream))
        })?;
        let s_delta = self.name(b"delta_state");
        let mut stop = start + 1;
        while stop < self.recs.len() {
            let t = &self.recs[stop];
            if t.len() > 0 && s_delta.is_some_and(|d| self.is_id(self.toks[t.at(0) as usize], d)) {
                stop += 1;
            } else {
                break;
            }
        }
        let header = stop - start;
        let mut states: Vec<State> = Vec::new();
        for at in start + 1..stop {
            let t = &self.recs[at];
            let number = if t.len() > 1 {
                let v = self.toks[t.at(1) as usize];
                if matches!(v.tag, I | D | P) && v.n.is_finite() {
                    Some(v.n)
                } else {
                    None
                }
            } else {
                None
            };
            let mut bulletins = Vec::new();
            let mut k = 12;
            while k + 2 < t.len() {
                let (a, b, c) = (self.toks[t.at(k) as usize], self.toks[t.at(k + 1) as usize], self.toks[t.at(k + 2) as usize]);
                if a.tag == I && b.tag == P && c.tag == P {
                    bulletins.push((b.n, c.n));
                    k += 2;
                }
                k += 1;
            }
            if let Some(number) = number {
                states.push(State { number, bulletins });
            }
        }
        // Array.prototype.sort is stable.
        states.sort_by(|a, b| a.number.partial_cmp(&b.number).unwrap_or(std::cmp::Ordering::Equal));
        let count = self.recs.len() - header;
        // The first old copy shares its record with the marker that ends
        // the history; anything before its name is dropped.
        let mut start_from = 0;
        if let Some(st) = self.recs.get(start + header) {
            for k in 1..st.len() {
                if self.toks[st.at(k) as usize].tag == ID && self.toks[st.at(k - 1) as usize].tag == ID {
                    start_from = k;
                    break;
                }
            }
        }
        // What modelAt works out the same for every state.
        let mut owner = vec![-1i64; count];
        let mut made: HashMap<i64, f64> = HashMap::new();
        let mut removed: HashMap<i64, f64> = HashMap::new();
        let mut backups: HashMap<i64, Vec<(f64, i64)>> = HashMap::new();
        for state in &states {
            for &(older, newer) in &state.bulletins {
                if older >= 0.0 && newer >= 0.0 {
                    if (older as usize) < count {
                        // An Int32Array keeps the whole number.
                        owner[older as usize] = (newer as i64 as i32) as i64;
                    }
                    backups.entry(newer as i64).or_default().push((state.number, older as i64));
                } else if newer >= 0.0 {
                    made.insert(newer as i64, state.number);
                } else if older >= 0.0 {
                    removed.insert(older as i64, state.number);
                }
            }
        }
        Some(History { start, header, states: states.iter().map(|s| s.number).collect(), count, start_from, owner, made, removed, backups })
    }

    /// The design's bodies (readBrepBodies) or, with a history, the model's
    /// at state `number` (readBrepHistory's `at`).
    pub fn bodies(&mut self, number: Option<f64>) -> R<Vec<Option<Body>>> {
        self.walk(number, false)?;
        while self.mesh_one() {}
        self.finish()
    }

    /// Where the bodies are among the records: the design's as saved, or the
    /// model's at state `number`, and then the finished ones too.
    fn body_indices(&mut self, number: Option<f64>) -> R<(Vec<usize>, Option<Vec<usize>>)> {
        Ok(match number {
            None => {
                let end = (0..self.recs.len()).find(|&r| self.type_of(&Rec::Real(r, 0)).windows(7).any(|w| w == b"History")).unwrap_or(self.recs.len());
                ((0..end).filter(|&r| self.is_body(r)).collect(), None)
            }
            Some(number) => {
                let h = self.history.as_ref().ok_or(Thrown)?;
                let start = h.start;
                let count = h.count;
                let finished: Vec<usize> = (0..start).filter(|&r| self.is_body(r)).collect();
                let mut bodies = Vec::new();
                for k in 0..count {
                    let rec = self.model_rec(number, k);
                    let is_body = match rec {
                        Rec::Gone => false,
                        Rec::Real(r, 0) => self.is_body(r),
                        Rec::Real(..) => self.type_of(&rec) == b"body",
                    };
                    if is_body {
                        bodies.push(k);
                    }
                }
                bodies.sort_by_key(|&k| ((k < start) as i32, k));
                (bodies, Some(finished))
            }
        })
    }

    /// Finds the bodies and their faces, all but the meshing: how many faces
    /// are left to mesh. They are meshed by mesh_one(), or handed out by
    /// lend() and brought back by take() or give_back(); then finish() puts
    /// the bodies together. `spare` is for a state meshed ahead, in case it
    /// is asked for: only its faces matter, as long as there is room for them.
    pub fn walk(&mut self, number: Option<f64>, spare: bool) -> R<usize> {
        self.walking = None;
        let (indices, finished) = self.body_indices(number)?;
        let view = View { number };
        kept::turn();
        let mut jobs = Vec::new();
        let mut bodies = Vec::with_capacity(indices.len());
        for &index in &indices {
            let mut body = self.body_of(&view, index as f64, &mut jobs)?;
            if let Some(b) = body.as_mut() {
                b.finished = match finished.as_ref() {
                    Some(f) => f.iter().position(|&x| x == index).map(|x| x as f64).unwrap_or(-1.0),
                    None => self.key_of(index),
                };
            }
            bodies.push(body);
        }
        let count = jobs.len();
        self.walking = Some(Walk { bodies, made: vec![None; count], jobs, next: 0, end: count, keep: number.is_some(), spare });
        Ok(count)
    }

    /// Meshes the next face that nobody has: false when there is none.
    pub fn mesh_one(&mut self) -> bool {
        let Some(w) = self.walking.as_mut() else { return false };
        while w.next < w.end {
            w.next += 1;
            if let Some(job) = w.jobs[w.next - 1].take() {
                w.done(w.next - 1, job.mesh(&mut self.splines).unwrap_or(None), job.key);
                if w.spare && kept::full() {
                    w.end = w.next;
                }
                return true;
            }
        }
        false
    }

    /// Writes out faces for someone else to mesh, from the last one back,
    /// till they are about `weight` of work: the first one's number and how
    /// many they are. None are left when that is 0.
    pub fn lend(&mut self, weight: usize, out: &mut Vec<u8>) -> (usize, usize) {
        let Some(w) = self.walking.as_mut() else { return (0, 0) };
        let to = w.end;
        let mut total = 0;
        while w.end > w.next && total < weight {
            w.end -= 1;
            total += w.jobs[w.end].as_ref().map_or(0, Job::weight);
        }
        let mut words = Vec::new();
        w.jobs[w.end..to].iter().flatten().for_each(|job| job.write(&mut words));
        out.extend(words.iter().flat_map(|x| x.to_le_bytes()));
        (w.end, to - w.end)
    }

    /// Takes the answer to faces lent. Any that didn't come back whole are
    /// meshed here.
    pub fn take(&mut self, first: usize, count: usize, answer: &[u8]) {
        let Some(w) = self.walking.as_mut() else { return };
        let mut faces = jobs::read_answer(answer, count).unwrap_or_default().into_iter();
        for k in first..(first + count).min(w.jobs.len()) {
            let face = faces.next().flatten();
            let Some(job) = w.jobs[k].take() else { continue };
            let face = face.unwrap_or_else(|| job.mesh(&mut self.splines).unwrap_or(None));
            w.done(k, face, job.key);
        }
    }

    /// About how much work is left that isn't lent (see Job::weight).
    pub fn left(&self) -> usize {
        self.walking.as_ref().map_or(0, |w| w.jobs[w.next..w.end].iter().flatten().map(Job::weight).sum())
    }

    /// The bodies, once every face is meshed.
    pub fn finish(&mut self) -> R<Vec<Option<Body>>> {
        let w = self.walking.take().ok_or(Thrown)?;
        w.bodies.into_iter().map(|body| body.map(|b| b.finish(&w.made)).transpose()).collect()
    }

    /// Two numbers that stand for all that the bodies being meshed are made
    /// from but their numbers, which another file with the same ones has too.
    pub fn likeness(&self) -> [u64; 2] {
        let Some(w) = self.walking.as_ref() else { return [0; 2] };
        let mut words: Vec<u64> = Vec::new();
        for body in &w.bodies {
            let Some(b) = body else {
                words.push(0);
                continue;
            };
            words.extend([1, b.slots.len() as u64, b.edges.len() as u64]);
            jobs::write_move(&b.mv, &mut words);
            for slot in &b.slots {
                match slot {
                    Slot::Done(_) => words.push(0),
                    Slot::Job(k) => {
                        words.push(1);
                        if let Some(job) = &w.jobs[*k] {
                            job.write_alike(&mut words);
                        }
                    }
                }
            }
            for points in &b.edges {
                words.push(points.len() as u64);
                words.extend(points.iter().flatten().map(|x| x.to_bits()));
            }
            for material in &b.materials {
                let text = material.as_deref().unwrap_or_default();
                words.push(text.len() as u64);
                words.extend(text.iter().map(|&c| c as u64));
            }
        }
        [0x9e37_79b9_7f4a_7c15, 0xc2b2_ae3d_27d4_eb4f].map(|seed| {
            let mixed = words.iter().fold(seed, |sum: u64, &word| {
                let x = (sum ^ word).wrapping_mul(seed);
                x ^ (x >> 29)
            });
            mixed ^ words.len() as u64
        })
    }

    /// The numbers that the bodies being meshed are known by.
    pub fn numbers(&self) -> Vec<f64> {
        self.walking.as_ref().map_or(Vec::new(), |w| w.bodies.iter().map(|body| body.as_ref().map_or(f64::NAN, |b| b.finished)).collect())
    }

    /// Forgets the state being meshed, but not the faces it has so far.
    pub fn leave(&mut self) {
        self.walking = None;
    }

    pub fn states(&self) -> Option<&[f64]> {
        self.history.as_ref().map(|h| &h.states[..])
    }

    /// The number that the design knows a body by: the first whole number in
    /// its record, near the start. NaN when there is none.
    fn key_of(&self, r: usize) -> f64 {
        let st = &self.recs[r];
        (0..st.len().min(6)).map(|k| &self.toks[st.at(k) as usize]).find(|t| t.tag == I).map_or(f64::NAN, |t| t.n)
    }

    fn is_body(&mut self, r: usize) -> bool {
        if self.body[r] == 0 {
            self.body[r] = if self.type_of(&Rec::Real(r, 0)) == b"body" { 2 } else { 1 };
        }
        self.body[r] == 2
    }

    // ---------- records as a state left them (modelAt) ----------

    /// The model's record for entity `k` (0 <= k < count) at `number`.
    fn model_rec(&self, number: f64, k: usize) -> Rec {
        let h = self.history.as_ref().unwrap();
        if h.owner[k] >= 0 || !h.alive(k as i64, number) {
            return Rec::Gone;
        }
        let content = h.content_of(k as i64, number);
        // recordOf
        if (content as usize) < h.start {
            return Rec::Real(content as usize, 0);
        }
        let r = content as usize + h.header;
        if r >= self.recs.len() {
            return Rec::Gone;
        }
        Rec::Real(r, if content as usize == h.start { h.start_from } else { 0 })
    }

    /// records[x]: None for undefined.
    fn rec(&self, view: &View, x: Option<f64>) -> Option<Rec> {
        let x = x?;
        if !(x >= 0.0) || x.fract() != 0.0 {
            return None;
        }
        let k = x as usize;
        match view.number {
            None => (k < self.recs.len()).then_some(Rec::Real(k, 0)),
            Some(number) => {
                let h = self.history.as_ref().unwrap();
                (k < h.count).then(|| self.model_rec(number, k))
            }
        }
    }

    /// records[x] about to be read from: undefined throws.
    fn need(&self, view: &View, x: Option<f64>) -> R<Rec> {
        self.rec(view, x).ok_or(Thrown)
    }

    /// The record's i-th token (counting from where it starts).
    fn tok(&self, rec: &Rec, k: usize) -> Option<(Tok, u32)> {
        match rec {
            Rec::Gone => {
                if k == 0 {
                    Some((Tok { tag: ID, n: -1.0 }, u32::MAX))
                } else {
                    None
                }
            }
            Rec::Real(r, from) => {
                let t = &self.recs[*r];
                let at = from + k;
                (at < t.len()).then(|| {
                    let i = t.at(at);
                    (self.toks[i as usize], i)
                })
            }
        }
    }

    fn rec_len(&self, rec: &Rec) -> usize {
        match rec {
            Rec::Gone => 1,
            Rec::Real(r, from) => self.recs[*r].len() - from,
        }
    }

    /// A pointer's value as the state left it.
    fn pointer(&self, view: &View, v: f64) -> f64 {
        match view.number {
            None => v,
            Some(number) => {
                let h = self.history.as_ref().unwrap();
                if v < 0.0 || v >= h.count as f64 {
                    return v;
                }
                let e = h.entity_of(v as i64);
                if h.alive(e, number) {
                    e as f64
                } else {
                    -1.0
                }
            }
        }
    }

    /// typeOf: its sub-type names, then its name, as "ellipse-curve".
    fn type_of(&self, rec: &Rec) -> Vec<u8> {
        if let Rec::Gone = rec {
            return b"gone".to_vec();
        }
        let mut out = Vec::new();
        for k in 0..self.rec_len(rec) {
            let (t, _) = self.tok(rec, k).unwrap();
            if t.tag == SUB {
                out.extend_from_slice(&self.strs[t.n as usize]);
                out.push(b'-');
            } else if t.tag == ID {
                out.extend_from_slice(&self.strs[t.n as usize]);
                return out;
            }
        }
        out
    }

    /// values(record, kind), up to its first sub-type: numbers.
    fn values(&self, view: &View, rec: &Rec, kind: u8) -> Vec<f64> {
        let mut out = Vec::new();
        for k in 0..self.rec_len(rec) {
            let (t, _) = self.tok(rec, k).unwrap();
            if t.tag == OPEN {
                break;
            }
            if t.tag == kind {
                out.push(if kind == P { self.pointer(view, t.n) } else { t.n });
            }
        }
        out
    }

    /// values(record, '3').
    fn vectors(&self, rec: &Rec) -> Vec<V3> {
        let mut out = Vec::new();
        for k in 0..self.rec_len(rec) {
            let (t, _) = self.tok(rec, k).unwrap();
            if t.tag == OPEN {
                break;
            }
            if t.tag == VEC3 {
                out.push(self.vecs[t.n as usize]);
            }
        }
        out
    }

    /// values(record, 'b')[0] === true.
    fn first_true(&self, rec: &Rec) -> bool {
        for k in 0..self.rec_len(rec) {
            let (t, _) = self.tok(rec, k).unwrap();
            if t.tag == OPEN {
                break;
            }
            if t.tag == B {
                return t.n == 1.0;
            }
        }
        false
    }

    /// A token's value as Number() makes it, for a reader taking values in
    /// turn (readSpline's next()): Err past the end.
    fn number_at(&self, rec: &Rec, k: usize) -> R<f64> {
        let (t, _) = self.tok(rec, k).ok_or(Thrown)?;
        Ok(match t.tag {
            P | I | D => t.n,
            B => t.n,
            _ => f64::NAN,
        })
    }

    // ---------- curves ----------

    /// readSpline.
    fn read_spline(&self, rec: &Rec, at: usize) -> R<SplineCurve> {
        let (first, _) = self.tok(rec, at).ok_or(Thrown)?;
        let rational = self.is_str(first, self.s_nurbs);
        let mut k = at + 1;
        let mut next = || -> R<f64> {
            let v = self.number_at(rec, k);
            k += 1;
            v
        };
        let degree = next()?;
        next()?;
        let distinct = next()?;
        let mut knots = Vec::new();
        let mut n = 0.0;
        while n < distinct {
            let knot = next()?;
            let mut times = next()?;
            if n == 0.0 || n == distinct - 1.0 {
                times += 1.0;
            }
            let mut m = 0.0;
            while m < times {
                knots.push(knot);
                m += 1.0;
            }
            n += 1.0;
        }
        let count = knots.len() as f64 - degree - 1.0;
        let mut points = Vec::new();
        let mut weights = Vec::new();
        let mut n = 0.0;
        while n < count {
            points.push([next()?, next()?, next()?]);
            weights.push(if rational { next()? } else { 1.0 });
            n += 1.0;
        }
        Ok(SplineCurve { degree, knots, points, weights })
    }

    /// curveOf: None for a line (or anything else it doesn't read).
    fn curve_of(&self, rec: &Rec) -> R<Option<Curve>> {
        let ty = self.type_of(rec);
        if ty == b"ellipse-curve" {
            let v = self.vectors(rec);
            let centre = need(v.first().copied())?;
            let normal = need(v.get(1).copied())?;
            let major = need(v.get(2).copied())?;
            let ratio = self.values(&View { number: None }, rec, D).first().copied().unwrap_or(1.0);
            let minor = scale3(cross3(unit3(normal), major), ratio);
            return Ok(Some(Curve::Ellipse { centre, major, minor }));
        }
        if ty == b"intcurve-curve" {
            if let Some(helix) = self.read_helix(rec, self.s_helix_curve) {
                return Ok(Some(Curve::Helix(helix.curve)));
            }
            let at = (0..self.rec_len(rec)).find(|&k| {
                let (t, _) = self.tok(rec, k).unwrap();
                t.tag == ID && (t.n as u32 == self.s_nubs || t.n as u32 == self.s_nurbs)
            });
            let Some(at) = at else { return Ok(None) };
            return Ok(Some(Curve::Spline(self.read_spline(rec, at)?)));
        }
        Ok(None)
    }

    /// A record whose definition is the helix sub-type `name`: a curve
    /// ("helix_int_cur") or the surface a straight line makes carried along
    /// one ("helix_spl_line"). Both are written as their ranges, then the
    /// helix's centre, major and minor radius vectors, pitch vector, taper
    /// and axis; the surface then has its line's direction, in radii away
    /// from the axis, in radii round it and in centimetres along it.
    fn read_helix(&self, rec: &Rec, name: u32) -> Option<HelixDefinition> {
        let len = self.rec_len(rec);
        let start = (0..len).find(|&k| self.tok(rec, k).unwrap().0.tag == OPEN)?;
        if !self.is_id(self.tok(rec, start + 1)?.0, name) {
            return None;
        }
        let mut vectors: Vec<V3> = Vec::new();
        let mut range = Vec::new();
        let mut taper = 0.0;
        for k in start + 1..len {
            let (t, _) = self.tok(rec, k).unwrap();
            match t.tag {
                OPEN | CLOSE => break,
                VEC3 => vectors.push(self.vecs[t.n as usize]),
                D if vectors.is_empty() => range.push(t.n),
                D if vectors.len() == 4 => taper = t.n,
                _ => {}
            }
        }
        let &[centre, major, minor, pitch, raw_axis, ..] = &vectors[..] else { return None };
        let axis = unit3(raw_axis);
        // Round, and rising along its axis: anything else isn't known here.
        let (a, b) = (length3(major), length3(minor));
        let rise = dot3(pitch, axis);
        if !(a > 1e-9 && (a - b).abs() < a * 1e-6 && dot3(major, minor).abs() < a * a * 1e-6) {
            return None;
        }
        if !(rise.abs() > 1e-9 && length3(sub3(pitch, scale3(axis, rise))) < rise.abs() * 1e-6) {
            return None;
        }
        Some(HelixDefinition { curve: Helix { centre, major, minor, pitch, axis, taper }, line: vectors.get(5).copied(), range })
    }

    // ---------- surfaces ----------

    /// The surface a straight line makes carried along a helix (a thread's
    /// flank), where the line runs straight out from or along the axis.
    fn helix_surface(&self, rec: &Rec) -> Option<Recipe> {
        let HelixDefinition { curve: helix, line, range } = self.read_helix(rec, self.s_helix_line)?;
        let [out, round, along] = line?;
        if round.abs() > 1e-6 || !(out.abs() > 1e-9 || along.abs() > 1e-9) {
            return None;
        }
        let middle = match range[..] {
            [from, to, ..] => (from + to) / 2.0,
            _ => 0.0,
        };
        Some(Recipe::Helix(helix, out, along, middle))
    }

    /// readSplineSurface: the numbers kernels.spline() was given.
    fn read_spline_surface(&self, rec: &Rec, at: usize) -> R<Vec<f64>> {
        let (first, _) = self.tok(rec, at).ok_or(Thrown)?;
        let rational = self.is_str(first, self.s_nurbs);
        let mut k = at + 1;
        let mut next = || -> R<f64> {
            let v = self.number_at(rec, k);
            k += 1;
            v
        };
        let du = next()?;
        let dv = next()?;
        // How each way closes and where it pinches. A rational surface ("nurbs")
        // says first which way its weights vary, which puts everything after
        // it one along; its first knot shows whether it does.
        let first_knot = self.tok(rec, at + 9).is_some_and(|(t, _)| t.tag == D);
        for _ in 0..if rational && !first_knot { 5 } else { 4 } {
            next()?;
        }
        let nu = next()?;
        let nv = next()?;
        let mut knots_of = |count: f64| -> R<Vec<f64>> {
            let mut knots = Vec::new();
            let mut n = 0.0;
            while n < count {
                let knot = next()?;
                let mut times = next()?;
                if n == 0.0 || n == count - 1.0 {
                    times += 1.0;
                }
                let mut m = 0.0;
                while m < times {
                    knots.push(knot);
                    m += 1.0;
                }
                n += 1.0;
            }
            Ok(knots)
        };
        let ku = knots_of(nu)?;
        let kv = knots_of(nv)?;
        let cu = ku.len() as f64 - du - 1.0;
        let cv = kv.len() as f64 - dv - 1.0;
        // Array.from({ length: cu }): ToLength.
        let columns = if cu.is_nan() || cu <= 0.0 { 0 } else { cu.min(1e9).floor() as usize };
        let mut grid: Vec<Vec<[f64; 4]>> = vec![Vec::new(); columns];
        let mut j = 0.0;
        while j < cv {
            let mut i = 0.0;
            while i < cu {
                let p = [next()?, next()?, next()?];
                let w = if rational { next()? } else { 1.0 };
                // points[i][j] = { p, w }: row j of column i, set in order.
                let column = &mut grid[i as usize];
                let jj = j as usize;
                if column.len() <= jj {
                    column.resize(jj + 1, [f64::NAN; 4]);
                }
                column[jj] = [p[0], p[1], p[2], w];
                i += 1.0;
            }
            j += 1.0;
        }
        // kernels.spline's numbers.
        let rows = grid.iter().map(|c| c.len()).max().unwrap_or(0);
        let mut numbers = vec![du, dv, ku.len() as f64];
        numbers.extend_from_slice(&ku);
        numbers.push(kv.len() as f64);
        numbers.extend_from_slice(&kv);
        numbers.push(columns as f64);
        numbers.push(rows as f64);
        for column in &grid {
            for j in 0..rows {
                match column.get(j) {
                    Some(c) => numbers.extend_from_slice(&[c[0], c[1], c[2], c[3], 1.0]),
                    None => numbers.extend_from_slice(&[0.0; 5]),
                }
            }
        }
        Ok(numbers)
    }

    /// splineSurfaceFor: the first "nubs"/"nurbs" surface written directly
    /// inside the record's definition.
    fn spline_surface_for(&self, rec: &Rec) -> Recipe {
        let len = self.rec_len(rec);
        let Some(start) = (0..len).find(|&k| self.tok(rec, k).unwrap().0.tag == OPEN) else { return Recipe::None };
        let mut depth = 0i64;
        for k in start..len {
            let (t, name) = self.tok(rec, k).unwrap();
            if t.tag == OPEN {
                depth += 1;
            } else if t.tag == CLOSE {
                depth -= 1;
            } else if depth == 1 && t.tag == ID && (t.n as u32 == self.s_nubs || t.n as u32 == self.s_nurbs) && self.tok(rec, k + 4).is_some_and(|(x, _)| x.tag == I) {
                return self.read_spline_surface(rec, k).map_or(Recipe::None, |numbers| Recipe::Spline(name, numbers, false));
            }
        }
        // Not written out as a spline, but an extruded curve makes one.
        match self.tok(rec, start + 1) {
            Some((kind, name)) if self.is_id(kind, self.s_extruded) => {
                self.read_extruded(rec, start).map_or(Recipe::None, |numbers| Recipe::Spline(name, numbers, true))
            }
            _ => Recipe::None,
        }
    }

    /// The surface a B-spline curve makes extruded along a direction
    /// ("cyl_spl_sur"), as the B-spline surface it is: the curve's own
    /// spline in u, straight in v. It is written as the curve, its range,
    /// the direction, a point, then the surface's ranges in u and v.
    fn read_extruded(&self, rec: &Rec, start: usize) -> Option<Vec<f64>> {
        let mut depth = 0i64;
        let mut curve = None;
        let mut spline = None;
        let mut direction = None;
        let mut range = Vec::new();
        for k in start..self.rec_len(rec) {
            let (t, _) = self.tok(rec, k).unwrap();
            match t.tag {
                OPEN => depth += 1,
                CLOSE => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                }
                ID if depth == 1 && curve.is_none() && k > start + 1 => curve = Some(t.n as u32),
                ID if depth == 2 && spline.is_none() && (t.n as u32 == self.s_nubs || t.n as u32 == self.s_nurbs) => spline = Some(k),
                VEC3 if depth == 1 && direction.is_none() => direction = Some(self.vecs[t.n as usize]),
                D if depth == 1 && direction.is_some() => range.push(t.n),
                _ => {}
            }
        }
        if curve != Some(self.s_intcurve) {
            return None;
        }
        let &[_, _, from, to, ..] = &range[..] else { return None };
        let direction = direction?;
        if !(to > from) {
            return None;
        }
        let s = self.read_spline(rec, spline?).ok()?;
        let mut numbers = vec![s.degree, 1.0, s.knots.len() as f64];
        numbers.extend_from_slice(&s.knots);
        numbers.extend_from_slice(&[4.0, from, from, to, to, s.points.len() as f64, 2.0]);
        for (&p, &w) in s.points.iter().zip(&s.weights) {
            for v in [from, to] {
                let q = add3(p, scale3(direction, v));
                numbers.extend_from_slice(&[q[0], q[1], q[2], w, 1.0]);
            }
        }
        Some(numbers)
    }

    /// surfaceOf.
    fn surface_of(&self, view: &View, rec: &Rec) -> R<Recipe> {
        let ty = self.type_of(rec);
        let vectors = self.vectors(rec);
        let numbers = self.values(view, rec, D);
        let v = |k: usize| vectors.get(k).copied();
        let d = |k: usize| numbers.get(k).copied();
        Ok(match &ty[..] {
            b"plane-surface" => Recipe::Plane(v(0), v(1), v(2)),
            b"cone-surface" => Recipe::Cone(v(0), v(1), v(2), d(1).unwrap_or(0.0), d(2).unwrap_or(1.0)),
            b"sphere-surface" => Recipe::Sphere(v(0), d(0).unwrap_or(f64::NAN), v(1), v(2)),
            b"torus-surface" => Recipe::Torus(v(0), v(1), v(2), d(0).unwrap_or(f64::NAN), d(1).unwrap_or(f64::NAN)),
            b"spline-surface" => self.helix_surface(rec).unwrap_or_else(|| self.spline_surface_for(rec)),
            _ => Recipe::None,
        })
    }

    // ---------- faces ----------

    /// Where an edge starts and ends, and the run of its curve between: None
    /// without a curve, or on one that curve_of doesn't read.
    fn edge_run(&self, view: &View, edge: &Rec) -> R<Option<EdgeRun>> {
        let ptrs = self.values(view, edge, P);
        let ds = self.values(view, edge, D);
        let start_param = ds.first().copied().unwrap_or(0.0);
        let end_param = ds.get(1).copied().unwrap_or(0.0);
        let reversed = self.first_true(edge);
        let position = |vertex: Option<f64>| -> R<Option<V3>> {
            let v = self.need(view, vertex)?;
            let point = self.rec(view, self.values(view, &v, P).get(3).copied());
            Ok(match point {
                None => None,
                Some(p) => self.vectors(&p).first().copied(),
            })
        };
        let start = position(ptrs.get(2).copied())?;
        let end = position(ptrs.get(3).copied())?;
        let (Some(start), Some(end)) = (start, end) else { return Ok(None) };
        let curve = match ptrs.get(5) {
            Some(&c) if c >= 0.0 => self.curve_of(&self.need(view, Some(c))?)?,
            _ => None,
        };
        let Some(curve) = curve else { return Ok(Some((start, end, None))) };
        let size = jmax(distance3(start, end), 1e-3);
        let mut from = start_param;
        let mut to = end_param;
        // (Past its ends a spline stays where it stops, which can look like it.)
        let within = |t: f64| match &curve {
            Curve::Spline(s) => s.within(t),
            _ => true,
        };
        let forwards = within(start_param) && within(end_param);
        let backwards = within(-start_param) && within(-end_param);
        let known = forwards || backwards;
        let fits = |a: f64, b: f64| -> R<bool> {
            Ok((!known || (within(a) && within(b))) && distance3(curve.at(a)?, start) < size * 0.05 + 1e-4 && distance3(curve.at(b)?, end) < size * 0.05 + 1e-4)
        };
        // One that runs against its curve has its place on it negated. (A whole
        // or a half circle has the same ends either way round.)
        let straight = fits(from, to)? && !(reversed && fits(-start_param, -end_param)?);
        if !straight && ((backwards && !forwards) || fits(-start_param, -end_param)?) {
            from = -start_param;
            to = -end_param;
        } else if reversed && !straight && fits(end_param, start_param)? {
            from = end_param;
            to = start_param;
        }
        if from == to && distance3(start, end) < 1e-9 {
            to = from + TWO_PI;
        }
        Ok(Some((start, end, Some((curve, from, to)))))
    }

    /// edgePoints.
    fn edge_points(&self, view: &View, edge: &Rec) -> R<Vec<V3>> {
        let Some((start, end, run)) = self.edge_run(view, edge)? else { return Ok(Vec::new()) };
        let Some((curve, from, to)) = run else { return Ok(vec![start, end]) };
        let pieces = curve.pieces(from, to);
        let mut out = vec![start];
        let mut n = 1.0;
        while n < pieces {
            out.push(curve.at(from + ((to - from) * n) / pieces)?);
            n += 1.0;
        }
        out.push(end);
        Ok(out)
    }

    /// faceLoops.
    fn face_loops(&self, view: &View, face: &Rec, edges: &mut EdgeCache) -> R<Vec<Vec<V3>>> {
        let mut loops = Vec::new();
        let mut lp = self.values(view, face, P).get(3).copied();
        let mut guard = 0;
        while lp.is_some_and(|x| x >= 0.0) && {
            guard += 1;
            guard - 1 < 10000
        } {
            let loop_rec = self.need(view, lp)?;
            let first = self.values(view, &loop_rec, P).get(3).copied();
            let mut ring: Vec<V3> = Vec::new();
            let mut coedge = first;
            let mut steps = 0;
            while coedge.is_some_and(|x| x >= 0.0) && {
                steps += 1;
                steps - 1 < 100000
            } {
                let co = self.need(view, coedge)?;
                let cp = self.values(view, &co, P);
                let edge_index = cp.get(5).copied();
                let key = edge_index.map(|x| (x + 0.0).to_bits());
                let cached = key.and_then(|k| edges.index.get(&k).copied());
                let at = match cached {
                    Some(at) => at,
                    None => {
                        let edge = self.need(view, edge_index)?;
                        let points = self.edge_points(view, &edge)?;
                        edges.list.push(points);
                        let at = edges.list.len() - 1;
                        edges.index.insert(key.unwrap(), at);
                        at
                    }
                };
                let points = &edges.list[at];
                let backwards = self.first_true(&co);
                let mut push = |p: V3| {
                    if ring.is_empty() || distance3(*ring.last().unwrap(), p) > 1e-7 {
                        ring.push(p);
                    }
                };
                if backwards {
                    for &p in points.iter().rev() {
                        push(p);
                    }
                } else {
                    for &p in points.iter() {
                        push(p);
                    }
                }
                coedge = cp.get(2).copied();
                if coedge == first {
                    break;
                }
            }
            if ring.len() > 1 && distance3(ring[0], *ring.last().unwrap()) < 1e-7 {
                ring.pop();
            }
            if ring.len() >= 2 {
                loops.push(ring);
            }
            lp = self.values(view, &loop_rec, P).get(2).copied();
        }
        Ok(loops)
    }

    /// tessellateFace, but for the meshing: a face meshed for another state
    /// of the history, or all it takes to mesh it.
    fn face_of(&self, view: &View, face: &Rec, edges: &mut EdgeCache, mv: &Option<Move>, jobs: &mut Vec<Option<Job>>) -> R<Slot> {
        let fp = self.values(view, face, P);
        let surface_rec = self.rec(view, fp.get(6).copied());
        let loops = self.face_loops(view, face, edges)?;
        if loops.is_empty() {
            // Only a whole sphere or torus has no edges.
            let whole = !fp.get(3).is_some_and(|&x| x >= 0.0)
                && surface_rec.as_ref().is_some_and(|rec| matches!(&self.type_of(rec)[..], b"sphere-surface" | b"torus-surface"));
            if !whole {
                return Ok(Slot::Done(None));
            }
        }
        // A surface's record is never written over, so where it is stands for
        // what it says.
        let place = match surface_rec {
            Some(Rec::Real(r, from)) => [r as u64, from as u64],
            _ => [u64::MAX; 2],
        };
        let key = jobs::key_of(self.file, place, self.first_true(face), mv, &loops);
        if view.number.is_some() {
            if let Some(found) = kept::find(&key) {
                return Ok(Slot::Done(found));
            }
        }
        let recipe = match surface_rec {
            Some(rec) => self.surface_of(view, &rec)?,
            None => Recipe::None,
        };
        jobs.push(Some(Job { key, recipe }));
        Ok(Slot::Job(jobs.len() - 1))
    }

    // ---------- bodies ----------

    /// bodyFaces.
    fn body_faces(&self, view: &View, index: f64) -> R<Vec<f64>> {
        let mut faces = Vec::new();
        let body = self.need(view, Some(index))?;
        let mut lump = self.values(view, &body, P).get(2).copied();
        let mut guard = 0u64;
        fn more(g: &mut u64, limit: u64) -> bool {
            *g += 1;
            *g - 1 < limit
        }
        while lump.is_some_and(|x| x >= 0.0) && more(&mut guard, 100000) {
            let lump_rec = self.need(view, lump)?;
            let mut shell = self.values(view, &lump_rec, P).get(3).copied();
            while shell.is_some_and(|x| x >= 0.0) && more(&mut guard, 100000) {
                let shell_rec = self.need(view, shell)?;
                let mut face = self.values(view, &shell_rec, P).get(4).copied();
                while face.is_some_and(|x| x >= 0.0) && more(&mut guard, 1000000) {
                    faces.push(face.unwrap());
                    let face_rec = self.need(view, face)?;
                    face = self.values(view, &face_rec, P).get(2).copied();
                }
                shell = self.values(view, &shell_rec, P).get(2).copied();
            }
            lump = self.values(view, &lump_rec, P).get(2).copied();
        }
        Ok(faces)
    }

    /// bodyTransform.
    fn body_transform(&self, view: &View, index: f64) -> R<Option<Move>> {
        let body = self.need(view, Some(index))?;
        let at = self.values(view, &body, P).get(4).copied();
        let Some(at) = at else { return Ok(None) };
        if at < 0.0 {
            return Ok(None);
        }
        let rec = self.need(view, Some(at))?;
        if self.type_of(&rec) != b"transform" {
            return Ok(None);
        }
        let v = self.vectors(&rec);
        let (x, y, z, t) = (v.first().copied(), v.get(1).copied(), v.get(2).copied(), v.get(3).copied());
        let scale = self.values(view, &rec, D).first().copied().unwrap_or(1.0);
        // [x, y, z].every(row => row.every(...)): a missing row throws
        // when it is reached.
        let mut identity = true;
        for (i, row) in [x, y, z].iter().enumerate() {
            let row = need(*row)?;
            if !row.iter().enumerate().all(|(j, &value)| (value - if i == j { 1.0 } else { 0.0 }).abs() < 1e-12) {
                identity = false;
                break;
            }
        }
        if identity {
            identity = need(t)?.iter().all(|&value| value.abs() < 1e-12) && (scale - 1.0).abs() < 1e-12;
        }
        if identity {
            return Ok(None);
        }
        Ok(Some(Move { x, y, z, t, scale }))
    }

    /// materialOf.
    fn material_of(&self, view: &View, index: f64) -> Option<Vec<u8>> {
        let face = self.rec(view, Some(index))?;
        let mut at = self.values(view, &face, P).first().copied();
        let mut n = 0;
        while at.is_some_and(|x| x >= 0.0) && n < 32 {
            let Some(record) = self.rec(view, at) else { break };
            let ty = self.type_of(&record);
            if !ty.ends_with(b"attrib") {
                return None;
            }
            let strings: Vec<&[u8]> = (0..self.rec_len(&record))
                .filter_map(|k| {
                    let (t, _) = self.tok(&record, k).unwrap();
                    (t.tag == S).then(|| &self.strs[t.n as usize][..])
                })
                .collect();
            if strings.first() == Some(&&b"NEUTRON_Material_attrib_def"[..]) {
                let id = strings.get(1).copied().unwrap_or(b"");
                if id.len() == 36 && id.iter().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(c) || *c == b'-') {
                    return Some(id.to_vec());
                }
            }
            at = self.values(view, &record, P).get(1).copied();
            n += 1;
        }
        None
    }

    /// One entry of bodiesOf.
    fn body_of(&self, view: &View, index: f64, jobs: &mut Vec<Option<Job>>) -> R<Option<Outline>> {
        let faces = self.body_faces(view, index)?;
        if faces.is_empty() {
            return Ok(None);
        }
        let mv = self.body_transform(view, index)?;
        if let Some(m) = &mv {
            // (Even one with nothing to place fails with a broken transform.)
            m.at([0.0, 0.0, 0.0])?;
        }
        let mut edges = EdgeCache { index: HashMap::new(), list: Vec::new() };
        let slots = faces
            .iter()
            .map(|&face| self.need(view, Some(face)).and_then(|rec| self.face_of(view, &rec, &mut edges, &mv, jobs)).unwrap_or(Slot::Done(None)))
            .collect();
        let materials = faces.iter().map(|&f| self.material_of(view, f)).collect();
        Ok(Some(Outline { mv, slots, edges: edges.list, materials, finished: f64::NAN }))
    }
}

/// A state part-way: its bodies, and the faces still to mesh.
struct Walk {
    bodies: Vec<Option<Outline>>,
    jobs: Vec<Option<Job>>,
    /// The meshed faces, by their job's number.
    made: Vec<kept::Face>,
    /// Which jobs nobody has yet.
    next: usize,
    end: usize,
    keep: bool,
    spare: bool,
}

impl Walk {
    fn done(&mut self, k: usize, face: kept::Face, key: Vec<u64>) {
        if self.keep {
            kept::keep(key, face.clone(), self.spare);
        }
        if !self.spare {
            self.made[k] = face;
        }
    }
}

/// A face: one there is, or the number of the job that makes it.
enum Slot {
    Done(kept::Face),
    Job(usize),
}

/// A body but for its faces' triangles.
struct Outline {
    mv: Option<Move>,
    slots: Vec<Slot>,
    edges: Vec<Vec<V3>>,
    materials: Vec<Option<Vec<u8>>>,
    finished: f64,
}

impl Outline {
    fn finish(self, made: &[kept::Face]) -> R<Body> {
        let mv = self.mv;
        let faces: Vec<kept::Face> = self.slots.into_iter().map(|slot| match slot {
            Slot::Done(face) => face,
            Slot::Job(k) => made[k].clone(),
        }).collect();
        let mut triangles = Vec::with_capacity(faces.iter().flatten().map(|f| f.triangles.len()).sum());
        let mut normals = Vec::with_capacity(faces.iter().flatten().map(|f| f.normals.len()).sum());
        let mut face_starts = Vec::with_capacity(faces.len());
        // What each face lies on, placed as the body is.
        let mut surfaces = Vec::with_capacity(faces.len());
        for face in &faces {
            face_starts.push((triangles.len() / 9) as u32);
            let Some(p) = face else {
                surfaces.push(Describe::None);
                continue;
            };
            surfaces.push(match (&mv, p.lies_on) {
                (Some(m), s) if !matches!(s, Describe::None) => s.moved(m)?,
                (_, s) => s,
            });
            triangles.extend_from_slice(&p.triangles);
            normals.extend_from_slice(&p.normals);
        }
        let mut edge_points = Vec::new();
        let mut edge_starts = Vec::new();
        for points in &self.edges {
            if points.len() < 2 {
                continue;
            }
            edge_starts.push((edge_points.len() / 6) as u32);
            for k in 0..points.len() - 1 {
                edge_points.extend_from_slice(&points[k]);
                edge_points.extend_from_slice(&points[k + 1]);
            }
        }
        Ok(Body {
            surfaces,
            triangles,
            normals,
            face_starts,
            edges: place(&mv, &edge_points, false)?,
            edge_starts,
            faces: faces.len(),
            materials: self.materials,
            finished: self.finished,
        })
    }
}

/// Points (or normals) placed as their body is, three numbers at a time.
fn place(mv: &Option<Move>, array: &[f64], normal: bool) -> R<Vec<f32>> {
    let Some(m) = mv else { return Ok(array.iter().map(|&x| x as f32).collect()) };
    let origin = if normal { Some(m.at([0.0, 0.0, 0.0])?) } else { None };
    let mut out = Vec::with_capacity(array.len());
    for c in array.chunks_exact(3) {
        let mut p = m.at([c[0], c[1], c[2]])?;
        if let Some(o) = origin {
            p = unit3(sub3(p, o));
        }
        out.extend(p.iter().map(|&x| x as f32));
    }
    Ok(out)
}

struct State {
    number: f64,
    bulletins: Vec<(f64, f64)>,
}

struct History {
    start: usize,
    header: usize,
    states: Vec<f64>,
    count: usize,
    start_from: usize,
    owner: Vec<i64>,
    made: HashMap<i64, f64>,
    removed: HashMap<i64, f64>,
    backups: HashMap<i64, Vec<(f64, i64)>>,
}

impl History {
    fn entity_of(&self, k: i64) -> i64 {
        let mut e = k;
        let mut guard = 0;
        while guard < 64 && e >= 0 && (e as usize) < self.owner.len() && self.owner[e as usize] >= 0 {
            e = self.owner[e as usize];
            guard += 1;
        }
        e
    }
    fn alive(&self, e: i64, number: f64) -> bool {
        if let Some(&born) = self.made.get(&e) {
            if born > number {
                return false;
            }
        }
        if let Some(&gone) = self.removed.get(&e) {
            if gone <= number {
                return false;
            }
        }
        true
    }
    fn content_of(&self, e: i64, number: f64) -> i64 {
        if let Some(list) = self.backups.get(&e) {
            for &(at, copy) in list {
                if at > number {
                    return copy;
                }
            }
        }
        e
    }
}

/// Which records are read: the design as saved (number None), or the
/// model as a state left it.
struct View {
    number: Option<f64>,
}

#[derive(Clone, Copy)]
enum Rec {
    Gone,
    /// A record and where in it this one starts.
    Real(usize, usize),
}

/// An edge's ends, and the run of its curve between them.
type EdgeRun = (V3, V3, Option<(Curve, f64, f64)>);

struct EdgeCache {
    index: HashMap<u64, usize>,
    list: Vec<Vec<V3>>,
}

struct SplineCurve {
    degree: f64,
    knots: Vec<f64>,
    points: Vec<V3>,
    weights: Vec<f64>,
}

enum Curve {
    Ellipse { centre: V3, major: V3, minor: V3 },
    Spline(SplineCurve),
    Helix(Helix),
}

/// A helix as a record defines it: the curve, the line carried along it
/// (for a surface) and the ranges written first.
struct HelixDefinition {
    curve: Helix,
    line: Option<V3>,
    range: Vec<f64>,
}

impl Curve {
    /// How many straight pieces to draw the curve in between two parameters.
    fn pieces(&self, from: f64, to: f64) -> f64 {
        match self {
            Curve::Ellipse { .. } => jmin(96.0, jmax(2.0, ((to - from).abs() / (PI / 36.0)).ceil())),
            // Usually 24, but a curve can wind round a thread many times.
            Curve::Spline(s) => jmin(20000.0, jmax(24.0, (s.turning(from, to) / (PI / 24.0)).ceil())),
            Curve::Helix(h) => jmin(20000.0, jmax(2.0, ((to - from).abs() / angle_step(length3(h.major))).ceil())),
        }
    }
    fn at(&self, t: f64) -> R<V3> {
        match self {
            Curve::Ellipse { centre, major, minor } => Ok(unsafe { add3(*centre, add3(scale3(*major, cos(t)), scale3(*minor, sin(t)))) }),
            Curve::Spline(s) => eval_spline(s, s.round(t)),
            Curve::Helix(h) => Ok(h.at(t)),
        }
    }
}

impl SplineCurve {
    /// Where t is on a curve that closes, for one past its end.
    fn round(&self, t: f64) -> f64 {
        let degree = self.degree as usize;
        if self.within(t) || self.knots.len() < 2 * degree + 2 {
            return t;
        }
        let (Some(&first), Some(&last)) = (self.points.first(), self.points.last()) else { return t };
        let (lo, hi) = (self.knots[degree], self.knots[self.knots.len() - degree - 1]);
        if !(hi > lo) || distance3(first, last) > 1e-5 {
            return t;
        }
        t - ((t - lo) / (hi - lo)).floor() * (hi - lo)
    }

    /// Whether the curve has a point of its own at t.
    fn within(&self, t: f64) -> bool {
        let degree = self.degree as usize;
        let (Some(&lo), Some(&hi)) = (self.knots.get(degree), self.knots.len().checked_sub(degree + 1).and_then(|k| self.knots.get(k))) else { return false };
        let slack = (hi - lo) * 1e-6;
        t >= lo - slack && t <= hi + slack
    }

    /// How far the curve turns between two parameters, by the angles its
    /// control points turn through: never less than the curve itself does.
    fn turning(&self, from: f64, to: f64) -> f64 {
        let (lo, hi) = (jmin(from, to), jmax(from, to));
        let reach = self.degree as usize + 1;
        let mut turned = 0.0;
        let mut last: Option<V3> = None;
        let mut before: Option<V3> = None;
        for (i, &p) in self.points.iter().enumerate() {
            let (Some(&starts), Some(&ends)) = (self.knots.get(i), self.knots.get(i + reach)) else { break };
            if starts >= hi || ends <= lo {
                continue;
            }
            if let Some(q) = last {
                let step = sub3(p, q);
                // Points on top of one another have no direction.
                if length3(step) < 1e-6 {
                    continue;
                }
                let way = unit3(step);
                if let Some(b) = before {
                    turned += unsafe { acos(jmax(-1.0, jmin(1.0, dot3(b, way)))) };
                }
                before = Some(way);
            }
            last = Some(p);
        }
        turned
    }
}

/// evalSpline.
fn eval_spline(s: &SplineCurve, t: f64) -> R<V3> {
    let degree = s.degree;
    let knots = &s.knots;
    let knot = |i: f64| -> f64 {
        if i >= 0.0 && i.fract() == 0.0 && (i as usize) < knots.len() {
            knots[i as usize]
        } else {
            f64::NAN
        }
    };
    let lo = knot(degree);
    let hi = knot(knots.len() as f64 - degree - 1.0);
    let t = jmin(hi, jmax(lo, t));
    let mut span = degree;
    while span < knots.len() as f64 - degree - 2.0 && t >= knot(span + 1.0) {
        span += 1.0;
    }
    let mut d: Vec<[f64; 4]> = Vec::new();
    let mut j = 0.0;
    while j <= degree {
        let i = span - degree + j;
        if !(i >= 0.0) || i.fract() != 0.0 || i as usize >= s.points.len() {
            return Err(Thrown);
        }
        let p = s.points[i as usize];
        let w = s.weights.get(i as usize).copied().unwrap_or(f64::NAN);
        d.push([p[0] * w, p[1] * w, p[2] * w, w]);
        j += 1.0;
    }
    let mut r = 1.0;
    while r <= degree {
        let mut j = degree;
        while j >= r {
            let i = span - degree + j;
            let denominator = knot(i + degree - r + 1.0) - knot(i);
            let alpha = if truthy(denominator) { (t - knot(i)) / denominator } else { 0.0 };
            let (ju, jl) = (j as usize, j as usize - 1);
            for c in 0..4 {
                d[ju][c] = (1.0 - alpha) * d[jl][c] + alpha * d[ju][c];
            }
            j -= 1.0;
        }
        r += 1.0;
    }
    let last = d.get(degree as usize).ok_or(Thrown)?;
    let [x, y, z, w] = *last;
    Ok([x / w, y / w, z / w])
}

/// One body as bodiesOf gives it.
pub struct Body {
    pub surfaces: Vec<Describe>,
    pub triangles: Vec<f32>,
    pub normals: Vec<f32>,
    pub face_starts: Vec<u32>,
    pub edges: Vec<f32>,
    pub edge_starts: Vec<u32>,
    pub faces: usize,
    pub materials: Vec<Option<Vec<u8>>>,
    /// Which of the finished model's bodies it is (-1 for none), or when
    /// reading the design as saved, the number the design knows it by (NaN
    /// for none).
    pub finished: f64,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A flat square as a B-spline surface, in a file of one record.
    fn square(name: &str, varies: Option<&str>) -> Vec<f64> {
        let mut bytes = b"ASM BinaryFile8".to_vec();
        bytes.extend([0; 32]);
        let word = |bytes: &mut Vec<u8>, s: &str| {
            bytes.extend([0x0d, s.len() as u8]);
            bytes.extend(s.as_bytes());
        };
        let whole = |bytes: &mut Vec<u8>, n: i64| {
            bytes.push(0x04);
            bytes.extend(n.to_le_bytes());
        };
        let real = |bytes: &mut Vec<u8>, x: f64| {
            bytes.push(0x06);
            bytes.extend(x.to_le_bytes());
        };
        word(&mut bytes, name);
        [1, 1].iter().for_each(|&n| whole(&mut bytes, n));
        varies.iter().for_each(|s| word(&mut bytes, s));
        [0, 0, 0, 0, 2, 2].iter().for_each(|&n| whole(&mut bytes, n));
        for _ in 0..2 {
            for knot in [0.0, 1.0] {
                real(&mut bytes, knot);
                whole(&mut bytes, 1);
            }
        }
        for (x, y) in [(0.0, 0.0), (3.0, 0.0), (0.0, 2.0), (3.0, 2.0)] {
            [x, y, 5.0].iter().for_each(|&c| real(&mut bytes, c));
            if name == "nurbs" {
                real(&mut bytes, 1.0);
            }
        }
        bytes.push(0x11);
        let Ok(numbers) = read(&bytes).unwrap().read_spline_surface(&Rec::Real(0, 0), 0) else { panic!("not read") };
        numbers
    }

    #[test]
    fn a_rational_surface_is_read_past_which_way_its_weights_vary() {
        let plain = square("nubs", None);
        assert_eq!(plain[..11], [1.0, 1.0, 4.0, 0.0, 0.0, 1.0, 1.0, 4.0, 0.0, 0.0, 1.0]);
        assert_eq!(plain.len(), 14 + 4 * 5);
        for varies in [None, Some("u"), Some("v"), Some("both")] {
            assert_eq!(square("nurbs", varies), plain);
        }
    }

    #[test]
    fn a_run_past_the_end_of_a_closed_curve_goes_round_it() {
        let knots = vec![0.0, 0.0, 1.0, 2.0, 3.0, 3.0];
        let mut curve = SplineCurve { degree: 1.0, knots, points: vec![[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 0.0, 0.0]], weights: vec![1.0; 4] };
        assert_eq!([-0.5, 0.0, 2.5, 3.0, 3.5].map(|t| curve.round(t)), [2.5, 0.0, 2.5, 3.0, 0.5]);
        // An open one has nothing past its end.
        curve.points[3] = [0.0, 1.0, 0.0];
        assert_eq!(curve.round(3.5), 3.5);
    }
}
