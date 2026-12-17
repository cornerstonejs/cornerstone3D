import { cache, utilities } from '@cornerstonejs/core';
import { MaskDelta } from '../src/utilities/segmentation/maskDelta';
import { DraftProjection } from '../src/display/draftProjection';
import { context, segmentation } from '../src';
import { setReadOnly } from '../src/stateManagement/records';
import { history, setup, sibling, target, volume } from './labelmapEditSetup';

const { VoxelManager } = utilities;

function build(before, result, width, height, label) {
  const delta = new MaskDelta(width, height, label);
  const append = delta.rowBuilder(before, result);
  for (let i = 0; i < before.length; i += width) append(i);
  return delta;
}

function image(data, width) {
  return VoxelManager.createImageVoxelManager({
    width,
    height: data.length / width,
    scalarData: data,
    numberOfComponents: 1,
  });
}

test.each([1, 3, 4, 15, 16, 17, 31, 32, 65, 512])(
  'preview, publish and replay every voxel at row width %i',
  (width) => {
    const height = 21;
    const length = width * height;
    const before = new Uint8Array(length);
    const result = new Uint8Array(length);
    for (let i = 0; i < length; i++) {
      const row = Math.floor(i / width);
      before[i] = row % 7 === 1 || (row % 7 >= 3 && (i * 7) % 3 === 0) ? 1 : 0;
      result[i] = row % 7 === 0 || (row % 7 >= 3 && (i * 3) % 5 < 2) ? 1 : 0;
    }
    const label = 1025;
    const data = Uint16Array.from(before, (v) => v * label);
    const expected = Uint16Array.from(result, (v) => v * label);
    const original = data.slice();
    const pixels = image(data, width);
    const delta = build(before, result, width, height, label);
    const map = new Map();
    for (let i = 0; i < length; i++)
      if (expected[i] !== original[i]) map.set(i, expected[i]);
    result.fill(0);
    const actual = new Map();
    delta.forEach((value, i) => actual.set(i, value));
    expect(actual).toEqual(map);
    expect(delta.size).toBe(map.size);
    expect(Array.from(data, (_, i) => delta.get(i) ?? data[i])).toEqual([
      ...expected,
    ]);
    for (const [from, to] of [
      [0, length],
      [length - 3 * width, length],
      [1, width + 1],
      [3, length - 2],
    ]) {
      const projected = data.slice(from, to);
      delta.project(projected, from);
      expect(projected).toEqual(expected.slice(from, to));
    }
    expect(delta.matches(pixels)).toBe(true);
    expect(delta.apply(pixels, false, true)).toBe(true);
    expect(data).toEqual(expected);
    expect(delta.apply(pixels, true, false)).toBe(true);
    expect(data).toEqual(original);
    expect(delta.apply(pixels, false, false)).toBe(true);
    expect(data).toEqual(expected);
  }
);

test('rejects invalid dimensions before preparing any rows', () => {
  expect(() => new MaskDelta(0, 2, 1)).toThrow(RangeError);
  expect(() => build(new Uint8Array(5), new Uint8Array(5), 4, 1, 1)).toThrow(
    RangeError
  );
});

test('rejects invalid binary values on aligned and fallback inputs', () => {
  const before = new Uint8Array(64);
  for (const result of [
    before.slice(),
    new Uint8Array(65).subarray(1),
    Array(64).fill(0),
  ]) {
    result[63] = 2;
    expect(() => build(before, result, 32, 2, 1)).toThrow(/binary/);
  }
});

test('closing a preview after volume disposal releases its layer without requesting another render', () => {
  const pixels = image(new Uint8Array(4), 2);
  const imageData = { isDeleted: jest.fn(() => false), modified: jest.fn() };
  const volume = {
    imageIds: [],
    voxelManager: pixels,
    imageData,
    markFrameTexturesDirty: jest.fn(),
  };
  const projection = new DraftProjection(pixels, new Map([[0, 1]]), volume);
  projection.open();
  projection.flush();
  expect(VoxelManager.forRender(pixels).getAtIndex(0)).toBe(1);
  expect(volume.markFrameTexturesDirty).toHaveBeenCalledWith(0);
  imageData.isDeleted.mockReturnValue(true);
  projection.close();
  expect(VoxelManager.forRender(pixels)).toBe(pixels);
  expect(imageData.modified).toHaveBeenCalledTimes(1);
  expect(volume.markFrameTexturesDirty).toHaveBeenCalledTimes(1);
});

test('brush and mask share a render layer, independently of binding and removal order', () => {
  const pixels = image(new Uint8Array(64), 32);
  const changes = build(
    new Uint8Array(64),
    new Uint8Array(64).fill(1),
    32,
    2,
    1
  );
  const prediction = new DraftProjection(pixels, changes);
  const brush = new DraftProjection(
    pixels,
    new Map([
      [15, 7],
      [31, 0],
    ])
  );
  const third = new DraftProjection(pixels, new Map([[15, 3]]));
  const read = () => VoxelManager.forRender(pixels).getScalarData();
  brush.open();
  prediction.open();
  third.open();
  expect(read()[15]).toBe(3);
  expect(read()[31]).toBe(0);
  expect(prediction.owns(32)).toBe(true);
  third.close();
  expect(read()[15]).toBe(7);
  brush.close();
  expect(read()[15]).toBe(1);
  expect(read()[31]).toBe(1);
  prediction.close();
  expect(read()[15]).toBe(0);
});

