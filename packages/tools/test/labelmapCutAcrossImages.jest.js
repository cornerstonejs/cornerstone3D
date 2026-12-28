import {
  cache,
  Enums,
  imageLoader,
  metaData,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';
import { DraftProjection } from '../src/display/draftProjection';
import { storedSlice } from '../src/stateManagement/segmentation/labelmapModel/layerSlices';
import { createSliceImageData } from '../src/tools/displayTools/Labelmap/volumeLabelmapSliceData';
import { MaskDelta } from '../src/utilities/segmentation/maskDelta';

// What a pane shows of a mask, wherever it looks from. The images are not
// square and each voxel has a label of its own, so that a row in place of a
// column, or a slice on its head, is seen.

const DIMENSIONS = [4, 5, 3];
const [COLUMNS, ROWS, SLICES] = DIMENSIONS;
const SPACING = [2, 3, 5];
const ORIGIN = [-10, 20, 100];
const AXES = [0, 1, 2];
/** The number of voxels of an image. */
const SIZE = COLUMNS * ROWS;

const { VoxelManager } = utilities;
const { get: getMetadata } = utilities.genericMetadataProvider;
const seriesOf = (type) =>
  type === 'generalSeriesModule'
    ? { modality: 'SEG', seriesInstanceUID: 'mask' }
    : undefined;
let serial = 0;

beforeEach(() => {
  metaData.addProvider(getMetadata);
  metaData.addProvider(seriesOf);
});

afterEach(() => {
  jest.restoreAllMocks();
  cache.purgeCache();
  metaData.removeProvider(getMetadata);
  metaData.removeProvider(seriesOf);
});

const place = ([i, j, k]) => i + COLUMNS * (j + ROWS * k);

/** The voxels of a slice across an axis. */
const voxelsOf = (axis, slice) =>
  Array.from({ length: COLUMNS * ROWS * SLICES }, (_, n) => [
    n % COLUMNS,
    Math.floor(n / COLUMNS) % ROWS,
    Math.floor(n / COLUMNS / ROWS),
  ]).filter((voxel) => voxel[axis] === slice);

function addImage(imageId, slice, options) {
  return imageLoader.createAndCacheLocalImage(imageId, {
    dimensions: [COLUMNS, ROWS],
    spacing: SPACING,
    origin: [ORIGIN[0], ORIGIN[1], ORIGIN[2] + slice * SPACING[2]],
    frameOfReferenceUID: 'frame',
    ...options,
  });
}

/** A mask whose labels count up from `first` along the rows, then the images. */
function openMask({ first = 1, Labels = Uint8Array, image = () => ({}) } = {}) {
  const name = `mask${serial++}`;
  const labelOf = (voxel) => first + place(voxel);
  const imageIds = Array.from({ length: SLICES }, (_, slice) => {
    const imageId = `${name}:${slice}`;

    addImage(imageId, slice, {
      scalarData: Labels.from(voxelsOf(2, slice), labelOf),
      ...image(slice),
    });

    return imageId;
  });

  return {
    imageIds,
    labelOf,
    volume: volumeLoader.createAndCacheVolumeFromImagesSync(name, imageIds),
  };
}

/** A camera on a slice, which looks along an axis or against it. */
function lookAt(
  axis,
  slice,
  { upAxis = (axis + 1) % 3, from = 1, up = 1 } = {}
) {
  const along = (n, length) => AXES.map((other) => (other === n ? length : 0));

  return {
    focalPoint: AXES.map(
      (n) => ORIGIN[n] + SPACING[n] * (n === axis ? slice : 1)
    ),
    viewPlaneNormal: along(axis, from),
    viewUp: along(upAxis, up),
  };
}

/** The labels that a pane shows, by the voxel that lies there in the world. */
function shownBy(volume, camera) {
  const { imageData } = createSliceImageData(volume, {}, camera);
  const [width] = imageData.getDimensions();
  const labels = imageData.getPointData().getScalars().getData();

  return Object.fromEntries(
    Array.from(labels, (label, n) => {
      const world = imageData.indexToWorld([
        n % width,
        Math.floor(n / width),
        0,
      ]);
      const voxel = AXES.map((axis) =>
        Math.round((world[axis] - ORIGIN[axis]) / SPACING[axis])
      );

      return [voxel, label];
    })
  );
}

const labelsOf = (axis, slice, labelOf) =>
  Object.fromEntries(
    voxelsOf(axis, slice).map((voxel) => [voxel, labelOf(voxel)])
  );

/** Compares every slice of the mask in each direction. */
function expectLabels(volume, labelOf, look) {
  for (const axis of AXES) {
    for (let slice = 0; slice < DIMENSIONS[axis]; slice++) {
      expect(shownBy(volume, lookAt(axis, slice, look))).toEqual(
        labelsOf(axis, slice, labelOf)
      );
    }
  }
}

describe('a cut of a mask', () => {
  it.each([
    ['8 bits', { first: 1, Labels: Uint8Array }],
    ['16 bits, with labels above 255', { first: 1000, Labels: Uint16Array }],
  ])('shows each voxel at its place, with %s', (_name, options) => {
    const { volume, labelOf } = openMask(options);

    for (const axis of AXES) {
      for (const upAxis of AXES.filter((other) => other !== axis)) {
        for (const [from, up] of [
          [1, 1],
          [1, -1],
          [-1, 1],
          [-1, -1],
        ]) {
          for (let slice = 0; slice < DIMENSIONS[axis]; slice++) {
            const camera = lookAt(axis, slice, { upAxis, from, up });

            expect(shownBy(volume, camera)).toEqual(
              labelsOf(axis, slice, labelOf)
            );
          }
        }
      }
    }
  });

  it('shows an edit of the volume and of one image', () => {
    const { volume, labelOf, imageIds } = openMask();
    const edits = { [[3, 0, 2]]: 200, [[0, 4, 1]]: 201 };
    const edited = (voxel) => edits[voxel] ?? labelOf(voxel);

    expectLabels(volume, labelOf);
    volume.voxelManager.setAtIJK(3, 0, 2, 200);
    cache.getImage(imageIds[1]).voxelManager.setAtIJK(0, 4, 0, 201);
    expectLabels(volume, edited);
  });

  it('is empty where the mask has no image', () => {
    const { volume, labelOf, imageIds } = openMask();

    cache.removeImageLoadObject(imageIds[1], { force: true });
    volume.voxelManager.invalidateCache();
    expectLabels(volume, (voxel) => (voxel[2] === 1 ? 0 : labelOf(voxel)));
  });

  it('shows an image that keeps its labels as runs', () => {
    const { volume, labelOf, imageIds } = openMask({
      image: (slice) =>
        slice === 1
          ? { voxelRepresentation: Enums.VoxelManagerEnum.RLE }
          : undefined,
    });

    expect(cache.getImage(imageIds[1]).voxelManager.scalarData).toBeUndefined();
    expectLabels(volume, labelOf);
  });

  it('shows an image in a narrower type than its volume', () => {
    const { volume, labelOf } = openMask({
      first: 100,
      Labels: Uint16Array,
      image: (slice) =>
        slice === 1
          ? {
              scalarData: Uint8Array.from(
                voxelsOf(2, 1),
                (voxel) => 100 + place(voxel)
              ),
            }
          : undefined,
    });

    expectLabels(volume, labelOf);
  });

  it('shows a slice along the images when the volume has no view of it', () => {
    const { volume, labelOf } = openMask();

    volume.voxelManager._getSliceView = undefined;
    expectLabels(volume, labelOf);
    expectLabels(volume, labelOf, { up: -1, from: -1 });
  });

  it('shows a volume that has fewer columns than its voxel manager', () => {
    const { volume, labelOf } = openMask();
    const narrow = Object.create(volume, {
      dimensions: { value: [2, ROWS, SLICES] },
    });

    for (const axis of [0, 1]) {
      expect(shownBy(narrow, lookAt(axis, 1))).toEqual(
        Object.fromEntries(
          voxelsOf(axis, 1)
            .filter(([i]) => i < 2)
            .map((voxel) => [voxel, labelOf(voxel)])
        )
      );
    }
  });

  it('shows the marks of a stroke, and the stored labels beside them', () => {
    const { volume, labelOf } = openMask();
    const delta = new MaskDelta(COLUMNS, ROWS, 188);
    const draft = new DraftProjection(
      { pixels: volume.voxelManager, volume },
      delta
    );
    const edits = {};
    const shown = (voxel) => edits[voxel] ?? labelOf(voxel);
    // A slice of marks holds two bits for each voxel, and 2 paints.
    const mark = (slice) => {
      delta.appendSlice(slice * SIZE, Uint8Array.of(2));
      edits[[0, 0, slice]] = 188;
    };

    mark(1);
    draft.open();
    expectLabels(volume, shown);

    // An edit in an image without marks, and then a mark in that image too.
    volume.voxelManager.setAtIJK(3, 0, 2, 200);
    edits[[3, 0, 2]] = 200;
    expectLabels(volume, shown);
    mark(2);
    expectLabels(volume, shown);

    draft.close();
    delete edits[[0, 0, 1]];
    delete edits[[0, 0, 2]];
    expectLabels(volume, shown);
  });

  it('shows the phase of a mask with phases that is on, and its edits', () => {
    const first = openMask();
    const second = openMask({ first: 100 });
    const voxelManager = VoxelManager.createScalarDynamicVolumeVoxelManager({
      imageIdGroups: [first.imageIds, second.imageIds],
      dimensions: DIMENSIONS,
      numberOfComponents: 1,
      dataType: 'Uint8Array',
    });
    const { volume } = first;
    const isEdited = ([i, j, k]) => i === 3 && j === 0 && k === 2;

    volume.voxelManager = voxelManager;
    expectLabels(volume, first.labelOf);
    voxelManager.setDimensionGroupNumber(2);
    expectLabels(volume, second.labelOf);
    voxelManager.setAtIJK(3, 0, 2, 200);
    expectLabels(volume, (voxel) =>
      isEdited(voxel) ? 200 : second.labelOf(voxel)
    );
    voxelManager.setDimensionGroupNumber(1);
    expectLabels(volume, first.labelOf);
  });

  // The array that such an image also has is not where its labels are.
  it('shows an edit of an image of runs that was given an array', () => {
    const { volume, labelOf, imageIds } = openMask({
      image: (slice) =>
        slice === 1
          ? { voxelRepresentation: Enums.VoxelManagerEnum.RLE }
          : undefined,
    });
    const { voxelManager } = cache.getImage(imageIds[1]);

    voxelManager.setScalarData(voxelManager.getScalarData());
    voxelManager.setAtIndex(0, 222);
    expect(shownBy(volume, lookAt(0, 0))).toEqual(
      labelsOf(0, 0, (voxel) => (place(voxel) === SIZE ? 222 : labelOf(voxel)))
    );
    expect(shownBy(volume, lookAt(1, 0))[[0, 0, 1]]).toBe(222);
  });

  it('shows the new array of an image, also when the volume keeps its reader', () => {
    const { volume, imageIds } = openMask();
    const { voxelManager } = volume;
    const readerOf = voxelManager._getSliceReader;
    const kept = readerOf(1);

    voxelManager._getSliceReader = (k) => (k === 1 ? kept : readerOf(k));
    cache
      .getImage(imageIds[1])
      .voxelManager.setScalarData(new Uint8Array(SIZE).fill(113));
    for (const axis of [0, 1]) {
      const labels = shownBy(volume, lookAt(axis, 0));

      expect(labels[[0, 0, 1]]).toBe(113);
      expect(labels[[0, 0, 0]]).toBe(1);
    }
  });

  it('shows the old labels that a history of an image keeps', () => {
    const { volume, labelOf, imageIds } = openMask();
    const image = cache.getImage(imageIds[1]);
    const history = VoxelManager.createHistoryVoxelManager(image.voxelManager);

    image.voxelManager = history;
    volume.voxelManager.invalidateSlice(1);
    history.setAtIndex(0, 222);
    // The history knows the first voxel only, which had label 21.
    expect(shownBy(volume, lookAt(0, 0))).toEqual(
      labelsOf(0, 0, ([, j, k]) =>
        k !== 1 ? labelOf([0, j, k]) : j === 0 ? 21 : 0
      )
    );
    expect(shownBy(volume, lookAt(1, 0))[[0, 0, 1]]).toBe(21);
  });
});

/** Each way to hold the voxels of an image, with these labels in it. */
const KINDS = {
  'an array': (labels) =>
    VoxelManager.createImageVoxelManager({
      width: COLUMNS,
      height: ROWS,
      scalarData: labels,
    }),
  'an array of three colors': (labels) =>
    VoxelManager.createImageVoxelManager({
      width: COLUMNS,
      height: ROWS,
      scalarData: Uint8Array.of(...labels, ...labels, ...labels),
      numberOfComponents: 3,
    }),
  runs: (labels) =>
    filled(
      VoxelManager.createRLEImageVoxelManager({
        dimensions: [COLUMNS, ROWS],
        pixelDataConstructor: Uint8Array,
        defaultValue: 0,
      }),
      labels
    ),
  'a map': (labels) =>
    filled(
      VoxelManager.createMapVoxelManager({ dimension: [COLUMNS, ROWS, 1] }),
      labels
    ),
  'planes that come when needed': (labels) =>
    filled(
      VoxelManager.createLazyVoxelManager({
        dimensions: [COLUMNS, ROWS, 1],
        planeFactory: (width, height) => new Uint8Array(width * height),
      }),
      labels
    ),
  'a history of an array': (labels) =>
    VoxelManager.createHistoryVoxelManager(KINDS['an array'](labels)),
  'a history of runs': (labels) =>
    VoxelManager.createHistoryVoxelManager(KINDS.runs(labels)),
  'a history in runs': (labels) =>
    VoxelManager.createRLEHistoryVoxelManager(KINDS['an array'](labels)),
  'a calculation': (labels) =>
    new VoxelManager([COLUMNS, ROWS, 1], {
      _get: (index) => 255 - labels[index],
      _set: (index, label) => (labels[index] = label) !== undefined,
    }),
  'an array with other reads': (labels) =>
    Object.assign(KINDS['an array'](labels), {
      _get: (index) => 255 - labels[index],
    }),
  'an object over an array': (labels) =>
    Object.assign(Object.create(KINDS['an array'](labels)), {
      _get: (index) => 255 - labels[index],
    }),
};

/** What a call gives, or its error: planes that are not there cannot be read. */
function answerOf(call) {
  try {
    return call();
  } catch (error) {
    return String(error);
  }
}

function filled(voxelManager, labels) {
  labels.forEach((label, index) => voxelManager.setAtIndex(index, label));

  return voxelManager;
}

it('a cut across the images shows what each voxel reads, for every kind of image and after every edit', () => {
  let seed = 20261225;
  const random = (below) => {
    seed = (seed * 48271) % 2147483647;

    return seed % below;
  };
  const labels = () => Uint8Array.from({ length: SIZE }, () => random(256));
  const { volume, imageIds } = openMask();
  const kinds = Object.keys(KINDS);
  const seen = new Set();
  const undo = [];
  const managerOf = (slice) => cache.getImage(imageIds[slice]).voxelManager;
  const steps = {
    editImage: (slice) => managerOf(slice).setAtIndex(random(SIZE), 9),
    editVolume: (slice) =>
      volume.voxelManager.setAtIJK(random(COLUMNS), random(ROWS), slice, 77),
    giveArray: (slice) => managerOf(slice).setScalarData(labels()),
    keepArray: (slice) => managerOf(slice).getScalarData(true),
    fillArray: (slice) => managerOf(slice).setFromScalarData(labels()),
    clear: (slice) => managerOf(slice).clear(),
    editWithHistory: (slice) => {
      const history = VoxelManager.createHistoryVoxelManager(managerOf(slice));

      history.setAtIndex(random(SIZE), random(256));
      history.setAtIndex(random(SIZE), random(256));
      undo.push(history);
    },
    takeBack: () => {
      const history = undo.pop();

      history?.map.forEach((label, index) =>
        history.sourceVoxelManager.setAtIndex(index, label)
      );
    },
    replace: (slice) => {
      const kind = kinds[random(kinds.length)];

      cache.removeImageLoadObject(imageIds[slice], { force: true });
      addImage(imageIds[slice], slice, { scalarData: labels() }).voxelManager =
        KINDS[kind](labels());
      volume.voxelManager.invalidateSlice(slice);
      seen.add(kind);
    },
  };
  const names = Object.keys(steps);

  for (let n = 0; n < 900; n++) {
    const name = names[random(names.length)];
    const axis = random(2);
    const slice = random(DIMENSIONS[axis]);
    const camera = lookAt(axis, slice, {
      upAxis: (axis + 1 + random(2)) % 3,
      from: random(2) || -1,
      up: random(2) || -1,
    });

    try {
      steps[name](random(SLICES));
    } catch {
      // Not every kind of image can do every step.
    }

    const readVoxel = ([i, j, k]) =>
      Uint8Array.of(volume.voxelManager._getSliceReader(k)(i, j))[0];

    expect([n, name, answerOf(() => shownBy(volume, camera))]).toEqual([
      n,
      name,
      answerOf(() => labelsOf(axis, slice, readVoxel)),
    ]);
  }
  expect(seen.size).toBe(kinds.length);
});

describe('a mask with an image of a lower resolution', () => {
  /** The middle image has a quarter of the voxels, all of them of label 90. */
  function openReducedMask() {
    const mask = openMask({
      image: (slice) =>
        slice === 1
          ? { dimensions: [2, 2], scalarData: new Uint8Array(4).fill(90) }
          : undefined,
    });

    return {
      ...mask,
      withMiddle: (label) => (voxel) =>
        voxel[2] === 1 ? label(voxel) : mask.labelOf(voxel),
    };
  }

  it('shows the edits of that image, and the image that replaces it', () => {
    const { volume, labelOf, imageIds, withMiddle } = openReducedMask();
    const isFirst = ([i, j]) => i === 0 && j === 0;

    expectLabels(
      volume,
      withMiddle(() => 90)
    );

    // The first voxel of a reduced image shows at the first one of the volume.
    cache.getImage(imageIds[1]).voxelManager.setAtIndex(0, 91);
    expect(shownBy(volume, lookAt(0, 0))[[0, 0, 1]]).toBe(91);
    expect(shownBy(volume, lookAt(1, 0))[[0, 0, 1]]).toBe(91);
    volume.voxelManager.setAtIJK(0, 0, 1, 92);
    expect(shownBy(volume, lookAt(0, 0))[[0, 0, 1]]).toBe(92);
    expect(shownBy(volume, lookAt(1, 0))[[0, 0, 1]]).toBe(92);

    cache.removeImageLoadObject(imageIds[1], { force: true });
    addImage(imageIds[1], 1, {
      scalarData: Uint8Array.from(voxelsOf(2, 1), labelOf),
    });
    volume.voxelManager.invalidateSlice(1);
    expectLabels(volume, labelOf);

    volume.voxelManager.setAtIJK(0, 0, 1, 93);
    expectLabels(
      volume,
      withMiddle((voxel) => (isFirst(voxel) ? 93 : labelOf(voxel)))
    );
  });

  it('makes no copy of it in full size for a cut across the images', () => {
    const { volume } = openReducedMask();
    // This is what makes one, and keeps it.
    const view = jest.spyOn(volume.voxelManager, '_getSliceView');

    shownBy(volume, lookAt(0, 2));
    shownBy(volume, lookAt(1, 2));
    expect(view).not.toHaveBeenCalled();
  });
});

it('a cut across the images asks for no single voxel of an array', () => {
  const { volume } = openMask();
  const { voxelManager } = volume;
  const getReader = voxelManager._getSliceReader;
  let readers = 0;
  let voxels = 0;
  const countVoxel = (read) => (i, j, k) => {
    voxels++;

    return read(i, j, k);
  };

  voxelManager.getAtIJK = countVoxel(voxelManager.getAtIJK);
  voxelManager._getSliceReader = (k) => {
    const read = getReader(k);

    readers++;

    return Object.assign(countVoxel(read), read);
  };

  for (const upAxis of AXES) {
    for (const axis of [0, 1].filter((other) => other !== upAxis)) {
      createSliceImageData(volume, {}, lookAt(axis, 2, { upAxis }));
    }
  }
  expect({ readers, voxels }).toEqual({ readers: 4 * SLICES, voxels: 0 });
});

it('cuts runs without reading individual voxels, including a draft along the images', () => {
  const { volume, imageIds, labelOf } = openMask({
    image: () => ({ voxelRepresentation: Enums.VoxelManagerEnum.RLE }),
  });
  const reads = imageIds.map((id) =>
    jest.spyOn(cache.getImage(id).voxelManager.map, 'get')
  );
  const count = () => reads.map((read) => read.mock.calls.length);
  expectLabels(volume, labelOf);
  expect(count()).toEqual([0, 0, 0]);

  const marks = new MaskDelta(COLUMNS, ROWS, 188);
  marks.appendSlice(SIZE, Uint8Array.of(2));
  const draft = new DraftProjection(
    { pixels: volume.voxelManager, volume },
    marks
  );
  const marked = (point) => (place(point) === SIZE ? 188 : labelOf(point));
  draft.open();
  try {
    expect(shownBy(volume, lookAt(2, 1))).toEqual(labelsOf(2, 1, marked));
    expect(count()).toEqual([0, 0, 0]);
    expectLabels(volume, marked);
    // A cut across the images can consult a slice with marks individually.
    expect([count()[0], count()[2]]).toEqual([0, 0]);
  } finally {
    draft.close();
  }
  expectLabels(volume, labelOf);
});

it('samples CPU side views of a draft without expanding the compressed volume', () => {
  const { volume, imageIds, labelOf } = openMask({
    first: 310,
    Labels: Uint16Array,
    image: () => ({ voxelRepresentation: Enums.VoxelManagerEnum.RLE }),
  });
  const maps = imageIds.map((id) => cache.getImage(id).voxelManager.map);
  const expansions = maps.map((map) => jest.spyOn(map, 'updateScalarData'));
  const reads = maps.map((map) => jest.spyOn(map, 'get'));
  const delta = new MaskDelta(COLUMNS, ROWS, 951);
  delta.appendSlice(SIZE, Uint8Array.of(2));
  const draft = new DraftProjection(
    { pixels: volume.voxelManager, volume },
    delta
  );
  draft.open();
  try {
    const sample = (startIndex, columnStep, rowStep, width, height) => {
      const pixelData = new Uint16Array(width * height).fill(499);
      const range = utilities.sampleVolumeGrid({
        volume: {
          dimensions: DIMENSIONS,
          voxelManager: VoxelManager.forRender(volume.voxelManager),
        },
        pixelData,
        startIndex,
        columnStep,
        rowStep,
        width,
        height,
      });
      const expected = Array.from(pixelData, (_, n) => {
        const point = startIndex.map(
          (start, axis) =>
            start +
            (n % width) * columnStep[axis] +
            Math.floor(n / width) * rowStep[axis]
        );
        return place(point) === SIZE ? 951 : labelOf(point);
      });
      expect(Array.from(pixelData)).toEqual(expected);
      expect(range).toEqual({
        min: Math.min(...expected),
        max: Math.max(...expected),
      });
    };
    // The two views have opposite row and column directions.
    sample([0, 0, 2], [1, 0, 0], [0, 0, -1], COLUMNS, SLICES);
    sample([0, 4, 0], [0, -1, 0], [0, 0, 1], ROWS, SLICES);
    expect(expansions.map((spy) => spy.mock.calls.length)).toEqual([0, 0, 0]);
    for (const k of [0, 2]) expect(reads[k]).not.toHaveBeenCalled();
    // A view along the images can compose just the one requested frame.
    reads[1].mockClear();
    sample([0, 0, 1], [1, 0, 0], [0, 1, 0], COLUMNS, ROWS);
    expect(expansions.map((spy) => spy.mock.calls.length)).toEqual([0, 1, 0]);
    expect(reads[1]).not.toHaveBeenCalled();
  } finally {
    draft.close();
  }
});

it('uses the current runs for an axial draft even when a previous expansion is still attached', () => {
  const { volume, imageIds, labelOf } = openMask({
    image: () => ({ voxelRepresentation: Enums.VoxelManagerEnum.RLE }),
  });
  const pixels = cache.getImage(imageIds[1]).voxelManager;
  pixels.setScalarData(pixels.getScalarData());
  pixels.setAtIndex(3, 222);
  const current = (voxel) => (place(voxel) === SIZE + 3 ? 222 : labelOf(voxel));
  const changes = new MaskDelta(COLUMNS, ROWS, 191);
  changes.appendSlice(SIZE, Uint8Array.of(2));
  const draft = new DraftProjection(
    { pixels: volume.voxelManager, volume },
    changes
  );
  draft.open();
  try {
    expectLabels(volume, (point) =>
      place(point) === SIZE ? 191 : current(point)
    );
  } finally {
    draft.close();
  }
  expectLabels(volume, current);
});

it('reads a sparse slice for the edit from runs, including labels above 255', () => {
  const pixels = VoxelManager.createRLEImageVoxelManager({
    dimensions: [COLUMNS, ROWS],
    defaultValue: 0,
    pixelDataConstructor: Uint16Array,
  });
  pixels.setAtIndex(0, 510);
  pixels.setAtIndex(SIZE - 1, 1700);
  const read = jest.spyOn(pixels.map, 'get');
  const values = storedSlice({ pixels, offset: 0 }, SIZE);
  expect(values[0]).toBe(510);
  expect(values[SIZE - 1]).toBe(1700);
  expect(values.slice(1, -1).some(Boolean)).toBe(false);
  expect(read).not.toHaveBeenCalled();
});

it('takes one row per image for a 512 × 512 × 239 coronal cut without expanding frames', () => {
  const width = 512;
  const depth = 239;
  const row = 257;
  const name = 'sparse-' + ++serial;
  const work = { rows: 0, voxels: 0, frames: 0 };
  const imageIds = Array.from({ length: depth }, (_, k) => {
    const id = name + ':' + k;
    const { voxelManager: pixels } = addImage(id, k, {
      dimensions: [width, width],
      targetBuffer: { type: 'Uint16Array' },
      skipCreateBuffer: true,
      voxelRepresentation: Enums.VoxelManagerEnum.RLE,
    });
    pixels.setAtIJK(width - 1, row, 0, 300 + k);
    pixels.setAtIJK(0, row - 1, 0, 99);
    const runs = pixels.map;
    // Counters take constant space even if a regression asks for every voxel.
    for (const [method, unit] of [
      ['get', 'voxels'],
      ['getRun', 'rows'],
      ['forEachRow', 'frames'],
      ['updateScalarData', 'frames'],
    ]) {
      const fn = runs[method].bind(runs);
      runs[method] = (...args) => {
        work[unit]++;
        return fn(...args);
      };
    }
    return id;
  });
  const volume = volumeLoader.createAndCacheVolumeFromImagesSync(
    name,
    imageIds
  );
  const { imageData } = createSliceImageData(
    volume,
    {},
    lookAt(1, row, { upAxis: 2 })
  );
  const data = imageData.getPointData().getScalars().getData();
  expect(data.length).toBe(width * depth);
  expect(data.filter(Boolean)).toEqual(
    Uint16Array.from({ length: depth }, (_, k) => 300 + k)
  );
  expect(work).toEqual({ rows: depth, voxels: 0, frames: 0 });
});

it.each([Uint8Array, Uint16Array])(
  'agrees with dense %p slices through sparse paints, holes, erases and draft removal',
  (Labels) => {
    const { volume } = openMask({
      Labels,
      image: () => ({ voxelRepresentation: Enums.VoxelManagerEnum.RLE }),
    });
    const dense = new Labels(SIZE * SLICES);
    const paint = Labels === Uint8Array ? 221 : 1700;
    let seed = 414;
    const random = () => (seed = (seed * 48271) % 2147483647);
    const update = (i, label) => {
      dense[i] = label;
      volume.voxelManager.setAtIndex(i, label);
    };
    for (let i = 0; i < dense.length; i++)
      update(i, random() % 4 === 0 ? paint : 0);
    for (let round = 0; round < 8; round++) {
      for (let n = 0; n < 12; n++)
        update(random() % dense.length, random() % 2 ? paint : 0);
      const stored = (voxel) => dense[place(voxel)];
      const slice = round % SLICES;
      const delta = new MaskDelta(COLUMNS, ROWS, paint);
      const codes = Uint8Array.from({ length: SIZE }, () => random() % 3);
      delta.appendSlice(slice * SIZE, codes);
      const projected = dense.slice();
      codes.forEach((code, i) => {
        if (code) projected[slice * SIZE + i] = code === 1 ? 0 : paint;
      });
      const draft = new DraftProjection(
        { pixels: volume.voxelManager, volume },
        delta
      );
      draft.open();
      try {
        expectLabels(volume, (voxel) => projected[place(voxel)], {
          up: round % 2 ? 1 : -1,
          from: round % 4 < 2 ? 1 : -1,
        });
      } finally {
        draft.close();
      }
      expectLabels(volume, stored);
    }
  }
);
