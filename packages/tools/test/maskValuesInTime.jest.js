import { cache, Enums, utilities, volumeLoader } from '@cornerstonejs/core';
import StreamingDynamicImageVolume from '@cornerstonejs/core/cache/classes/StreamingDynamicImageVolume';
import { getDataInTime } from '../src/utilities/dynamicVolume';

// The values under a mask over the phases of a 4D volume. Every voxel of the
// volume has its own value, so a wrong place shows in the numbers.

const { VoxelManager } = utilities;
const PHASES = 3;
const [WIDTH, HEIGHT, DEPTH] = [6, 5, 4];
const valueAt = (phase, i, j, k) => 1000 * phase + 100 * k + 10 * j + i;

/** The axes of a grid, turned by an angle around the third axis of the world. */
const turned = (degrees) => {
  const [cos, sin] = [Math.cos, Math.sin].map((f) =>
    f((degrees * Math.PI) / 180)
  );
  return [cos, sin, 0, -sin, cos, 0, 0, 0, 1];
};
const VOLUME = {
  dimensions: [WIDTH, HEIGHT, DEPTH],
  spacing: [2, 3, 4],
  origin: [11, -7, 3],
  direction: turned(0),
};

const imageIdOf = (phase, k) => `curve:${phase}:${k}`;

/** Puts the image of a slice in the cache. `offset` changes all its values. */
function putImage(phase, k, { offset = 0, quality } = {}) {
  const imageId = imageIdOf(phase, k);
  const pixels = Float32Array.from(
    { length: WIDTH * HEIGHT },
    (_, n) => offset + valueAt(phase, n % WIDTH, Math.floor(n / WIDTH), k)
  );
  cache.putImageSync(imageId, {
    imageId,
    imageQualityStatus: quality,
    width: WIDTH,
    height: HEIGHT,
    rows: HEIGHT,
    columns: WIDTH,
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    voxelManager: VoxelManager.createImageVoxelManager({
      width: WIDTH,
      height: HEIGHT,
      numberOfComponents: 1,
      scalarData: pixels,
    }),
  });
}

function createVolume(grid = {}) {
  const geometry = { ...VOLUME, ...grid };
  const imageIdGroups = Array.from({ length: PHASES }, (_, p) =>
    Array.from({ length: DEPTH }, (_, k) => imageIdOf(p + 1, k))
  );
  const imageIds = imageIdGroups.flat();
  imageIdGroups.forEach((group, p) =>
    group.forEach((_, k) => putImage(p + 1, k))
  );
  const data = {
    dimensions: geometry.dimensions,
    imageIdGroups,
    numberOfComponents: 1,
    dataType: 'Float32Array',
  };
  return new StreamingDynamicImageVolume(
    {
      ...data,
      ...geometry,
      volumeId: 'curve',
      metadata: { FrameOfReferenceUID: 'frame' },
      imageIds,
      splittingTag: 'TemporalPositionIdentifier',
      voxelManager: VoxelManager.createScalarDynamicVolumeVoxelManager(data),
    },
    { imageIds, loadStatus: { loaded: true, loading: false, callbacks: [] } }
  );
}

/** A mask with these voxels, in ascending order of slice, row and column. */
function createMask(grid, voxels) {
  const [columns, rows, slices] = grid.dimensions;
  const scalarData = new Uint8Array(columns * rows * slices);
  for (const [i, j, k] of voxels) scalarData[(k * rows + j) * columns + i] = 1;
  volumeLoader.createLocalVolume('mask', {
    metadata: { FrameOfReferenceUID: 'frame' },
    ...grid,
    scalarData,
  });
  return { maskVolumeId: 'mask' };
}

const atWorld = ({ origin, spacing, direction }, [i, j, k]) =>
  [0, 1, 2].map(
    (d) =>
      origin[d] +
      i * spacing[0] * direction[d] +
      j * spacing[1] * direction[3 + d] +
      k * spacing[2] * direction[6 + d]
  );

/** A larger space in other voxels: finer columns, and rows and slices of another
 * size. No box around one of them ends halfway between two voxels of the volume,
 * where the last digit would decide. */
const OTHER = {
  dimensions: [16, 6, 7],
  spacing: [1, 3.5, 3.1],
  origin: [7.4, -11.2, -2.2],
  direction: turned(0),
};
/** All of them lie in the volume. */
const VOXELS = [
  [5, 2, 2],
  [13, 2, 2],
  [6, 3, 3],
  [7, 3, 3],
  [11, 4, 4],
  [4, 3, 5],
];

afterEach(() => {
  cache.purgeCache();
  jest.restoreAllMocks();
});

