import {
  cache,
  displaySetRegistry,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';
import { segmentation } from '../src';
import { setReadOnly } from '../src/stateManagement/records';
import { getLabelmaps } from '../src/stateManagement/segmentation/labelmapModel';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';
import getOrCreateSegmentationVolume from '../src/utilities/segmentation/getOrCreateSegmentationVolume';
import { volumeEdit } from '../src/utilities/segmentation/labelmapWrite';
import thresholdVolumeByRange from '../src/utilities/segmentation/thresholdVolumeByRange';
import * as roi from './labelmapEditSetup';
import * as small from './labelmapScene';
import { arrive, streamingVolume } from './streamingSource';
import {
  changed,
  closeSlices,
  history,
  openSlices,
  pixels,
  refused,
  segment,
  segmentationId,
} from './sliceScene';

// A threshold of a region, with `overwrite` for the whole mask, erases whole
// slices. The result is that of an erase and a test of each voxel, and that is how
// the expected voxels are worked out here.

jest.mock('../src/utilities/segmentation/labelmapWrite', () => {
  const actual = jest.requireActual(
    '../src/utilities/segmentation/labelmapWrite'
  );
  return { ...actual, volumeEdit: jest.fn(actual.volumeEdit) };
});

const SIDE = 64;
const SIZE = SIDE * SIDE;
const AXIAL = [1, 0, 0, 0, 1, 0, 0, 0, 1];
const target = (segmentIndex) => ({ segmentationId, segmentIndex });
let serial = 0;

/** A source with 1 mm voxels, on the grid of the mask if nothing else is said. */
const sourceOf = (scalarData, { dimensions, ...grid } = {}) =>
  volumeLoader.createLocalVolume(`source:${serial++}`, {
    dimensions: dimensions ?? [SIDE, SIDE, scalarData.length / SIZE],
    spacing: [1, 1, 1],
    origin: [0, 0, 0],
    direction: AXIAL,
    metadata: { Modality: 'CT', FrameOfReferenceUID: 'frame' },
    ...grid,
    scalarData,
  });
const threshold = (volume, options, index = 1) =>
  thresholdVolumeByRange(
    getOrCreateSegmentationVolume(segmentationId, index),
    [{ volume, lower: 50, upper: 150 }],
    { segmentationId, segmentIndex: index, overwrite: false, ...options }
  );
/** The voxels of a mask image with a label, by their offset. */
const labelled = (name, z = 0, label = 1) =>
  [...pixels(name, z).entries()].flatMap(([i, v]) => (v === label ? [i] : []));

afterEach(closeSlices);

describe('a region that replaces the mask', () => {
  /** Two layers with something on every slice but the last, and the region on
   * slice 1 alone. */
  function open() {
    openSlices({
      slices: 4,
      fill: (values, z, name) => {
        if (z === 3) return;
        if (name === 'A') values.fill(1 + (z % 2), 200 + z, 260 + z);
        // On another place of slice 1, and on the same one of slice 2.
        else if (z) values.fill(1, z === 1 ? 4000 : 230, z === 1 ? 4096 : 240);
      },
    });
    const samples = new Int16Array(4 * SIZE);
    samples.fill(100, SIZE + 640, SIZE + 700);
    return sourceOf(samples);
  }
  const options = {
    overwrite: true,
    boundsIJK: [
      [10, 40],
      [9, 12],
      [1, 1],
    ],
  };
  // Row 10 of the region, from column 10 on. The samples end in the row.
  const region = Array.from({ length: 31 }, (_, i) => 640 + 10 + i);
  const look = () =>
    ['A', 'B'].map((name) => [0, 1, 2, 3].map((z) => String(pixels(name, z))));

  it('empties every other slice and layer, as one step', () => {
    const source = open();
    const before = look();
    const mask = getOrCreateSegmentationVolume(segmentationId, 1);
    expect(threshold(source, options)).toBe(mask);
    const after = look();
    expect(labelled('A', 1)).toEqual(region);
    const filled = ['A', 'B'].map((name) =>
      [0, 1, 2, 3].map((z) => pixels(name, z).filter(Boolean).length)
    );
    expect(filled).toEqual([
      [0, region.length, 0, 0],
      [0, 0, 0, 0],
    ]);
    // Slice 3 was empty before.
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed.mock.calls[0][0].detail.modifiedSlicesToUse).toEqual([
      0, 1, 2,
    ]);
    // The same again changes nothing, so it is no step and no event.
    expect(threshold(source, options)).toBe(false);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(history.undo()).toBe(true);
    expect(look()).toEqual(before);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(look()).toEqual(after);
  });

  it('changes nothing while one of the segments is protected', () => {
    const source = open();
    const before = look();
    setReadOnly(target(3), true);
    expect(threshold(source, options)).toBe(false);
    expect(refused.mock.calls[0][0].detail.reason).toBe('readOnly');
    expect(look()).toEqual(before);
    expect(history.canUndo).toBe(false);
  });

  it('decides also what a proposal waits for', async () => {
    small.openScene({ slices: 2 });
    const viewport = small.pane();
    small.imagePixels('A', 0).setAtIndex(3, 2);
    const add = (runs, options) =>
      segmentation.modifySegment(
        small.segment(2),
        'add',
        { grid: small.grid(), runs },
        options
      );
    expect(await add([8, 10, 20, 22], { preview: true, viewport })).toBe(true);
    expect(small.shown()).toEqual({ 2: [3, 8, 9, 20, 21] });
    const samples = new Int16Array(32);
    samples.fill(100, 20, 21);
    const source = sourceOf(samples, { dimensions: [4, 4, 2] });
    expect(threshold(source, { overwrite: true })).toBeTruthy();
    expect(small.voxels()).toEqual({ 1: [20] });
    // Every voxel was decided, so nothing is left to accept.
    expect(small.shown()).toEqual({ 1: [20] });
    expect(history.undo()).toBe(true);
    expect(small.voxels()).toEqual({ 2: [3] });
    expect(small.shown()).toEqual({ 2: [3, 8, 9, 20, 21] });
    expect(segmentation.getPreview(viewport).accept()).toBe(true);
    expect(small.voxels()).toEqual({ 2: [3, 8, 9, 20, 21] });
    small.closeScene();
  });

  it('erases no voxel of an empty part of the mask', () => {
    const source = open();
    getOrCreateSegmentationVolume(segmentationId, 1);
    const { volumeEdit: openEdit } = jest.requireActual(
      '../src/utilities/segmentation/labelmapWrite'
    );
    let erased = 0;
    volumeEdit.mockImplementationOnce((...input) => {
      const edit = openEdit(...input);
      const { commit } = edit;
      const counted = (marks) => ({
        ...marks,
        visit(slice, pen) {
          const { erase } = pen;
          pen.erase = (offset) => (erased++, erase(offset));
          marks.visit(slice, pen);
        },
      });
      edit.commit = (edits) =>
        commit(edits.map((one) => ({ ...one, marks: counted(one.marks) })));
      return edit;
    });
    expect(threshold(source, options)).toBeTruthy();
    // There are 32,768 voxels on both layers, and 226 of them hold a segment.
    expect(erased).toBeGreaterThan(0);
    expect(erased).toBeLessThan(6 * 256);
  });
});

