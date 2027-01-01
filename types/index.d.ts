// What unc gives and takes. Lengths are centimetres unless said otherwise,
// matrices are 16 numbers in column order.

export type Vector = [number, number, number];

/** What is going on while a file opens. */
export type Progress =
    | { stage: 'downloading'; received: number; /** 0 where the server doesn't say. */ total: number }
    | { stage: 'unpacking'; name?: string; what?: 'parts' }
    | { stage: 'reading'; what?: 'assembly'; /** How far the whole opening is, from 0 to 1, for a Fusion design. It never goes back. */ share?: number }
    | { stage: 'placing'; name: string }
    | {
        stage: 'meshing'; name: string; done: number; total: number;
        /** How far the whole opening is, from 0 to 1, where that is known. It never goes back. */
        share?: number
    };

export type Tier = 'native' | 'assembly' | 'exchange' | 'mesh' | 'secondary' | 'picture' | 'collection';
export interface FormatInfo { id: string; extension: string; label: string; tier: Tier }

export interface OpenOptions {
    onProgress?(event: Progress): void;
    /** Given some of a big STEP file's bodies as they get ready, before the design is, which then has these same ones. */
    onBodies?(bodies: Body[], about: { upAxis: string }): void;
    signal?: AbortSignal;
    /** The file's name, where the source doesn't give it. */
    name?: string;
    /** A format's id, where the name doesn't say. */
    format?: string;
    /** The bytes of another file beside this one, or null. */
    sibling?(name: string): Promise<ArrayBuffer | null>;
}
export type Source = string | URL | Blob | ArrayBuffer | ArrayBufferView | { kind: string; [key: string]: unknown };

export interface Unc {
    open(source: Source, options?: OpenOptions): Promise<Design | Collection | Picture>;
    /** What reads a file of this name, or null. */
    formatOf(name: string): FormatInfo | null;
    /** A file's size without fetching it, or 0 where the server doesn't say. */
    sizeOf(url: string): Promise<number>;
    /** Loads the WebAssembly module ahead of time. */
    ready(): Promise<void>;
}
export interface UncOptions {
    plugins?: Format[];
    occtBase?: string;
    mesher?(): Mesher;
    /** Keeps what was slow to mesh on the device's disk, for the next time. `limit` is in bytes, 500 MB unless given; `slow` is how many milliseconds meshing has to take to be kept, 1500 unless given. */
    remember?: boolean | { limit?: number; slow?: number };
}
export function createUnc(options?: UncOptions): Unc;
export function ready(): Promise<void>;
export const formats: Format[];

// ---------- what opening gives ----------

export interface Picture { kind: 'picture'; picture: Blob | null }

export interface Collection { kind: 'collection'; entries: Entry[]; /** The one to show first, or null. */ suggested: Entry | null }
export interface Entry {
    path: string;
    name: string;
    size: number;
    encrypted: boolean;
    /** Null where unc has no reader for it. */
    format: FormatInfo | null;
    bytes?(): Promise<Uint8Array>;
    open(options?: OpenOptions): Promise<Design | Collection | Picture>;
}

