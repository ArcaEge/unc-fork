// 3DXML files (src/formats/3dxml/).

import assert from 'node:assert/strict';
import test from 'node:test';
import { createUnc } from '../src/index.js';
import { zipOf } from './files.js';

const unc = createUnc();
const all = (design) => design.components.flatMap(({ bodies }) => bodies);
const span = (body, axis) => { const list = Array.from(body.triangles).filter((_, k) => k % 3 === axis); return [Math.min(...list), Math.max(...list)].map((v) => Math.round(v * 1e4) / 1e4); };

// A plate of 20 x 10 mm, as two triangles, a strip and a fan.
const rep = `<?xml version="1.0"?>
<XMLRepresentation version="1.2" xmlns="http://www.3ds.com/xsd/3DXML" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<Root xsi:type="BagRepType"><Rep xsi:type="BagRepType" id="2"><Rep xsi:type="PolygonalRepType" id="3" solid="1">
<PolygonalLOD accuracy="9"><Faces><Face triangles="0 1 2"/></Faces></PolygonalLOD>
<Faces>
<Face triangles="0 1 2 0 2 3"><SurfaceAttributes><Color xsi:type="RGBAColorType" red="1" green="0" blue="0" alpha="1"/></SurfaceAttributes></Face>
<Face strips="4 5 7 6"/>
<Face fans="8 9 10 11,8 99 10"/>
<SurfaceAttributes><Color xsi:type="RGBAColorType" red="0" green="0" blue="1"/></SurfaceAttributes>
</Faces>
<VertexBuffer><Positions>${[0, 1, 2].map((z) => `0 0 ${z},20 0 ${z},20 10 ${z},0 10 ${z}`).join()}</Positions></VertexBuffer>
</Rep></Rep></Root></XMLRepresentation>`;
const root = (format = 'TESSELLATED') => `<?xml version="1.0"?>
<Model_3dxml xmlns="http://www.3ds.com/xsd/3DXML"><ProductStructure root="1">
<Reference3D id="1" name="Rig &amp; co"/>
<Instance3D id="2" name="Plate.1"><IsAggregatedBy>1</IsAggregatedBy><IsInstanceOf>4</IsInstanceOf><RelativeMatrix>1 0 0 0 1 0 0 0 1 0 0 0</RelativeMatrix></Instance3D>
<Instance3D id="3" name="Plate.2"><IsAggregatedBy>1</IsAggregatedBy><IsInstanceOf>4</IsInstanceOf><RelativeMatrix>0 1 0 -1 0 0 0 0 1 100 0 0</RelativeMatrix></Instance3D>
<Reference3D id="4" name="Plate"/>
<ReferenceRep id="5" name="Plate_Rep" format="${format}" associatedFile="urn:3DXML:Plate.3DRep"/>
<InstanceRep id="6"><IsAggregatedBy>4</IsAggregatedBy><IsInstanceOf>5</IsInstanceOf></InstanceRep>
</ProductStructure></Model_3dxml>`;
const bytes = (text) => new TextEncoder().encode(text);
const packed = (format) => zipOf({ 'Manifest.xml': bytes('<Manifest><Root>rig.3dxml</Root></Manifest>'), 'Rig.3dxml': bytes(root(format)), 'Plate.3DRep': bytes(rep) });

test('puts a part where each place of it is', async () => {
    const design = await unc.open(packed(), { name: 'Rig.3dxml' });
    assert.deepEqual(design.components.slice(1).map(({ name }) => name), ['Plate.1', 'Plate.2']);
    const [one, two] = all(design);
    assert.equal(one.triangles.length, 6 * 9);
    assert.equal(one.faceStarts.length, 3);
    assert.deepEqual(Array.from(one.colors.subarray(0, 3)), [1, 0, 0]);
    assert.deepEqual(Array.from(one.colors.subarray(-3)), [0, 0, 1]);
    assert.deepEqual(span(one, 0), [0, 2]);
    // The second is turned a quarter round z, and 10 cm along x.
    assert.deepEqual(span(two, 0), [9, 10]);
    assert.deepEqual(span(two, 1), [0, 2]);
});

test('finds the parts of one that isn\'t a zip beside it', async () => {
    const sibling = async (name) => (name === 'Plate.3DRep' ? bytes(rep).buffer : null);
    assert.equal(all(await unc.open(bytes(root()), { name: 'Rig.3dxml', sibling })).length, 2);
    await assert.rejects(unc.open(bytes(root()), { name: 'Rig.3dxml' }), /Plate\.3DRep/);
});

test('says when a 3DXML holds no triangles', async () => {
    await assert.rejects(unc.open(packed('UVR'), { name: 'Rig.3dxml' }), /CATIA's own/);
});