it('leaves out the voxels of a locked segment, and tells no reason for the others', () => {
  openSlices({
    fill: (values, z, name) => name === 'A' && values.fill(2, 0, 20),
  });
  segment(2).lock();
  const samples = new Int16Array(2 * SIZE);
  samples.fill(100, 10, 30);
  expect(threshold(sourceOf(samples))).toBeTruthy();
  expect(labelled('A')).toEqual(Array.from({ length: 10 }, (_, i) => 20 + i));
  expect(labelled('A', 0, 2)).toHaveLength(20);
  expect(refused).not.toHaveBeenCalled();
  // Only locked voxels are left.
  expect(threshold(sourceOf(samples))).toBe(false);
  expect(refused.mock.calls[0][0].detail.reason).toBe('locked');
});

it('changes the slices that a time point has, and no other time point', () => {
  small.openScene({ slices: 3, groups: 2 });
  const sources = [1, 2].flatMap((g) =>
    [0, 1, 2].map((z) => `source:${g}:${z}`)
  );
  displaySetRegistry.add('series', { imageIds: sources });
  try {
    // Time point 2 has no mask image for the middle slice.
    const [layer] = getLabelmaps(masks.getSegmentation(segmentationId));
    layer.imageIds.splice(4, 1);
    layer.referencedImageIds.splice(4, 1);
    for (const [group, z] of [
      [1, 1],
      [2, 0],
      [2, 2],
    ])
      small.imagePixels('A', z, group).setAtIndex(9, 2);
    const source = sourceOf(new Int16Array(48).fill(100), {
      dimensions: [4, 4, 3],
    });
    const viewport = small.pane('second', 2, 'source:2:0');
    const box = [
      [0, 1],
      [0, 0],
      [0, 2],
    ];
    expect(
      threshold(source, { overwrite: true, viewport, boundsIJK: box })
    ).toBeTruthy();
    expect(small.voxels(2)).toEqual({ 1: [0, 1, 32, 33] });
    expect(small.voxels(1)).toEqual({ 2: [25] });
    expect(history.undo()).toBe(true);
    expect(small.voxels(2)).toEqual({ 2: [9, 41] });
  } finally {
    displaySetRegistry.remove('series');
    small.closeScene();
  }
});