describe.each([
  [
    'on the grid of the volume',
    VOLUME,
    [
      [1, 0, 0],
      [4, 0, 0],
      [2, 1, 1],
      [3, 1, 1],
      [5, 4, 2],
      [0, 2, 3],
    ],
  ],
  ['on another grid', OTHER, VOXELS],
])('a mask %s', (_grid, grid, voxels) => {
  it('gets the voxel that each row of values belongs to', () => {
    const volume = createVolume();
    const [values, coordinates] = getDataInTime(
      volume,
      createMask(grid, voxels)
    );
    expect(coordinates).toEqual(voxels);
    expect(values).toHaveLength(voxels.length);
    // An application may keep a coordinate, or change it.
    coordinates[0][0] = 99;
    expect(coordinates.slice(1)).toEqual(voxels.slice(1));
  });

  it.each([
    [undefined, [1, 2, 3]],
    [[3], [3]],
    [
      [3, 1],
      [3, 1],
    ],
    [
      [2, 1, 2],
      [2, 1, 2],
    ],
  ])('gets one value for each requested phase, for %j', (requested, phases) => {
    const [values] = getDataInTime(createVolume(), {
      ...createMask(grid, voxels),
      dimensionGroupNumbers: requested,
    });
    // The phase is the number of thousands of a value.
    expect(
      values.map((row) => row.map((value) => Math.floor(value / 1000)))
    ).toEqual(voxels.map(() => phases));
  });
});

const allVoxelsOf = ({ dimensions: [columns, rows, slices] }) =>
  Array.from({ length: columns * rows * slices }, (_, n) => [
    n % columns,
    Math.floor(n / columns) % rows,
    Math.floor(n / (columns * rows)),
  ]);

/** What the function promises for a voxel of the mask: in each phase the mean of
 * the voxels of the volume that a box around its center reaches. The box has the
 * size of a voxel of the volume, along the axes of the world. */
function meansAround(volume, grid, voxel, phases) {
  const center = atWorld(grid, voxel);
  const halves = [-0.5, 0.5];
  const corners = halves.flatMap((x) =>
    halves.flatMap((y) =>
      halves.map((z) =>
        [x, y, z].map((half, d) => center[d] + half * volume.spacing[d])
      )
    )
  );
  const [columns, rows, slices] = [0, 1, 2].map((axis) => {
    const along = corners.map((corner) =>
      Math.round(
        corner.reduce(
          (sum, value, d) =>
            sum + (value - volume.origin[d]) * volume.direction[3 * axis + d],
          0
        ) / volume.spacing[axis]
      )
    );
    return Array.from({ length: volume.dimensions[axis] }, (_, n) => n).filter(
      (n) => n >= Math.min(...along) && n <= Math.max(...along)
    );
  });
  return phases.map((phase) => {
    const values = slices.flatMap((k) =>
      rows.flatMap((j) => columns.map((i) => valueAt(phase, i, j, k)))
    );
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  });
}

const TILTED = { ...VOLUME, direction: turned(25) };