export interface Design {
    kind: 'design';
    name: string | null;
    rootName: string | null;
    /** The first is the root. Null when the file has nothing to draw. */
    components: Component[] | null;
    /** Null where loadTimeline() fetches it. */
    timeline: Step[] | null;
    /** Which way is up in its coordinates. Null when a Fusion design doesn't say. */
    upAxis: 'x' | 'y' | 'z' | '-x' | '-y' | '-z' | null;
    /** The unit its measurements are shown in. */
    unit: string;
    /** Bodies the file names that have no shape here (yet: see loadHidden). */
    hiddenBodies: string[];
    /** Designs it refers to that aren't in the file. */
    references: string[];
    /** What the file says about itself, as [label, value]. */
    details?: [string, string][];
    summary?: string | null;
    /** The picture saved with it, a PNG as a rule. */
    picture?: Uint8Array | null;
    /** Why there is nothing to draw but that picture, for a file whose shapes can't be read. */
    note?: string;
    /** g/cm³. */
    material?: { kind?: string; density?: number } | null;
    joints?: Joint[];
    grounded?: number[];
    /** Joints that move together, by index: the second goes `ratio` times as far as the first, or `length` for each whole turn of the hinge in a rack or a screw. */
    relations?: { kind: 'gear' | 'linear' | 'rack' | 'screw' | string; first: number; second: number; ratio?: number; length?: number }[];
    /** Components that go where another does: [one, the other], by index. */
    carried?: [number, number][];
    /** The design after its first `count` steps. */
    rollback?(count: number): Promise<Rollback>;
    /** Whether rollback is quick enough to follow a drag. */
    rollbackLive?: boolean;
    /** Writes bodies to a file: the finished ones, or a rollback's. */
    export(parts: ExportPart[], format: ExportFormat, options?: ExportOptions): Promise<Exported>;
    /**
     * Works out the bodies that were hidden when the file was saved, and adds
     * them to their components with `hidden` set. With `ahead` it gives null
     * where that would hold the page up or take too much memory.
     */
    loadHidden?(options?: { ahead?: boolean }): Promise<{ component: number; body: Body }[] | null>;
    loadTimeline?(): Promise<Step[] | { steps: Step[]; sketches?: unknown[]; planes?: unknown[]; sketchesFailed?: boolean }>;
    /** What each face is, for formats that read it separately. */
    exactFaces?: (() => Promise<unknown>) | null;
    /** How its parts may move; null when it has no joints. */
    mechanism(options?: { centre?(components: number[]): Vector; size?: number }): Mechanism | null;
    /** Volume, area and mass of some of its bodies together. */
    properties(bodies: Body[], mass?: (body: Body) => Mass): Properties;
    /** Stops what was kept running for it. */
    dispose?(): void;
}
export type ExportFormat = 'step' | 'iges' | 'x_b' | 'sldprt' | 'f3d' | 'fcstd' | '3dm' | 'solidcraft' | 'usdz' | '3mf' | 'stl';
/** A component's name and those of its bodies to write. */
export interface ExportPart { name: string | null; bodies: Body[] }
export interface ExportOptions {
    /** What the file calls the design. Its own name, where not given. */
    name?: string;
    onProgress?(event: { done: number; total: number }): void;
    signal?: AbortSignal;
}
export interface Exported {
    blob: Blob;
    /** Without a dot. */
    extension: string;
    /** In a file of exact shapes, the bodies made of flat faces, since only their meshes are known or it can't hold their shapes. */
    flat: Body[];
    /** Those of `flat` whose exact shapes it can't hold. */
    refused: Body[];
    /** What else the format can't hold, as cadmpeg says it. */
    losses: { severity: string; message: string }[];
}
export interface Rollback {
    /** Null means as finished (`note` says why, if there is a reason). */
    bodies: { component: number; body: Body }[] | null;
    /** Whether a finished body is replaced by the ones above. */
    replaces?(body: Body): boolean;
    note?: string | null;
}
export interface Component {
    name: string | null;
    bodies: Body[];
    sketches: Sketch[];
    hidden: string[];
    planes?: { name: string; fill: Float32Array; outline: Float32Array }[];
    parent?: number | null;
    /**
     * Hidden when the file was saved, and so what is inside it is too. A
     * viewer should start with it switched off.
     */
    off?: boolean;
}
export interface Body {
    name: string | null;
    /** Unindexed, 9 numbers a triangle, already placed. */
    triangles: Float32Array;
    normals: Float32Array | null;
    /** The first triangle of each face. */
    faceStarts: ArrayLike<number>;
    /** Line segments, 6 numbers each. */
    edges: Float32Array | null;
    /** The first segment of each edge. */
    edgeStarts?: ArrayLike<number>;
    /** RGB, 0 to 1. */
    color?: Vector | number[];
    /** RGB for each corner. */
    colors?: Float32Array;
    /** In a rollback, the finished body it becomes, where that is known. */
    of?: Body | null;
    /**
     * For a body that is the same as another but for where it is: which, and
     * the 4x4 matrix, column by column, from there to here. Its own arrays are
     * worked out each time they are read, so a viewer should draw the other's.
     */
    copy?: { of: Body; matrix: number[] };
    /** 0 to 1, for a body one can see through. */
    opacity?: number;
    hidden?: boolean;
    /** The program's own, in cm³ and cm². */
    volume?: number;
    area?: number;
    density?: number;
    material?: string;
}
export interface Sketch { name: string | null; lines: Float32Array | null; lineStarts?: ArrayLike<number> }
export interface Step {
    name: string;
    kind: string;
    title: string;
    settings: [string, string][];
    parameters: { name: string; role: string; label: string; expression: string }[];
    sketch?: boolean;
}
export interface Joint {
    type: 'fastened' | 'revolute' | 'slider' | 'cylindrical' | 'pinSlot' | 'planar' | 'ball' | 'along' | 'parallel' | string;
    name?: string;
    label?: string;
    /** Component indexes; null is the ground. */
    a: number | null;
    b: number | null;
    origin: Vector;
    z: Vector;
    x: Vector;
    /** How far b may turn (radians, about z) and slide (centimetres, along z) against a, from where they are drawn. */
    limits?: JointLimits | null;
}
/** Each [min, max]; null for no limit that way, or no such motion. */
export interface JointLimits { turn: [number | null, number | null] | null; slide: [number | null, number | null] | null }