describe('the samples of the source', () => {
  it.each([
    ['whole voxels', [3, 6], [2, 4], [0, 0]],
    ['parts of voxels', [2.2, 6.9], [1.5, 4.01], [-0.9, 0.99]],
    ['more than the mask', [-4, 200], [60.5, 80], [1, 7]],
  ])('count within bounds that name %s', (_name, ...boundsIJK) => {
    openSlices();
    threshold(sourceOf(new Int16Array(2 * SIZE).fill(100)), { boundsIJK });
    const inside = (value, [min, max]) => value >= min && value <= max;
    const expected = (z) =>
      Array.from({ length: SIZE }, (_, i) => i).filter(
        (i) =>
          inside(i % SIDE, boundsIJK[0]) &&
          inside(Math.floor(i / SIDE), boundsIJK[1]) &&
          inside(z, boundsIJK[2])
      );
    expect(labelled('A', 0)).toEqual(expected(0));
    expect(labelled('A', 1)).toEqual(expected(1));
    expect(labelled('A', 0).length + labelled('A', 1).length).toBeGreaterThan(
      0
    );
  });

  it('count only where every range agrees', () => {
    openSlices();
    const [a, b] = [new Float32Array(2 * SIZE), new Float32Array(2 * SIZE)];
    a.fill(0.1, 10, 20);
    b.fill(0.3, 15, 25);
    // Both ends count, at the precision of the samples.
    const ranges = [
      { volume: sourceOf(a), lower: 0.1, upper: 0.1 },
      { volume: sourceOf(b), lower: 0.05, upper: 0.3 },
    ];
    thresholdVolumeByRange(
      getOrCreateSegmentationVolume(segmentationId, 1),
      ranges,
      { segmentationId, segmentIndex: 1, overwrite: false }
    );
    expect(labelled('A')).toEqual([15, 16, 17, 18, 19]);
  });

  /** A bright source, on the grid of the mask or a part of a voxel beside it. */
  const bright = (grid) => sourceOf(new Int16Array(2 * SIZE).fill(100), grid);

  it.each([
    ['its grid', undefined],
    ['another grid', { origin: [0.25, 0, 0] }],
  ])('count as soon as they arrive, on %s', (_name, grid) => {
    openSlices();
    const source = bright(grid);
    // Another image is there first, as from a stream, and it goes again.
    const [, late] = source.imageIds;
    const image = cache.getImage(late);
    const put = (next) => {
      if (cache.getImage(late))
        cache.removeImageLoadObject(late, { force: true });
      if (next) cache.putImageSync(late, next);
      source.voxelManager.invalidateSlice(1);
    };
    const first = utilities.VoxelManager.createImageVoxelManager({
      width: SIDE,
      height: SIDE,
      numberOfComponents: 1,
      scalarData: new Int16Array(SIZE),
    });
    put({ ...image, voxelManager: first });
    expect(threshold(source)).toBeTruthy();
    expect(labelled('A', 0)).toHaveLength(SIZE);
    expect(labelled('A', 1)).toEqual([]);
    put(undefined);
    expect(threshold(source)).toBe(false);
    put(image);
    expect(threshold(source)).toBeTruthy();
    expect(labelled('A', 1)).toHaveLength(SIZE);
    expect(history.undo()).toBe(true);
    expect(labelled('A', 0)).toHaveLength(SIZE);
    expect(labelled('A', 1)).toEqual([]);
  });

  it.each([
    ['its grid', undefined],
    ['another grid', { origin: [0.25, 0, 0] }],
  ])('never count when a voxel has several, on %s', (_name, grid) => {
    openSlices();
    const source = bright(grid);
    // The second image has colors, whatever the volume says.
    cache.getImage(source.imageIds[1]).voxelManager =
      utilities.VoxelManager.createImageVoxelManager({
        width: SIDE,
        height: SIDE,
        numberOfComponents: 3,
        scalarData: new Uint8Array(3 * SIZE).fill(100),
      });
    source.voxelManager.invalidateCache();
    expect(threshold(source)).toBeTruthy();
    expect(labelled('A', 0)).toHaveLength(SIZE);
    expect(labelled('A', 1)).toEqual([]);
  });
});

