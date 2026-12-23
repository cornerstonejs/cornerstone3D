import { afterEach, describe, expect, it, jest } from '@jest/globals';
import { vec3 } from 'gl-matrix';
import { utilities } from '../src/index';
import {
  cleanUp,
  createCpuViewport,
  createLocalVolume,
  destroyViewport,
  mountVolume,
} from './utils/cpuPlanarViewport';

/**
 * `getCurrentSliceData` gives the pixels as the pane shows them, for each
 * plane that a series can be acquired in and each view of it. It used to take
 * a patient axis for a voxel axis, and the rows of a sagittal and a coronal
 * view came from the bottom up.
 */
const VOLUME = 'slices';
// Fewer than 256 voxels, so that each holds a value of its own.
const DIMENSIONS = [5, 6, 7];
const SPACING = [0.7, 0.8, 2.5];
const valueOf = ([i, j, k]) => i + DIMENSIONS[0] * (j + DIMENSIONS[1] * k);

/** The cosines of a series, and the voxel axis that each view looks along. */
const ACQUISITIONS = {
  axial: [
    [1, 0, 0],
    [0, 1, 0],
    [2, 0, 1],
  ],
  'axial from the feet': [
    [-1, 0, 0],
    [0, 1, 0],
    [2, 0, 1],
  ],
  'axial and prone': [
    [-1, 0, 0],
    [0, -1, 0],
    [2, 0, 1],
  ],
  sagittal: [
    [0, 1, 0],
    [0, 0, -1],
    [1, 2, 0],
  ],
  coronal: [
    [1, 0, 0],
    [0, 0, -1],
    [1, 0, 2],
  ],
};
const VIEWS = ['axial', 'sagittal', 'coronal'];
const CASES = Object.keys(ACQUISITIONS).flatMap((acquisition) =>
  VIEWS.map((view, n) => ({
    acquisition,
    view,
    axis: ACQUISITIONS[acquisition][2][n],
  }))
);

let viewport;

afterEach(() => {
  destroyViewport(viewport);
  cleanUp();
});

async function show(orientation, [rowCosines, columnCosines], dimensions) {
  viewport = createCpuViewport('pane');

  const size = dimensions ?? DIMENSIONS;
  const volume = createLocalVolume(VOLUME, {
    dimensions: size,
    spacing: SPACING,
    origin: [-123.4, -211.9, -487.25],
    rowCosines,
    columnCosines,
  });

  for (let k = 0; k < size[2]; k++) {
    for (let j = 0; j < size[1]; j++) {
      for (let i = 0; i < size[0]; i++) {
        volume.voxelManager.setAtIJK(i, j, k, valueOf([i, j, k]));
      }
    }
  }
  await mountVolume(viewport, VOLUME, { orientation });

  return volume;
}

/** Moves the plane of the view to a position along a voxel axis. */
function moveTo(axis, position) {
  const { imageData } = viewport.getImageData();
  const { focalPoint } = viewport.getResolvedView().toICamera();
  const index = [...imageData.worldToIndex(focalPoint)];

  index[axis] = position;
  viewport.setViewState({
    slice: {
      kind: 'volumePoint',
      sliceWorldPoint: [...imageData.indexToWorld(index)],
    },
  });
}

/** Checks every pixel against the voxel at its place on the canvas. */
function expectSliceOnScreen(axis, sliceIndex, components = 1) {
  const { imageData, dimensions } = viewport.getImageData();
  const slice = utilities.getCurrentSliceData(viewport);
  const { width, height, scalarData } = slice;
  const transform = (point, matrix) =>
    Array.from(vec3.transformMat4([], point, matrix), Math.round).map(
      (value) => value + 0
    );
  const canvasOf = (index) =>
    viewport.worldToCanvas([...imageData.indexToWorld(index)]);
  const pixels = Array.from({ length: width * height }, (_, n) => [
    n % width,
    Math.floor(n / width),
    0,
  ]);
  const voxels = pixels.map((pixel) =>
    transform(pixel, slice.sliceToIndexMatrix)
  );
  const inside = [0, 1, 2]
    .filter((other) => other !== axis)
    .map((other) => dimensions[other]);

  // Every voxel of the slice once, and the way back.
  expect(width * height).toBe(inside[0] * inside[1]);
  expect(new Set(voxels.map(String)).size).toBe(width * height);
  expect(
    voxels.every((index) =>
      index.every((value, n) =>
        n === axis ? value === sliceIndex : value >= 0 && value < dimensions[n]
      )
    )
  ).toBe(true);
  expect(
    voxels.map((index) => transform(index, slice.indexToSliceMatrix))
  ).toEqual(pixels);
  expect(Array.from(scalarData)).toEqual(
    voxels.flatMap((index) =>
      Array.from({ length: components }, (_, n) => valueOf(index) + n)
    )
  );

  // To the right on the screen, and down.
  const [corner, right, down] = [0, 1, width].map((n) => canvasOf(voxels[n]));

  expect(right[0] - corner[0]).toBeGreaterThan(0.5);
  expect(right[1] - corner[1]).toBeCloseTo(0, 2);
  expect(down[0] - corner[0]).toBeCloseTo(0, 2);
  expect(down[1] - corner[1]).toBeGreaterThan(0.5);
}