const viewport = {
  id: 'maskPreview',
  renderingEngineId: 'engine',
  getViewReference: () => ({ FrameOfReferenceUID: 'roi' }),
  isReferenceViewable: () => true,
  setViewReference: jest.fn(),
};
const preview = (compute) => {
  context
    .forViewport(viewport)
    .configure({ activeSegmentationId: target.segmentationId });
  return segmentation.editSegmentMask(target, compute, {
    viewport,
    preview: true,
  });
};

test.each([false, true])(
  'a late prediction cannot replace the rejected session (undo %s)',
  async (undo) => {
    const values = new Uint8Array(128);
    const volume = setup(values, [32, 2, 2]);
    const corrected = new Uint8Array(128).fill(1, 0, 78);
    expect(await preview(() => corrected)).toBe(true);
    let resolve;
    const pending = preview(
      () =>
        new Promise((done) => {
          resolve = done;
        })
    );
    expect(segmentation.getPreview(viewport).reject()).toBe(true);
    if (undo) expect(history.undo()).toBe(true);
    resolve(new Uint8Array(128).fill(1));
    expect(await pending).toBe(false);
    expect(!!segmentation.getPreview(viewport)).toBe(undo);
    const rendered = VoxelManager.forRender(volume.voxelManager);
    expect(values.map((_, index) => rendered.getAtIndex(index))).toEqual(
      undo ? corrected : values
    );
    expect(values.some(Boolean)).toBe(false);
  }
);

test('a job started before the first preview cannot revive it after Reject', async () => {
  const values = new Uint8Array(128);
  const mask = setup(values, [32, 2, 2]);
  let resolve;
  const pending = preview(
    () =>
      new Promise((done) => {
        resolve = done;
      })
  );
  expect(segmentation.getPreview(viewport)).toBeUndefined();
  const fresh = new Uint8Array(128).fill(1, 0, 78);
  expect(await preview(() => fresh)).toBe(true);
  expect(segmentation.getPreview(viewport).reject()).toBe(true);
  resolve(new Uint8Array(128).fill(1));
  expect(await pending).toBe(false);
  expect(segmentation.getPreview(viewport)).toBeUndefined();
  expect(history.undo()).toBe(true);
  const rendered = VoxelManager.forRender(mask.voxelManager);
  expect(values.map((_, index) => rendered.getAtIndex(index))).toEqual(fresh);
  expect(values.some(Boolean)).toBe(false);
});

test('accepts fresh views of the same pixel storage and detects changes to their bytes', async () => {
  const values = new Uint8Array(128);
  const maskVolume = setup(values, [32, 2, 2]);
  const managers = [
    maskVolume.voxelManager,
    ...(maskVolume.imageIds ?? []).map((id) => cache.getImage(id).voxelManager),
  ];
  for (const pixels of new Set(managers)) {
    const writable = pixels.getWritableScalarData.bind(pixels);
    pixels.getWritableScalarData = () => writable()?.subarray(0);
  }
  const pending = preview(({ mask }) => mask.fill(1));
  values[127] = 2;
  expect(await pending).toBe(false);
  values[127] = 0;
  expect(await preview(({ mask }) => mask.fill(1))).toBe(true);
  expect(segmentation.getPreview(viewport).accept()).toBe(true);
  expect(values.every((v) => v === 1)).toBe(true);
});

test('conflicts inside spans and fragmented rows stay excluded through repeated replay', async () => {
  const values = new Uint8Array(128);
  const volume = setup(values, [32, 2, 2]);
  const output = values.map((_, i) => Number(i < 96 || i % 2 === 1));
  expect(await preview(() => output)).toBe(true);
  expect(values.some(Boolean)).toBe(false);
  expect(segmentation.getPreview(viewport).accept()).toBe(true);
  expect(values).toEqual(output);
  const lost = [0, 15, 31, 64, 97, 127];
  for (const i of lost) values[i] = 2;
  expect(history.undo()).toBe(true);
  const visible = VoxelManager.forRender(volume.voxelManager).getScalarData();
  for (const i of lost) {
    expect(values[i]).toBe(2);
    expect(visible[i]).toBe(2);
    values[i] = 0;
    output[i] = 0;
  }
  expect(history.redo()).toBe(true);
  expect(values).toEqual(output);
  expect(history.undo()).toBe(true);
  expect(values.some(Boolean)).toBe(false);
  expect(history.redo()).toBe(true);
  expect(values).toEqual(output);
});

test.each([0, 2])(
  'detects direct writes to a sibling slice whose initial label is %i',
  async (label) => {
    const other = new Uint8Array(128);
    const values = new Uint8Array(128);
    other[0] = label;
    volume('other', values, [32, 2, 2]);
    setup(other, [32, 2, 2], true);
    const pending = preview(({ mask }) => mask.fill(1));
    other[127] = 2;
    expect(await pending).toBe(false);
    expect(segmentation.getPreview(viewport)).toBeUndefined();
    expect(values.some(Boolean)).toBe(false);
  }
);

test('checks for raw writes during computation and locked siblings at acceptance', async () => {
  const data = new Uint8Array(128);
  setup(data, [32, 2, 2]);
  const pending = preview(({ mask }) => mask.fill(1));
  data[31] = 2;
  expect(await pending).toBe(false);
  data[31] = 0;
  expect(await preview(({ mask }) => mask.fill(1))).toBe(true);
  data[16] = 2;
  setReadOnly(sibling, true);
  expect(segmentation.getPreview(viewport).accept()).toBe(true);
  expect(data[16]).toBe(2);
  expect(data[15]).toBe(1);
  expect(history.undo()).toBe(true);
  expect(data[16]).toBe(2);
  expect(data[15]).toBe(0);
});
