import { metaData } from '@cornerstonejs/core';
import CircleROITool from '../src/tools/annotation/CircleROITool';
import { MINIMUM_AREA_ANNOTATION_DIMENSION } from '../src/utilities/areaAnnotationShapeUtils';

/**
 * Circle ROI selects its voxels through the shared area annotation sampler, so
 * the selection is a circle in the annotation plane and not an axis-aligned
 * ellipsoid in world coordinates. These tests pin the voxel set, and not the
 * area, which the tool computes from the handles separately.
 */
describe('Circle ROI voxel sampling', () => {
  const targetId = 'imageId:test';

  /** 40x40x1 voxels of 1x1x1 mm, unrotated, so voxel (i, j, k) is at (i, j, k). */
  function createImage() {
    return {
      dimensions: [40, 40, 1],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      origin: [0, 0, 0],
      spacing: [1, 1, 1],
      hasPixelSpacing: true,
      imageData: {
        worldToIndex: ([x, y, z]) => [x, y, z],
      },
      metadata: { Modality: 'CT' },
      voxelManager: { getAtIJKPoint: () => 1 },
    };
  }

  /**
   * A circle of radius 5 mm centred on (20, 20, 0). The tool keeps either the
   * five handles of the full representation, or the centre and one handle of
   * the `simplified` representation, which is the default.
   */
  function createAnnotation(
    points = [
      [20, 20, 0],
      [20, 15, 0],
      [20, 25, 0],
      [15, 20, 0],
      [25, 20, 0],
    ]
  ) {
    return {
      data: {
        cachedStats: { [targetId]: {} },
        handles: { points },
      },
      invalidated: false,
      metadata: { viewPlaneNormal: [0, 0, 1] },
    };
  }

  /** The canvas is the world in x and y, which keeps the fixture readable. */
  function createViewport() {
    return {
      element: document.createElement('div'),
      worldToCanvas: ([x, y]) => [x, y],
      canvasToWorld: ([x, y]) => [x, y, 0],
    };
  }

  function createTool(statsCallback) {
    const tool = new CircleROITool();
    tool.getTargetImageData = () => createImage();
    tool.configuration.statsCalculator = {
      getStatistics: () => ({ array: [] }),
      statsCallback,
    };
    return tool;
  }

  it('selects the voxel centres inside the circle, and no others', () => {
    const statsCallback = jest.fn();
    const tool = createTool(statsCallback);

    tool._calculateCachedStats(createAnnotation(), createViewport(), {}, {});

    const indices = statsCallback.mock.calls.map(([{ pointIJK }]) => pointIJK);
    expect(indices.length).toBeGreaterThan(0);

    // Every selected centre lies within the radius, and the count matches the
    // integer lattice points of a disc of radius 5.
    for (const [i, j, k] of indices) {
      const distance = Math.hypot(i - 20, j - 20);
      expect(distance).toBeLessThanOrEqual(5 + 1e-6);
      expect(k).toBe(0);
    }

    let expected = 0;
    for (let i = 15; i <= 25; i++) {
      for (let j = 15; j <= 25; j++) {
        if (Math.hypot(i - 20, j - 20) <= 5 + 1e-6) {
          expected++;
        }
      }
    }
    expect(indices).toHaveLength(expected);
  });

  it('selects the same voxels from the simplified handles', () => {
    // The handles only touch the outline, and the simplified representation
    // keeps the centre and one handle, so the box of the handles holds a
    // quarter of the disc. The radius, and not the handles, must bound it.
    const fromAllHandles = jest.fn();
    const fromTwoHandles = jest.fn();

    createTool(fromAllHandles)._calculateCachedStats(
      createAnnotation(),
      createViewport(),
      {},
      {}
    );

    createTool(fromTwoHandles)._calculateCachedStats(
      createAnnotation([
        [20, 20, 0],
        [20, 15, 0],
      ]),
      createViewport(),
      {},
      {}
    );

    const indicesOf = (mock) =>
      mock.mock.calls.map(([{ pointIJK }]) => pointIJK.join(','));

    expect(indicesOf(fromAllHandles).length).toBeGreaterThan(0);
    expect(indicesOf(fromTwoHandles)).toEqual(indicesOf(fromAllHandles));
  });

  describe('a circle from an SR', () => {
    // A circle hydrated from an SR has no recorded normal, and its plane
    // restriction holds one in-plane direction, which gives no plane alone.
    // Its referenced image gives the plane.
    const orientations = {
      'sr:axial': [1, 0, 0, 0, 1, 0],
      'sr:sagittal': [0, 1, 0, 0, 0, -1],
    };
    const imagePlaneProvider = (type, imageId) =>
      type === 'imagePlaneModule' && orientations[imageId]
        ? { imageOrientationPatient: orientations[imageId] }
        : undefined;

    beforeAll(() => metaData.addProvider(imagePlaneProvider, 10000));
    afterAll(() => metaData.removeProvider(imagePlaneProvider));

    const srCircle = (inPlaneVector1, referencedImageId) => ({
      ...createAnnotation([
        [20, 20, 0],
        [20, 15, 0],
      ]),
      metadata: {
        referencedImageId,
        ...(inPlaneVector1 && {
          planeRestriction: { inPlaneVector1, inPlaneVector2: null },
        }),
      },
    });

    const sample = (annotation) => {
      const statsCallback = jest.fn();
      createTool(statsCallback)._calculateCachedStats(
        annotation,
        createViewport(),
        {},
        {}
      );
      return statsCallback.mock.calls.map(([{ pointIJK }]) =>
        pointIJK.join(',')
      );
    };

    it('takes its plane from its referenced image', () => {
      const fromDrawn = sample(createAnnotation());

      expect(fromDrawn.length).toBeGreaterThan(0);
      expect(sample(srCircle([0, -1, 0], 'sr:axial'))).toEqual(fromDrawn);
    });

    it('takes its plane from its referenced image with no plane restriction', () => {
      // The adapter's SCOORD output carries a referenced image, and no plane
      // restriction at all.
      expect(sample(srCircle(undefined, 'sr:axial'))).toEqual(
        sample(createAnnotation())
      );
      expect(sample(srCircle(undefined))).toEqual([]);
    });

    it('does not take its plane from the statistics target', () => {
      // The target is axial, and its normal is perpendicular to the in-plane
      // direction, but the circle was drawn on a sagittal image. Its disc is
      // in the plane x = 20, which crosses this one-slice target in a line.
      const indices = sample(srCircle([0, -1, 0], 'sr:sagittal'));

      expect(indices.length).toBeGreaterThan(0);
      expect(indices).not.toEqual(sample(createAnnotation()));
      for (const index of indices) {
        expect(index.split(',')[0]).toBe('20');
      }
    });

    it('reports no voxels without a referenced image plane', () => {
      expect(sample(srCircle([0, -1, 0]))).toEqual([]);
      expect(sample(srCircle([0, -1, 0], 'sr:unknown'))).toEqual([]);
    });

    it('reports no voxels for a direction that leaves the image plane', () => {
      expect(sample(srCircle([0, -1, 1], 'sr:axial'))).toEqual([]);
    });
  });

  it.each([
    ['zero', 0],
    ['below the minimum', MINIMUM_AREA_ANNOTATION_DIMENSION / 2],
    ['at the minimum', MINIMUM_AREA_ANNOTATION_DIMENSION],
  ])('reports no voxels for a circle radius %s', (_description, radius) => {
    // A new annotation holds two coincident or nearly coincident handles until
    // the first meaningful drag. Sampling it must not pass unstable geometry
    // to the shape factory or stop the render loop.
    const statsCallback = jest.fn();
    const tool = createTool(statsCallback);

    expect(() =>
      tool._calculateCachedStats(
        createAnnotation([
          [20, 20, 0],
          [20 + radius, 20, 0],
        ]),
        createViewport(),
        {},
        {}
      )
    ).not.toThrow();

    expect(statsCallback).not.toHaveBeenCalled();
  });

  it('samples a small circle whose radius is above the minimum', () => {
    const statsCallback = jest.fn();
    // The cutoff itself is covered by AreaAnnotationShapeUtils.jest.js. Keep
    // this end-to-end fixture large enough for the shape solver's world-space
    // arithmetic to resolve the centre voxel reliably.
    const radius = 1e-3;

    createTool(statsCallback)._calculateCachedStats(
      createAnnotation([
        [20, 20, 0],
        [20 + radius, 20, 0],
      ]),
      createViewport(),
      {},
      {}
    );

    expect(statsCallback).toHaveBeenCalledTimes(1);
    expect(statsCallback.mock.calls[0][0].pointIJK).toEqual([20, 20, 0]);
  });

  it('selects the same voxels whatever the canvas scale', () => {
    // The selection must be a property of the annotation and the data. A
    // canvas that is twice the size must not change the voxel set.
    const atOneScale = jest.fn();
    const atTwoScale = jest.fn();

    createTool(atOneScale)._calculateCachedStats(
      createAnnotation(),
      createViewport(),
      {},
      {}
    );

    createTool(atTwoScale)._calculateCachedStats(
      createAnnotation(),
      {
        element: document.createElement('div'),
        worldToCanvas: ([x, y]) => [x * 2, y * 2],
        canvasToWorld: ([x, y]) => [x / 2, y / 2, 0],
      },
      {},
      {}
    );

    const indicesOf = (mock) =>
      mock.mock.calls.map(([{ pointIJK }]) => pointIJK.join(','));

    expect(indicesOf(atOneScale).length).toBeGreaterThan(0);
    expect(indicesOf(atTwoScale)).toEqual(indicesOf(atOneScale));
  });
});