// ---------- moving an assembly ----------

export interface Cluster { index: number; components: number[]; locked: boolean }
export type Motion =
    | { locked: true; label?: string }
    | { free: true; label: string }
    | { move: Vector; turn: Vector; label: string; name?: string; frame: number[] };
export interface Mechanism {
    clusters: Cluster[];
    clusterOf(component: number): Cluster | null;
    movers(cluster: Cluster): number[];
    solves(cluster: Cluster): boolean;
    motion(cluster: Cluster, options?: { solved?: boolean }): Motion | null;
    drag(poses: number[][], index: number, goal: { local: Vector; point: Vector; turn: number[] | null }): number[][];
    /** The move that brings a cluster moved without `drag` back within its joint's limits, or null. */
    limit(poses: number[][], index: number): number[] | null;
    reset(): void;
}

// ---------- measuring ----------

export interface Mass { volume: number; centroid: Vector; closed: boolean }
export interface Properties {
    volume: number;
    area: number;
    grams: number | null;
    density: number | null;
    closed: boolean;
    exact: boolean;
    size: Vector | null;
}
export type Segment = [Vector, Vector];
export type Curve =
    | { type: 'Line'; length: number; direction: Vector }
    | { type: 'Circle'; length: number; radius: number; center: Vector }
    | { type: 'Arc'; length: number; radius: number; center: Vector; angle: number }
    | { type: 'Curve'; length: number };
export interface Face { area: number; centre: Vector; /** Null where it isn't flat. */ normal: Vector | null }
export interface Pick {
    segments: Segment[];
    triangles?: [Vector, Vector, Vector][];
    type?: string;
    point?: Vector;
    center?: Vector;
    direction?: Vector;
    normal?: Vector | null;
    centre?: Vector;
    surface?: { kind: string; point?: Vector; axis?: Vector; normal?: Vector } | null;
}
export interface Between {
    gap: number;
    pair: [Vector, Vector];
    delta: Vector;
    axisToAxis: number | null;
    axisToPlane: number | null;
    planeToPlane: number | null;
    /** Radians. */
    angle: number | null;
    centreToCentre: number | null;
}
/** A body's mesh with more triangles where it curves: the same faces and edges, in the same order. */
export interface Rounded {
    triangles: Float32Array;
    normals: Float32Array;
    /** RGB for each corner, where the body has them. */
    colors?: Float32Array;
    faceStarts: Uint32Array;
    /** What each face is, for the gap check: as the body says it, or as was found for a curved one. */
    faceSurfaces: NonNullable<PlacedBody['faceSurfaces']>;
    edges: Float32Array | null;
    edgeStarts?: Uint32Array;
}
/**
 * A body's mesh made rounder, for drawing: cylinders, cones, balls and
 * rings no more than `off` centimetres off (0.001) and other curves no more than
 * `freeform` (the same), with no more than `most` triangles. Null where it is round
 * enough. The body itself isn't changed.
 */
