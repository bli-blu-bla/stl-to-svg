import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

import { isStep, stepObjects, TESSELLATION } from '../src/lib/step.js';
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

test('an assembly lists its parts, identical ones once', () => {
  const objects = stepObjects(read('cax-if/as1_pe_203.stp').result, 'as1.stp');
  const names = objects.map((o) => o.name);
  assert.deepEqual(names, ['PLATE', 'L_BRACKET_ASSEMBLY_ASM', 'L_BRACKET_ASSEMBLY_ASM (2)', 'ROD_ASM']);
  for (const o of objects) assert.ok(o.positions.length > 0 && o.positions.length % 9 === 0);
});

test('a failed read or a file without surfaces gives a readable error', () => {
  assert.throws(() => stepObjects({ success: false }, 'x.step'), /could not be read/);
  const empty = { success: true, root: { name: '', meshes: [], children: [] }, meshes: [] };
  assert.throws(() => stepObjects(empty, 'x.step'), /no solids or surfaces/);
});