describe('the source is read as by a test of each voxel', () => {
  const GRIDS = [
    ['its grid', undefined],
    ['another grid', [0.25, 0, 0]],
  ];
  const dimensions = [4, 4, 1];
  const every = (length, value) => new Int16Array(length).fill(value);
  /** One slice of 4 x 4 voxels, whose image `more` can make a smaller one. */
  function stream(name, scalarData, { origin, ...more } = {}) {
    const image = { width: 4, height: 4, ...more };
    arrive(`${name}:0`, scalarData, image);
    return streamingVolume(name, {
      dimensions,
      imageIds: [`${name}:0`],
      origin,
    });
  }
  const local = (name, scalarData, origin) =>
    roi.volume(name, scalarData, dimensions, undefined, origin);
  /** Marks the samples of 100, and says which voxels have a mark now. */
  function marksOf(mask, sources, options) {
    const ranges = [sources]
      .flat()
      .map((volume) => ({ volume, lower: 100, upper: 100 }));
    const target = { ...roi.target, overwrite: false, ...options };
    const done = thresholdVolumeByRange(mask, ranges, target);
    const marks = Array.from({ length: 16 }, (_, i) => i).filter((i) =>
      mask.voxelManager.getAtIndex(i)
    );
    expect(done).toBe(marks.length ? mask : false);
    return marks;
  }
  let mask;
  beforeEach(() => (mask = roi.setup(new Uint8Array(16), dimensions)));
  afterEach(roi.close);

  it.each(GRIDS)(
    'an image of fewer pixels that somebody edits, on %s',
    (_name, origin) => {
      // Four pixels for sixteen voxels.
      const reduced = { width: 2, height: 2, reduced: true, origin };
      const source = stream('ct', every(4, 0), reduced);
      expect(marksOf(mask, source)).toEqual([]);
      cache.getImage('ct:0').voxelManager.setAtIndex(0, 100);
      // The first pixel reaches over three rows and columns, and the voxels of
      // the shifted grid lie on two columns each.
      expect(marksOf(mask, source)).toEqual(
        origin
          ? Array.from({ length: 12 }, (_, i) => i)
          : [0, 1, 2, 4, 5, 6, 8, 9, 10]
      );
    }
  );

  it.each([
    [2, 2],
    [2, 4],
    [4, 4],
  ])(
    'an image of %i x %i pixels with colors marks nothing',
    (width, height) => {
      const pixels = width * height;
      const image = { width, height, components: 3, reduced: pixels < 16 };
      const source = stream('ct', every(3 * pixels, 100), image);
      expect(marksOf(mask, source)).toEqual([]);
    }
  );

  it('a slice that cannot show its samples together', () => {
    const source = stream('ct', every(16, 100));
    source.voxelManager._getSliceView = () => ({ length: 16 });
    expect(marksOf(mask, source)).toHaveLength(16);
  });

  it('no sample of a voxel that an earlier source left out', () => {
    const first = local('first', every(16, 0).fill(100, 5, 6));
    const second = local('second', every(16, 0));
    second.voxelManager = new utilities.VoxelManager(dimensions, {
      _getConstructor: () => Int16Array,
      _get: (i) => {
        if (i !== 5) throw new Error(`Nobody has sample ${i}`);
        return 100;
      },
    });
    expect(marksOf(mask, [first, second])).toEqual([5]);
  });

  it.each([
    ['no voxel is left for it', undefined],
    ['it lies beside the mask', [20, 0, 0]],
  ])('no source at all when %s', (_name, origin) => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(10);
    try {
      const source = stream('unused', every(16, 100), { origin });
      now.mockReturnValue(20);
      arrive('other', every(16, 0), { width: 4, height: 4 });
      now.mockReturnValue(30);
      const first = origin ? [] : [local('first', every(16, 0))];
      expect(marksOf(mask, [...first, source])).toEqual([]);
      // A full cache throws out what nobody has asked for since long.
      now.mockReturnValue(40);
      const room = cache.getBytesAvailable() + 16;
      expect(cache.decacheIfNecessaryUntilBytesAvailable(room)).toBeTruthy();
    } finally {
      now.mockRestore();
    }
    expect(cache.getImage('unused:0')).toBeUndefined();
    expect(cache.getImage('other')).toBeDefined();
  });

  it('nothing of a source without a grid while no voxel needs it', () => {
    const source = local('ct', every(16, 100), [0.25, 0, 0]);
    source.imageData = undefined;
    const beside = [
      [10, 11],
      [0, 1],
      [0, 0],
    ];
    expect(marksOf(mask, source, { boundsIJK: beside })).toEqual([]);
    expect(() => marksOf(mask, source)).toThrow('worldToIndex');
    const getWorldToIndex = jest.fn();
    source.imageData = { getWorldToIndex, delete() {} };
    expect(marksOf(mask, source, { boundsIJK: beside })).toEqual([]);
    expect(getWorldToIndex).not.toHaveBeenCalled();
  });

  it.each([
    // The place along a row now depends on the column too.
    ['lets a row depend on two axes', 7, 0.5, [1, 2, 3, 6, 7]],
    ['has a number that is not finite', 12, NaN, []],
  ])('by a matrix that %s', (_name, entry, value, marks) => {
    const source = local('ct', every(16, 0).fill(100, 2, 3), [0, 0, 0.05]);
    source.imageData.getWorldToIndex()[entry] = value;
    expect(marksOf(mask, source)).toEqual(marks);
  });

  it.each([
    ['any', 0],
    ['all', 1],
  ])('where it lies now, for %s of its samples', (_name, overlapType) => {
    const source = local('ct', every(16, 0), [0.1, 0.1, 0.1]);
    const read = jest.fn(() => {
      // It moves away as soon as somebody reads it.
      source.imageData.setOrigin([0.1, 10, 0.1]);
      source.origin = [0.1, 10, 0.1];
      return 100;
    });
    source.voxelManager = new utilities.VoxelManager(dimensions, {
      _getConstructor: () => Int16Array,
      _get: read,
    });
    expect(marksOf(mask, source, { overlapType })).toEqual([0]);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('by the transform that it uses, whatever its matrix says', () => {
    const source = local('ct', every(16, 100), [0.1, 0.1, 0.1]);
    const { imageData } = source;
    source.imageData = {
      ...imageData,
      worldToIndex(place) {
        const [i, j, k] = imageData.worldToIndex(place);
        return [i + 2 * place[1], j, k];
      },
    };
    expect(marksOf(mask, source)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });
});

describe('the pen of the planner', () => {
  const edit = (marks, options, index = 1) =>
    volumeEdit(target(index), options).commit([marks].flat());
  it.each([
    ['its own segment', undefined, { A: [0, 2, 2, 0], B: [1, 0, 1, 0] }],
    ['every segment', 'everySegment', { A: [0, 0, 0, 0], B: [0, 0, 0, 0] }],
  ])('clears a slice of %s', (_name, scope, expected) => {
    // Words where one layer or both of them have something.
    const places = [5, 1030, 2049, 4095];
    const start = { A: [1, 2, 2, 0], B: [1, 0, 1, 0] };
    openSlices({
      fill: (values, z, name) =>
        places.forEach((place, n) => (values[place] = start[name][n])),
    });
    const visit = (_slice, { clear }) => clear();
    expect(
      edit(
        { marks: { slices: new Set([1]), visit }, scope, policy: 'all' },
        { everySegment: !!scope }
      )
    ).toBe(true);
    for (const name of ['A', 'B']) {
      expect(places.map((place) => pixels(name, 1)[place])).toEqual(
        expected[name]
      );
      expect(places.map((place) => pixels(name, 0)[place])).toEqual(
        start[name]
      );
    }
    expect(history.undo()).toBe(true);
    for (const name of ['A', 'B'])
      expect(places.map((place) => pixels(name, 1)[place])).toEqual(
        start[name]
      );
  });

  it('can do without a call that clears', () => {
    const fill = (values, z, name) =>
      name === 'A' ? values.fill(1 + z, 5, 9) : values.fill(1, 7, 12);
    const source = (samples = new Int16Array(2 * SIZE)) =>
      sourceOf(samples.fill(100, 6, 9));
    openSlices({ fill });
    expect(threshold(source(), { overwrite: true })).toBeTruthy();
    const look = () => ['A', 'B'].map((name) => labelled(name));
    const expected = look();
    expect(expected).toEqual([[6, 7, 8], []]);
    closeSlices();
    openSlices({ fill });
    const { volumeEdit: open } = jest.requireActual(
      '../src/utilities/segmentation/labelmapWrite'
    );
    const erased = jest.fn();
    // The marks of the threshold get a pen as an application can make one.
    volumeEdit.mockImplementationOnce((...input) => {
      const edit = open(...input);
      const { commit } = edit;
      edit.commit = (edits) =>
        commit(
          edits.map(({ marks, ...rest }) => ({
            ...rest,
            marks: {
              ...marks,
              visit(slice, { paint, erase, stamp }) {
                const own = (offset) => (erased(), erase(offset));
                marks.visit(slice, { paint, erase: own, stamp });
              },
            },
          }))
        );
      return edit;
    });
    expect(threshold(source(), { overwrite: true })).toBeTruthy();
    expect(look()).toEqual(expected);
    expect(erased).toHaveBeenCalled();
  });

  it('clears around the voxels of a lock, and tells each of them once', () => {
    const blocked = [];
    openSlices({
      fill: (values, z, name) => {
        values.fill(name === 'A' ? 1 : 0, 0, 12);
        if (name === 'B') values[2] = values[9] = 1;
      },
    });
    segment(3).lock();
    const visit = (_slice, { clear }) => clear();
    edit({
      marks: { slices: new Set([1]), visit },
      scope: 'everySegment',
      policy: 'all',
      onBlocked: (index) => blocked.push(index),
    });
    expect(blocked).toEqual([SIZE + 2, SIZE + 9]);
    expect(labelled('A', 1)).toEqual([2, 9]);
    expect(labelled('B', 1)).toEqual([2, 9]);
  });
});