export function rounded(body: Pick<Body, 'triangles' | 'normals' | 'faceStarts' | 'edges' | 'edgeStarts' | 'colors'> & Pick<PlacedBody, 'faceSurfaces'>, options?: { off?: number; freeform?: number; most?: number }): Rounded | null;
/** One body of a part, as it is drawn: `matrix` (4x4, by columns) puts it where it is. */
export interface PlacedBody { triangles: Float32Array; matrix?: ArrayLike<number> | null; faceStarts?: ArrayLike<number>; faceSurfaces?: ({ kind: string; point?: Vector; axis?: Vector; normal?: Vector; radius?: number; angle?: number; major?: number; minor?: number } | null)[] | null }
/** A gap, less than 0 where the parts overlap, and its place on the first part and on the second. */
export interface Gap { gap: number; pair: [Vector, Vector] }
export interface Side {
    kind: 'flat' | 'round' | 'curved';
    /** The way out of the inner part, for a flat side. */
    direction: Vector | null;
    smallest: Gap;
    largest: Gap;
    /** Of the peg and of the hole, where a round side is two cylinders or balls. */
    diameters?: [number, number] | null;
}
export interface Clearance {
    /** The smallest there is; null with nothing to measure. */
    gap: number | null;
    pair: [Vector, Vector] | null;
    /** Which part the sides are seen from: the second (1) where it is in the first, else the first (0). */
    inner: 0 | 1;
    /** The tightest first. */
    sides: Side[];
    /** For each part, the triangles of it that are near the other, and the gap at each of their corners. */
    close: [{ points: Float32Array; gaps: Float32Array }, { points: Float32Array; gaps: Float32Array }];
}
export interface ClearanceOptions {
    /** How near counts as `close`, in centimetres. */
    within?: number;
    /** The gaps where what is drawn of `close` changes, such as where a colour ends: it is only as fine as that needs. */
    steps?: number[];
}
export namespace measure {
    function describeCurve(segments: Segment[]): Curve;
    function describeFace(triangles: [Vector, Vector, Vector][]): Face | null;
    function between(one: Pick, two: Pick): Between;
    /** The gaps between two parts on every side they face each other; `within` is how near counts as `close`. */
    function clearance(one: PlacedBody[], two: PlacedBody[], options?: ClearanceOptions): Clearance;
    /**
     * The gaps between any two of `parts` that come within `reach` of each other (`within`, if not given) or overlap,
     * as they are found. `found` is null for two that turn out to be further apart, and `done` goes to 1. Measured in
     * workers where there are any. `detail` is how finely `close` is cut up: less where there are more pairs, 1 as
     * `clearance` has it.
     */
    function clearances(parts: PlacedBody[][], options?: ClearanceOptions & { reach?: number; detail?: number; only?(one: number, two: number): boolean }): AsyncGenerator<{ done: number; one: number; two: number; found: Clearance | null }, void, void>;
    function planeThrough(values: ArrayLike<number>): { point: Vector; normal: Vector } | null;
    function massOf(triangles: Float32Array): Mass;
    function surfaceArea(triangles: Float32Array): number;
    function properties(design: Design, bodies: Body[], mass?: (body: Body) => Mass): Properties;
}
/** Runs work(key) one at a time, keeps the answers, and drops all but the newest waiting ask. */
export function newestOnly<K, T>(work: (key: K) => Promise<T>, done?: { has(key: K): boolean; get(key: K): T | undefined; set(key: K, answer: T): unknown }): (key: K) => Promise<T>;

// ---------- plugins ----------

export interface Mesher {
    mesh(bytes: Uint8Array, format?: 'brep' | 'step' | 'iges', options?: MeshOptions): Promise<any>;
    /** How many parts of a file it meshes at once. A big STEP file is only divided where this is given. */
    workers?: number;
    stop(): void;
}
export interface MeshOptions {
    /** How far the mesh may be off the shape, in mm. 0.2% of the shape's size where not given. */
    deflection?: number;
    /** Gives positions and normals as Float64Arrays, for a shape that is yet to be placed. */
    exact?: boolean;
    /** For one part of a file of many, whose bytes are given away. */
    small?: boolean;
}
export interface Context {
    progress(event: Progress): void;
    /** Takes some of the design's bodies before it is ready, or null where the page doesn't want them. */
    bodies: ((bodies: Body[], about: { upAxis: string }) => void) | null;
    signal?: AbortSignal;
    sibling(name: string): Promise<ArrayBuffer | null>;
    read(formatId: string, source: { buffer: ArrayBuffer; name?: string; extension?: string }): Promise<any>;
    mesher(): Mesher;
    /** What `make` gives for these bytes: a mesher's answer, from the disk where the page keeps them. */
    remember(bytes: Uint8Array, what: string, make: () => Promise<any>): Promise<any>;
    /** Whether `remember` keeps anything, for a format that does extra work only to share what it would keep. */
    remembers: boolean;
}
export interface Format {
    id: string;
    extensions?: Record<string, { label: string; tier: Tier }>;
    /** `source` for { kind } sources, else the file. */
    open(file: { buffer?: ArrayBuffer; name?: string; extension?: string; source?: any }, context: Context): Promise<any>;
}
