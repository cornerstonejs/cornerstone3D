import { cache, utilities } from '@cornerstonejs/core';
import { lastUnnamedChange } from '@cornerstonejs/core/utilities/sliceEditBridge';
import { MaskCode, MaskDelta } from '../src/utilities/segmentation/maskDelta';
import { DraftProjection, draftPixels } from '../src/display/draftProjection';
import { StrokeMarks } from '../src/utilities/segmentation/strokeMarks';
import { context, segmentation } from '../src';
import { setReadOnly } from '../src/stateManagement/records';
import { random } from './editTimelineRandom';
import { history, setup, sibling, target, volume } from './labelmapEditSetup';

const { VoxelManager } = utilities;

function build(before, result, width, height, label) {
  const delta = new MaskDelta(width, height, label);
  const size = width * height;
  for (let k = 0; k < before.length; k += size)
    delta.appendSlice(
      k,
      Uint8Array.from({ length: size }, (_, i) =>
        result[k + i] === before[k + i]
          ? MaskCode.None
          : result[k + i]
            ? MaskCode.Paint
            : MaskCode.Erase
      )
    );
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

test('a write that fails takes its own voxels back, and no others', () => {
  // Three rows: one run, one with a hole, and one that is not reached.
  const result = Uint8Array.of(7, 7, 7, 7, 7, 0, 7, 7, 7, 7, 7, 7);
  const delta = build(new Uint8Array(12), result, 4, 3, 7);
  const data = new Uint8Array(12);
  const pixels = image(data, 4);
  const write = pixels.setAtIndex;
  const failAt = (failing) => {
    let n = 0;
    pixels.setAtIndex = (...args) => {
      if (++n === failing) throw new Error('no write');
      return write(...args);
    };
  };
  failAt(3);
  expect(() => delta.apply(pixels, false, true)).toThrow('no write');
  expect([...data]).toEqual(Array(12).fill(0));
  pixels.setAtIndex = write;
  delta.apply(pixels, false, true);
  expect(data).toEqual(result);
  // The application erased a voxel of the last row meanwhile.
  data[9] = 0;
  failAt(3);
  expect(() => delta.apply(pixels, true, false)).toThrow('no write');
  expect([...data]).toEqual([7, 7, 7, 7, 7, 0, 7, 7, 7, 0, 7, 7]);
});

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
});

test('closing a preview after volume disposal releases its layer without requesting another render', () => {
  const pixels = image(new Uint8Array(4), 2);
  let time = 1;
  const imageData = {
    isDeleted: jest.fn(() => false),
    getMTime: () => time,
    modified: jest.fn(() => time++),
  };
  const volume = {
    imageIds: [],
    voxelManager: pixels,
    imageData,
    markFrameModified: jest.fn(),
  };
  const projection = new DraftProjection(
    { pixels, volume },
    StrokeMarks.from(new Map([[0, 1]]), 4)
  );
  projection.open();
  projection.flush();
  expect(VoxelManager.forRender(pixels).getAtIndex(0)).toBe(1);
  expect(volume.markFrameModified).toHaveBeenCalledWith(0);
  // The slices are named, so a 4D mask does not send all of them.
  expect(lastUnnamedChange(imageData)).toBe(1);
  imageData.isDeleted.mockReturnValue(true);
  projection.close();
  expect(VoxelManager.forRender(pixels)).toBe(pixels);
  expect(imageData.modified).toHaveBeenCalledTimes(1);
  expect(volume.markFrameModified).toHaveBeenCalledTimes(1);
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
  const prediction = new DraftProjection({ pixels }, changes);
  const strokeOf = (...marks) =>
    new DraftProjection({ pixels }, StrokeMarks.from(new Map(marks), 64));
  const brush = strokeOf([15, 7], [31, 0]);
  const third = strokeOf([15, 3]);
  const read = () => VoxelManager.forRender(pixels).getScalarData();
  brush.open();
  prediction.open();
  third.open();
  expect(read()[15]).toBe(3);
  expect(read()[31]).toBe(0);
  expect(read()[32]).toBe(1);
  third.close();
  expect(read()[15]).toBe(7);
  brush.close();
  expect(read()[15]).toBe(1);
  expect(read()[31]).toBe(1);
  prediction.close();
  expect(read()[15]).toBe(0);
});

