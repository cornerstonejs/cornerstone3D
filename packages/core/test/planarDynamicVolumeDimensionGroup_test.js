import * as cornerstone3D from '../src/index';
import * as testUtils from '../../../utils/test/testUtils';
import {
  createNextViewport,
  renderAndWait,
  waitFor,
} from './utils/planarSeriesBothModes';

const {
  Enums,
  utilities,
  metaData,
  volumeLoader,
  cache,
  cornerstoneStreamingDynamicImageVolumeLoader,
} = cornerstone3D;
const { OrientationAxis } = Enums;

const renderingEngineId = utilities.uuidv4();
const dynamicScheme = 'cornerstoneStreamingDynamicImageVolume';
const DIMENSION_GROUPS = 3;
const SLICES = 4;
const FRAME_OF_REFERENCE = 'dynamicDimensionGroupFrame';
const dynamicVolumeId = `${dynamicScheme}:dimensionGroupDynamic`;
const staticVolumeId = 'cornerstoneStreamingImageVolume:dimensionGroupStatic';

/**
 * The image ids of a series of fake images. A dynamic one has `DIMENSION_GROUPS`
 * images at each of its `SLICES` positions, one for each dimension group. The
 * image of dimension group g has a bright bar at the columns 4 (g - 1) to
 * 4 (g - 1) + 3, so a picture tells its dimension group.
 */
function seriesImageIds(name, dimensionGroups) {
  return Array.from({ length: dimensionGroups }, (_, dimensionGroup) =>
    Array.from({ length: SLICES }, (_, sliceIndex) =>
      testUtils.encodeImageIdInfo({
        loader: 'fakeImageLoader',
        name,
        id: `${name}-${dimensionGroup}`,
        rows: 16,
        columns: 16,
        barStart: dimensionGroup * 4,
        barWidth: 4,
        xSpacing: 1,
        ySpacing: 1,
        sliceIndex,
        dimensionGroup: dimensionGroup + 1,
        dynamicDimensionGroupTest: true,
      })
    )
  ).flat();
}

/**
 * The image plane of the images of these tests, in one frame of reference,
 * and the dimension group of each, which splits a dynamic series into its
 * dimension groups.
 */
function dimensionGroupMetaDataProvider(type, imageId) {
  const info =
    typeof imageId === 'string' ? testUtils.decodeImageIdInfo(imageId) : null;

  if (!info?.dynamicDimensionGroupTest) {
    return;
  }

  if (type === 'TemporalPositionIdentifier') {
    return info.dimensionGroup;
  }

  if (type === 'imagePlaneModule') {
    return {
      rows: info.rows,
      columns: info.columns,
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imagePositionPatient: [0, 0, info.sliceIndex],
      pixelSpacing: [info.ySpacing, info.xSpacing],
      rowPixelSpacing: info.ySpacing,
      columnPixelSpacing: info.xSpacing,
      frameOfReferenceUID: FRAME_OF_REFERENCE,
    };
  }
}

