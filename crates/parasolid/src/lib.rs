//! Parasolid files (.x_t, .x_b) and SolidWorks parts, which hold Parasolid's
//! transmits and the history SolidWorks keeps beside them: each state's
//! bodies, meshed from their exact shapes.
//!
//! A transmit is a header and then nodes, each a type, its index and its
//! fields. The first node of each type usually also says how its fields differ
//! from Parasolid's base schema (src/kernels/parasolid-schema.js, handed over
//! as the module starts reading). Values are text, or binary with the big or
//! the little end first; SolidWorks' are always binary with the big end first.
//! The "deltas" transmit is a chain of marks, newest first, each with the
//! changes that take the partition from that mark back to the one before;
//! replaying the chain gives every stored state.
//!
//! Parasolid works in metres. Edges run from their backward vertex to their
//! forward vertex, along their curve when the curve's sense is positive. A
//! loop runs with its face on the left, seen from the side the face's
//! normal points to; that side is the solid's outside when the face's back
//! shell belongs to a solid region.
//!
//! The arithmetic is done in the order JavaScript would do it, and measures
//! with its Math functions, so results stay the same to the last bit.

use unc_geometry::faces::Face;
use unc_geometry::mesh::{Shape, Surface};
use unc_geometry::part::{self, Edge, PartFace, SurfaceDesc};
use unc_geometry::{jmax, jmin, V3};
use std::collections::{HashMap, HashSet};
use std::f64::consts::PI;
use std::rc::Rc;

mod blend;
pub mod file;
mod level;
pub mod shape;

#[link(wasm_import_module = "env")]
extern "C" {
    fn cos(x: f64) -> f64;
    fn sin(x: f64) -> f64;
    fn acos(x: f64) -> f64;
    fn atan2(y: f64, x: f64) -> f64;
}

const TWO_PI: f64 = 2.0 * PI;
const CM: f64 = 100.0;