/** The image data of the viewport, with other members. */
function replaceImageData(members) {
  const image = viewport.getImageData();

  jest
    .spyOn(viewport, 'getImageData')
    .mockReturnValue(
      Object.create(image, Object.getOwnPropertyDescriptors(members))
    );
}

describe.each(CASES)(
  'the $view view of a series acquired $acquisition',
  ({ acquisition, view, axis }) => {
    it('gives every slice as the pane shows it', async () => {
      await show(view, ACQUISITIONS[acquisition]);

      for (let index = 0; index < DIMENSIONS[axis]; index++) {
        moveTo(axis, index);
        expectSliceOnScreen(axis, index);
      }
    });

    it.each([
      { flipHorizontal: true },
      { flipVertical: true },
      { flipHorizontal: true, flipVertical: true },
      { rotation: 90 },
      { rotation: 180 },
      { rotation: 270, flipHorizontal: true },
    ])('follows the view with %j', async (viewState) => {
      await show(view, ACQUISITIONS[acquisition]);
      moveTo(axis, 1);
      viewport.setViewState(viewState);

      expectSliceOnScreen(axis, 1);
    });
  }
);

it('gives the slice that the viewport counts, also halfway between two', async () => {
  for (const view of VIEWS) {
    const axis = ACQUISITIONS.axial[2][VIEWS.indexOf(view)];

    await show(view, ACQUISITIONS.axial);

    for (const position of [1.3, 1.5, 1.7, 2.5, 3.4995, 3.5005]) {
      moveTo(axis, position);

      const { viewPlaneNormal } = viewport.getResolvedView().toICamera();
      const counted = viewport.getSliceIndex();

      expectSliceOnScreen(
        axis,
        viewPlaneNormal[axis] > 0 ? counted : DIMENSIONS[axis] - 1 - counted
      );
    }

    if (view !== VIEWS[2]) {
      destroyViewport(viewport);
      cleanUp();
    }
  }
});

it('gives the acquired slices of a tilted series', async () => {
  const [cos, sin] = [Math.cos(0.3), Math.sin(0.3)];

  await show({ viewPlaneNormal: [0, sin, -cos], viewUp: [0, -cos, -sin] }, [
    [1, 0, 0],
    [0, cos, sin],
  ]);
  moveTo(2, 4);

  expectSliceOnScreen(2, 4);
});

it('gives the only slice of a volume of one slice', async () => {
  await show('axial', ACQUISITIONS.axial, [5, 6, 1]);

  expectSliceOnScreen(2, 0);
});

it('keeps the three values of a colour voxel together', async () => {
  const volume = await show('sagittal', ACQUISITIONS.axial);
  const colors = Uint8Array.from(
    { length: 3 * 210 },
    (_, n) => Math.floor(n / 3) + (n % 3)
  );

  replaceImageData({
    voxelManager: utilities.VoxelManager.createScalarVolumeVoxelManager({
      dimensions: volume.dimensions,
      scalarData: colors,
      numberOfComponents: 3,
    }),
  });
  moveTo(0, 2);

  expectSliceOnScreen(0, 2, 3);
});

it('does not put the voxels of the whole volume together', async () => {
  await show('sagittal', ACQUISITIONS.axial);

  const readAll = jest.fn();

  replaceImageData({
    get scalarData() {
      return readAll();
    },
  });
  utilities.getCurrentSliceData(viewport);

  expect(readAll).not.toHaveBeenCalled();
});

it.each([
  [{ rotation: 30 }],
  [
    {
      orientation: { viewPlaneNormal: [0, 0.6, -0.8], viewUp: [0, -0.8, -0.6] },
    },
  ],
])('throws for a view without rows of voxels: %j', async (viewState) => {
  await show('axial', ACQUISITIONS.axial);
  viewport.setViewState(viewState);

  expect(() => utilities.getCurrentSliceData(viewport)).toThrow(
    'not available for rotate/oblique viewports'
  );
});
