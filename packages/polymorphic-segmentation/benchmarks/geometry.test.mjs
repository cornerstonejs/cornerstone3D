import assert from 'node:assert/strict';
import test from 'node:test';
import { compareMasks, compareMeshes, meshMetrics } from './geometry.mjs';
import { hollowSlice, labeledVolume, paddedVolume, rings } from './inputs.mjs';
import { describe } from './outputs.mjs';
import { signature } from './cuts.mjs';

const tetrahedron = {
  points: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1),
  polys: Uint32Array.of(3, 0, 2, 1, 3, 0, 1, 3, 3, 0, 3, 2, 3, 1, 2, 3),
};

test('closed triangle mesh has known area, volume and topology', () => {
  const metrics = meshMetrics(tetrahedron);
  assert.equal(metrics.components, 1);
  assert.equal(metrics.euler, 2);
  assert.equal(metrics.area, (3 + Math.sqrt(3)) / 2);
  assert.equal(metrics.volume, 1 / 6);
  assert.equal(metrics.boundaryEdges, 0);
  assert.equal(metrics.nonManifoldEdges, 0);
  assert.equal(metrics.degenerateFaces, 0);
});

test('mesh geometry survives reindexing and detects translation, a missing face and a duplicate', () => {
  const reindexed = {
    points: Float32Array.of(1, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1),
    polys: tetrahedron.polys.map((p, i) => (i % 4 && p < 2 ? 1 - p : p)),
  };
  const comparison = compareMeshes(tetrahedron, reindexed);
  assert.deepEqual(comparison.reference, comparison.candidate);
  assert.equal(comparison.vertexHausdorff, 0);
  const moved = {
    ...tetrahedron,
    points: tetrahedron.points.map((x, i) => (i % 3 ? x : x + 2)),
  };
  assert.equal(compareMeshes(tetrahedron, moved).vertexHausdorff, 2);
  const open = { ...tetrahedron, polys: tetrahedron.polys.slice(4) };
  const missing = compareMeshes(tetrahedron, open);
  assert.equal(missing.topologyMatches, false);
  assert.equal(missing.candidate.volume, null);
  assert.equal(missing.candidate.boundaryEdges, 3);
  const duplicate = {
    ...tetrahedron,
    polys: Uint32Array.of(...tetrahedron.polys, 3, 1, 2, 3),
  };
  assert.equal(meshMetrics(duplicate).nonManifoldEdges, 3);
});

test('mask comparison includes holes, disconnected objects, missing labels and grid metadata', () => {
  const { mask } = hollowSlice();
  const changed = { ...mask, data: mask.data.slice() };
  assert.equal(mask.data[14 * 64 + 14], 0);
  assert.equal(mask.data[45 * 64 + 45], 1);
  assert.equal(compareMasks(mask, mask).volume, 832);
  assert.equal(compareMasks(mask, mask, 2).dice, 1);
  changed.data[45 * 64 + 45] = 2;
  assert.equal(compareMasks(mask, changed).dice, 1662 / 1663);
  assert.equal(compareMasks(mask, changed, 2).dice, 0);
  assert.equal(compareMasks(mask, changed).different, 1);
  assert.throws(
    () => compareMasks(mask, { ...mask, spacing: [1, 1, 2] }),
    /grids/
  );
  assert.throws(
    () => compareMasks(mask, { ...mask, data: new Uint8Array(1) }),
    /size/
  );
});

test('an edit only affects one plane and the oblique ring is genuinely tilted', () => {
  const a = rings(),
    b = rings({ edited: true }),
    oblique = rings({ plane: 'oblique' });
  const changes = new Set();
  for (let i = 0; i < a.points.length; i += 3) {
    if (a.points[i] !== b.points[i]) changes.add(a.points[i + 2]);
  }
  assert.deepEqual([...changes], [8]);
  assert.notEqual(oblique.points[2], oblique.points[5]);
  for (let i = 0; i < oblique.points.length; i += 3) {
    const distance =
      -oblique.points[i + 1] * 0.5 + (oblique.points[i + 2] * Math.sqrt(3)) / 2;
    assert.ok(Math.abs(distance - a.points[i + 2]) < 1e-5);
  }
});

test('volume padding and segment count leave foreground size fixed', () => {
  const count = ({ data }) => data.reduce((sum, x) => sum + Number(x > 0), 0);
  assert.equal(count(paddedVolume(64)), count(paddedVolume(128)));
  for (const labels of [1, 10, 50, 100]) {
    const volume = labeledVolume(labels);
    assert.equal(count(volume), 12500);
    assert.equal(new Set(volume.data).size, labels + 1);
  }
});

test('structural validation rejects bad meshes, empty masks, invalid grids and corrupt cuts', async () => {
  assert.equal((await describe(tetrahedron)).cells, 4);
  await assert.rejects(
    describe({ ...tetrahedron, polys: Uint32Array.of(3, 0, 1, 42) }),
    /point index/
  );
  await assert.rejects(
    describe({ ...tetrahedron, points: Float32Array.of(0, 0, NaN) }),
    /mesh points/
  );
  const { mask } = hollowSlice();
  await assert.rejects(
    describe({ ...mask, data: new Uint8Array(mask.data.length) }),
    /Empty/
  );
  await assert.rejects(describe({ ...mask, spacing: [1, 0, 1] }), /dimensions/);
  const cut = {
    points: Float32Array.of(0, 1, 2, 3, 4, 5),
    lines: [2, 0, 1],
    numberOfCells: 1,
  };
  assert.equal((await signature(cut))[2], 1);
  await assert.rejects(signature({ ...cut, lines: [2, 0, 2] }), /line index/);
  await assert.rejects(signature({ ...cut, numberOfCells: 2 }), /cells/);
});
