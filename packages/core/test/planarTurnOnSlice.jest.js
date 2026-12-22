import { afterEach, describe, expect, it } from '@jest/globals';
import {
  getSliceBandDepth,
  isPointInSliceBand,
  readSliceBand,
} from '../src/utilities/sliceBand';
import {
  getGridSliceIndex,
  getGridSliceProjection,
  getSliceGrid,
} from '../src/utilities/volumeSliceGrid';
import {
  cleanUp,
  createCpuViewport,
  createLocalVolume,
  destroyViewport,
  mountVolume,
} from './utils/cpuPlanarViewport';

/**
 * A turn places the view on a slice of the new plane, as the 5.x volume
 * viewport did, and one rule says which slice a view is on: the slice that it
 * counts (`getSliceIndex`), which the contour cuts are drawn for, is the one
 * that the annotations are tested against (`SliceBand`). The centre of a
 * volume with an even number of rows lies halfway between two of them.
 */
const PLANES = ['axial', 'sagittal', 'coronal'];

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

const cameraOf = (viewport) => viewport.getResolvedView().toICamera();

/** How far the focal point lies from the centre of the slice of the view. */
function distanceFromSlice(viewport) {
  const { focalPoint, viewPlaneNormal } = cameraOf(viewport);
  const slice = viewport
    .getResolvedView({ sliceIndex: viewport.getSliceIndex() })
    .toICamera();

  return Math.abs(
    dot(focalPoint, viewPlaneNormal) - dot(slice.focalPoint, viewPlaneNormal)
  );
}

/**
 * The slice that the view counts is the one of its band, and the reference
 * of that slice, which a contour cut of it has, is on display.
 */
function expectOneSlice(viewport, options) {
  const band = readSliceBand(viewport);
  const slice = viewport
    .getResolvedView({ sliceIndex: viewport.getSliceIndex() })
    .toICamera().focalPoint;

  expect(Math.abs(getSliceBandDepth(band, slice))).toBeLessThan(1e-3);
  expect(isPointInSliceBand(band, cameraOf(viewport).focalPoint)).toBe(true);
  expect(
    viewport.isReferenceViewable(viewport.getViewReference(), options)
  ).toBe(true);
}

/** A view through a point between two slices shows the nearer one. */
const NEARBY = { asNearbyProjection: true };

describe('A turn of a view of a volume', () => {
  let viewport;

  afterEach(() => {
    destroyViewport(viewport);
    cleanUp();
  });

  async function mount(volume, options) {
    viewport = createCpuViewport('turn');
    createLocalVolume('turn', volume);
    await mountVolume(viewport, 'turn', options);
  }

  const sizes = [
    [64, 64, 40],
    [64, 65, 40],
    [65, 64, 41],
    [33, 48, 24],
  ];

  it.each(
    sizes.flatMap((dimensions) =>
      PLANES.map((from) => ({ dimensions, from, name: dimensions.join(' x ') }))
    )
  )(
    'lies on a slice of each plane that it turns to: $name, from $from',
    async ({ dimensions, from }) => {
      await mount(
        { dimensions, spacing: [0.7, 0.9, 2.5], origin: [-23.1, 11.7, 301.3] },
        { orientation: from }
      );

      for (const to of [...PLANES, ...PLANES.reverse()]) {
        viewport.setOrientation(to);

        expect(distanceFromSlice(viewport)).toBeLessThan(1e-3);
        expectOneSlice(viewport);
      }
    }
  );

  it('lies on a slice of a tilted volume, of its own planes and of the patient planes', async () => {
    await mount(
      {
        dimensions: [40, 48, 20],
        spacing: [1, 1.2, 3],
        rowCosines: [1, 0, 0],
        columnCosines: [0, Math.cos(0.3), Math.sin(0.3)],
      },
      { orientation: 'coronal' }
    );

    for (const to of ['sagittal', 'coronal', 'axial', 'acquisition']) {
      viewport.setOrientation(to);

      expect(distanceFromSlice(viewport)).toBeLessThan(1e-3);
      expectOneSlice(viewport);
    }
  });

  it('comes back to the slice that it left', async () => {
    await mount({ dimensions: [64, 64, 40] }, { orientation: 'axial' });
    await viewport.setImageIdIndex(7);

    const before = cameraOf(viewport).focalPoint[2];

    PLANES.slice()
      .reverse()
      .concat('axial')
      .forEach((to) => viewport.setOrientation(to));

    expect(viewport.getSliceIndex()).toBe(7);
    expect(cameraOf(viewport).focalPoint[2]).toBeCloseTo(before, 9);
  });

  it('keeps the point of a view state and of a reference that name one', async () => {
    await mount({ dimensions: [64, 64, 40] }, { orientation: 'axial' });

    viewport.setViewState({
      orientation: 'sagittal',
      slice: { kind: 'volumePoint', sliceWorldPoint: [20.4, 3, 4] },
    });
    expect(cameraOf(viewport).focalPoint[0]).toBeCloseTo(20.4, 6);
    expectOneSlice(viewport, NEARBY);

    viewport.setViewReference({
      FrameOfReferenceUID: viewport.getFrameOfReferenceUID(),
      viewPlaneNormal: [0, -1, 0],
      viewUp: [0, 0, 1],
      cameraFocalPoint: [20.4, 11.5, 4],
    });
    expect(cameraOf(viewport).focalPoint[1]).toBeCloseTo(11.5, 6);
    expectOneSlice(viewport, NEARBY);
  });

  it('keeps the point about which a tool turns the view in small steps', async () => {
    await mount({ dimensions: [64, 64, 40] }, { orientation: 'coronal' });
    viewport.setViewState({
      slice: { kind: 'volumePoint', sliceWorldPoint: [31.5, 20.3, 19.5] },
    });

    const { sliceWorldPoint } = viewport.getViewState().slice;

    for (let step = 1; step <= 60; step++) {
      const angle = step * 0.013;

      viewport.setOrientation({
        viewPlaneNormal: [Math.sin(angle), -Math.cos(angle), 0],
        viewUp: [0, 0, 1],
      });
      expect(viewport.getViewState().slice.sliceWorldPoint).toEqual(
        sliceWorldPoint
      );
    }
    expectOneSlice(viewport, NEARBY);
  });

  it('is on one slice wherever the focal point lies, also next to the middle between two', async () => {
    await mount({ dimensions: [64, 64, 40] }, { orientation: 'coronal' });

    for (const rest of [0, 0.2, 0.4999, 0.5 - 1e-9, 0.5, 0.5 + 1e-9, 0.8]) {
      viewport.setViewState({
        slice: { kind: 'volumePoint', sliceWorldPoint: [0, 30 + rest, 0] },
      });
      expectOneSlice(viewport, NEARBY);
    }
  });
});

describe('The slice of a grid', () => {
  it('is the one whose band holds the position, for every position', () => {
    const grid = getSliceGrid(-101.3, 57.6, 0.7);

    for (let index = 0; index < 5000; index++) {
      const projection =
        grid.min + ((grid.max - grid.min) * index) / 5000 + (index % 3) * 1e-10;
      const nearest = getGridSliceIndex(grid, projection);
      const holding = [nearest - 1, nearest, nearest + 1].filter((slice) =>
        isPointInSliceBand(
          {
            point: [getGridSliceProjection(grid, slice), 0, 0],
            normal: [1, 0, 0],
            below: grid.step / 2,
            above: grid.step / 2,
          },
          [projection, 0, 0]
        )
      );

      expect(holding).toEqual([nearest]);
    }
  });
});