// parasolid_brep.js's vectors: lengths by a plain square root.
fn sub3(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn add3(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn scale3(a: V3, s: f64) -> V3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
fn dot3(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross3(a: V3, b: V3) -> V3 {
    [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}
fn length3(a: V3) -> f64 {
    (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt()
}
fn unit3(a: V3) -> V3 {
    let l = unc_geometry::or(length3(a), 1.0);
    [a[0] / l, a[1] / l, a[2] / l]
}
fn distance3(a: V3, b: V3) -> f64 {
    length3(sub3(a, b))
}
fn across(n: V3) -> V3 {
    unit3(cross3(n, if n[0].abs() < 0.9 { [1.0, 0.0, 0.0] } else { [0.0, 1.0, 0.0] }))
}
fn min_all(values: &[f64]) -> f64 {
    values.iter().fold(f64::INFINITY, |a, &b| jmin(a, b))
}
fn max_all(values: &[f64]) -> f64 {
    values.iter().fold(f64::NEG_INFINITY, |a, &b| jmax(a, b))
}

/// Where JavaScript would have thrown.
#[derive(Debug)]
pub struct Thrown(pub &'static str);
type R<T> = Result<T, Thrown>;

// ---------- values and nodes ----------

/// A field's value: a number, a string of characters (bytes) or only one, a
/// vector or an array of numbers, or an array of those. A big file has tens of
/// millions, so the common ones are kept without anything allocated for them.
#[derive(Clone, Debug)]
pub enum Val {
    Num(f64),
    Letter(u8),
    Str(Rc<[u8]>),
    Vector(V3),
    Nums(Box<[f64]>),
    List(Box<[Val]>),
}

impl Val {
    /// The bytes of a string.
    fn text(&self) -> Option<&[u8]> {
        match self {
            Val::Letter(b) => Some(std::slice::from_ref(b)),
            Val::Str(s) => Some(s),
            _ => None,
        }
    }
    /// A vector's or an array's numbers.
    fn numbers(&self) -> Option<&[f64]> {
        match self {
            Val::Vector(v) => Some(v),
            Val::Nums(v) => Some(v),
            _ => None,
        }
    }
}

/// A node: its fields by name, the first being its type's. Nodes of a type
/// share the names.
#[derive(Clone, Debug, Default)]
pub struct Node {
    names: Rc<Vec<u32>>,
    values: Vec<Val>,
}

impl Node {
    fn get(&self, name: u32) -> Option<&Val> {
        self.names.iter().position(|k| *k == name).map(|k| &self.values[k])
    }
    fn set(&mut self, name: u32, value: Val) {
        match self.names.iter().position(|k| *k == name) {
            Some(k) => self.values[k] = value,
            None => {
                Rc::make_mut(&mut self.names).push(name);
                self.values.push(value);
            }
        }
    }
}

/// Field and type names, interned.
pub fn new_names() -> Names {
    Names { table: HashMap::new(), list: Vec::new() }
}

pub struct Names {
    table: HashMap<Vec<u8>, u32>,
    pub list: Vec<Vec<u8>>,
}

impl Names {
    fn id(&mut self, name: &[u8]) -> u32 {
        if let Some(&k) = self.table.get(name) {
            return k;
        }
        let k = self.list.len() as u32;
        self.list.push(name.to_vec());
        self.table.insert(name.to_vec(), k);
        k
    }
}

#[derive(Clone)]
struct Field {
    name: u32,
    kind: u8,
    /// 1 a single value, 0 the variable field, k an array of k.
    n: f64,
}

#[derive(Clone)]
struct Layout {
    name: u32,
    variable: bool,
    fields: Vec<Field>,
}

/// A layout as nodes are read by it.
struct Plan {
    layout: Layout,
    /// The type's name, as each node has it.
    kind: Val,
    /// What its nodes' values are called, and which of those each field is:
    /// one that has another's name takes its place, and one that nothing here
    /// reads (half of them) is none.
    names: Rc<Vec<u32>>,
    places: Vec<Option<usize>>,
}

impl Plan {
    fn new(layout: Layout, type_field: u32, names: &Names) -> Plan {
        let mut read = new_names();
        F::new(&mut read);
        file::Ids::new(&mut read);
        let mut all = vec![type_field];
        let places = layout.fields.iter().map(|field| {
            read.table.get(&names.list[field.name as usize])?;
            Some(all.iter().position(|k| *k == field.name).unwrap_or_else(|| {
                all.push(field.name);
                all.len() - 1
            }))
        });
        Plan { places: places.collect(), kind: Val::Str(names.list[layout.name as usize][..].into()), names: Rc::new(all), layout }
    }
}

/// The base schema's types (BASE_SCHEMA), from its text: one type a line,
/// its number then its entry.
pub struct Schema {
    types: HashMap<i64, Layout>,
}

pub fn schema(text: &str, names: &mut Names) -> Schema {
    let mut types = HashMap::new();
    for line in text.lines() {
        let mut parts = line.splitn(2, ' ');
        let Some(number) = parts.next().and_then(|n| n.parse::<i64>().ok()) else { continue };
        let rest = parts.next().unwrap_or("");
        let words: Vec<&str> = rest.split(' ').filter(|w| !w.is_empty()).collect();
        let Some(head) = words.first() else { continue };
        let variable = head.ends_with('*');
        let name = names.id(if variable { &head.as_bytes()[..head.len() - 1] } else { head.as_bytes() });
        let fields = words[1..]
            .iter()
            .map(|field| {
                let (fname, ftype) = field.split_once(':').unwrap_or((field, ""));
                let fname = names.id(fname.as_bytes());
                // "x[n]" an array of n, "x[]" the variable one.
                let b = ftype.as_bytes();
                if b.len() >= 3 && b[1] == b'[' && b[b.len() - 1] == b']' && (b[0].is_ascii_alphanumeric() || b[0] == b'_') && b[2..b.len() - 1].iter().all(u8::is_ascii_digit) {
                    let count = &ftype[2..ftype.len() - 1];
                    let n = if count.is_empty() { 0.0 } else { count.parse::<f64>().unwrap_or(1.0) };
                    Field { name: fname, kind: b[0], n }
                } else {
                    Field { name: fname, kind: if b.len() == 1 { b[0] } else { 0 }, n: 1.0 }
                }
            })
            .collect();
        types.insert(number, Layout { name, variable, fields });
    }
    Schema { types }
}

/// How a transmit writes its values: big-endian ("neutral") or little-endian
/// ("bare") binary, or text.
#[derive(Clone, Copy, PartialEq)]
enum Form {
    Big,
    Little,
    Text,
}

/// What Parasolid writes for a real number that isn't set; text has a "?".
const NULL_REAL: f64 = -31415800000000.0;

struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
    layouts: HashMap<i64, Rc<Plan>>,
    tagged: bool,
    form: Form,
    /// Whether each type's first node says how its fields differ from the
    /// schema given. If not, they are as that schema has them.
    embedded: bool,
    /// How many whole numbers of the program's own follow each node.
    user: i64,
}

impl<'a> Reader<'a> {
    fn new(bytes: &'a [u8]) -> Reader<'a> {
        Reader { bytes, at: 0, layouts: HashMap::new(), tagged: false, form: Form::Big, embedded: true, user: 0 }
    }
    fn need(&self, n: usize) -> R<()> {
        if n > self.bytes.len() - self.at {
            return Err(Thrown("the Parasolid data ends early"));
        }
        Ok(())
    }
    fn u8(&mut self) -> R<u8> {
        self.need(1)?;
        self.at += 1;
        Ok(self.bytes[self.at - 1])
    }
    fn take<const N: usize>(&mut self) -> R<[u8; N]> {
        self.need(N)?;
        let mut b: [u8; N] = self.bytes[self.at..self.at + N].try_into().unwrap();
        self.at += N;
        if self.form == Form::Little {
            b.reverse();
        }
        Ok(b)
    }
    fn i16(&mut self) -> R<i16> {
        if self.form == Form::Text {
            return Ok(self.number()? as i16);
        }
        Ok(i16::from_be_bytes(self.take()?))
    }
    fn i32(&mut self) -> R<i32> {
        if self.form == Form::Text {
            return Ok(self.number()? as i32);
        }
        Ok(i32::from_be_bytes(self.take()?))
    }
    fn f64(&mut self) -> R<f64> {
        if self.form == Form::Text {
            return self.number();
        }
        Ok(f64::from_be_bytes(self.take()?))
    }
    /// A number written as text, up to the space after it, or a "?", which
    /// has none.
    fn number(&mut self) -> R<f64> {
        while self.bytes.get(self.at) == Some(&b' ') {
            self.at += 1;
        }
        self.need(1)?;
        if self.bytes[self.at] == b'?' {
            self.at += 1;
            return Ok(NULL_REAL);
        }
        // (None is longer than this.)
        let rest = &self.bytes[self.at..self.bytes.len().min(self.at + 64)];
        let long = rest.iter().position(|&b| b == b' ').unwrap_or(rest.len());
        let value = std::str::from_utf8(&rest[..long]).ok().filter(|t| t.bytes().all(|b| b.is_ascii_digit() || b"+-.eE".contains(&b)));
        let value = value.and_then(|t| t.parse::<f64>().ok()).ok_or(Thrown("the Parasolid data is damaged"))?;
        self.at = (self.at + long + 1).min(self.bytes.len());
        Ok(value)
    }
    /// A small number: a byte, where it isn't text.
    fn small(&mut self) -> R<f64> {
        if self.form == Form::Text {
            return self.number();
        }
        Ok(self.u8()? as f64)
    }
    /// Yes or no: 1 or 0.
    fn logical(&mut self) -> R<f64> {
        let v = self.u8()?;
        Ok(if self.form == Form::Text { (v == b'T') as u8 as f64 } else { v as f64 })
    }
    /// A string after its length.
    fn string(&mut self) -> R<Vec<u8>> {
        let n = self.small()? as i64;
        self.chars(n)
    }
    /// Some reals that make up one value. As text, one that isn't set (a
    /// vector or an interval) is a single "?".
    fn reals<const N: usize>(&mut self) -> R<[f64; N]> {
        let first = self.at;
        let mut out = [self.f64()?; N];
        if self.form == Form::Text && self.bytes[first..self.at].ends_with(b"?") {
            return Ok([NULL_REAL; N]);
        }
        for x in &mut out[1..] {
            *x = self.f64()?;
        }
        Ok(out)
    }
    fn chars(&mut self, n: i64) -> R<Vec<u8>> {
        if n < 0 {
            return Err(Thrown("the Parasolid data ends early"));
        }
        self.need(n as usize)?;
        let s = self.bytes[self.at..self.at + n as usize].to_vec();
        self.at += n as usize;
        Ok(s)
    }
    /// A node index: small ones in one short (plus one), big ones in two.
    fn index(&mut self) -> R<f64> {
        if self.form == Form::Text {
            return self.number();
        }
        let mut r = self.i16()? as f64;
        let mut q = 0.0;
        if r < 0.0 {
            q = self.i16()? as f64;
            r = -r;
        }
        Ok(q * 32767.0 + r - 1.0)
    }

    /// The words a transmit starts with: which form it is in, who wrote it,
    /// its schema ("SCH_3701212_37102_13006": the program's version, the
    /// schema's, and the one that its nodes say how they differ from) and how
    /// many numbers of the program's own each node has.
    fn header(&mut self) -> R<()> {
        self.form = match self.bytes {
            [b'P', b'S', ..] => Form::Big,
            [b'B', ..] => Form::Little,
            [b'T', ..] => Form::Text,
            _ => return Err(Thrown("it isn't a Parasolid file")),
        };
        self.at = if self.form == Form::Big { 2 } else { 1 };
        let n = self.i32()? as i64;
        self.chars(n)?;
        let n = self.i32()? as i64;
        let schema = self.chars(n)?;
        self.embedded = schema.iter().filter(|&&b| b == b'_').count() > 2;
        if self.embedded {
            if !schema.ends_with(b"_13006") {
                return Err(Thrown("its Parasolid schema isn't one this preview reads"));
            }
            self.i16()?;
        }
        self.user = self.i32()? as i64;
        if !(0..=64).contains(&self.user) {
            return Err(Thrown("the Parasolid data is damaged"));
        }
        Ok(())
    }

    fn field(&mut self, names: &mut Names) -> R<Field> {
        let name = names.id(&self.string()?);
        let pointer = self.i16()?;
        let elements = self.index()?;
        let kind = if pointer != 0 {
            b'p'
        } else {
            let t = self.string()?;
            if t.len() == 1 { t[0] } else { 0 }
        };
        if elements == 1.0 {
            self.u8()?;
            return Ok(Field { name, kind, n: 0.0 });
        }
        Ok(Field { name, kind, n: unc_geometry::or(elements, 1.0) })
    }

    fn layout(&mut self, kind: i64, schema: &Schema, names: &mut Names) -> R<Layout> {
        let known = schema.types.get(&kind);
        if !self.embedded {
            return known.cloned().ok_or(Thrown("a Parasolid node type has no schema"));
        }
        let first = self.small()?;
        if first == 255.0 {
            return known.cloned().ok_or(Thrown("a Parasolid node type has no schema"));
        }
        let Some(known) = known else {
            let name = names.id(&self.string()?);
            self.string()?;
            let mut fields = Vec::new();
            for _ in 0..first as u32 {
                fields.push(self.field(names)?);
            }
            let variable = fields.last().is_some_and(|f| f.n == 0.0);
            return Ok(Layout { name, variable, fields });
        };
        let mut fields = Vec::new();
        let mut k = 0;
        loop {
            let op = self.chars(1)?[0];
            match op {
                b'C' => {
                    fields.push(known.fields.get(k).cloned().ok_or(Thrown("the Parasolid schema changes are damaged"))?);
                    k += 1;
                }
                b'D' => k += 1,
                b'I' | b'A' => fields.push(self.field(names)?),
                b'Z' => break,
                _ => return Err(Thrown("the Parasolid schema changes are damaged")),
            }
        }
        Ok(Layout { name: known.name, variable: known.variable, fields })
    }

    fn one(&mut self, kind: u8) -> R<Val> {
        Ok(match kind {
            b'p' => {
                let v = self.index()?;
                if self.tagged {
                    self.u8()?;
                }
                Val::Num(v)
            }
            b'u' => Val::Num(self.small()?),
            b'l' => Val::Num(self.logical()?),
            b'c' => Val::Letter(self.u8()?),
            b'n' | b'w' => Val::Num(self.i16()? as f64),
            b'd' | b't' => Val::Num(self.i32()? as f64),
            b'f' => Val::Num(self.f64()?),
            b'h' => {
                // Inside the changes an intersection's points carry eleven
                // values: the position comes first.
                let p = self.reals()?;
                if self.tagged {
                    for _ in 0..8 {
                        self.f64()?;
                    }
                }
                Val::Vector(p)
            }
            b'v' => Val::Vector(self.reals()?),
            b'b' => Val::Nums(self.reals::<6>()?.into()),
            b'i' => Val::Nums(self.reals::<2>()?.into()),
            _ => Val::Nums([].into()),
        })
    }

    fn plan_of(&mut self, kind: i64, schema: &Schema, names: &mut Names, type_field: u32) -> R<Rc<Plan>> {
        if let Some(plan) = self.layouts.get(&kind) {
            return Ok(plan.clone());
        }
        let layout = self.layout(kind, schema, names)?;
        let plan = Rc::new(Plan::new(layout, type_field, names));
        self.layouts.insert(kind, plan.clone());
        Ok(plan)
    }

    /// Several of a field's values: as numbers, where each is one.
    fn many(&mut self, kind: u8, n: usize) -> R<Val> {
        if matches!(kind, b'p' | b'u' | b'l' | b'n' | b'w' | b'd' | b't' | b'f') || n == 0 {
            let mut out = Vec::new();
            for _ in 0..n {
                if let Val::Num(x) = self.one(kind)? {
                    out.push(x);
                }
            }
            return Ok(Val::Nums(out.into()));
        }
        let mut out = Vec::new();
        for _ in 0..n {
            out.push(self.one(kind)?);
        }
        Ok(Val::List(out.into()))
    }

    /// One node, or None at the 0001 0001 that ends a run of nodes.
    fn node(&mut self, schema: &Schema, names: &mut Names, type_field: u32) -> R<Option<(f64, Node)>> {
        let kind = self.i16()? as i64;
        if kind == 1 {
            self.index()?;
            return Ok(None);
        }
        let plan = self.plan_of(kind, schema, names, type_field)?;
        let count = if plan.layout.variable { self.i32()? as i64 } else { 1 };
        if count < 0 || count > self.bytes.len() as i64 {
            return Err(Thrown("the Parasolid data is damaged"));
        }
        let index = self.index()?;
        let mut values = Vec::with_capacity(plan.names.len());
        values.push(plan.kind.clone());
        for (field, &place) in plan.layout.fields.iter().zip(&plan.places) {
            let n = if field.n == 0.0 { count as f64 } else { field.n };
            if n > self.bytes.len() as f64 {
                return Err(Thrown("the Parasolid data is damaged"));
            }
            let value = if field.n == 1.0 {
                self.one(field.kind)?
            } else if field.kind == b'c' {
                Val::Str(self.chars(n as i64)?.into())
            } else {
                self.many(field.kind, n.ceil() as usize)?
            };
            match place {
                Some(k) if k < values.len() => values[k] = value,
                Some(_) => values.push(value),
                None => {}
            }
        }
        for _ in 0..self.user {
            self.i32()?;
        }
        Ok(Some((index, Node { names: plan.names.clone(), values })))
    }
}

/// Nodes by index, in the order a JavaScript Map keeps them.
#[derive(Clone, Default)]
pub struct Nodes {
    order: Vec<Option<(f64, Rc<Node>)>>,
    at: HashMap<u64, usize>,
}

fn key(k: f64) -> u64 {
    (k + 0.0).to_bits()
}

impl Nodes {
    fn set(&mut self, k: f64, node: Rc<Node>) {
        match self.at.get(&key(k)) {
            Some(&slot) => self.order[slot] = Some((k, node)),
            None => {
                self.at.insert(key(k), self.order.len());
                self.order.push(Some((k, node)));
            }
        }
    }
    fn delete(&mut self, k: f64) {
        if let Some(slot) = self.at.remove(&key(k)) {
            self.order[slot] = None;
        }
    }
    pub fn get(&self, k: f64) -> Option<&Node> {
        self.at.get(&key(k)).and_then(|&slot| self.order[slot].as_ref()).map(|(_, n)| &**n)
    }
    pub fn iter(&self) -> impl Iterator<Item = (f64, &Node)> {
        self.order.iter().flatten().map(|(k, n)| (*k, &**n))
    }
}

/// readTransmit: a transmit's nodes, by index.
pub fn read_transmit(bytes: &[u8], schema: &Schema, names: &mut Names) -> R<Nodes> {
    let type_field = names_type(names);
    let mut r = Reader::new(bytes);
    r.header()?;
    let mut nodes = Nodes::default();
    while let Some((k, node)) = r.node(schema, names, type_field)? {
        nodes.set(k, Rc::new(node));
    }
    Ok(nodes)
}

struct Changes {
    add: Vec<(f64, Rc<Node>)>,
    remove: Vec<f64>,
    restore: Vec<(f64, Rc<Node>)>,
}

struct Mark {
    preceding: f64,
    changes: Option<Changes>,
}

/// readDeltas: a deltas transmit's marks, by index, and the newest mark.
fn read_deltas(bytes: &[u8], schema: &Schema, names: &mut Names, type_field: u32) -> R<(f64, HashMap<u64, (f64, Mark)>)> {
    let mut r = Reader::new(bytes);
    r.header()?;
    let mut current = 0.0;
    let mut marks: HashMap<u64, (f64, Mark)> = HashMap::new();
    let partition = names.id(b"PARTITION");
    let pmark = names.id(b"PMARK");
    let current_pmark = names.id(b"current_pmark");
    let preceding = names.id(b"preceding");
    loop {
        let kind = r.i16()? as i64;
        if kind == 1 {
            r.index()?;
            break;
        }
        let plan = r.plan_of(kind, schema, names, type_field)?;
        let layout = &plan.layout;
        let index = r.index()?;
        let mut node = Node::default();
        for field in &layout.fields {
            let v = r.one(field.kind)?;
            node.set(field.name, v);
        }
        if layout.name == partition {
            current = match node.get(current_pmark) {
                Some(Val::Num(x)) => *x,
                _ => f64::NAN,
            };
            continue;
        }
        if layout.name != pmark {
            return Err(Thrown("the Parasolid history is damaged"));
        }
        let before = match node.get(preceding) {
            Some(Val::Num(x)) => *x,
            _ => f64::NAN,
        };
        // A mark with one before it keeps the changes that lead back to it.
        let changes = if unc_geometry::truthy(before) {
            r.tagged = true;
            let mut add = Vec::new();
            while let Some((k, n)) = r.node(schema, names, type_field)? {
                add.push((k, Rc::new(n)));
            }
            let mut remove = Vec::new();
            loop {
                let at = r.index()?;
                if !unc_geometry::truthy(at) {
                    break;
                }
                remove.push(at);
                r.i16()?;
            }
            r.i32()?;
            let mut restore = Vec::new();
            while let Some((k, n)) = r.node(schema, names, type_field)? {
                restore.push((k, Rc::new(n)));
            }
            r.tagged = false;
            Some(Changes { add, remove, restore })
        } else {
            None
        };
        marks.insert(key(index), (index, Mark { preceding: before, changes }));
    }
    Ok((current, marks))
}

/// The field that a node's own type is kept in. (A few, such as an
/// INSTANCE, have a field called `type` as well.)
fn names_type(names: &mut Names) -> u32 {
    names.id(b"*")
}

/// One stored state's nodes.
pub struct State {
    pub nodes: Nodes,
}

/// readHistory: every state the history keeps, oldest first; the last is
/// the partition itself.
pub fn read_history(partition: &[u8], deltas: Option<&[u8]>, schema: &Schema, names: &mut Names) -> R<Vec<State>> {
    let type_field = names_type(names);
    let mut nodes = read_transmit(partition, schema, names)?;
    let Some(deltas) = deltas else { return Ok(vec![State { nodes }]) };
    let (current, mut marks) = read_deltas(deltas, schema, names, type_field)?;
    let mut states = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut at = current;
    while marks.contains_key(&key(at)) && !seen.contains(&key(at)) {
        seen.insert(key(at));
        let (_, mark) = marks.remove(&key(at)).unwrap();
        states.push(State { nodes: nodes.clone() });
        let Some(changes) = mark.changes else { break };
        let mut next = nodes.clone();
        for (k, node) in changes.add {
            next.set(k, node);
        }
        for k in changes.remove {
            next.delete(k);
        }
        for (k, node) in changes.restore {
            next.set(k, node);
        }
        nodes = next;
        at = mark.preceding;
    }
    states.reverse();
    Ok(states)
}

/// What feature names are made of: the values of each UNICODE_VALUES node,
/// in order (src/kernels/parasolid.js turns them into text).
pub fn unicode_values(nodes: &Nodes, names: &mut Names) -> Vec<Vec<f64>> {
    let kind = names.id(b"*");
    let values = names.id(b"values");
    let mut out = Vec::new();
    for (_, node) in nodes.iter() {
        if node.get(kind).and_then(Val::text) != Some(b"UNICODE_VALUES") {
            continue;
        }
        if let Some(v) = node.get(values).and_then(Val::numbers) {
            out.push(v.to_vec());
        }
    }
    out
}

// ---------- reading a state's nodes (parasolid_brep.js) ----------

/// The field names meshing reads.
struct F {
    kind: u32,
    /// What a region says it is: solid or not.
    own_type: u32,
    shell: u32,
    front_shell: u32,
    body: u32,
    region: u32,
    lp: u32,
    next: u32,
    halfedge: u32,
    forward: u32,
    edge: u32,
    sense: u32,
    tolerance: u32,
    surface: u32,
    curve: u32,
    other: u32,
    vertex: u32,
    point: u32,
    pvec: u32,
    nurbs: u32,
    knots: u32,
    knot_mult: u32,
    mult: u32,
    bspline_vertices: u32,
    vertices: u32,
    n_knots: u32,
    n_vertices: u32,
    vertex_dim: u32,
    rational: u32,
    degree: u32,
    u_knots: u32,
    v_knots: u32,
    u_knot_mult: u32,
    v_knot_mult: u32,
    n_u_knots: u32,
    n_v_knots: u32,
    n_u_vertices: u32,
    n_v_vertices: u32,
    u_degree: u32,
    v_degree: u32,
    x_axis: u32,
    normal: u32,
    axis: u32,
    radius: u32,
    sin_half_angle: u32,
    cos_half_angle: u32,
    centre: u32,
    major_radius: u32,
    minor_radius: u32,
    basis_curve: u32,
    chart: u32,
    hvec: u32,
    b_curve: u32,
    offset: u32,
    section: u32,
    sweep: u32,
    profile: u32,
    base: u32,
    spine: u32,
    range: u32,
    blend: u32,
    end_param: u32,
    start_param: u32,
    end: u32,
    start: u32,
    direction: u32,
    point_1: u32,
    point_2: u32,
    parm_1: u32,
    parm_2: u32,
}

impl F {
    fn new(n: &mut Names) -> F {
        F {
            kind: n.id(b"*"),
            own_type: n.id(b"type"),
            shell: n.id(b"shell"),
            front_shell: n.id(b"front_shell"),
            body: n.id(b"body"),
            region: n.id(b"region"),
            lp: n.id(b"loop"),
            next: n.id(b"next"),
            halfedge: n.id(b"halfedge"),
            forward: n.id(b"forward"),
            edge: n.id(b"edge"),
            sense: n.id(b"sense"),
            tolerance: n.id(b"tolerance"),
            surface: n.id(b"surface"),
            curve: n.id(b"curve"),
            other: n.id(b"other"),
            vertex: n.id(b"vertex"),
            point: n.id(b"point"),
            pvec: n.id(b"pvec"),
            nurbs: n.id(b"nurbs"),
            knots: n.id(b"knots"),
            knot_mult: n.id(b"knot_mult"),
            mult: n.id(b"mult"),
            bspline_vertices: n.id(b"bspline_vertices"),
            vertices: n.id(b"vertices"),
            n_knots: n.id(b"n_knots"),
            n_vertices: n.id(b"n_vertices"),
            vertex_dim: n.id(b"vertex_dim"),
            rational: n.id(b"rational"),
            degree: n.id(b"degree"),
            u_knots: n.id(b"u_knots"),
            v_knots: n.id(b"v_knots"),
            u_knot_mult: n.id(b"u_knot_mult"),
            v_knot_mult: n.id(b"v_knot_mult"),
            n_u_knots: n.id(b"n_u_knots"),
            n_v_knots: n.id(b"n_v_knots"),
            n_u_vertices: n.id(b"n_u_vertices"),
            n_v_vertices: n.id(b"n_v_vertices"),
            u_degree: n.id(b"u_degree"),
            v_degree: n.id(b"v_degree"),
            x_axis: n.id(b"x_axis"),
            normal: n.id(b"normal"),
            axis: n.id(b"axis"),
            radius: n.id(b"radius"),
            sin_half_angle: n.id(b"sin_half_angle"),
            cos_half_angle: n.id(b"cos_half_angle"),
            centre: n.id(b"centre"),
            major_radius: n.id(b"major_radius"),
            minor_radius: n.id(b"minor_radius"),
            basis_curve: n.id(b"basis_curve"),
            chart: n.id(b"chart"),
            hvec: n.id(b"hvec"),
            b_curve: n.id(b"b_curve"),
            offset: n.id(b"offset"),
            section: n.id(b"section"),
            sweep: n.id(b"sweep"),
            profile: n.id(b"profile"),
            base: n.id(b"base"),
            spine: n.id(b"spine"),
            range: n.id(b"range"),
            blend: n.id(b"blend"),
            end_param: n.id(b"end_param"),
            start_param: n.id(b"start_param"),
            end: n.id(b"end"),
            start: n.id(b"start"),
            direction: n.id(b"direction"),
            point_1: n.id(b"point_1"),
            point_2: n.id(b"point_2"),
            parm_1: n.id(b"parm_1"),
            parm_2: n.id(b"parm_2"),
        }
    }
}

/// A node's field read the ways the JavaScript did.
struct Get<'a> {
    nodes: &'a Nodes,
    f: F,
    /// Whether curves are wanted as near as they can be had, for an exact
    /// shape, rather than as near as they are drawn.
    fine: bool,
}

impl<'a> Get<'a> {
    /// get(k): the node at a truthy index, else null.
    fn node(&self, k: Option<f64>) -> Option<&'a Node> {
        let k = k?;
        if !unc_geometry::truthy(k) {
            return None;
        }
        self.nodes.get(k)
    }
    /// A number field (undefined: None).
    fn num(&self, n: &Node, field: u32) -> Option<f64> {
        match n.get(field)? {
            Val::Num(x) => Some(*x),
            _ => None,
        }
    }
    /// A pointer field, followed.
    fn at(&self, n: &Node, field: u32) -> Option<&'a Node> {
        self.node(self.num(n, field))
    }
    /// A vector field ([x, y, z]).
    fn v3(&self, n: &Node, field: u32) -> Option<V3> {
        n.get(field)?.numbers().map(v3_of)
    }
    fn nums<'b>(&self, n: &'b Node, field: u32) -> Option<&'b [f64]> {
        n.get(field)?.numbers()
    }
    /// `node.field === 'x'`.
    fn is(&self, n: &Node, field: u32, s: &[u8]) -> bool {
        n.get(field).and_then(Val::text) == Some(s)
    }
    fn kind(&self, n: &Node, s: &[u8]) -> bool {
        self.is(n, self.f.kind, s)
    }
    /// Truthiness of a field, as JavaScript sees it.
    fn truthy(&self, n: &Node, field: u32) -> bool {
        match n.get(field) {
            None => false,
            Some(Val::Num(x)) => unc_geometry::truthy(*x),
            Some(value) => value.text().is_none_or(|s| !s.is_empty()),
        }
    }
}

/// JavaScript's slice(0, end) on an array, end possibly NaN or Infinity.
fn head(values: &[f64], end: f64) -> &[f64] {
    if end.is_nan() {
        return &values[..0];
    }
    let n = if end < 0.0 { (values.len() as f64 + end).max(0.0) } else { end.min(values.len() as f64) };
    &values[..n as usize]
}

/// arcPieces.
fn arc_pieces(radius: f64, angle: f64) -> f64 {
    let r = radius.abs() * CM;
    let step = if r > 0.004 { jmin(PI / 24.0, jmax(PI / 96.0, 2.0 * unsafe { acos(1.0 - 0.004 / r) })) } else { PI / 24.0 };
    jmin(720.0, jmax(2.0, (angle.abs() / step).ceil()))
}

// ---------- B-splines ----------

/// nurbsOf: a NURBS node's knots, expanded, and its control points
/// (weights divided out), or None.
struct Nurbs {
    degree: f64,
    knots: Vec<f64>,
    points: Vec<(Vec<f64>, f64)>,
}

fn nurbs_of(g: &Get, nurbs: Option<&Node>) -> Option<Nurbs> {
    let nurbs = nurbs?;
    let f = &g.f;
    let n_knots = g.num(nurbs, f.n_knots).unwrap_or(f64::INFINITY);
    let set = head(g.nums(g.at(nurbs, f.knots)?, f.knots)?, n_knots);
    let mult = head(g.nums(g.at(nurbs, f.knot_mult)?, f.mult)?, n_knots);
    let dim_f = g.num(nurbs, f.vertex_dim).unwrap_or(f64::NAN);
    let raw = head(g.nums(g.at(nurbs, f.bspline_vertices)?, f.vertices)?, g.num(nurbs, f.n_vertices).unwrap_or(f64::INFINITY) * dim_f);
    let mut knots = Vec::new();
    for (i, &k) in set.iter().enumerate() {
        let times = mult.get(i).copied().unwrap_or(f64::NAN);
        let mut m = 0.0;
        while m < times {
            knots.push(k);
            m += 1.0;
        }
    }
    let rational = g.truthy(nurbs, f.rational);
    let mut points = Vec::new();
    if dim_f >= 1.0 {
        let dim = dim_f as usize;
        let mut k = 0;
        while k + dim <= raw.len() {
            let w = if rational { raw[k + dim - 1] } else { 1.0 };
            let count = if rational { dim - 1 } else { dim };
            points.push(((0..count).map(|m| raw[k + m] / w).collect(), w));
            k += dim;
        }
    }
    let degree = g.num(nurbs, f.degree).unwrap_or(f64::NAN);
    if knots.len() as f64 != points.len() as f64 + degree + 1.0 {
        return None;
    }
    Some(Nurbs { degree, knots, points })
}

/// The highest degree that `spot` takes: programs rarely go past 5.
const STEEPEST: usize = 7;

/// de Boor's steps over whole numbers and with nothing allocated, as an edge
/// takes a thousand of them: what `de_boor` works out, for knots and points that
/// are as they should be. `row` gives a point's coordinates times its weight,
/// with the weight last, and `rising` says that the knots never fall, so that
/// the span among them is found by halves. None for what is left to `de_boor`.
fn spot<const N: usize>(degree: f64, knots: &[f64], rising: bool, count: usize, t: f64, row: impl Fn(usize) -> [f64; N]) -> Option<[f64; N]> {
    let whole = degree as usize;
    if !(degree >= 0.0 && degree.fract() == 0.0) || whole > STEEPEST || knots.len() != count + whole + 1 || count < whole + 1 {
        return None;
    }
    let t = jmin(knots[count], jmax(knots[whole], t));
    let inner = &knots[whole + 1..count];
    let span = whole + if rising { inner.partition_point(|&k| t >= k) } else { inner.iter().take_while(|&&k| t >= k).count() };
    let first = span - whole;
    let mut d = [[0.0; N]; STEEPEST + 1];
    for (j, slot) in d[..=whole].iter_mut().enumerate() {
        *slot = row(first + j);
    }
    for r in 1..=whole {
        for j in (r..=whole).rev() {
            let i = first + j;
            let den = knots[i + whole - r + 1] - knots[i];
            let a = if unc_geometry::truthy(den) { (t - knots[i]) / den } else { 0.0 };
            for m in 0..N {
                d[j][m] = (1.0 - a) * d[j - 1][m] + a * d[j][m];
            }
        }
    }
    let mut out = d[whole];
    let w = unc_geometry::or(out[N - 1], 1.0);
    for x in &mut out[..N - 1] {
        *x /= w;
    }
    Some(out)
}

/// deBoor on homogeneous points, any dimension, as the JavaScript had it.
fn de_boor(degree: f64, knots: &[f64], points: &[(Vec<f64>, f64)], t: f64) -> R<Vec<f64>> {
    let k = |i: f64| -> f64 {
        if i >= 0.0 && i.fract() == 0.0 && (i as usize) < knots.len() {
            knots[i as usize]
        } else {
            f64::NAN
        }
    };
    let lo = k(degree);
    let hi = k(knots.len() as f64 - degree - 1.0);
    let t = jmin(hi, jmax(lo, t));
    let mut span = degree;
    while span < knots.len() as f64 - degree - 2.0 && t >= k(span + 1.0) {
        span += 1.0;
    }
    let dim = points.first().ok_or(Thrown("no points"))?.0.len();
    let mut d: Vec<Vec<f64>> = Vec::new();
    let mut j = 0.0;
    while j <= degree {
        let i = span - degree + j;
        if !(i >= 0.0) || i as usize >= points.len() {
            return Err(Thrown("past the points"));
        }
        let (p, w) = &points[i as usize];
        let mut row: Vec<f64> = p.iter().map(|x| x * w).collect();
        row.push(*w);
        d.push(row);
        j += 1.0;
    }
    let mut r = 1.0;
    while r <= degree {
        let mut j = degree;
        while j >= r {
            let i = span - degree + j;
            let den = k(i + degree - r + 1.0) - k(i);
            let a = if unc_geometry::truthy(den) { (t - k(i)) / den } else { 0.0 };
            let (ju, jl) = (j as usize, j as usize - 1);
            for m in 0..=dim {
                let prev = d[jl].get(m).copied().unwrap_or(f64::NAN);
                let cur = d[ju].get(m).copied().unwrap_or(f64::NAN);
                if m < d[ju].len() {
                    d[ju][m] = (1.0 - a) * prev + a * cur;
                }
            }
            j -= 1.0;
        }
        r += 1.0;
    }
    let last = d.get(degree as usize).ok_or(Thrown("no span"))?;
    let w = unc_geometry::or(last.get(dim).copied().unwrap_or(f64::NAN), 1.0);
    Ok(last[..dim.min(last.len())].iter().map(|x| x / w).collect())
}

/// The points of a spline that bear on `t` and their knots, with `t` kept
/// within its range; or all of them, where they aren't as they should be.
fn near(degree: f64, knots: &[f64], count: usize, t: f64) -> (std::ops::Range<usize>, &[f64], f64) {
    let d = degree as usize;
    if !(degree >= 0.0 && degree.fract() == 0.0) || t.is_nan() || knots.len() != count + d + 1 || count < d + 1 {
        return (0..count, knots, t);
    }
    let t = jmin(knots[count], jmax(knots[d], t));
    let mut span = d;
    while span < count - 1 && t >= knots[span + 1] {
        span += 1;
    }
    (span - d..span + 1, &knots[span - d..span + d + 2], t)
}

/// splineCurveOf.
struct SplineCurve {
    n: Nurbs,
    /// How many coordinates its points have, or 0 if they differ in it.
    wide: usize,
    rising: bool,
    lo: f64,
    hi: f64,
}

impl SplineCurve {
    /// Its point at `t`; of a curve in a surface's parameters, the first two.
    fn at(&self, t: f64) -> R<V3> {
        let Nurbs { degree, knots, points } = &self.n;
        let found = match self.wide {
            3 => spot(*degree, knots, self.rising, points.len(), t, |k| {
                let (p, w) = &points[k];
                [p[0] * w, p[1] * w, p[2] * w, *w]
            })
            .map(|[x, y, z, _]| [x, y, z]),
            2 => spot(*degree, knots, self.rising, points.len(), t, |k| {
                let (p, w) = &points[k];
                [p[0] * w, p[1] * w, *w]
            })
            .map(|[u, v, _]| [u, v, f64::NAN]),
            _ => None,
        };
        match found {
            Some(p) => Ok(p),
            None => de_boor(*degree, knots, points, t).map(|p| v3_of(&p)),
        }
    }
    fn count(&self) -> usize {
        self.n.points.len()
    }
    /// The pieces it is drawn in: more where it winds.
    fn pieces(&self) -> f64 {
        unc_geometry::pieces_for(unc_geometry::turning(self.n.points.iter().map(|p| v3_of(&p.0))), jmin(512.0, jmax(16.0, (self.count() * 6) as f64)))
    }
    /// How far one of its coordinates moves in all, by its control points.
    fn travel(&self, axis: usize) -> f64 {
        self.n.points.windows(2).map(|w| (w[1].0.get(axis).copied().unwrap_or(0.0) - w[0].0.get(axis).copied().unwrap_or(0.0)).abs()).sum()
    }
}

fn spline_curve_of(g: &Get, curve: &Node) -> Option<SplineCurve> {
    let n = nurbs_of(g, g.at(curve, g.f.nurbs))?;
    if n.points.len() < 2 {
        return None;
    }
    let idx = |i: f64| if i >= 0.0 && (i as usize) < n.knots.len() { n.knots[i as usize] } else { f64::NAN };
    let lo = idx(n.degree);
    let hi = idx(n.knots.len() as f64 - n.degree - 1.0);
    let wide = n.points[0].0.len();
    let wide = if n.points.iter().all(|(p, _)| p.len() == wide) { wide } else { 0 };
    let rising = n.knots.windows(2).all(|k| k[0] <= k[1]);
    Some(SplineCurve { n, wide, rising, lo, hi })
}

fn v3_of(v: &[f64]) -> V3 {
    [v.first().copied().unwrap_or(f64::NAN), v.get(1).copied().unwrap_or(f64::NAN), v.get(2).copied().unwrap_or(f64::NAN)]
}

// ---------- surfaces' own parameters ----------

/// splineOf: a B-surface as rows of control points in u (each a row in v).
struct SplineSurf {
    du: f64,
    dv: f64,
    ku: Vec<f64>,
    kv: Vec<f64>,
    rows: Vec<Vec<(V3, f64)>>,
}

impl SplineSurf {
    fn at(&self, u: f64, v: f64) -> R<V3> {
        // Each row along v, then down the column of results along u: only of
        // the points that bear on this place.
        let (rows, ku, u) = near(self.du, &self.ku, self.rows.len(), u);
        let (across, kv, v) = near(self.dv, &self.kv, self.rows.first().map_or(0, |r| r.len()), v);
        if let Some(p) = self.spot(rows.clone(), ku, u, across.clone(), kv, v) {
            return Ok(p);
        }
        let mut column = Vec::new();
        for row in &self.rows[rows] {
            let points: Vec<(Vec<f64>, f64)> = row[across.clone()].iter().map(|(p, w)| (vec![p[0] * w, p[1] * w, p[2] * w, *w], 1.0)).collect();
            let hom = de_boor(self.dv, kv, &points, v)?;
            column.push((hom[..3].iter().map(|c| c / hom[3]).collect::<Vec<f64>>(), hom[3]));
        }
        de_boor(self.du, ku, &column, u).map(|p| v3_of(&p))
    }

    /// The same, for a spline that is as it should be.
    fn spot(&self, rows: std::ops::Range<usize>, ku: &[f64], u: f64, across: std::ops::Range<usize>, kv: &[f64], v: f64) -> Option<V3> {
        let mut column = [[0.0; 4]; STEEPEST + 1];
        if rows.len() > column.len() {
            return None;
        }
        for (row, slot) in self.rows[rows.clone()].iter().zip(&mut column) {
            let points = row.get(across.clone())?;
            let [x, y, z, w, _] = spot(self.dv, kv, false, points.len(), v, |k| {
                let (p, w) = points[k];
                [p[0] * w, p[1] * w, p[2] * w, w, 1.0]
            })?;
            *slot = [x / w * w, y / w * w, z / w * w, w];
        }
        spot(self.du, ku, false, rows.len(), u, |k| column[k]).map(|[x, y, z, _]| [x, y, z])
    }
}

fn spline_of(g: &Get, surface: &Node) -> Option<SplineSurf> {
    let f = &g.f;
    let nurbs = g.at(surface, f.nurbs)?;
    let expand = |set: u32, mult: u32, count: f64| -> Vec<f64> {
        let mut out = Vec::new();
        let knots = g.at(nurbs, set).and_then(|n| g.nums(n, f.knots)).unwrap_or(&[]);
        let mults = g.at(nurbs, mult).and_then(|n| g.nums(n, f.mult)).unwrap_or(&[]);
        for (i, &k) in head(knots, count).iter().enumerate() {
            let times = mults.get(i).copied().unwrap_or(f64::NAN);
            let mut m = 0.0;
            while m < times {
                out.push(k);
                m += 1.0;
            }
        }
        out
    };
    let ku = expand(f.u_knots, f.u_knot_mult, g.num(nurbs, f.n_u_knots).unwrap_or(f64::INFINITY));
    let kv = expand(f.v_knots, f.v_knot_mult, g.num(nurbs, f.n_v_knots).unwrap_or(f64::INFINITY));
    let nu = g.num(nurbs, f.n_u_vertices).unwrap_or(f64::NAN);
    let nv = g.num(nurbs, f.n_v_vertices).unwrap_or(f64::NAN);
    let dim = g.num(nurbs, f.vertex_dim).unwrap_or(f64::NAN);
    let raw = head(g.at(nurbs, f.bspline_vertices).and_then(|n| g.nums(n, f.vertices))?, nu * nv * dim);
    let du = g.num(nurbs, f.u_degree).unwrap_or(f64::NAN);
    let dv = g.num(nurbs, f.v_degree).unwrap_or(f64::NAN);
    if raw.len() as f64 != nu * nv * dim || ku.len() as f64 != nu + du + 1.0 || kv.len() as f64 != nv + dv + 1.0 {
        return None;
    }
    let rational = g.truthy(nurbs, f.rational);
    let (nu, nv, dim) = (nu as usize, nv as usize, dim as usize);
    let at = |k: usize| raw.get(k).copied().unwrap_or(f64::NAN);
    let rows = (0..nu)
        .map(|i| {
            (0..nv)
                .map(|j| {
                    let k = (i * nv + j) * dim;
                    let w = if rational { at(k + 3) } else { 1.0 };
                    ([at(k) / w, at(k + 1) / w, at(k + 2) / w], w)
                })
                .collect()
        })
        .collect();
    Some(SplineSurf { du, dv, ku, kv, rows })
}

/// surfaceAt: (u, v) -> point in Parasolid's own parameterisation.
enum SurfAt {
    Plane { pvec: V3, x: V3, y: V3 },
    Cylinder { pvec: V3, axis: V3, x: V3, y: V3, radius: f64 },
    Cone { pvec: V3, axis: V3, x: V3, y: V3, radius: f64, slope: f64 },
    Sphere { centre: V3, axis: V3, x: V3, y: V3, radius: f64 },
    Torus { centre: V3, axis: V3, x: V3, y: V3, major: f64, minor: f64 },
    Spline(SplineSurf),
    /// A curve moved along a line: C(u) + v D.
    Swept { section: Box<CurveAt>, along: V3 },
    /// A curve turned about an axis by v.
    Spun { profile: Box<CurveAt>, base: V3, axis: V3 },
    /// Another surface moved out along its normal, Pu x Pv.
    Offset { under: Box<SurfAt>, distance: f64 },
}

/// A curve in Parasolid's own parameterisation.
enum CurveAt {
    Line { pvec: V3, direction: V3 },
    Conic { centre: V3, x: V3, y: V3, a: f64, b: f64 },
    Spline(SplineCurve),
    On { surface: SurfAt, flat: SplineCurve },
}

impl CurveAt {
    fn at(&self, t: f64) -> R<V3> {
        Ok(match self {
            CurveAt::Line { pvec, direction } => add3(*pvec, scale3(*direction, t)),
            CurveAt::Conic { centre, x, y, a, b } => unsafe { add3(*centre, add3(scale3(*x, a * cos(t)), scale3(*y, b * sin(t)))) },
            CurveAt::Spline(s) => s.at(t)?,
            CurveAt::On { surface, flat } => {
                let uv = flat.at(t)?;
                surface.at(uv[0], uv[1])?
            }
        })
    }

    /// A small step of its parameter, and enough samples to see each of
    /// its bends when it moves by `travel`.
    fn step(&self) -> f64 {
        match self {
            CurveAt::Spline(s) | CurveAt::On { flat: s, .. } => (s.hi - s.lo) * 1e-6,
            _ => 1e-6,
        }
    }
    fn samples(&self, travel: f64) -> f64 {
        match self {
            CurveAt::Line { .. } => 0.0,
            CurveAt::Conic { .. } => travel * 8.0,
            CurveAt::Spline(s) => s.pieces(),
            CurveAt::On { surface, flat } => surface.samples(flat),
        }
    }
}

fn curve_at(g: &Get, curve: Option<&Node>) -> R<Option<CurveAt>> {
    let Some(c) = curve else { return Ok(None) };
    let f = &g.f;
    let need = |v: Option<V3>| v.ok_or(Thrown("undefined"));
    let num = |field: u32| g.num(c, field).unwrap_or(f64::NAN);
    Ok(if g.kind(c, b"TRIMMED_CURVE") {
        curve_at(g, g.at(c, f.basis_curve))?
    } else if g.kind(c, b"LINE") {
        Some(CurveAt::Line { pvec: need(g.v3(c, f.pvec))?, direction: need(g.v3(c, f.direction))? })
    } else if g.kind(c, b"CIRCLE") || g.kind(c, b"ELLIPSE") {
        let x = unit3(need(g.v3(c, f.x_axis))?);
        let y = cross3(unit3(need(g.v3(c, f.normal))?), x);
        let circle = g.kind(c, b"CIRCLE");
        let (a, b) = if circle { (num(f.radius), num(f.radius)) } else { (num(f.major_radius), num(f.minor_radius)) };
        Some(CurveAt::Conic { centre: need(g.v3(c, f.centre))?, x, y, a, b })
    } else if g.kind(c, b"B_CURVE") {
        spline_curve_of(g, c).map(CurveAt::Spline)
    } else if g.kind(c, b"SP_CURVE") {
        let surface = surface_at(g, g.at(c, f.surface))?;
        let flat = g.at(c, f.b_curve).and_then(|b| spline_curve_of(g, b));
        match (surface, flat) {
            (Some(surface), Some(flat)) => Some(CurveAt::On { surface, flat }),
            _ => None,
        }
    } else {
        None
    })
}

impl SurfAt {
    fn at(&self, u: f64, v: f64) -> R<V3> {
        unsafe {
            Ok(match self {
                SurfAt::Plane { pvec, x, y } => add3(*pvec, add3(scale3(*x, u), scale3(*y, v))),
                SurfAt::Cylinder { pvec, axis, x, y, radius } => add3(*pvec, add3(scale3(*axis, v), add3(scale3(*x, radius * cos(u)), scale3(*y, radius * sin(u))))),
                SurfAt::Cone { pvec, axis, x, y, radius, slope } => {
                    let r = radius + v * slope;
                    add3(*pvec, add3(scale3(*axis, v), add3(scale3(*x, r * cos(u)), scale3(*y, r * sin(u)))))
                }
                SurfAt::Sphere { centre, axis, x, y, radius } => add3(*centre, add3(scale3(*axis, radius * sin(v)), scale3(add3(scale3(*x, cos(u)), scale3(*y, sin(u))), radius * cos(v)))),
                SurfAt::Torus { centre, axis, x, y, major, minor } => {
                    let r = major + minor * cos(v);
                    add3(*centre, add3(scale3(*axis, minor * sin(v)), add3(scale3(*x, r * cos(u)), scale3(*y, r * sin(u)))))
                }
                SurfAt::Spline(s) => s.at(u, v)?,
                SurfAt::Swept { section, along } => add3(section.at(u)?, scale3(*along, v)),
                SurfAt::Spun { profile, base, axis } => {
                    let q = sub3(profile.at(u)?, *base);
                    let up = scale3(*axis, dot3(q, *axis));
                    let x = sub3(q, up);
                    add3(*base, add3(up, add3(scale3(x, cos(v)), scale3(cross3(*axis, x), sin(v)))))
                }
                SurfAt::Offset { under, distance } => {
                    let [hu, hv] = under.steps();
                    let pu = sub3(under.at(u + hu, v)?, under.at(u - hu, v)?);
                    let pv = sub3(under.at(u, v + hv)?, under.at(u, v - hv)?);
                    add3(under.at(u, v)?, scale3(unit3(cross3(pu, pv)), *distance))
                }
            })
        }
    }

    /// Small steps of its parameters.
    fn steps(&self) -> [f64; 2] {
        match self {
            SurfAt::Spline(s) => {
                let across = |k: &[f64]| (k[k.len() - 1] - k[0]) * 1e-6;
                [across(&s.ku), across(&s.kv)]
            }
            SurfAt::Swept { section, .. } => [section.step(), 1e-6],
            SurfAt::Spun { profile, .. } => [profile.step(), 1e-6],
            SurfAt::Offset { under, .. } => under.steps(),
            _ => [1e-6, 1e-6],
        }
    }

    /// How many samples of a curve given by its parameters show each bend
    /// it takes round the surface.
    fn samples(&self, flat: &SplineCurve) -> f64 {
        let round = |axis: usize| flat.travel(axis) * 8.0;
        match self {
            SurfAt::Plane { .. } => 0.0,
            SurfAt::Cylinder { .. } | SurfAt::Cone { .. } => round(0),
            SurfAt::Sphere { .. } | SurfAt::Torus { .. } => round(0) + round(1),
            SurfAt::Spline(s) => {
                let row = |j: usize| unc_geometry::turning(s.rows.iter().map(move |r| r[j].0));
                let along = (0..s.rows[0].len()).map(row).fold(0.0, f64::max);
                let across = s.rows.iter().map(|r| unc_geometry::turning(r.iter().map(|p| p.0))).fold(0.0, f64::max);
                (along + across) * 8.0
            }
            SurfAt::Swept { section, .. } => section.samples(flat.travel(0)),
            SurfAt::Spun { profile, .. } => profile.samples(flat.travel(0)) + round(1),
            SurfAt::Offset { under, .. } => under.samples(flat),
        }
    }
}

fn surface_at(g: &Get, surface: Option<&Node>) -> R<Option<SurfAt>> {
    let Some(s) = surface else { return Ok(None) };
    let f = &g.f;
    let x = g.v3(s, f.x_axis).map(unit3);
    let need = |v: Option<V3>| v.ok_or(Thrown("undefined"));
    let num = |field: u32| g.num(s, field).unwrap_or(f64::NAN);
    Ok(Some(if g.kind(s, b"PLANE") {
        let x = need(x)?;
        SurfAt::Plane { pvec: need(g.v3(s, f.pvec))?, x, y: cross3(need(g.v3(s, f.normal))?, x) }
    } else if g.kind(s, b"CYLINDER") {
        let x = need(x)?;
        let axis = need(g.v3(s, f.axis))?;
        SurfAt::Cylinder { pvec: need(g.v3(s, f.pvec))?, axis, x, y: cross3(axis, x), radius: num(f.radius) }
    } else if g.kind(s, b"CONE") {
        let x = need(x)?;
        let axis = need(g.v3(s, f.axis))?;
        SurfAt::Cone { pvec: need(g.v3(s, f.pvec))?, axis, x, y: cross3(axis, x), radius: num(f.radius), slope: num(f.sin_half_angle) / num(f.cos_half_angle) }
    } else if g.kind(s, b"SPHERE") {
        let x = need(x)?;
        let axis = need(g.v3(s, f.axis))?;
        SurfAt::Sphere { centre: need(g.v3(s, f.centre))?, axis, x, y: cross3(axis, x), radius: num(f.radius) }
    } else if g.kind(s, b"TORUS") {
        let x = need(x)?;
        let axis = need(g.v3(s, f.axis))?;
        SurfAt::Torus { centre: need(g.v3(s, f.centre))?, axis, x, y: cross3(axis, x), major: num(f.major_radius), minor: num(f.minor_radius) }
    } else if g.kind(s, b"B_SURFACE") {
        match spline_of(g, s) {
            Some(sp) => SurfAt::Spline(sp),
            None => return Ok(None),
        }
    } else if g.kind(s, b"SWEPT_SURF") {
        let Some(section) = curve_at(g, g.at(s, f.section))? else { return Ok(None) };
        SurfAt::Swept { section: Box::new(section), along: need(g.v3(s, f.sweep))? }
    } else if g.kind(s, b"SPUN_SURF") {
        let Some(profile) = curve_at(g, g.at(s, f.profile))? else { return Ok(None) };
        SurfAt::Spun { profile: Box::new(profile), base: need(g.v3(s, f.base))?, axis: unit3(need(g.v3(s, f.axis))?) }
    } else if g.kind(s, b"OFFSET_SURF") {
        let Some(under) = g.at(s, f.surface) else { return Ok(None) };
        let Some(at) = surface_at(g, Some(under))? else { return Ok(None) };
        SurfAt::Offset { under: Box::new(at), distance: num(f.offset) * natural_sign(g, under) }
    } else {
        return Ok(None);
    }))
}

// ---------- edges ----------

fn point_of(g: &Get, vertex: Option<f64>) -> Option<V3> {
    let v = g.node(vertex)?;
    let p = g.at(v, g.f.point)?;
    g.v3(p, g.f.pvec)
}

/// The curve a run of points is along, from its first point to its last.
enum Along {
    Line,
    /// centre + x cos t + y sin t, from one angle to another.
    Conic { centre: V3, x: V3, y: V3, from: f64, to: f64 },
    Spline { spline: SplineCurve, from: f64, to: f64 },
    /// One with no formula of its own.
    Points,
    /// Straight, for want of a curve that can be read.
    Unread,
}

struct Run {
    points: Vec<V3>,
    along: Along,
}

/// The two vertices of an edge, from its backward one to its forward one.
fn edge_ends(g: &Get, edge: &Node) -> [Option<f64>; 2] {
    let f = &g.f;
    let Some(fin) = g.at(edge, f.halfedge) else { return [None, None] };
    let forward = g.num(fin, f.vertex);
    let backward = g.at(fin, f.other).and_then(|o| g.num(o, f.vertex));
    if g.is(fin, f.sense, b"-") {
        [forward, backward]
    } else {
        [backward, forward]
    }
}

/// edgeRun: the positions an edge passes through, from its backward vertex
/// to its forward vertex (or once round, for an edge with no vertices).
fn edge_run(g: &Get, edge: Option<&Node>) -> R<Option<Run>> {
    let f = &g.f;
    let edge = edge.ok_or(Thrown("no edge"))?;
    let fin = g.at(edge, f.halfedge);
    let [start, end] = edge_ends(g, edge).map(|v| point_of(g, v));
    if let Some(run) = curve_run(g, g.at(edge, f.curve), start, end, true)? {
        return Ok(Some(run));
    }
    // A tolerant edge has no curve of its own; its fins' curves stand in,
    // the first that can be read. Each runs its own fin's way.
    let mut fi = fin;
    let mut n = 0;
    while let (Some(at), true) = (fi, n < 8) {
        let along = g.is(at, f.sense, b"-") == fin.is_some_and(|x| g.is(x, f.sense, b"-"));
        if let Some(run) = curve_run(g, g.at(at, f.curve), start, end, along)? {
            return Ok(Some(run));
        }
        fi = g.at(at, f.other);
        n += 1;
    }
    Ok(match (start, end) {
        (Some(s), Some(e)) => Some(Run { points: vec![s, e], along: Along::Unread }),
        _ => None,
    })
}

/// curveRun: the run of a curve from `start` to `end`; `along` is whether
/// the edge goes the curve's way (known for sure only from its ends).
fn curve_run(g: &Get, curve: Option<&Node>, start: Option<V3>, end: Option<V3>, along: bool) -> R<Option<Run>> {
    let f = &g.f;
    let Some(mut curve) = curve else { return Ok(None) };
    let ring = start.is_none() || end.is_none();
    let mut sense = !g.is(curve, f.sense, b"-");
    if g.kind(curve, b"TRIMMED_CURVE") {
        // It goes from parm_1 to parm_2 of the curve it trims, which is
        // backwards for one whose own sense is reversed.
        let trimmed = curve;
        let Some(basis) = g.at(trimmed, f.basis_curve) else { return Ok(None) };
        curve = basis;
        sense = match (g.num(trimmed, f.parm_1), g.num(trimmed, f.parm_2)) {
            (Some(a), Some(b)) if a != b => a < b,
            _ => sense != g.is(basis, f.sense, b"-"),
        };
        let mut same = along;
        if let (Some(s), Some(e), Some(p), Some(q)) = (start, end, g.v3(trimmed, f.point_1), g.v3(trimmed, f.point_2)) {
            let forward = distance3(s, p) + distance3(e, q);
            let backward = distance3(s, q) + distance3(e, p);
            if (forward - backward).abs() > 1e-9 {
                same = forward < backward;
            }
        }
        sense = sense == same;
    } else {
        sense = sense == along;
    }
    let need = |v: Option<V3>| v.ok_or(Thrown("undefined"));
    if g.kind(curve, b"LINE") {
        return Ok(if ring { None } else { Some(Run { points: vec![start.unwrap(), end.unwrap()], along: Along::Line }) });
    }
    let circle = g.kind(curve, b"CIRCLE");
    if circle || g.kind(curve, b"ELLIPSE") {
        let c = need(g.v3(curve, f.centre))?;
        let n = unit3(need(g.v3(curve, f.normal))?);
        let x = unit3(need(g.v3(curve, f.x_axis))?);
        let y = cross3(n, x);
        let num = |field: u32| g.num(curve, field).unwrap_or(f64::NAN);
        let a = if circle { num(f.radius) } else { num(f.major_radius) };
        let b = if circle { num(f.radius) } else { num(f.minor_radius) };
        let at = |t: f64| unsafe { add3(c, add3(scale3(x, a * cos(t)), scale3(y, b * sin(t)))) };
        let param = |p: V3| {
            let q = sub3(p, c);
            unsafe { atan2(dot3(q, y) / b, dot3(q, x) / a) }
        };
        let t0 = if ring { 0.0 } else { param(start.unwrap()) };
        let sweep = if ring || distance3(start.unwrap(), end.unwrap()) < 1e-9 {
            TWO_PI
        } else {
            let t1 = param(end.unwrap());
            unc_geometry::or((((if sense { t1 - t0 } else { t0 - t1 }) % TWO_PI) + TWO_PI) % TWO_PI, TWO_PI)
        };
        let turn = if sense { 1.0 } else { -1.0 };
        let pieces = arc_pieces(a, sweep);
        let mut out = vec![if ring { at(t0) } else { start.unwrap() }];
        let mut k = 1.0;
        while k < pieces {
            out.push(at(t0 + (turn * sweep * k) / pieces));
            k += 1.0;
        }
        out.push(if ring { at(t0) } else { end.unwrap() });
        return Ok(Some(Run { points: out, along: Along::Conic { centre: c, x: scale3(x, a), y: scale3(y, b), from: t0, to: t0 + turn * sweep } }));
    }
    if g.kind(curve, b"B_CURVE") {
        let Some(spline) = spline_curve_of(g, curve) else { return Ok(None) };
        let at = |t: f64| spline.at(t);
        let (points, _, [from, to]) = parametric_run(spline.lo, spline.hi, &at, start, end, sense, spline.pieces())?;
        return Ok(Some(Run { points, along: Along::Spline { spline, from, to } }));
    }
    if g.kind(curve, b"INTERSECTION") {
        let Some(chart) = chart_of(g, curve) else { return Ok(None) };
        if chart.len() < 2 {
            return Ok(None);
        }
        let between = Between::of(g, curve, &chart);
        if ring {
            let whole = between.follow(chart);
            return Ok(Some(Run { points: if sense { whole } else { whole.into_iter().rev().collect() }, along: Along::Points }));
        }
        let (start, end) = (start.unwrap(), end.unwrap());
        let last = chart.len() - 1;
        // Where along the chart a point is: its piece, and how far along it.
        let nearest = |p: V3| {
            let (mut best, mut miss) = (0.0, f64::INFINITY);
            for k in 0..last {
                let step = sub3(chart[k + 1], chart[k]);
                let long = dot3(step, step);
                let part = if long > 0.0 { jmin(1.0, jmax(0.0, dot3(sub3(p, chart[k]), step) / long)) } else { 0.0 };
                let d = distance3(add3(chart[k], scale3(step, part)), p);
                if d < miss - 1e-12 {
                    (best, miss) = (k as f64 + part, d);
                }
            }
            best
        };
        let (mut t0, mut t1) = (nearest(start), nearest(end));
        // (An edge that comes back to its own vertex goes all the way round,
        // though its chart's ends are only as near that as the edge is.)
        let whole = distance3(start, end) < 1e-9 && distance3(chart[0], start).max(distance3(chart[last], start)) < 1e-4;
        let closed = last > 2 && (whole || meets(chart[0], chart[last]));
        let round = last as f64;
        // Less than this apart (of one piece) is the same place.
        const SAME: f64 = 1e-6;
        // Where its two surfaces only touch, a curve that comes back there
        // stops just short of it both ways. An edge from that place is then as
        // near one end of the chart as the other, and leaves by the one that
        // takes it the curve's way.
        if !closed && last > 2 && (t0 <= t1) != sense && distance3(chart[0], chart[last]) < 1e-4 {
            if t0 < SAME || t0 > round - SAME {
                t0 = if t0 < SAME { round } else { 0.0 };
            } else if t1 < SAME || t1 > round - SAME {
                t1 = if t1 < SAME { round } else { 0.0 };
            }
        }
        let forward = if closed { sense } else { t0 <= t1 };
        if closed {
            if forward && t1 < t0 + SAME {
                t1 += round;
            } else if !forward && t0 < t1 + SAME {
                t0 += round;
            }
        }
        let mut out = vec![start];
        let (from, to) = if forward { (t0, t1) } else { (t1, t0) };
        let mut run: Vec<V3> = Vec::new();
        let mut k = (from + SAME).ceil();
        while k < to - SAME {
            let at = k as usize;
            run.push(chart[if closed { at % last } else { at }]);
            k += 1.0;
        }
        if !forward {
            run.reverse();
        }
        out.extend(run);
        out.push(end);
        return Ok(Some(Run { points: between.follow(out), along: Along::Points }));
    }
    if g.kind(curve, b"SP_CURVE") {
        let on = surface_at(g, g.at(curve, f.surface))?;
        let flat = g.at(curve, f.b_curve);
        let spline = flat.and_then(|fl| spline_curve_of(g, fl));
        let (Some(on), Some(spline)) = (on, spline) else { return Ok(None) };
        let (lo, hi) = (spline.lo, spline.hi);
        let run = |on: &SurfAt| -> R<(Vec<V3>, f64)> {
            let at = |t: f64| -> R<V3> {
                let uv = spline.at(t)?;
                on.at(uv[0], uv[1])
            };
            let least = jmin(512.0, jmax(16.0, (spline.count() * 6) as f64));
            let samples = jmin(4096.0, jmax(least, on.samples(&spline).ceil())) as usize;
            let seen: Vec<V3> = (0..=samples).map(|k| at(lo + ((hi - lo) * k as f64) / samples as f64)).collect::<R<_>>()?;
            let (points, miss, _) = parametric_run(lo, hi, &at, start, end, sense, unc_geometry::pieces_for(unc_geometry::turning(seen.iter().copied()), least))?;
            Ok((points, miss))
        };
        let (points, miss) = run(&on)?;
        // A surface made from others is only trusted where its curve does
        // run between the edge's ends (to 0.1 mm).
        const TRUSTED: f64 = 1e-4;
        return Ok(match on {
            SurfAt::Offset { under, distance } if miss > 1e-6 => {
                let (other, other_miss) = run(&SurfAt::Offset { under, distance: -distance })?;
                let (points, miss) = if other_miss < miss { (other, other_miss) } else { (points, miss) };
                (miss <= TRUSTED).then_some(points)
            }
            SurfAt::Swept { .. } | SurfAt::Spun { .. } => (miss <= TRUSTED).then_some(points),
            _ => Some(points),
        }
        .map(|points| Run { points, along: Along::Points }));
    }
    Ok(None)
}

/// Whether a curve's ends are one point: Parasolid's own tolerance is
/// 1e-8 m, which each end can be out by.
fn meets(a: V3, b: V3) -> bool {
    distance3(a, b) < 1e-7
}

/// An intersection curve's chart: points along it, sometimes only one or two
/// between its ends however far it bends.
fn chart_of(g: &Get, curve: &Node) -> Option<Vec<V3>> {
    let Val::List(list) = g.at(curve, g.f.chart)?.get(g.f.hvec)? else { return None };
    Some(list.iter().map(|v| v.numbers().map_or([f64::NAN; 3], v3_of)).collect())
}

/// How far a point is from a surface, for those with a formula for it.
enum Level {
    Plane { pvec: V3, normal: V3 },
    Cone { pvec: V3, axis: V3, radius: f64, sine: f64, cosine: f64 },
    Sphere { centre: V3, radius: f64 },
    Torus { centre: V3, axis: V3, major: f64, minor: f64 },
    Offset { under: Box<Level>, distance: f64 },
    /// One found by its parameters.
    Foot(level::Foot),
    Bound(Box<level::Bound>),
}

impl Level {
    fn of(g: &Get, surface: Option<&Node>) -> Option<Level> {
        let s = surface?;
        let f = &g.f;
        let num = |field: u32| g.num(s, field).unwrap_or(f64::NAN);
        if g.kind(s, b"PLANE") {
            return Some(Level::Plane { pvec: g.v3(s, f.pvec)?, normal: unit3(g.v3(s, f.normal)?) });
        }
        if g.kind(s, b"SPHERE") {
            return Some(Level::Sphere { centre: g.v3(s, f.centre)?, radius: num(f.radius) });
        }
        if g.kind(s, b"OFFSET_SURF") {
            let under = g.at(s, f.surface)?;
            return Some(Level::Offset { under: Box::new(Level::of(g, Some(under))?), distance: num(f.offset) * natural_sign(g, under) });
        }
        if g.kind(s, b"CYLINDER") {
            return Some(Level::Cone { pvec: g.v3(s, f.pvec)?, axis: unit3(g.v3(s, f.axis)?), radius: num(f.radius), sine: 0.0, cosine: 1.0 });
        }
        if g.kind(s, b"CONE") {
            return Some(Level::Cone { pvec: g.v3(s, f.pvec)?, axis: unit3(g.v3(s, f.axis)?), radius: num(f.radius), sine: num(f.sin_half_angle), cosine: num(f.cos_half_angle) });
        }
        if g.kind(s, b"TORUS") {
            return Some(Level::Torus { centre: g.v3(s, f.centre)?, axis: unit3(g.v3(s, f.axis)?), major: num(f.major_radius), minor: num(f.minor_radius).abs() });
        }
        if !g.fine {
            return None;
        }
        surface_at(g, surface).ok().flatten().and_then(level::Foot::new).map(Level::Foot)
    }

    fn at(&self, p: V3) -> f64 {
        // How far along an axis a point is, and how far from it.
        let round = |origin: V3, axis: V3| {
            let q = sub3(p, origin);
            let h = dot3(q, axis);
            (h, length3(sub3(q, scale3(axis, h))))
        };
        match self {
            Level::Plane { pvec, normal } => dot3(sub3(p, *pvec), *normal),
            Level::Cone { pvec, axis, radius, sine, cosine } => {
                let (h, r) = round(*pvec, *axis);
                (r - radius) * cosine - h * sine
            }
            Level::Sphere { centre, radius } => distance3(p, *centre) - radius,
            Level::Torus { centre, axis, major, minor } => {
                let (h, r) = round(*centre, *axis);
                length3([r - major, h, 0.0]) - minor
            }
            Level::Offset { under, distance } => under.at(p) - distance,
            Level::Foot(foot) => foot.at(p),
            Level::Bound(bound) => bound.at(p),
        }
    }

    /// Whether it is found by its parameters, or is measured from one that is.
    fn found(&self) -> bool {
        match self {
            Level::Foot(_) => true,
            Level::Offset { under, .. } => under.found(),
            _ => false,
        }
    }

    fn slope(&self, p: V3) -> V3 {
        match self {
            Level::Foot(foot) => return foot.slope(p),
            Level::Offset { under, .. } if matches!(**under, Level::Foot(_)) => return under.slope(p),
            _ => {}
        }
        const H: f64 = 1e-6;
        [0, 1, 2].map(|k| {
            let (mut a, mut b) = (p, p);
            a[k] += H;
            b[k] -= H;
            (self.at(a) - self.at(b)) / (2.0 * H)
        })
    }
}

/// The two surfaces an intersection curve lies on, to put points on it
/// between its chart's.
struct Between(Option<[Level; 2]>);

impl Between {
    fn of(g: &Get, curve: &Node, chart: &[V3]) -> Between {
        let find = || -> Option<[Level; 2]> {
            let on = g.nums(curve, g.f.surface)?;
            let level = |k: usize| {
                let surface = g.node(on.get(k).copied());
                match surface.filter(|s| g.fine && g.kind(s, b"BLEND_BOUND")) {
                    Some(bound) => level::Bound::of(g, bound, on.get(1 - k).copied(), chart).map(|b| Level::Bound(Box::new(b))),
                    None => Level::of(g, surface),
                }
            };
            let both = [level(0)?, level(1)?];
            // Only where the chart does lie on both.
            chart.iter().all(|&p| both.iter().all(|s| s.at(p).abs() < 1e-6)).then_some(both)
        };
        Between(find())
    }

    /// The curve's point half way from a to b.
    fn middle(&self, a: V3, b: V3) -> Option<V3> {
        let [s, t] = self.0.as_ref()?;
        let along = sub3(b, a);
        let long = length3(along);
        let along = scale3(along, 1.0 / long);
        let half = scale3(add3(a, b), 0.5);
        let mut p = half;
        for _ in 0..12 {
            let (n, m) = (s.slope(p), t.slope(p));
            let [e, f, d] = [s.at(p), t.at(p), dot3(sub3(p, half), along)];
            if e.abs() < 1e-10 && f.abs() < 1e-10 {
                // Not over on another side of either, which faces elsewhere.
                let same = |l: &Level, n: V3| !l.found() || dot3(n, add3(l.slope(a), l.slope(b))) > 0.0;
                return (length3(sub3(p, half)) < long * 0.6 && same(s, n) && same(t, m)).then_some(p);
            }
            let across = cross3(m, along);
            let whole = dot3(n, across);
            // Surfaces that only touch don't say where they do.
            if !(whole.abs() > 1e-3) {
                return None;
            }
            let back = add3(scale3(across, e), add3(scale3(cross3(along, n), f), scale3(cross3(n, m), d)));
            p = sub3(p, scale3(back, 1.0 / whole));
        }
        None
    }

    /// A run of points along the curve, with more where it bends.
    fn follow(&self, points: Vec<V3>) -> Vec<V3> {
        if self.0.is_none() || points.len() > 4096 {
            return points;
        }
        let mut out = vec![points[0]];
        for pair in points.windows(2) {
            self.bend(pair[0], pair[1], 6, &mut out);
            out.push(pair[1]);
        }
        out
    }

    fn bend(&self, a: V3, b: V3, deeper: u32, out: &mut Vec<V3>) {
        let long = distance3(a, b);
        if deeper == 0 || !(long > 1e-6) {
            return;
        }
        let Some(p) = self.middle(a, b) else { return };
        let off = distance3(p, scale3(add3(a, b), 0.5));
        // An arc of TURN is this far off its chord; and none by 0.02 mm.
        if off < long * unc_geometry::TURN / 8.0 && off < 2e-5 {
            return;
        }
        self.bend(a, p, deeper - 1, out);
        out.push(p);
        self.bend(p, b, deeper - 1, out);
    }
}

/// parametricRun: the run of a curve given as a function of its parameter,
/// how far its ends are from the edge's, and the parameters there.
fn parametric_run(lo: f64, hi: f64, at: &dyn Fn(f64) -> R<V3>, start: Option<V3>, end: Option<V3>, sense: bool, pieces: f64) -> R<(Vec<V3>, f64, [f64; 2])> {
    let span = hi - lo;
    let closed = meets(at(lo)?, at(hi)?);
    // One that winds is sampled finely enough to tell its turns apart, and
    // each turn that comes near is looked at.
    let winds = pieces * 4.0 > 400.0;
    let samples = if winds { pieces * 4.0 } else { 400.0 };
    let mut seen = Vec::with_capacity(samples as usize + 1);
    let mut k = 0.0;
    while k <= samples {
        seen.push(at(lo + (span * k) / samples)?);
        k += 1.0;
    }
    let refine = |p: V3, best: usize| -> R<f64> {
        let best = best as f64;
        let mut a = lo + (span * jmax(0.0, best - 1.0)) / samples;
        let mut b = lo + (span * jmin(samples, best + 1.0)) / samples;
        for _ in 0..50 {
            let m1 = a + (b - a) / 3.0;
            let m2 = b - (b - a) / 3.0;
            if distance3(at(m1)?, p) < distance3(at(m2)?, p) {
                b = m2;
            } else {
                a = m1;
            }
        }
        Ok((a + b) / 2.0)
    };
    let nearest = |p: V3| -> R<f64> {
        let far: Vec<f64> = seen.iter().map(|&q| distance3(q, p)).collect();
        let mut best = 0;
        for (k, &d) in far.iter().enumerate() {
            if d < far[best] {
                best = k;
            }
        }
        let mut t = refine(p, best)?;
        if winds {
            let mut miss = distance3(at(t)?, p);
            let mut dips: Vec<usize> = (0..far.len()).filter(|&k| k != best && (k == 0 || far[k] <= far[k - 1]) && (k + 1 == far.len() || far[k] <= far[k + 1])).collect();
            dips.sort_by(|&a, &b| far[a].total_cmp(&far[b]));
            for k in dips.into_iter().take(6) {
                let other = refine(p, k)?;
                let d = distance3(at(other)?, p);
                if d < miss - 1e-8 {
                    (t, miss) = (other, d);
                }
            }
        }
        Ok(t)
    };
    let (t0, t1);
    match (start, end) {
        (Some(s), Some(e)) => {
            t0 = nearest(s)?;
            let mut t = nearest(e)?;
            if closed {
                if distance3(s, e) < 1e-9 {
                    t = t0 + if sense { span } else { -span };
                } else if sense && t < t0 {
                    t += span;
                } else if !sense && t > t0 {
                    t -= span;
                }
            }
            t1 = t;
        }
        _ => {
            (t0, t1) = if sense { (lo, hi) } else { (hi, lo) };
        }
    }
    let wrap = |t: f64| if closed { lo + ((((t - lo) % span) + span) % span) } else { t };
    let mut miss = 0.0;
    if let (Some(s), Some(e)) = (start, end) {
        miss = jmax(distance3(at(wrap(t0))?, s), distance3(at(wrap(t1))?, e));
    }
    let mut out = vec![match start {
        Some(s) => s,
        None => at(wrap(t0))?,
    }];
    let mut k = 1.0;
    while k < pieces {
        out.push(at(wrap(t0 + ((t1 - t0) * k) / pieces))?);
        k += 1.0;
    }
    out.push(match end {
        Some(e) => e,
        None => at(wrap(t1))?,
    });
    Ok((out, miss, [t0, t1]))
}

// ---------- faces ----------

/// What the mesher needs of a face's surface: a description it knows, a
/// surface of its own (in centimetres) made from the face's loops, or
/// nothing.
enum FaceSurface {
    Nothing,
    Desc(SurfaceDesc),
    Make(Box<dyn Fn(&[Vec<V3>]) -> Option<Face>>),
}

/// A node's fields with some replaced (the JavaScript's { ...node, x }).
fn with(node: &Node, field: u32, value: Val) -> Node {
    let mut n = node.clone();
    n.set(field, value);
    n
}

/// A cone's origin and its radius there. One given from its tip has none to
/// tell which way round it starts, so that is moved to where it has.
fn cone_from(g: &Get, s: &Node) -> (Option<V3>, f64) {
    let f = &g.f;
    let num = |field: u32| g.num(s, field).unwrap_or(f64::NAN);
    let (origin, radius) = (g.v3(s, f.pvec), num(f.radius));
    match (origin, g.v3(s, f.axis)) {
        (Some(o), Some(axis)) if radius == 0.0 => {
            let along = 0.01 * num(f.cos_half_angle) / num(f.sin_half_angle);
            (Some(add3(o, scale3(unit3(axis), along))), 0.01)
        }
        _ => (origin, radius),
    }
}

fn face_surface(g: &Get, surface: Option<&Node>) -> R<FaceSurface> {
    let f = &g.f;
    let Some(s) = surface else { return Ok(FaceSurface::Nothing) };
    let num = |field: u32| g.num(s, field).unwrap_or(f64::NAN);
    if g.kind(s, b"PLANE") {
        return Ok(FaceSurface::Desc(SurfaceDesc::Plane { origin: g.v3(s, f.pvec), normal: g.v3(s, f.normal) }));
    }
    if g.kind(s, b"CYLINDER") {
        return Ok(FaceSurface::Desc(SurfaceDesc::Cylinder { origin: g.v3(s, f.pvec), axis: g.v3(s, f.axis), radius: num(f.radius) }));
    }
    if g.kind(s, b"CONE") {
        let half = unsafe { atan2(num(f.sin_half_angle), num(f.cos_half_angle)) };
        let (origin, radius) = cone_from(g, s);
        return Ok(FaceSurface::Desc(SurfaceDesc::Cone { origin, axis: g.v3(s, f.axis), radius, half_angle: half }));
    }
    if g.kind(s, b"SPHERE") {
        return Ok(FaceSurface::Desc(SurfaceDesc::Sphere { origin: g.v3(s, f.centre), radius: num(f.radius) }));
    }
    if g.kind(s, b"TORUS") {
        let major = num(f.major_radius);
        let minor = num(f.minor_radius).abs();
        if major.abs() >= minor {
            return Ok(FaceSurface::Desc(SurfaceDesc::Torus { origin: g.v3(s, f.centre), axis: g.v3(s, f.axis), major_radius: major, minor_radius: minor }));
        }
        // A lemon or apple torus (its tube crosses the axis, as a revolved
        // arc's does): its points on the axis are poles a face can end at.
        let (centre, axis, x_axis) = (g.v3(s, f.centre), g.v3(s, f.axis), g.v3(s, f.x_axis));
        return Ok(FaceSurface::Make(Box::new(move |_| {
            let pole = unsafe { acos(jmax(-1.0, jmin(1.0, -major / minor))) };
            unc_geometry::faces::torus_surface(Some(scale3(centre?, CM)), axis, x_axis, major * CM, minor * CM, Some(pole)).ok()
        })));
    }
    if g.kind(s, b"B_SURFACE") {
        let Some(sp) = spline_of(g, s) else { return Ok(FaceSurface::Nothing) };
        return Ok(FaceSurface::Make(Box::new(move |_| {
            let points: Vec<Vec<(V3, f64)>> = sp.rows.iter().map(|row| row.iter().map(|(p, w)| (scale3(*p, CM), *w)).collect()).collect();
            let mut handles = Vec::new();
            let face = part::spline_face(&part::spline_numbers(sp.du, sp.dv, &sp.ku, &sp.kv, &points), &mut handles);
            HANDLES.with(|h| h.borrow_mut().extend(handles));
            Some(face)
        })));
    }
    if g.kind(s, b"OFFSET_SURF") {
        return offset_surface(g, s);
    }
    if g.kind(s, b"SWEPT_SURF") {
        return swept_surface(g, s);
    }
    if g.kind(s, b"SPUN_SURF") {
        return spun_surface(g, s);
    }
    if g.kind(s, b"BLENDED_EDGE") {
        return blend_surface(g, s);
    }
    Ok(FaceSurface::Nothing)
}

std::thread_local! {
    /// Surfaces made for the part being meshed, forgotten once it is.
    static HANDLES: std::cell::RefCell<Vec<usize>> = const { std::cell::RefCell::new(Vec::new()) };
}

fn forget_surfaces() {
    HANDLES.with(|h| {
        for handle in h.borrow_mut().drain(..) {
            unc_geometry::drop_surface(handle);
        }
    });
}

fn natural_sign(g: &Get, surface: &Node) -> f64 {
    if g.is(surface, g.f.sense, b"-") {
        -1.0
    } else {
        1.0
    }
}

/// offsetSurface: an offset of a plane, cylinder, cone, sphere or torus is
/// another of the same; any other is measured from the one it is an offset
/// of.
fn offset_surface(g: &Get, surface: &Node) -> R<FaceSurface> {
    let f = &g.f;
    let Some(under) = g.at(surface, f.surface) else { return Ok(FaceSurface::Nothing) };
    let d = g.num(surface, f.offset).unwrap_or(f64::NAN) * natural_sign(g, under);
    if let Some(moved) = offset_plain(g, surface, under)? {
        return face_surface(g, Some(&moved));
    }
    let FaceSurface::Make(make) = face_surface(g, Some(under))? else { return Ok(FaceSurface::Nothing) };
    Ok(FaceSurface::Make(Box::new(move |loops| {
        let face = make(loops)?;
        offset_way(&face, loops, d).map(|_| orient(face, loops))
    })))
}

/// The offset of a surface that has another of its own kind for one.
fn offset_plain(g: &Get, surface: &Node, under: &Node) -> R<Option<Node>> {
    let f = &g.f;
    let d = g.num(surface, f.offset).unwrap_or(f64::NAN) * natural_sign(g, under);
    let num = |field: u32| g.num(under, field).unwrap_or(f64::NAN);
    Ok(Some(if g.kind(under, b"PLANE") {
        let pvec = g.v3(under, f.pvec).ok_or(Thrown("undefined"))?;
        let normal = g.v3(under, f.normal).ok_or(Thrown("undefined"))?;
        with(under, f.pvec, Val::Vector(add3(pvec, scale3(unit3(normal), d))))
    } else if g.kind(under, b"CYLINDER") || g.kind(under, b"SPHERE") {
        with(under, f.radius, Val::Num(num(f.radius) + d))
    } else if g.kind(under, b"TORUS") {
        with(under, f.minor_radius, Val::Num(num(f.minor_radius) + d))
    } else if g.kind(under, b"CONE") {
        // Moved out along its normal: the same half angle, a wider radius.
        with(under, f.radius, Val::Num(num(f.radius) + d / num(f.cos_half_angle)))
    } else {
        return Ok(None);
    }))
}

/// Offsets a made surface by `d`: out along its normal, or whichever way the
/// face's edges lie. How far that was, if they do lie on it.
fn offset_way(face: &Face, loops: &[Vec<V3>], d: f64) -> Option<f64> {
    let (Shape::Spline { handle, .. } | Shape::Grid { handle, .. }) = face.surface.shape else { return None };
    let missed = |distance: f64| {
        unc_geometry::offset_surface(handle, distance * CM);
        loops.iter().flatten().map(|&p| face.surface.miss(p)).fold(0.0, f64::max)
    };
    let there = missed(d);
    let (mut miss, mut way) = (there, d);
    if there > 1e-3 {
        (miss, way) = (missed(-d), -d);
        if !(miss < there) {
            (miss, way) = (missed(d), d);
        }
    }
    // Within half a millimetre, or it isn't the surface.
    (miss <= 0.05).then_some(way)
}

/// wholeCurve: sample points along a whole curve, in metres.
fn whole_curve(g: &Get, curve: Option<&Node>) -> R<Option<Vec<V3>>> {
    let Some(curve) = curve else { return Ok(None) };
    let f = &g.f;
    if g.kind(curve, b"TRIMMED_CURVE") {
        return whole_curve(g, g.at(curve, f.basis_curve));
    }
    if g.kind(curve, b"B_CURVE") {
        let Some(s) = spline_curve_of(g, curve) else { return Ok(None) };
        let n = jmin(4096.0, jmax(32.0, (s.count() * 8) as f64)) as usize;
        let mut out = Vec::with_capacity(n + 1);
        for k in 0..=n {
            out.push(s.at(s.lo + ((s.hi - s.lo) * k as f64) / n as f64)?);
        }
        return Ok(Some(out));
    }
    if g.kind(curve, b"INTERSECTION") {
        return Ok(chart_of(g, curve).filter(|c| c.len() > 1).map(|chart| Between::of(g, curve, &chart).follow(chart)));
    }
    if g.kind(curve, b"CIRCLE") || g.kind(curve, b"ELLIPSE") {
        return Ok(curve_run(g, Some(curve), None, None, !g.is(curve, f.sense, b"-"))?.map(|run| run.points));
    }
    if g.kind(curve, b"SP_CURVE") {
        return Ok(curve_run(g, Some(curve), None, None, !g.is(curve, f.sense, b"-"))?.map(|run| run.points));
    }
    Ok(None)
}

/// A surface (centimetres) from a grid of points over a curve carried along
/// another.
fn grid_surface(numbers: Vec<f64>, u: [f64; 2], v: [f64; 2], u_periodic: bool, v_periodic: bool) -> Face {
    let handle = unc_geometry::grid_from(&numbers);
    HANDLES.with(|h| h.borrow_mut().push(handle));
    let to_u = |x: f64| if u_periodic { ((x - u[0]) / (u[1] - u[0])) * TWO_PI } else { x };
    let to_v = |x: f64| if v_periodic { ((x - v[0]) / (v[1] - v[0])) * TWO_PI } else { x };
    let cells = unc_geometry::grid_cells(handle, if u_periodic { 48.0 } else { 24.0 });
    let step = [if u_periodic { TWO_PI / cells } else { (to_u(u[1]) - to_u(u[0])) / cells }, if v_periodic { PI / 24.0 } else { (to_v(v[1]) - to_v(v[0])) / 24.0 }];
    Face::other(Surface { shape: Shape::Grid { handle, sign: 1.0 }, periodic: [u_periodic, v_periodic], step, outside: 0.0 })
}

fn grid_numbers(kind: f64, u: [f64; 2], v: [f64; 2], u_periodic: bool, v_periodic: bool, points: &[Vec<f64>], lengths: &[f64], extra: &[f64]) -> Vec<f64> {
    let dim = points.first().map(|p| p.len()).unwrap_or(0);
    let mut n = vec![kind, u[0], u[1], v[0], v[1], if u_periodic { 1.0 } else { 0.0 }, if v_periodic { 1.0 } else { 0.0 }, dim as f64, points.len() as f64];
    for p in points {
        n.extend_from_slice(p);
    }
    n.extend_from_slice(lengths);
    n.extend_from_slice(extra);
    n
}

/// orient: which way the surface faces, from the face's outer loop.
fn orient(mut face: Face, loops: &[Vec<V3>]) -> Face {
    if loops.is_empty() {
        return face;
    }
    let mut best: Option<(&Vec<V3>, V3)> = None;
    let mut best_size = -1.0;
    for ring in loops {
        let mut sum = [0.0, 0.0, 0.0];
        for i in 0..ring.len() {
            let a = ring[i];
            let b = ring[(i + 1) % ring.len()];
            sum = add3(sum, [(a[1] - b[1]) * (a[2] + b[2]), (a[2] - b[2]) * (a[0] + b[0]), (a[0] - b[0]) * (a[1] + b[1])]);
        }
        if length3(sum) > best_size {
            best_size = length3(sum);
            best = Some((ring, sum));
        }
    }
    let Some((ring, sum)) = best else { return face };
    if best_size < 1e-12 {
        return face;
    }
    if let Shape::Grid { handle, sign } = &mut face.surface.shape {
        let mut agree = 0.0;
        let step = jmax(1.0, (ring.len() as f64 / 16.0).floor()) as usize;
        let mut k = 0;
        while k < ring.len() {
            agree += dot3(scale3(unc_geometry::grid_normal_of(*handle, ring[k]), *sign), sum);
            k += step;
        }
        if agree < 0.0 {
            *sign = -*sign;
        }
    }
    face
}

fn lengths_of(points: &[V3]) -> (Vec<f64>, f64) {
    let mut lengths = vec![0.0];
    for k in 1..points.len() {
        lengths.push(lengths[k - 1] + distance3(points[k], points[k - 1]));
    }
    let total = *lengths.last().unwrap();
    (lengths, total)
}

/// sweptSurface: a curve moved along a straight line.
fn swept_surface(g: &Get, surface: &Node) -> R<FaceSurface> {
    let f = &g.f;
    let Some(section) = whole_curve(g, g.at(surface, f.section))? else { return Ok(FaceSurface::Nothing) };
    if section.len() < 2 {
        return Ok(FaceSurface::Nothing);
    }
    let along = g.v3(surface, f.sweep).unwrap_or([f64::NAN; 3]);
    let (lengths, total) = lengths_of(&section);
    if !(total > 0.0) {
        return Ok(FaceSurface::Nothing);
    }
    let closed = meets(section[0], section[section.len() - 1]);
    Ok(FaceSurface::Make(Box::new(move |loops| {
        let reach: Vec<f64> = loops.iter().flatten().map(|&p| dot3(sub3(scale3(p, 1.0 / CM), section[0]), along) / dot3(along, along)).collect();
        let lo = min_all(&reach) - 1e-3;
        let hi = max_all(&reach) + 1e-3;
        let points: Vec<Vec<f64>> = section.iter().map(|p| p.to_vec()).collect();
        Some(orient(grid_surface(grid_numbers(0.0, [0.0, total], [lo, hi], closed, false, &points, &lengths, &along), [0.0, total], [lo, hi], closed, false), loops))
    })))
}

/// The curve that a surface turns about an axis, in metres.
fn spun_profile(g: &Get, surface: &Node) -> R<Option<Vec<V3>>> {
    let f = &g.f;
    // Only the part of the curve that is turned: a circle through the axis
    // goes half way round.
    let part = |from: Option<f64>, to: Option<f64>| -> R<Option<Vec<V3>>> {
        let (Some(from), Some(to), Some(a), Some(b)) = (from, to, g.v3(surface, f.start), g.v3(surface, f.end)) else { return Ok(None) };
        let Some(curve) = curve_at(g, g.at(surface, f.profile))? else { return Ok(None) };
        if !(from < to) || !meets(curve.at(from)?, a) || !meets(curve.at(to)?, b) {
            return Ok(None);
        }
        let n = jmin(4096.0, jmax(48.0, curve.samples(to - from))).ceil() as usize;
        (0..=n).map(|k| curve.at(from + ((to - from) * k as f64) / n as f64)).collect::<R<_>>().map(Some)
    };
    match part(g.num(surface, f.start_param), g.num(surface, f.end_param))? {
        Some(points) => Ok(Some(points)),
        None => whole_curve(g, g.at(surface, f.profile)),
    }
}

/// A curve as heights along an axis and distances from it.
fn about_axis(profile: &[V3], origin: V3, axis: V3) -> Vec<[f64; 2]> {
    let one = |&p: &V3| {
        let q = sub3(p, origin);
        let h = dot3(q, axis);
        [h, length3(sub3(q, scale3(axis, h)))]
    };
    profile.iter().map(one).collect()
}

/// A turned surface that closes on itself: its profile comes back to where it
/// started, or runs from the axis to the axis.
fn spun_whole(g: &Get, surface: &Node) -> Option<SurfaceDesc> {
    if !g.kind(surface, b"SPUN_SURF") {
        return None;
    }
    let points = spun_profile(g, surface).ok()??;
    let (origin, axis) = (g.v3(surface, g.f.base)?, unit3(g.v3(surface, g.f.axis)?));
    let profile = about_axis(&points, origin, axis);
    let ([_, first], [_, last]) = (*profile.first()?, *profile.last()?);
    let whole = (first < 1e-7 && last < 1e-7) || meets(points[0], points[points.len() - 1]);
    whole.then_some(SurfaceDesc::Spun { origin: Some(origin), axis: Some(axis), profile })
}

/// spunSurface: a curve turned about an axis.
fn spun_surface(g: &Get, surface: &Node) -> R<FaceSurface> {
    let f = &g.f;
    let Some(profile) = spun_profile(g, surface)?.filter(|points| points.len() >= 2) else { return Ok(FaceSurface::Nothing) };
    let axis = unit3(g.v3(surface, f.axis).ok_or(Thrown("undefined"))?);
    let origin = g.v3(surface, f.base).ok_or(Thrown("undefined"))?;
    let x = across(axis);
    let y = cross3(axis, x);
    let (lengths, total) = lengths_of(&profile);
    if !(total > 0.0) {
        return Ok(FaceSurface::Nothing);
    }
    let closed = meets(profile[0], profile[profile.len() - 1]);
    let flat: Vec<Vec<f64>> = about_axis(&profile, origin, axis).into_iter().map(|p| p.to_vec()).collect();
    let mut extra = origin.to_vec();
    extra.extend_from_slice(&axis);
    extra.extend_from_slice(&x);
    extra.extend_from_slice(&y);
    Ok(FaceSurface::Make(Box::new(move |loops| Some(orient(grid_surface(grid_numbers(1.0, [0.0, total], [0.0, TWO_PI], closed, true, &flat, &lengths, &extra), [0.0, total], [0.0, TWO_PI], closed, true), loops)))))
}

/// blendSurface: a rolling-ball blend.
fn blend_surface(g: &Get, surface: &Node) -> R<FaceSurface> {
    let f = &g.f;
    let spine = whole_curve(g, g.at(surface, f.spine))?;
    let range0 = match surface.get(f.range) {
        Some(Val::Nums(v)) => v.first().copied().unwrap_or(f64::NAN),
        _ => f64::NAN,
    };
    let radius = unc_geometry::or(range0, 0.0).abs();
    let Some(spine) = spine else { return Ok(FaceSurface::Nothing) };
    if spine.len() < 2 || !(radius > 0.0) {
        return Ok(FaceSurface::Nothing);
    }
    let (lengths, total) = lengths_of(&spine);
    let closed = meets(spine[0], spine[spine.len() - 1]);
    // A frame carried along the spine without twisting.
    let last = spine.len() - 1;
    let tangents: Vec<V3> = (0..spine.len()).map(|k| unit3(sub3(spine[(k + 1).min(last)], spine[k.saturating_sub(1)]))).collect();
    let mut extra = vec![radius];
    let mut reference = across(tangents[0]);
    for &t in &tangents {
        reference = unit3(sub3(reference, scale3(t, dot3(reference, t))));
        extra.extend_from_slice(&reference);
        extra.extend_from_slice(&cross3(t, reference));
    }
    let points: Vec<Vec<f64>> = spine.iter().map(|p| p.to_vec()).collect();
    let rolled = blend::Rolled::new(spine, None);
    Ok(FaceSurface::Make(Box::new(move |loops| {
        let mut face = grid_surface(grid_numbers(2.0, [0.0, total], [0.0, TWO_PI], closed, true, &points, &lengths, &extra), [0.0, total], [0.0, TWO_PI], closed, true);
        let round: Vec<Vec<V3>> = loops.iter().map(|ring| ring.iter().map(|&p| scale3(p, 1.0 / CM)).collect()).collect();
        let (Some(cover), Some(&p)) = (rolled.cover(&round), loops.iter().flatten().next()) else { return Some(face) };
        // Its outside is away from the spine or towards it.
        if let Shape::Grid { handle, sign } = &mut face.surface.shape {
            let away = sub3(scale3(p, 1.0 / CM), rolled.about(scale3(p, 1.0 / CM)).2);
            if dot3(unc_geometry::grid_normal_of(*handle, p), away) * cover.outward < 0.0 {
                *sign = -*sign;
            }
        }
        Some(face)
    })))
}

// ---------- bodies ----------

/// One meshed body: which body node, and the part mesher's results.
pub struct BodyMesh {
    pub body: f64,
    pub mesh: part::PartMesh,
    /// The face node of each face in `mesh.face_ids`.
    pub face_nodes: Vec<f64>,
}

/// The body a face is of.
fn face_body(g: &Get, face: &Node) -> Option<f64> {
    let f = &g.f;
    let shell_body = |shell: Option<&Node>| -> Option<f64> {
        let shell = shell?;
        if g.truthy(shell, f.body) {
            return g.num(shell, f.body).or(Some(f64::NAN));
        }
        let region = g.at(shell, f.region)?;
        if g.truthy(region, f.body) {
            g.num(region, f.body)
        } else {
            None
        }
    };
    shell_body(g.at(face, f.shell)).or_else(|| shell_body(g.at(face, f.front_shell)))
}

/// Whether a face's solid is on the side its normal points to.
fn face_turned(g: &Get, face: &Node) -> bool {
    let f = &g.f;
    let solid = |shell: u32| g.at(face, shell).and_then(|s| g.at(s, f.region)).is_some_and(|r| g.is(r, f.own_type, b"S"));
    solid(f.front_shell) && !solid(f.shell)
}

/// Whether a face's outside is the other side of its surface from the
/// surface's own normal.
fn face_inward(g: &Get, face: &Node, turned: bool) -> bool {
    let sense = g.f.sense;
    (g.is(face, sense, b"-") != g.at(face, g.f.surface).is_some_and(|s| g.is(s, sense, b"-"))) != turned
}

/// A face's loops, each its edges in order and whether it goes along each,
/// with its outside up; `at` numbers the edges as they are met.
fn face_loops(g: &Get, face: &Node, turned: bool, at: &mut dyn FnMut(f64) -> usize) -> Vec<Vec<(f64, bool)>> {
    let f = &g.f;
    let mut loops = Vec::new();
    let mut lp = g.at(face, f.lp);
    let mut n = 0;
    // (In a damaged file a loop can come back to elsewhere than its start.)
    let mut met: HashSet<u64> = HashSet::new();
    while let (Some(l), true) = (lp, n < 10000) {
        let mut ring: Vec<(f64, bool)> = Vec::new();
        let first = g.num(l, f.halfedge);
        let mut k = first;
        let mut m = 0;
        while k.is_some_and(unc_geometry::truthy) && m < 100000 {
            let Some(fin) = g.node(k) else { break };
            if !met.insert(key(k.unwrap())) {
                break;
            }
            if g.truthy(fin, f.edge) {
                ring.push((at(g.num(fin, f.edge).unwrap()) as f64, !g.is(fin, f.sense, b"-")));
            }
            k = g.num(fin, f.forward);
            if k == first {
                break;
            }
            m += 1;
        }
        if turned {
            ring.reverse();
            for e in ring.iter_mut() {
                e.1 = !e.1;
            }
        }
        loops.push(ring);
        lp = g.at(l, f.next);
        n += 1;
    }
    loops
}

/// The bodies that faces are of, in the order first met, each with its faces'
/// nodes.
fn faces_by_body(g: &Get) -> Vec<(f64, Vec<f64>)> {
    let mut at: HashMap<u64, usize> = HashMap::new();
    let mut out: Vec<(f64, Vec<f64>)> = Vec::new();
    for (index, face) in g.nodes.iter() {
        if !g.kind(face, b"FACE") {
            continue;
        }
        let Some(body) = face_body(g, face) else { continue };
        let slot = *at.entry(key(body)).or_insert_with(|| {
            out.push((body, Vec::new()));
            out.len() - 1
        });
        out[slot].1.push(index);
    }
    out
}

/// How far what is drawn of an edge can be from the points there are of it, in
/// metres, and as a share of the piece that stands in for them: next to nothing,
/// as a knurl's faces are so narrow that more would show in their area.
const OFF: f64 = 1e-5;
const OFF_SHARE: f64 = 0.0005;
/// How close together an edge's points are, in metres, for some to be left out.
const CLOSE: f64 = 5e-5;

/// The points of an edge that its faces are meshed with. Lines and arcs have as
/// many as they take already, while a spline has some for each of its control
/// points and an intersection all that Parasolid kept, however short or straight
/// it is: hundreds on each side of a knurl's every tooth, where a few do. (Where
/// they aren't so close, as on most parts, leaving some out would save little.)
fn drawn(run: Run) -> Vec<V3> {
    let long: f64 = run.points.windows(2).map(|two| distance3(two[0], two[1])).sum();
    if matches!(run.along, Along::Spline { .. } | Along::Points) && long < CLOSE * run.points.len() as f64 {
        needed(run.points, OFF, OFF_SHARE)
    } else {
        run.points
    }
}

/// Those of a run's points that it takes to stay within `off` of them all, and
/// within `share` of each piece's length: the one that is farthest from the
/// straight line between two that are kept is kept as well, until none is too
/// far. Both ends are, so that runs still meet where they did.
fn needed(points: Vec<V3>, off: f64, share: f64) -> Vec<V3> {
    if points.len() < 3 {
        return points;
    }
    let mut keep = vec![false; points.len()];
    keep[0] = true;
    keep[points.len() - 1] = true;
    let mut left = vec![(0, points.len() - 1)];
    while let Some((from, to)) = left.pop() {
        let along = sub3(points[to], points[from]);
        let long = length3(along);
        let (mut most, mut at) = (-1.0, from);
        for (k, &p) in points.iter().enumerate().take(to).skip(from + 1) {
            let q = sub3(p, points[from]);
            let part = if long > 0.0 { jmax(0.0, jmin(1.0, dot3(q, along) / (long * long))) } else { 0.0 };
            let miss = length3(sub3(q, scale3(along, part)));
            if miss > most {
                (most, at) = (miss, k);
            }
        }
        if at > from && most > jmin(off, long * share) {
            keep[at] = true;
            left.extend([(from, at), (at, to)]);
        }
    }
    // (Copied out, as collecting a vector's own items keeps all its room.)
    (0..points.len()).filter(|&k| keep[k]).map(|k| points[k]).collect()
}

/// One body's faces meshed, and its edges' nodes with the points along each,
/// in metres.
fn mesh_faces(g: &Get, body: f64, nodes: &[f64]) -> (BodyMesh, Vec<(f64, Vec<V3>)>) {
    let mut edge_at: HashMap<u64, usize> = HashMap::new();
    let mut edge_nodes: Vec<f64> = Vec::new();
    let mut edges: Vec<Edge> = Vec::new();
    let mut faces: Vec<PartFace> = Vec::new();
    for &index in nodes {
        let Some(face) = g.nodes.get(index) else { continue };
        let reversed = face_turned(g, face);
        let loops = face_loops(g, face, reversed, &mut |e| {
            *edge_at.entry(key(e)).or_insert_with(|| {
                let run = edge_run(g, g.node(Some(e))).ok().flatten();
                edges.push(Edge::Points(run.map(drawn).unwrap_or_default()));
                edge_nodes.push(e);
                edges.len() - 1
            })
        });
        let surface = g.at(face, g.f.surface);
        let inward = face_inward(g, face, reversed);
        // (A face whose surface can't be read is filled from its edges.)
        let (desc, make) = match face_surface(g, surface).unwrap_or(FaceSurface::Nothing) {
            FaceSurface::Nothing => (None, None),
            FaceSurface::Desc(d) => (Some(d), None),
            // A ball made by turning half a circle has only its poles, which are
            // loops of a vertex each.
            FaceSurface::Make(m) => match surface.filter(|_| loops.iter().all(Vec::is_empty)).and_then(|s| spun_whole(g, s)) {
                Some(d) => (Some(d), None),
                // (A surface takes some 30 KB to find points on, so each is
                // forgotten before the next is made.)
                None => (None, Some(Box::new(move |loops: &[Vec<V3>]| {
                    forget_surfaces();
                    m(loops)
                }) as Box<dyn Fn(&[Vec<V3>]) -> Option<Face>>)),
            },
        };
        faces.push(PartFace { id: faces.len(), loops, surface: desc, spline: None, box_: None, area: f64::NAN, outside: if inward { -1.0 } else { 1.0 }, make, finished: None });
    }
    let mesh = part::mesh_part(&faces, &edges, None);
    forget_surfaces();
    let face_nodes = mesh.face_ids.iter().map(|&i| nodes[i]).collect();
    let runs = edge_nodes.into_iter().zip(edges).map(|(node, edge)| (node, if let Edge::Points(points) = edge { points } else { Vec::new() })).collect();
    (BodyMesh { body, mesh, face_nodes }, runs)
}

/// meshBodies: the bodies of one state, each with its faces meshed.
pub fn mesh_bodies(nodes: &Nodes, names: &mut Names) -> R<Vec<BodyMesh>> {
    let g = Get { nodes, f: F::new(names), fine: false };
    Ok(faces_by_body(&g).into_iter().map(|(body, faces)| mesh_faces(&g, body, &faces).0).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How far the furthest of `points` is from the line through `kept`.
    fn worst(points: &[V3], kept: &[V3]) -> f64 {
        let miss = |p: V3| {
            let to_piece = |two: &[V3]| {
                let along = sub3(two[1], two[0]);
                let part = (dot3(sub3(p, two[0]), along) / dot3(along, along)).clamp(0.0, 1.0);
                distance3(p, [0, 1, 2].map(|k| two[0][k] + along[k] * part))
            };
            kept.windows(2).map(to_piece).fold(f64::INFINITY, f64::min)
        };
        points.iter().map(|&p| miss(p)).fold(0.0, f64::max)
    }

    #[test]
    fn an_edge_has_no_more_points_than_its_bends_take() {
        let arc = |radius: f64, turn: f64, n: usize| (0..=n).map(|k| turn * k as f64 / n as f64).map(|t| [radius * t.cos(), radius * t.sin(), 0.0]).collect::<Vec<V3>>();
        // A knurl's: a third of a millimetre long, and all but straight.
        let short = arc(0.01, 0.033, 512);
        let few = needed(short.clone(), OFF, OFF_SHARE);
        assert!(few.len() > 2 && few.len() < 20, "{} points", few.len());
        assert_eq!((few[0], few[few.len() - 1]), (short[0], short[512]));
        // A big one stays as round as it was given.
        let ring = arc(0.5, 2.0 * PI, 512);
        let kept = needed(ring.clone(), OFF, OFF_SHARE);
        assert!(worst(&ring, &kept) <= OFF, "{} off", worst(&ring, &kept));
        // One that closes has no length from end to end, and a straight one no bends.
        assert!(kept.len() > 100);
        let line: Vec<V3> = (0..=512).map(|k| [k as f64, 0.0, 0.0]).collect();
        assert_eq!(needed(line.clone(), OFF, OFF_SHARE), [line[0], line[512]]);
        assert_eq!(needed(line[..2].to_vec(), OFF, OFF_SHARE), line[..2]);
        // Only points that are close together are left out.
        let count = |points: &[V3]| drawn(Run { points: points.to_vec(), along: Along::Points }).len();
        assert_eq!((count(&short), count(&ring)), (few.len(), ring.len()));
    }

    #[test]
    fn a_spline_is_the_same_by_both_ways_of_working_it_out() {
        // Clamped, of degree 3, with weights and an inner knot that is there twice.
        let knots = vec![0.0, 0.0, 0.0, 0.0, 0.3, 0.3, 0.8, 1.0, 1.0, 1.0, 1.0];
        let poles = [[0.0, 0.0, 0.0], [1.0, 2.0, 0.5], [2.0, -1.0, 1.0], [3.0, 1.5, -2.0], [4.0, 0.0, 0.0], [5.0, 3.0, 1.0], [6.0, 0.0, 2.0]];
        let points: Vec<(Vec<f64>, f64)> = poles.iter().zip([1.0, 0.7, 1.3, 1.0, 2.0, 0.9, 1.0]).map(|(p, w)| (p.to_vec(), w)).collect();
        let curve = SplineCurve { n: Nurbs { degree: 3.0, knots, points }, wide: 3, rising: true, lo: 0.0, hi: 1.0 };
        for k in 0..=100 {
            let t = f64::from(k) / 100.0;
            let slow = de_boor(3.0, &curve.n.knots, &curve.n.points, t).unwrap();
            assert_eq!(curve.at(t).unwrap().to_vec(), slow, "at {t}");
        }
    }
}