/** Waits for a few animation frames. */
async function frames(count = 3) {
  for (let index = 0; index < count; index++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

/** Shows display sets on a viewport, the first as the source. */
async function show(viewport, ...displaySetIds) {
  await viewport.setDisplaySets(
    ...displaySetIds.map((displaySetId, index) => ({
      displaySetId,
      options: {
        orientation: OrientationAxis.AXIAL,
        ...(index ? { role: 'overlay' } : {}),
      },
    }))
  );
  await frames();
  await renderAndWait(viewport);
}

/** One canvas for every read of a pixel: a read makes no canvas of its own. */
const pixelReader = document.createElement('canvas');

/** The red value that the canvas of a viewport shows at a world point. */
function redAt(viewport, worldPoint) {
  const source = viewport.getCanvas();
  const [x, y] = viewport.worldToCanvas(worldPoint);
  const ratio = source.width / source.clientWidth;
  const context = pixelReader.getContext('2d', { willReadFrequently: true });

  pixelReader.width = source.width;
  pixelReader.height = source.height;
  context.drawImage(source, 0, 0);

  return context.getImageData(
    Math.floor(x * ratio),
    Math.floor(y * ratio),
    1,
    1
  ).data[0];
}

/**
 * Whether a viewport shows the bar of the image of a dimension group (see
 * `seriesImageIds`), at the middle row of the slice on display.
 */
function showsBarOf(viewport, dimensionGroupNumber) {
  const z = viewport.getViewReference().cameraFocalPoint[2];

  return redAt(viewport, [(dimensionGroupNumber - 1) * 4 + 1.5, 8, z]) > 128;
}

/**
 * A reference of a dimension group that names no data: the frame of reference,
 * the view plane normal and the focal point of the view on a viewport.
 */
function planeOnlyReference(viewport, dimensionGroupNumber) {
  const { FrameOfReferenceUID, viewPlaneNormal, cameraFocalPoint } =
    viewport.getViewReference();

  return {
    FrameOfReferenceUID,
    viewPlaneNormal,
    cameraFocalPoint,
    dimensionGroupNumber,
  };
}

describe('A planar viewport in volume mode on a dynamic volume -- ', () => {
  let renderingEngine;

  beforeEach(function () {
    renderingEngine = testUtils.setupTestEnvironment({
      renderingEngineId,
      toolGroupIds: ['default'],
    }).renderingEngine;
    volumeLoader.registerVolumeLoader(
      dynamicScheme,
      cornerstoneStreamingDynamicImageVolumeLoader
    );
    metaData.addProvider(dimensionGroupMetaDataProvider, 30000);
    cornerstone3D.displaySetRegistry.add('dynamic', {
      imageIds: seriesImageIds('dynamic', DIMENSION_GROUPS),
      volumeId: dynamicVolumeId,
    });
    cornerstone3D.displaySetRegistry.add('static', {
      imageIds: seriesImageIds('static', 1),
      volumeId: staticVolumeId,
    });
  });

  afterEach(function () {
    metaData.removeProvider(dimensionGroupMetaDataProvider);
    cornerstone3D.displaySetRegistry.clear();
    testUtils.cleanupTestEnvironment({
      renderingEngineId,
      toolGroupIds: ['default'],
    });
  });

  it('shows a display set whose volume is a dynamic volume of the cache as a volume, with no orientation on the mount, and its images as a stack under a display set that names no volume', async function () {
    const viewport = createNextViewport(renderingEngine, 'dimensionGroupAuto');
    const stack = createNextViewport(
      renderingEngine,
      'dimensionGroupAutoStack'
    );

    await volumeLoader.createAndCacheVolume(dynamicVolumeId, {
      imageIds: seriesImageIds('dynamic', DIMENSION_GROUPS),
    });
    cornerstone3D.displaySetRegistry.add('dynamic:images', {
      imageIds: seriesImageIds('dynamic', DIMENSION_GROUPS),
    });
    await viewport.setDisplaySets({ displaySetId: 'dynamic' });
    await stack.setDisplaySets({ displaySetId: 'dynamic:images' });
    await frames();
    await renderAndWait(viewport);

    expect(cache.getVolume(dynamicVolumeId).isDynamicVolume()).toBe(true);
    expect(viewport.getCurrentMode()).toBe('volume');
    expect(viewport.getVolumeIds()).toEqual([dynamicVolumeId]);
    expect(viewport.getDisplaySets()[0].options.mode).toBeUndefined();
    expect(viewport.getNumberOfSlices()).toBe(SLICES);
    expect(stack.getCurrentMode()).toBe('stack');
    expect(stack.getNumberOfSlices()).toBe(SLICES * DIMENSION_GROUPS);
  });

  it('keeps the dimension group on display in its view reference', async function () {
    const viewport = createNextViewport(renderingEngine, 'dimensionGroupRef');

    await show(viewport, 'dynamic');

    const volume = cache.getVolume(dynamicVolumeId);

    expect(volume.isDynamicVolume()).toBe(true);
    expect(volume.numDimensionGroups).toBe(DIMENSION_GROUPS);
    expect(viewport.getCurrentMode()).toBe('volume');
    expect(viewport.getViewReference().dimensionGroupNumber).toBe(1);

    volume.dimensionGroupNumber = 3;
    await waitFor(() => viewport.getViewReference().dimensionGroupNumber === 3);

    expect(viewport.getViewReference().dimensionGroupNumber).toBe(3);
  });

  ['3d', 'auto'].forEach((textureMode) => {
    it(`draws the dimension group of each viewport, and the volume moves only a viewport that has none of its own (texture mode ${textureMode})`, async function () {
      const first = createNextViewport(renderingEngine, 'dimensionGroupOwn1');
      const second = createNextViewport(renderingEngine, 'dimensionGroupOwn2');
      const third = createNextViewport(renderingEngine, 'dimensionGroupOwn3');
      const viewports = [first, second, third];

      await volumeLoader.createAndCacheVolume(dynamicVolumeId, {
        imageIds: seriesImageIds('dynamic', DIMENSION_GROUPS),
      });

      const volume = cache.getVolume(dynamicVolumeId);

      for (const viewport of viewports) {
        await viewport.setDisplaySets({
          displaySetId: 'dynamic',
          options: { orientation: OrientationAxis.AXIAL, textureMode },
        });
      }
      await waitFor(() => volume.loadStatus.loaded);
      first.setViewReference({ dimensionGroupNumber: 1 });
      second.setViewReference({ dimensionGroupNumber: 3 });
      await frames();
      await Promise.all(viewports.map(renderAndWait));

      expect(
        viewports.map(
          (viewport) => viewport.getRenderPlan()[0].reslice === 'texture3d'
        )
      ).toEqual(
        Array(3).fill(
          textureMode === '3d' &&
            cornerstone3D.getEffectiveRenderBackend() !== 'cpu'
        )
      );
      expect(volume.dimensionGroupNumber).toBe(1);
      expect(showsBarOf(first, 1)).toBe(true);
      expect(showsBarOf(first, 3)).toBe(false);
      expect(showsBarOf(second, 3)).toBe(true);
      expect(showsBarOf(second, 1)).toBe(false);
      expect(showsBarOf(third, 1)).toBe(true);

      volume.dimensionGroupNumber = 2;
      await frames();
      await Promise.all(viewports.map(renderAndWait));

      expect(first.getViewReference().dimensionGroupNumber).toBe(1);
      expect(second.getViewReference().dimensionGroupNumber).toBe(3);
      expect(third.getViewReference().dimensionGroupNumber).toBe(2);
      expect(showsBarOf(first, 1)).toBe(true);
      expect(showsBarOf(second, 3)).toBe(true);
      expect(showsBarOf(third, 2)).toBe(true);
      expect(showsBarOf(third, 1)).toBe(false);

      first.setViewState({ dimensionGroupNumber: undefined });
      await frames();
      await renderAndWait(first);

      expect(first.getViewReference().dimensionGroupNumber).toBe(2);
      expect(showsBarOf(first, 2)).toBe(true);
      expect(showsBarOf(first, 1)).toBe(false);
    });
  });

  it('takes a reference of another dimension group only with navigation', async function () {
    const viewport = createNextViewport(
      renderingEngine,
      'dimensionGroupViewable'
    );

    await show(viewport, 'dynamic');

    const volume = cache.getVolume(dynamicVolumeId);
    const firstDimensionGroup = viewport.getViewReference();

    volume.dimensionGroupNumber = 2;
    await waitFor(() => viewport.getViewReference().dimensionGroupNumber === 2);

    expect(viewport.isReferenceViewable(firstDimensionGroup)).toBe(false);
    expect(
      viewport.isReferenceViewable(firstDimensionGroup, {
        withNavigation: true,
      })
    ).toBe(true);
    expect(viewport.isReferenceViewable(viewport.getViewReference())).toBe(
      true
    );
  });

  it('selects the dimension group of a reference on setViewReference for the viewport alone', async function () {
    const viewport = createNextViewport(renderingEngine, 'dimensionGroupSet');

    await show(viewport, 'dynamic');

    const volume = cache.getVolume(dynamicVolumeId);
    const viewRef = viewport.getViewReference();

    expect(volume.dimensionGroupNumber).toBe(1);

    viewport.setViewReference({ ...viewRef, dimensionGroupNumber: 3 });

    expect(volume.dimensionGroupNumber).toBe(1);
    expect(viewport.getViewState().dimensionGroupNumber).toBe(3);
    await waitFor(() => viewport.getViewReference().dimensionGroupNumber === 3);

    viewport.setViewReference({ ...viewRef, dimensionGroupNumber: 2 });

    expect(volume.dimensionGroupNumber).toBe(1);
    expect(viewport.getViewReference().dimensionGroupNumber).toBe(2);
    expect(viewport.isReferenceViewable(viewport.getViewReference())).toBe(
      true
    );
  });

  it('keeps the dimension group when the reference names one the volume does not have, or another frame of reference', async function () {
    const viewport = createNextViewport(renderingEngine, 'dimensionGroupKept');

    await show(viewport, 'dynamic');

    const volume = cache.getVolume(dynamicVolumeId);
    const viewRef = viewport.getViewReference();

    viewport.setViewReference({
      ...viewRef,
      dimensionGroupNumber: DIMENSION_GROUPS + 1,
    });

    expect(volume.dimensionGroupNumber).toBe(1);
    expect(viewport.getViewReference().dimensionGroupNumber).toBe(1);

    viewport.setViewReference({
      ...viewRef,
      FrameOfReferenceUID: 'anotherFrame',
      dimensionGroupNumber: 2,
    });

    expect(viewport.getViewReference().dimensionGroupNumber).toBe(1);

    expect(volume.dimensionGroupNumber).toBe(1);
  });

  it('selects the dimension group of the dynamic overlay that a reference names, as the PET of a fusion', async function () {
    const viewport = createNextViewport(
      renderingEngine,
      'dimensionGroupFusion'
    );

    await show(viewport, 'static', 'dynamic');

    const volume = cache.getVolume(dynamicVolumeId);
    const viewRef = viewport.getViewReference({ volumeId: dynamicVolumeId });

    expect(viewport.getViewReference().volumeId).toBe(staticVolumeId);
    expect(viewport.getViewReference().dimensionGroupNumber).toBeUndefined();
    expect(viewRef.volumeId).toBe(dynamicVolumeId);
    expect(viewRef.dimensionGroupNumber).toBe(1);

    viewport.setViewReference({ ...viewRef, dimensionGroupNumber: 2 });

    expect(volume.dimensionGroupNumber).toBe(1);
    expect(
      viewport.getViewReference({ volumeId: dynamicVolumeId })
        .dimensionGroupNumber
    ).toBe(2);
  });

  it('takes a reference of a dimension group that names only a frame of reference, a plane and a focal point on a static volume', async function () {
    const viewport = createNextViewport(
      renderingEngine,
      'dimensionGroupStatic'
    );

    await show(viewport, 'static');

    const viewRef = planeOnlyReference(viewport, 2);

    expect(viewport.getCurrentMode()).toBe('volume');
    expect(viewRef.FrameOfReferenceUID).toBe(FRAME_OF_REFERENCE);
    expect(viewport.isReferenceViewable(viewRef)).toBe(true);
    expect(
      viewport.isReferenceViewable(viewRef, { withNavigation: true })
    ).toBe(true);
  });

  it('takes a reference of a dimension group that names only a frame of reference, a plane and a focal point on a stack, on the slice of its point, as a static volume does', async function () {
    const viewport = createNextViewport(renderingEngine, 'dimensionGroupStack');

    cornerstone3D.displaySetRegistry.add('staticStack', {
      imageIds: seriesImageIds('static', 1),
    });
    await viewport.setDisplaySets({
      displaySetId: 'staticStack',
      options: {
        orientation: OrientationAxis.ACQUISITION,
        initialImageIdIndex: 0,
      },
    });
    await frames();
    await renderAndWait(viewport);

    const viewRef = planeOnlyReference(viewport, 2);

    expect(viewport.getCurrentMode()).toBe('stack');
    expect(viewRef.FrameOfReferenceUID).toBe(FRAME_OF_REFERENCE);
    expect(viewport.isReferenceViewable(viewRef)).toBe(true);
    expect(
      viewport.isReferenceViewable(viewRef, { withNavigation: true })
    ).toBe(true);
    expect(
      viewport.isReferenceViewable(viewRef, { asNearbyProjection: true })
    ).toBe(true);
    expect(viewport.isReferenceViewable(viewRef, { asVolume: true })).toBe(
      true
    );
  });

  it('takes such a reference of another dimension group on the dynamic volume only with navigation', async function () {
    const viewport = createNextViewport(renderingEngine, 'dimensionGroupPlane');

    await show(viewport, 'dynamic');

    expect(cache.getVolume(dynamicVolumeId).dimensionGroupNumber).toBe(1);
    expect(viewport.isReferenceViewable(planeOnlyReference(viewport, 1))).toBe(
      true
    );
    expect(viewport.isReferenceViewable(planeOnlyReference(viewport, 2))).toBe(
      false
    );
    expect(
      viewport.isReferenceViewable(planeOnlyReference(viewport, 2), {
        withNavigation: true,
      })
    ).toBe(true);
    expect(
      viewport.isReferenceViewable(
        planeOnlyReference(viewport, DIMENSION_GROUPS + 1),
        {
          withNavigation: true,
        }
      )
    ).toBe(false);
  });
});