describe('what a stroke takes from another layer', () => {
  const FRAME = 4;
  /** Two slices with a volume over their images, as a pane draws them. */
  function layer(...labels) {
    const images = [0, 1].map((k) =>
      image(Uint8Array.from(labels.slice(k * FRAME, (k + 1) * FRAME)), 2)
    );
    const imageData = {
      modified: jest.fn(),
      getMTime: () => 0,
      isDeleted: () => false,
    };
    const uploads = [];
    const volume = (n) => ({
      imageIds: [`${n}`],
      voxelManager: images[n],
      imageData,
      markFrameModified: () => uploads.push(n),
    });
    return {
      images,
      /** The slices that go to the graphics card since the last call. */
      uploads: () => [...new Set(uploads.splice(0))].sort(),
      store: (n) => ({ pixels: images[n], offset: 0, volume: volume(n) }),
      read: () =>
        images.map((pixels) => [...draftPixels(pixels).getScalarData()]),
    };
  }
  const REPLACED = 2;
  function strokeOver(other, marks, takes = (value) => value === REPLACED) {
    const own = VoxelManager.createScalarVolumeVoxelManager({
      dimensions: [2, 2, 2],
      scalarData: new Uint8Array(2 * FRAME),
      numberOfComponents: 1,
    });
    const changes = StrokeMarks.from(new Map(marks), FRAME);
    const stroke = new DraftProjection({ pixels: own }, changes);
    for (const slice of changes.slices)
      stroke.claim(other.store(slice), slice, takes, false);
    stroke.open();
    stroke.flush();
    return { stroke, changes };
  }

  it('follows the voxels there, and uploads only the slices that differ', () => {
    // Label 5 belongs to a segment that keeps its voxels.
    const other = layer(2, 5, 0, 2, 5, 0, 0, 5);
    const { stroke, changes } = strokeOver(other, [
      [0, 1],
      [1, 1],
      [2, 1],
      [4, 1],
      [5, 1],
    ]);
    expect(other.read()).toEqual([
      [0, 5, 0, 2],
      [5, 0, 0, 5],
    ]);
    expect(other.uploads()).toEqual([0]);
    // Undo or an application gives voxels to the segment later.
    other.images[0].setAtIndex(2, REPLACED);
    other.images[1].setAtIndex(1, REPLACED);
    expect(other.read()).toEqual([
      [0, 5, 0, 2],
      [5, 0, 0, 5],
    ]);
    // The mark goes, and with it the loss.
    changes.delete(2);
    stroke.dropped(2);
    stroke.flush();
    expect(other.read()[0]).toEqual([0, 5, 2, 2]);
    expect(other.uploads()).toEqual([0]);
    // A mark that takes nothing needs no upload.
    changes.delete(1);
    stroke.dropped(1);
    stroke.flush();
    expect(other.uploads()).toEqual([]);
    // A newer edit has the voxel for now.
    stroke.cover([0], true);
    stroke.flush();
    expect(other.read()[0]).toEqual([2, 5, 2, 2]);
    stroke.cover([0], false);
    stroke.flush();
    expect(other.read()[0]).toEqual([0, 5, 2, 2]);
    expect(other.uploads()).toEqual([0]);
    stroke.close();
    expect(other.read()).toEqual([
      [2, 5, 2, 2],
      [5, 2, 0, 5],
    ]);
    // The second slice lost a voxel only after the stroke had opened.
    expect(other.uploads()).toEqual([0, 1]);
    for (const pixels of other.images)
      expect(VoxelManager.forRender(pixels)).toBe(pixels);
  });

  it('comes from the order of the strokes, and not from the order they open', () => {
    const other = layer(0, 0, 0, 0, 0, 0, 0, 0);
    const [pixels] = other.images;
    const paint = (index) =>
      new DraftProjection(
        { pixels },
        StrokeMarks.from(new Map([[index, REPLACED]]), FRAME)
      );
    const older = paint(0);
    const { stroke } = strokeOver(other, [
      [0, 1],
      [1, 1],
    ]);
    const newer = paint(1);
    newer.open();
    older.open();
    expect(other.read()[0]).toEqual([0, REPLACED, 0, 0]);
    // What a stroke replaced does not count its own mark.
    expect([older.beneath(0), newer.beneath(1)]).toEqual([0, 0]);
    expect(older.beneath(1)).toBe(REPLACED);
    stroke.close();
    expect(other.read()[0]).toEqual([REPLACED, REPLACED, 0, 0]);
    older.close();
    newer.close();
  });

  it('leaves out its own erase mark, and counts those of others', () => {
    const pixels = image(Uint8Array.of(REPLACED, 0, 0, 0), 2);
    const [own, other] = [REPLACED, 1].map((label) => {
      const eraser = new DraftProjection(
        { pixels },
        StrokeMarks.from(new Map([[0, 0]]), FRAME)
      );
      eraser.takes = (value) => value === label;
      eraser.open();
      return eraser;
    });
    expect(draftPixels(pixels).getAtIndex(0)).toBe(0);
    expect(own.beneath(0)).toBe(REPLACED);
    expect(other.beneath(0)).toBe(0);
    own.close();
    other.close();
  });

  it('is uploaded where it takes a voxel of another stroke', () => {
    const other = layer(0, 0, 0, 0, 0, 0, 0, 0);
    const { volume } = other.store(1);
    const older = new DraftProjection(
      { pixels: other.images[1], volume },
      StrokeMarks.from(new Map([[1, REPLACED]]), FRAME)
    );
    older.open();
    older.flush();
    expect(other.uploads()).toEqual([1]);
    const { stroke } = strokeOver(other, [
      [0, 1],
      [5, 1],
    ]);
    expect(other.read()[1]).toEqual([0, 0, 0, 0]);
    expect(other.uploads()).toEqual([1]);
    stroke.close();
    expect(other.read()[1]).toEqual([0, REPLACED, 0, 0]);
    expect(other.uploads()).toEqual([1]);
    older.close();
  });

  it('reads one voxel as a whole slice, however the strokes lie', () => {
    const next = random(7);
    const int = (n) => Math.floor(next() * n);
    const SIDE = 8;
    const COUNT = SIDE * SIDE;
    for (let round = 0; round < 60; round++) {
      const stored = Uint8Array.from({ length: COUNT }, () => int(4));
      const pixels = image(stored.slice(), SIDE);
      const expected = [...stored];
      const colors = expected.map(() => undefined);
      const strokes = Array.from({ length: 1 + int(5) }, (_, n) => {
        const label = 1 + int(3);
        const codes = Uint8Array.from({ length: COUNT }, () => int(3));
        let changes = new MaskDelta(SIDE, SIDE, label);
        // Runs of a prediction and single marks of a brush.
        if (int(2)) codes.fill(1 + int(2), int(40), 40 + int(24));
        changes.appendSlice(0, codes);
        if (int(2)) {
          const marks = new Map();
          changes.forEach((value, index) => marks.set(index, value));
          changes = StrokeMarks.from(marks, COUNT);
        }
        const stroke = new DraftProjection({ pixels }, changes);
        stroke.takes = (value) => value === label;
        if (int(2)) stroke.color = { key: 200 + label, label };
        const covered = int(2) ? [int(COUNT), int(COUNT), int(COUNT)] : [];
        if (covered.length) stroke.cover(covered, true);
        // The same marks, one after another on a plain list.
        for (let i = 0; i < COUNT; i++) {
          const mark = changes.get(i);
          if (mark === undefined || covered.includes(i)) continue;
          if (mark) {
            expected[i] = mark;
            colors[i] = stroke.color?.key;
          } else if (expected[i] === label) {
            expected[i] = 0;
            colors[i] = undefined;
          }
        }
        return stroke;
      });
      for (const stroke of strokes.toReversed()) stroke.open();
      const drawn = expected.map((value, i) => colors[i] ?? value);
      for (const [view, values] of [
        [draftPixels(pixels), expected],
        [VoxelManager.forRender(pixels), drawn],
      ]) {
        expect([...view.getScalarData()]).toEqual(values);
        expect(values.map((_, i) => view.getAtIndex(i))).toEqual(values);
      }
      for (const stroke of strokes) stroke.close();
      expect([...pixels.getScalarData()]).toEqual([...stored]);
    }
  });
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
  return segmentation.modifySegment(
    segmentation.get(target.segmentationId).segment(target.segmentIndex),
    'set',
    compute,
    { viewport, preview: true }
  );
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
