import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

import { isStep, sameBody, stepObjects, TESSELLATION } from '../src/lib/step.js';
import { boundsOf, basisFor } from '../src/lib/plane.js';
import { sliceMesh } from '../src/lib/slice.js';

// The sample files that ship with occt-import-js: no fixtures of our own.
const require = createRequire(import.meta.url);
const FILES = new URL('../node_modules/occt-import-js/test/testfiles/', import.meta.url);
const occt = await require('occt-import-js')();
const read = (name) => {
  const bytes = readFileSync(new URL(name, FILES));
  return { bytes, result: occt.ReadStepFile(bytes, TESSELLATION) };
};
const buf = (s) => new TextEncoder().encode(s).buffer;

test('tells STEP files by their content', () => {
  assert.ok(isStep(buf('ISO-10303-21;\nHEADER;')));
  assert.ok(isStep(buf('﻿  ISO-10303-21 ;\n')));
  assert.ok(!isStep(buf('solid cube\nfacet normal 0 0 0')));
  assert.ok(!isStep(buf('ISO')));
  const { bytes } = read('rounded-cube/rounded-cube.step');
  assert.ok(isStep(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)));
});

test('a single part is one object named after the file, in millimetres', () => {
  const objects = stepObjects(read('rounded-cube/rounded-cube.step').result, 'rounded-cube.step');
  assert.equal(objects.length, 1);
  assert.equal(objects[0].name, 'rounded-cube.step');
  assert.equal(objects[0].copies, 1);
  assert.deepEqual(boundsOf(objects[0].positions).size.map((v) => +v.toFixed(3)), [10, 10, 10]);
});

test('round holes are fine enough to come out as exact circles', () => {
  const [{ positions }] = stepObjects(read('cax-if/io1-cm-214.stp').result, 'x.step');
  const b = boundsOf(positions);
  const paths = sliceMesh(positions, basisFor('YZ'), (b.min[0] + b.max[0]) / 2, 0.01, true);
  assert.deepEqual(paths.map((p) => +p.circle?.r.toFixed(3)).sort((x, y) => x - y), [18, 31]);
});

test('an assembly lists each group whole and the bodies inside it', () => {
  const objects = stepObjects(read('cax-if/as1-oc-214.stp').result, 'as1.stp');
  const row = (o) => `${'  '.repeat(o.depth)}${o.name} ${o.kind} ×${o.copies}`;
  // The second bracket assembly is the first one turned around: it and its
  // bodies count as copies. So do the rod's nuts, the same as the bracket's.
  assert.deepEqual(objects.map(row), [
    'rod-assembly group ×1',
    '  nut body ×8',
    '  rod body ×1',
    'l-bracket-assembly group ×2',
    '  bolt body ×6',
    '  l-bracket body ×2',
    'plate body ×1',
  ]);
  assert.equal(objects[1].group, 'rod-assembly');
  assert.equal(objects[0].group, null);
  for (const o of objects) assert.ok(o.positions.length > 0 && o.positions.length % 9 === 0);
  // A group holds all of its bodies, copies included.
  const tris = (o) => o.positions.length / 9;
  assert.equal(tris(objects[0]), 2 * tris(objects[1]) + tris(objects[2]));
});

test('bodies with placeholder names are numbered within their group', () => {
  const names = stepObjects(read('cax-if/as1_pe_203.stp').result, 'as1.stp').map((o) => `${o.group ?? '-'}/${o.name}`);
  assert.deepEqual(names, [
    '-/PLATE',
    '-/L_BRACKET_ASSEMBLY_ASM',
    'L_BRACKET_ASSEMBLY_ASM/Body 1',
    'L_BRACKET_ASSEMBLY_ASM/Body 2',
    'L_BRACKET_ASSEMBLY_ASM/Body 3',
    '-/ROD_ASM',
    'ROD_ASM/Body 1',
  ]);
});

test('a body turned and moved is the same body; mirrored it is not', () => {
  const tet = new Float32Array([0, 0, 0, 4, 0, 0, 0, 2, 0, 0, 0, 0, 4, 0, 0, 0, 0, 1]);
  const c = Math.cos(0.7); const s = Math.sin(0.7);
  const turned = tet.map((v, i) => {
    const k = i % 3; const x = tet[i - k]; const y = tet[i - k + 1]; const z = tet[i - k + 2];
    return [c * x - s * y + 10, s * x + c * y - 3, z + 5][k];
  });
  const mirrored = tet.map((v, i) => (i % 3 === 2 ? -v : v));
  assert.ok(sameBody(tet, turned));
  assert.ok(!sameBody(tet, mirrored));
  assert.ok(!sameBody(tet, tet.map((v, i) => (i === 3 ? 5 : v))));
});

test('a failed read or a file without surfaces gives a readable error', () => {
  assert.throws(() => stepObjects({ success: false }, 'x.step'), /could not be read/);
  const empty = { success: true, root: { name: '', meshes: [], children: [] }, meshes: [] };
  assert.throws(() => stepObjects(empty, 'x.step'), /no solids or surfaces/);
});