describe('the values of a mask on another grid', () => {
  it('are the mean of the eight voxels around a point between them', () => {
    // At column 1.25, row 2.25 and slice 0.25 of the volume.
    const grid = { ...VOLUME, dimensions: [1, 1, 1], origin: [13.5, -0.25, 4] };
    const [values] = getDataInTime(
      createVolume(),
      createMask(grid, [[0, 0, 0]])
    );
    // Columns 1 and 2, rows 2 and 3, slices 0 and 1
    expect(values).toEqual([[1076.5, 2076.5, 3076.5]]);
  });

  it.each([
    ['a plain list', [2, 1, 2]],
    ['a typed array', Uint8Array.of(2, 1, 2)],
  ])('keep their fractions when the phases come as %s', (_, requested) => {
    // The second voxel lies far beside the volume, which gives it no value.
    const grid = {
      ...VOLUME,
      dimensions: [2, 1, 1],
      spacing: [70, 3, 4],
      origin: [13.5, -0.25, 4],
    };
    const [values] = getDataInTime(createVolume(), {
      ...createMask(grid, [
        [0, 0, 0],
        [1, 0, 0],
      ]),
      dimensionGroupNumbers: requested,
    });
    expect(values).toEqual([
      [2076.5, 1076.5, 2076.5],
      [NaN, NaN, NaN],
    ]);
  });

  it.each([
    ['finer columns', VOLUME, OTHER],
    [
      'larger voxels',
      VOLUME,
      {
        dimensions: [4, 3, 3],
        spacing: [5, 7, 9],
        origin: [8.3, -9.1, 1.2],
        direction: turned(0),
      },
    ],
    [
      'the axes of a tilted volume',
      TILTED,
      { ...OTHER, direction: turned(25) },
    ],
    [
      'axes turned against the volume',
      VOLUME,
      { ...OTHER, direction: turned(40) },
    ],
    [
      'rows and slices in the other direction',
      VOLUME,
      {
        ...OTHER,
        origin: [7.4, 9.3, 19.1],
        direction: [1, 0, 0, 0, -1, 0, 0, 0, -1],
      },
    ],
  ])('are right in every voxel with %s', (_, volumeGrid, grid) => {
    const voxels = allVoxelsOf(grid);
    const [values, coordinates] = getDataInTime(createVolume(volumeGrid), {
      ...createMask(grid, voxels),
      dimensionGroupNumbers: [3, 1],
    });
    const expected = voxels.map((voxel) =>
      meansAround(volumeGrid, grid, voxel, [3, 1])
    );
    // Some voxels of the mask lie beside the volume.
    expect(expected.some(([mean]) => Number.isNaN(mean))).toBe(true);
    expect(expected.some(([mean]) => mean > 3000)).toBe(true);
    expect(values).toEqual(expected);
    expect(coordinates).toEqual(voxels);
  });

  // As above, no box ends halfway between two voxels of the volume.
  it.each([
    ['at another place', { origin: [14.5, -4.9, 8.2] }],
    [
      'with its slices in the other direction',
      {
        origin: [11.5, -6.2, 16],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, -1],
      },
    ],
    ['that is turned', { origin: [11.5, -6.2, 4], direction: turned(40) }],
    [
      'with its columns and rows exchanged',
      {
        dimensions: [HEIGHT, WIDTH, DEPTH],
        origin: [11.5, -6.2, 4],
      },
    ],
  ])('are those at its place for a mask of the same size %s', (_, change) => {
    const grid = { ...VOLUME, ...change };
    const voxels = allVoxelsOf(grid);
    const [values, coordinates] = getDataInTime(
      createVolume(),
      createMask(grid, voxels)
    );
    expect(values).toEqual(
      voxels.map((voxel) => meansAround(VOLUME, grid, voxel, [1, 2, 3]))
    );
    expect(coordinates).toEqual(voxels);
  });

  it('are those of single voxels when only the rounding of the grid differs', () => {
    const grid = {
      ...VOLUME,
      origin: VOLUME.origin.map((value) => value + 0.001),
      direction: turned(0.001),
    };
    const voxels = allVoxelsOf(grid);
    const [values] = getDataInTime(createVolume(), createMask(grid, voxels));
    expect(values).toEqual(
      voxels.map((voxel) => [1, 2, 3].map((p) => valueAt(p, ...voxel)))
    );
  });

  it('are none for a mask without voxels', () => {
    expect(getDataInTime(createVolume(), createMask(OTHER, []))).toEqual([
      [],
      [],
    ]);
  });
});

describe.each([
  ['on the grid of the volume', VOLUME],
  ['on another grid', OTHER],
])('under a mask %s', (_grid, grid) => {
  const voxels = allVoxelsOf(grid);
  const valuesOf = (volume, options) =>
    getDataInTime(volume, { maskVolumeId: 'mask', ...options })[0];
  const expected = () =>
    grid === VOLUME
      ? voxels.map((voxel) => [1, 2, 3].map((p) => valueAt(p, ...voxel)))
      : voxels.map((voxel) => meansAround(VOLUME, grid, voxel, [1, 2, 3]));

  it('a voxel manager that only looks up single voxels gives the same', () => {
    const volume = createVolume();
    createMask(grid, voxels);
    volume.voxelManager.getDimensionGroupVoxelManager = undefined;
    expect(valuesOf(volume)).toEqual(expected());
  });

  it('run-length images give the same', () => {
    const volume = createVolume();
    createMask(grid, voxels);
    for (let phase = 1; phase <= PHASES; phase++)
      for (let k = 0; k < DEPTH; k++) {
        const image = cache.getImage(imageIdOf(phase, k));
        const pixels = image.getPixelData();
        image.voxelManager = VoxelManager.createRLEImageVoxelManager({
          dimensions: [WIDTH, HEIGHT],
        });
        pixels.forEach((value, n) => image.voxelManager.setAtIndex(n, value));
      }
    expect(valuesOf(volume)).toEqual(expected());
  });

  it.each([
    ['is missing', undefined],
    ['is there in a reduced form', { quality: Enums.ImageQualityStatus.LOSSY }],
  ])(
    'a phase counts when its slice %s, and then arrives',
    (_state, instead) => {
      const volume = createVolume();
      createMask(grid, voxels);
      const replace = (image) => {
        const imageId = imageIdOf(3, 1);
        if (cache.getImage(imageId))
          cache.removeImageLoadObject(imageId, { force: true });
        if (image) putImage(3, 1, image);
        // As the volume does for each image that arrives.
        volume.voxelManager.invalidateSlice(1);
      };
      replace(instead);
      expect(() => valuesOf(volume)).toThrow(
        /Dimension group 3 is not fully loaded: 1 of/
      );
      expect(valuesOf(volume, { dimensionGroupNumbers: [1, 2] })).toEqual(
        expected().map((row) => row.slice(0, 2))
      );
      replace({});
      expect(valuesOf(volume)).toEqual(expected());
    }
  );

  it('an image that is replaced counts with its new voxels', () => {
    const volume = createVolume();
    createMask(grid, voxels);
    const before = valuesOf(volume);
    for (let k = 0; k < DEPTH; k++) {
      cache.removeImageLoadObject(imageIdOf(2, k), { force: true });
      putImage(2, k, { offset: 5 });
      volume.voxelManager.invalidateSlice(k);
    }
    expect(valuesOf(volume)).toEqual(
      before.map(([first, second, third]) => [first, second + 5, third])
    );
  });
});

// One voxel of the mask at column 1.25, row 2.25 and slice 0.25 of the volume. The
// eight voxels around it are columns 1 and 2, rows 2 and 3, and slices 0 and 1.
const BETWEEN = {
  ...VOLUME,
  dimensions: [1, 1, 1],
  origin: [13.5, -0.25, 4],
};

it.each([
  ['its index', (_, [, , k]) => k === 0],
  // Slice 0 lies at 3 mm, slice 1 at 7 mm.
  ['its place in the world', ([, , z]) => z < 5],
])('a voxel that the volume leaves out by %s does not count', (_, isIn) => {
  const volume = createVolume();
  const isInObject = jest.fn(isIn);
  volume.voxelManager.isInObject = isInObject;
  const [values] = getDataInTime(volume, createMask(BETWEEN, [[0, 0, 0]]));
  expect(values).toEqual([[1026.5, 2026.5, 3026.5]]);
  expect(isInObject).toHaveBeenCalledTimes(8);
});

it.each([
  ['on the grid of the volume', VOLUME],
  ['on another grid', OTHER],
])('a new pixel of a smaller mask image counts, %s', (_, grid) => {
  const volume = createVolume();
  const options = createMask(grid, []);
  const mask = cache.getVolume('mask');
  const imageId = mask.imageIds[2];
  const [width, height] = [grid.dimensions[0] / 2, grid.dimensions[1]];
  const pixels = new Uint8Array(width * height);
  const voxelManager = VoxelManager.createImageVoxelManager({
    width,
    height,
    numberOfComponents: 1,
    scalarData: pixels,
  });
  cache.removeImageLoadObject(imageId, { force: true });
  cache.putImageSync(imageId, {
    imageId,
    imageQualityStatus: Enums.ImageQualityStatus.LOSSY,
    width,
    height,
    rows: height,
    columns: width,
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    voxelManager,
  });
  mask.voxelManager.invalidateSlice(2);
  expect(getDataInTime(volume, options)).toEqual([[], []]);

  // The third pixel of the third row, in an image with half the columns
  voxelManager.setAtIndex(2 * width + 2, 1);
  const marked = allVoxelsOf(grid).filter(([i, j, k]) =>
    mask.voxelManager.getAtIJK(i, j, k)
  );
  expect(marked).toContainEqual([5, 2, 2]);
  expect(getDataInTime(volume, options)[1]).toEqual(marked);
});

it('reads the images of the volume in the order that the cache expects', () => {
  let now = 10;
  jest.spyOn(Date, 'now').mockImplementation(() => now++);
  const volume = createVolume();
  const options = createMask(BETWEEN, [[0, 0, 0]]);
  for (let k = 0; k < DEPTH; k++) volume.voxelManager.invalidateSlice(k);
  // Two images may go. The cache drops the one that was read longer ago.
  const mayGo = [imageIdOf(1, 0), imageIdOf(2, 0)];
  cache.keepImages(volume.imageIds.filter((id) => !mayGo.includes(id)));
  const [values] = getDataInTime(volume, {
    ...options,
    dimensionGroupNumbers: [2, 1],
  });
  expect(values).toEqual([[2076.5, 1076.5]]);
  cache.decacheIfNecessaryUntilBytesAvailable(cache.getBytesAvailable() + 1);
  expect(mayGo.filter((id) => !cache.getImage(id))).toEqual([mayGo[0]]);
});

it('reads a mask whose bounds were set from the last voxel to the first', () => {
  const options = createMask(OTHER, VOXELS);
  cache.getVolume('mask').voxelManager.setBounds([
    [13, 4],
    [4, 2],
    [5, 2],
  ]);
  expect(getDataInTime(createVolume(), options)[1]).toEqual(VOXELS);
});
