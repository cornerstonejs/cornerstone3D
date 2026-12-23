import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import vtkImageSlice from '@kitware/vtk.js/Rendering/Core/ImageSlice';
import vtkCamera from '@kitware/vtk.js/Rendering/Core/Camera';
import {
  BlendModes,
  Events,
  ImageQualityStatus,
  MetadataModules,
  OrientationAxis,
  VOILUTFunctionType,
  VoxelReductions,
} from '../src/enums';
import { PlanarRenderModeId } from '../src/RenderingEngine/Viewports/Planar/planarRenderModeIds';
import * as metaData from '../src/metaData';
import cache from '../src/cache/cache';
import * as utilities from '../src/utilities';
import { getVolumeGeometryFromImageIds } from '../src/utilities/generateVolumePropsFromImageIds';
import { getOrientationVectors } from '../src/RenderingEngine/Viewports/Volume3D/vtkVolume3DInitialCamera';
import * as imageLoader from '../src/loaders/imageLoader';
import PlanarViewport from '../src/RenderingEngine/Viewports/Planar/PlanarViewport';
import { PlanarRenderPathDecisionService } from '../src/RenderingEngine/Viewports/Planar/PlanarRenderPathDecisionService';
import {
  acquiredFrameIndexOfVolumePoint,
  withAcquiredFrames,
} from '../src/RenderingEngine/Viewports/Planar/planarAcquiredFrames';
import {
  getImageSliceOverlayOrder,
  getSliceActorDepthOrder,
} from '../src/RenderingEngine/Viewports/Planar/planarSliceDepth';
import { triggerPlanarVolumeNewImageOfPlacedSlice } from '../src/RenderingEngine/Viewports/Planar/planarImageEvents';
import { resolvePlanarRenderPathProjection } from '../src/RenderingEngine/Viewports/Planar/planarRenderPathProjection';
import renderingEngineCache from '../src/RenderingEngine/renderingEngineCache';
import { displaySetRegistry } from '@cornerstonejs/metadata';
import {
  resetGpuSettingsPreset,
  setGpuSettingsPreset,
} from '../src/utilities/gpuSettingsPresets';
import { setLossyDownsampling } from '../src/init';
import eventTarget from '../src/eventTarget';
import triggerEvent from '../src/utilities/triggerEvent';
import { VtkFrameRenderPath } from '../src/RenderingEngine/Viewports/Planar/VtkFrameRenderPath';
import { dataKindOf } from '../src/RenderingEngine/helpers/fidelityIndicator/fidelityIndicatorState';

// Exercise a real GPU preset even though jsdom has no GPU.
jest.mock('../src/utilities/renderingCapabilities', () => ({
  ...jest.requireActual('../src/utilities/renderingCapabilities'),
  getRendererClass: () => 'desktop',
}));

// These tests need final downsampling, which is off by default.
beforeAll(() => setLossyDownsampling({ final: true }));
afterAll(() => setLossyDownsampling({ final: false }));

const flush = async () => {
  for (let i = 0; i < 20; i++) {
    await Promise.resolve();
  }
};

// A volume whose texture the preset reduces. Only the fields that the
// decision and the frame lookup read are present.
function createVolume({ volumeId, dimensions, spacing, imageIds }) {
  const origin = [0, 0, 0];
  const direction = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const imageData = vtkImageData.newInstance({ spacing, origin, direction });

  imageData.setDimensions(dimensions);

  return {
    volumeId,
    imageIds,
    dimensions,
    spacing,
    direction,
    origin,
    dataType: 'Int16Array',
    voxelGrid: { dimensions, spacing, direction, origin },
    isDynamicVolume: () => false,
    imageData,
    metadata: { FrameOfReferenceUID: 'planar-test-frame' },
  };
}

it('keeps segmentation slices above every image layer in either mount order', () => {
  const slice = () => ({ getClassName: () => 'vtkImageSlice' });
  const [source, firstMask, pet, secondMask, other] = Array.from(
    { length: 5 },
    slice
  );
  const image = (actor) => ({ actor, reference: { kind: 'image' } });
  const mask = (actor) => ({ actor, reference: { kind: 'segmentation' } });
  const overlays = [
    mask(firstMask),
    image(pet),
    mask(secondMask),
    image(other),
  ];
  const renderer = {
    getActors: () => [source, ...overlays.map(({ actor }) => actor)],
  };
  const ctx = {
    vtk: { renderer },
    viewport: {
      isCurrentDisplaySetId: (id) => id === 'CT',
      getOverlayActors: () => overlays,
    },
  };
  expect(getSliceActorDepthOrder(ctx, 'CT', source)).toBe(0);
  const order = (actor) => getSliceActorDepthOrder(ctx, 'overlay', actor);
  expect([pet, other, firstMask, secondMask].map(order)).toEqual([1, 2, 3, 4]);
  overlays.reverse();
  expect([other, pet, secondMask, firstMask].map(order)).toEqual([1, 2, 3, 4]);
});

describe('acquired frame geometry', () => {
  it('sets the 3D acquisition camera perpendicular to tilted frames', () => {
    const a = Math.PI / 12;
    const direction = [1, 0, 0, 0, Math.cos(a), -Math.sin(a), 0, 0, 1];
    const { viewPlaneNormal, viewUp } = getOrientationVectors({
      imageVolume: { direction },
      orientation: OrientationAxis.ACQUISITION,
    });
    expect(viewPlaneNormal[1]).toBeCloseTo(-Math.sin(a), 6);
    expect(viewPlaneNormal[2]).toBeCloseTo(-Math.cos(a), 6);
    expect(viewUp[2]).toBeCloseTo(Math.sin(a), 6);
  });

  it('rejects singular coordinates without caching a failed inverse or reading a voxel', () => {
    const grid = {
      origin: [0, 0, 0],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      spacing: [0.7, 0.7, 0],
      dimensions: [16, 16, 16],
      voxelManager: { getAtIJK: jest.fn(() => 42) },
    };
    const point = [7, 7, 9];
    const { VoxelManager } = utilities;
    expect(() => VoxelManager.worldToIndexContinuous(grid, point)).toThrow(
      RangeError
    );
    expect(VoxelManager.sampleAtWorld(grid, point)).toBeNaN();
    expect(grid.voxelManager.getAtIJK).not.toHaveBeenCalled();
    grid.spacing[2] = 3;
    const ijk = VoxelManager.worldToIndexContinuous(grid, point);
    [10, 10, 3].forEach((n, axis) => expect(ijk[axis]).toBeCloseTo(n));
    expect(VoxelManager.sampleAtWorld(grid, point)).toBeCloseTo(42);
    // Applications can update the geometry on the same object.
    grid.spacing[2] = 0;
    expect(VoxelManager.sampleAtWorld(grid, point)).toBeNaN();
    expect(() => VoxelManager.worldToIndexContinuous(grid, point)).toThrow(
      RangeError
    );
    const invalid = utilities.voxelGrid.gridWorldToIndex(grid, point);
    expect(invalid.every(Number.isNaN)).toBe(true);
    expect(utilities.voxelGrid.gridContainsIndex(grid, invalid)).toBe(false);
  });

  it('handles a single valid frame and rejects linearly dependent directions', () => {
    const grid = {
      origin: [0, 0, 5],
      spacing: [1, 1, 1],
      dimensions: [16, 16, 1],
      direction: [1, 0, 0, 0, 1, 0, 1, 0, 0],
    };
    const convert = () =>
      utilities.VoxelManager.worldToIndexContinuous(grid, [2, 3, 5]);
    expect(convert).toThrow(RangeError);
    grid.direction = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    expect(convert()).toEqual([2, 3, 0]);
    grid.direction[0] = -1;
    expect(convert()[0]).toBe(-2);
    grid.direction[0] = 0;
    expect(convert).toThrow(RangeError);
  });

  it.each([0, -0.5, 0.5])(
    'maps a pixel to the same voxel and source frame with %p mm lateral travel per slice',
    (travel) => {
      const imageIds = ['grid:0', 'grid:1', 'grid:2'];
      const provider = (type, id) => {
        const k = imageIds.indexOf(id);
        if (type === MetadataModules.IMAGE_PLANE && k >= 0) {
          return {
            rows: 32,
            columns: 48,
            pixelSpacing: [0.75, 0.5],
            imageOrientationPatient: [1, 0, 0, 0, 1, 0],
            imagePositionPatient: [10, 20 + k * travel, -8 + 2 * k],
          };
        }
      };
      metaData.addProvider(provider, 10000);
      try {
        const geometry = getVolumeGeometryFromImageIds([...imageIds].reverse());
        expect(geometry.sortedImageIds).toEqual(imageIds);
        expect(geometry.spacing[2]).toBeCloseTo(Math.hypot(2, travel));
        expect(utilities.isAcquisitionPlaneNormal(geometry, [0, 0, -1])).toBe(
          true
        );
        // Pixel (8, 12) lies 4 mm across and 9 mm down from each frame origin.
        imageIds.forEach((imageId, k) => {
          const world = [14, 29 + k * travel, -8 + 2 * k];
          const ijk = utilities.VoxelManager.worldToIndexContinuous(
            geometry,
            world
          );
          [8, 12, k].forEach((value, axis) =>
            expect(ijk[axis]).toBeCloseTo(value, 5)
          );
          expect(
            utilities.getClosestImageId(
              { ...geometry, imageIds },
              world,
              [0, 0, 1]
            )
          ).toBe(imageId);
        });
      } finally {
        metaData.removeProvider(provider);
      }
    }
  );
});

describe('PlanarRenderPathDecisionService acquired frames (API)', () => {
  const imageIds = Array.from({ length: 2464 }, (_, i) => `ct:${i}`);
  const dataSet = { imageIds, volumeId: 'ct-volume' };
  let service;

  beforeEach(() => {
    // The example of the issue: 512 x 512 x 2464 under `medium` reduces the
    // texture by [1, 1, 2].
    setGpuSettingsPreset('medium');
    service = new PlanarRenderPathDecisionService();
    jest.spyOn(cache, 'getVolume').mockReturnValue(
      createVolume({
        volumeId: 'ct-volume',
        dimensions: [512, 512, 2464],
        spacing: [0.7, 0.7, 0.5],
        imageIds,
      })
    );
  });

  afterEach(() => {
    resetGpuSettingsPreset();
    jest.restoreAllMocks();
  });

  it('keeps the volume path for a reduced volume, and allows the frames', () => {
    const options = {
      orientation: OrientationAxis.ACQUISITION,
      preferVolumePath: true,
      preferAcquiredFrames: true,
    };

    expect(service.select(dataSet, options).renderMode).toBe(
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    );
    expect(service.canDrawAcquiredFrames(dataSet, options)).toBe(true);
  });

  it('isAcquisitionPlaneNormal accepts both scan directions, and refuses a 5 degree tilt', () => {
    const volume = cache.getVolume('ct-volume');
    const angle = (5 * Math.PI) / 180;

    expect(utilities.isAcquisitionPlaneNormal(volume, [0, 0, 1])).toBe(true);
    expect(utilities.isAcquisitionPlaneNormal(volume, [0, 0, -1])).toBe(true);
    expect(
      utilities.isAcquisitionPlaneNormal(volume, [
        0,
        Math.sin(angle),
        Math.cos(angle),
      ])
    ).toBe(false);
  });

  it('does not allow the frames for a slab, a MIP, or no reduction', () => {
    for (const options of [
      { slabThickness: 5 },
      { blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND },
    ]) {
      expect(
        service.canDrawAcquiredFrames(dataSet, {
          preferAcquiredFrames: true,
          ...options,
        })
      ).toBe(false);
    }

    setGpuSettingsPreset('high-texture-4096');
    expect(
      service.canDrawAcquiredFrames(dataSet, { preferAcquiredFrames: true })
    ).toBe(false);
  });
});

describe('PlanarViewport acquired frames in the volume path (user experience)', () => {
  const displaySetId = 'ct-display-set';
  const segId = 'seg-display-set';
  const volumeId = 'ct-volume';
  const FOR = 'planar-test-frame';
  const sliceCount = 12;
  const imageIds = Array.from({ length: sliceCount }, (_, i) => `ct:${i}`);
  const spacing = [1, 1, 2];
  const volumeVOI = { lower: -100, upper: 300 };
  const fullGrid = {
    dimensions: [512, 512, sliceCount],
    spacing,
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    origin: [0, 0, 0],
  };
  let viewport;
  let renderer;
  let provider;
  let volume;
  let segVolume;
  let releaseFrames;
  const engineId = 'acquired-frames-engine';

  const sourceBinding = () => viewport.bindings.get(displaySetId);
  const volumeActor = () => sourceBinding().rendering.actor;
  const frameRendering = () => sourceBinding().getRenderings()[1];

  // The volume slice render path, without WebGL: one vtk actor, and the
  // camera that the real path resolves from the view state.
  function createVolumeAttachment(ctx, data) {
    const actor = vtkImageSlice.newInstance();
    const rendering = {
      renderMode: PlanarRenderModeId.VTK_GPU_VOLUME_SLICE,
      actorEntryUID: `${data.id}-volume`,
      actor,
      imageVolume: data.imageVolume,
      imageIds: data.imageIds,
      currentImageIdIndex: 0,
      maxImageIdIndex: data.imageIds.length - 1,
      defaultVOIRange: volumeVOI,
      voxelQuality: {
        grid: { ...fullGrid, spacing: [2, 2, 2] },
        status: ImageQualityStatus.FULL_RESOLUTION,
        lowest: ImageQualityStatus.FULL_RESOLUTION,
        highest: ImageQualityStatus.FULL_RESOLUTION,
        missing: 0,
        voxels: 1,
        exact: true,
        source: 'clientDerived',
        reduction: VoxelReductions.BoxAverage,
        deliveries: 1,
      },
      fullGrid,
      sampleDistanceLod: 1,
      excludeFromFidelity: data.id === segId,
      isSegmentationOverlay: data.id === segId,
    };

    ctx.vtk.renderer.addActor(actor);

    return {
      rendering,
      updateAppearance: (props) => {
        rendering.appearance = props;
        actor.setVisibility(props?.visible !== false);
      },
      applyViewState: (viewState) => {
        const projection = resolvePlanarRenderPathProjection({
          ctx,
          displaySetId: data.id,
          rendering,
          viewState,
        });

        if (
          projection &&
          projection.currentImageIdIndex !== rendering.currentImageIdIndex
        ) {
          rendering.currentImageIdIndex = projection.currentImageIdIndex;
          // As the volume slice path does on a change of slice.
          triggerPlanarVolumeNewImageOfPlacedSlice(ctx, {
            rendering,
            viewState,
            isSourceBinding: projection.isSourceBinding,
            imageIdIndexChanged: true,
          });
        }
      },
      getFrameOfReferenceUID: () => FOR,
      getActorEntry: () => ({
        uid: rendering.actorEntryUID,
        actor,
        referencedId: data.volumeId,
        displaySetId: data.id,
      }),
      getImageData: () => volume.imageData,
      removeData: jest.fn(),
    };
  }

  function createImage(imageId) {
    return {
      imageId,
      rows: 4,
      columns: 4,
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      windowCenter: 1000,
      windowWidth: 50,
      imageQualityStatus: ImageQualityStatus.FULL_RESOLUTION,
      voxelManager: { getScalarData: () => new Int16Array(16) },
      getPixelData: () => new Int16Array(16),
    };
  }

  async function mount(orientation = OrientationAxis.AXIAL) {
    await viewport.setDisplaySets({
      displaySetId: displaySetId,
      options: { orientation },
    });
    await flush();
  }

  beforeEach(() => {
    // `low` reduces a 512 x 512 frame by 2 in the plane of the frame.
    setGpuSettingsPreset('low');
    const actors = [];

    renderer = {
      getActiveCamera: jest.fn(() => ({ setParallelProjection: jest.fn() })),
      addActor: jest.fn((actor) => actors.push(actor)),
      removeActor: jest.fn((actor) => actors.splice(actors.indexOf(actor), 1)),
      getActors: jest.fn(() => actors),
      resetCameraClippingRange: jest.fn(),
      computeVisiblePropBounds: () => [1, -1, 1, -1, 1, -1],
      getViewProps: () => actors,
    };
    renderingEngineCache.set({
      id: engineId,
      getRenderer: jest.fn(() => renderer),
      getViewports: jest.fn(() => (viewport ? [viewport] : [])),
      renderViewport: jest.fn(),
    });
    viewport = new PlanarViewport({
      id: 'acquired-frames-viewport',
      element: document.createElement('div'),
      renderingEngineId: engineId,
      canvas: document.createElement('canvas'),
      sWidth: 200,
      sHeight: 100,
      defaultOptions: {},
    });
    provider = (type, imageId) => {
      const i = imageIds.indexOf(imageId);

      if (i < 0) {
        return;
      }

      if (type === MetadataModules.IMAGE_PIXEL) {
        return {
          pixelRepresentation: 1,
          bitsAllocated: 16,
          bitsStored: 16,
          highBit: 15,
          photometricInterpretation: 'MONOCHROME2',
          samplesPerPixel: 1,
        };
      }

      if (type === MetadataModules.GENERAL_SERIES) {
        return { modality: 'CT' };
      }

      if (type !== MetadataModules.IMAGE_PLANE) {
        return;
      }

      return {
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imagePositionPatient: [0, 0, i * spacing[2]],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        rows: 4,
        columns: 4,
        frameOfReferenceUID: FOR,
      };
    };
    metaData.addProvider(provider, 10000);
    displaySetRegistry.add(displaySetId, {
      imageIds,
      volumeId,
    });
    displaySetRegistry.add(segId, {
      imageIds,
      volumeId: 'seg-volume',
    });
    volume = createVolume({
      volumeId,
      dimensions: [512, 512, sliceCount],
      spacing,
      imageIds,
    });
    segVolume = createVolume({
      volumeId: 'seg-volume',
      dimensions: [512, 512, sliceCount],
      spacing,
      imageIds,
    });
    jest
      .spyOn(cache, 'getVolume')
      .mockImplementation((id) =>
        id === volumeId ? volume : id === 'seg-volume' ? segVolume : undefined
      );
    jest
      .spyOn(viewport.dataProvider, 'load')
      .mockImplementation(async (id, options) => ({
        id,
        type: 'image',
        imageIds,
        imageVolume: id === segId ? segVolume : volume,
        renderMode: options.renderMode,
        volumeId: id === segId ? 'seg-volume' : volumeId,
      }));
    // The frames load when the test releases them.
    let release;
    let gate = new Promise((resolve) => (release = resolve));
    releaseFrames = async () => {
      release();
      gate = Promise.resolve();
      await flush();
    };
    jest
      .spyOn(imageLoader, 'loadAndCacheImage')
      .mockImplementation(async (imageId) => {
        await gate;
        return createImage(imageId);
      });
    jest
      .spyOn(
        require('../src/RenderingEngine/helpers/planarImageRendering'),
        'createVTKImageDataFromImage'
      )
      .mockImplementation(() => {
        const imageData = vtkImageData.newInstance();

        imageData.setDimensions([4, 4, 1]);
        imageData.getPointData().setScalars(
          vtkDataArray.newInstance({
            numberOfComponents: 1,
            values: new Int16Array(16),
          })
        );
        return imageData;
      });
    viewport.renderPathResolver = {
      resolve: () => ({
        createRenderPath: () => ({
          addData: async (ctx, data) =>
            data.id === segId
              ? createVolumeAttachment(ctx, data)
              : withAcquiredFrames(
                  ctx,
                  data,
                  createVolumeAttachment(ctx, data)
                ),
        }),
      }),
    };
  });

  afterEach(() => {
    viewport.destroy();
    renderingEngineCache.delete(engineId);
    metaData.removeProvider(provider);
    displaySetRegistry.clear();
    resetGpuSettingsPreset();
    jest.restoreAllMocks();
  });

  it('reports volume, shows the reduced slice until the frame loads, then the frame', async () => {
    await mount();

    expect(sourceBinding().rendering.renderMode).toBe(
      PlanarRenderModeId.VTK_GPU_VOLUME_SLICE
    );
    expect(viewport.getCurrentMode()).toBe('volume');
    expect(volumeActor().getVisibility()).toBe(true);

    await releaseFrames();

    expect(frameRendering().actor.getVisibility()).toBe(true);
    expect(volumeActor().getVisibility()).toBe(false);
    expect(viewport.getCurrentMode()).toBe('volume');

    // A scroll sends one NEW_IMAGE (the scroll bar of a volume listens to
    // it), also while the frame shows, and neither event of the old pair.
    const events = [];
    for (const type of [
      Events.NEW_IMAGE,
      'CORNERSTONE_STACK_NEW_IMAGE',
      'CORNERSTONE_VOLUME_NEW_IMAGE',
    ]) {
      viewport.element.addEventListener(type, () => events.push(type));
    }
    await viewport.scroll(1);
    await flush();

    expect(events).toEqual([Events.NEW_IMAGE]);
    expect(frameRendering().actor.getVisibility()).toBe(true);
  });

  it('reports no change of the window at a scroll from frame to frame', async () => {
    await mount();
    await releaseFrames();

    const events = [];

    viewport.element.addEventListener(
      Events.DISPLAY_SET_APPEARANCE_CHANGED,
      ({ detail }) => events.push([detail.cause, ...detail.changedKeys])
    );

    for (let step = 0; step < 3; step++) {
      const before = frameRendering().currentImageIdIndex;

      await viewport.scroll(1);
      await flush();
      expect(frameRendering().currentImageIdIndex).not.toBe(before);
    }

    expect(events).toEqual([]);

    // One that changed is still told, once, and the frame draws with it.
    viewport.setDisplaySetAppearance(displaySetId, {
      voiRange: { lower: 0, upper: 50 },
    });
    expect(events).toEqual([['edit', 'voiRange']]);
    expect(
      frameRendering().actor.getProperty().getRGBTransferFunction(0).getRange()
    ).toEqual([0, 50]);
  });

  it('rotates axial, sagittal, axial with no remount, and keeps the camera and the index', async () => {
    await mount();
    await releaseFrames();
    viewport.setViewState({ anchorWorld: [100, 120, 10], scale: [2, 2] });
    const index = viewport.getCurrentImageIdIndex();
    const frameIndex = frameRendering().currentImageIdIndex;

    viewport.setOrientation(OrientationAxis.SAGITTAL);
    await flush();
    expect(volumeActor().getVisibility()).toBe(true);
    expect(frameRendering().actor.getVisibility()).toBe(false);
    expect(viewport.getCurrentMode()).toBe('volume');

    viewport.setOrientation(OrientationAxis.AXIAL);
    await flush();

    expect(viewport.dataProvider.load).toHaveBeenCalledTimes(1);
    expect(frameRendering().actor.getVisibility()).toBe(true);
    expect(volumeActor().getVisibility()).toBe(false);
    expect(viewport.getCurrentImageIdIndex()).toBe(index);
    expect(frameRendering().currentImageIdIndex).toBe(frameIndex);
    expect(viewport.getViewState().scale).toEqual([2, 2]);
    expect(viewport.getViewState().anchorWorld).toEqual([100, 120, 10]);
  });

  it('turns an axial viewport sagittal for a sagittal volume reference', async () => {
    await mount();
    await releaseFrames();

    viewport.setViewReference({
      FrameOfReferenceUID: FOR,
      volumeId,
      cameraFocalPoint: [300, 255.5, 11],
      viewPlaneNormal: [1, 0, 0],
      viewUp: [0, 0, 1],
      sliceIndex: 300,
    });
    await flush();

    expect(viewport.getViewState().orientation.viewPlaneNormal).toEqual([
      1, 0, 0,
    ]);
    expect(volumeActor().getVisibility()).toBe(true);
    expect(frameRendering().actor.getVisibility()).toBe(false);
  });

  it('draws the frame with the volume VOI and the VOI LUT function of the volume', async () => {
    await mount();
    await releaseFrames();

    const frameFunction = () =>
      frameRendering().actor.getProperty().getRGBTransferFunction(0);
    const nodes = (tf) =>
      Array.from({ length: tf.getSize() }, (_, i) => {
        const node = [];
        tf.getNodeValue(i, node);
        return node;
      });

    // The frame window (center 1000, width 50) does not apply.
    expect(frameFunction().getRange()).toEqual([
      volumeVOI.lower,
      volumeVOI.upper,
    ]);
    expect(nodes(frameFunction())).toEqual(
      nodes(utilities.createLinearRGBTransferFunction(volumeVOI))
    );

    viewport.setDisplaySetAppearance(displaySetId, {
      voiLUTFunction: VOILUTFunctionType.SAMPLED_SIGMOID,
    });

    // The sigmoid of the volume applies, as on the volume slice.
    expect(nodes(frameFunction())).toEqual(
      nodes(utilities.createSigmoidRGBTransferFunction(volumeVOI))
    );
  });

  it('moves the frame actor onto the focal plane between two frames', async () => {
    await mount();
    await releaseFrames();
    // z = 11 is between the frames at z = 10 and z = 12; the frame is k = 6.
    viewport.setViewState({
      slice: { kind: 'volumePoint', sliceWorldPoint: [255.5, 255.5, 11] },
    });
    await flush();

    expect(frameRendering().actor.getVisibility()).toBe(true);
    expect(frameRendering().currentImageIdIndex).toBe(6);
    expect(frameRendering().actor.getPosition()[2]).toBeCloseTo(-1);
  });

  // Two progressive stages of one image: a lossy stage with a stage to come,
  // then the final stage, which the loader announces with IMAGE_LOADED.
  async function expectStagesToRedraw(shownRendering) {
    const shownIndex = shownRendering().currentImageIdIndex;
    const imageId = imageIds[shownIndex];
    const lines = () =>
      viewport.getFidelityLines().map((line) => dataKindOf(line));

    expect(shownRendering().currentImage.imageQualityStatus).toBe(
      ImageQualityStatus.LOSSY
    );
    expect(lines()).toEqual(['loading']);

    const final = createImage(imageId);
    triggerEvent(eventTarget, Events.IMAGE_LOADED, { image: final });
    await flush();

    expect(shownRendering().currentImage).toBe(final);
    expect(shownRendering().currentImageIdIndex).toBe(shownIndex);
    expect(lines()).toEqual(['full']);
  }

  const lossyStage = (imageId) => ({
    ...createImage(imageId),
    imageQualityStatus: ImageQualityStatus.LOSSY,
    imageQualityPending: true,
  });

  it('draws the final stage of a progressive frame, and says loading before it', async () => {
    imageLoader.loadAndCacheImage.mockImplementation(async (imageId) =>
      lossyStage(imageId)
    );
    await mount();

    expect(frameRendering().actor.getVisibility()).toBe(true);
    await expectStagesToRedraw(frameRendering);
  });

  it('draws the final stage of a progressive image on a plain stack, and says loading before it', async () => {
    viewport.dataProvider.load.mockImplementation(async (id) => ({
      id,
      type: 'image',
      imageIds,
      image: lossyStage(imageIds[3]),
      initialImageIdIndex: 3,
    }));
    // A stack drives the renderer camera.
    renderer.getActiveCamera.mockReturnValue(vtkCamera.newInstance());
    viewport.renderPathResolver = {
      resolve: () => ({
        createRenderPath: () => new VtkFrameRenderPath(),
      }),
    };
    await viewport.setDisplaySets({
      displaySetId: displaySetId,
      options: { renderMode: PlanarRenderModeId.VTK_FRAME },
    });
    await flush();

    await expectStagesToRedraw(() => sourceBinding().rendering);
  });

  function bindStack() {
    viewport.bindings.set(displaySetId, {
      applyViewState: jest.fn(),
      data: { id: displaySetId, type: 'image', imageIds },
      getImageData: jest.fn(),
      getFrameOfReferenceUID: () => FOR,
      removeData: jest.fn(),
      rendering: {
        renderMode: PlanarRenderModeId.VTK_FRAME,
        currentImageIdIndex: 3,
      },
      role: 'source',
      updateAppearance: jest.fn(),
    });
    viewport.mountedData.promoteSourceDisplaySetId(displaySetId);
    return jest.spyOn(viewport, 'setImageIdIndex');
  }

  it('moves a stack to the image closest to a focal-point reference', () => {
    const setImageIdIndex = bindStack();

    // A reference of the display set of the stack with a focal point.
    viewport.setViewReference({
      displaySetId,
      cameraFocalPoint: [100, 100, 16],
    });
    expect(setImageIdIndex).toHaveBeenLastCalledWith(8);
  });

  // The API must do this: a focal point that no image of the stack holds,
  // or a plane of another orientation, does not move the stack.
  it('keeps the image for a focal point far from the stack or of another plane', () => {
    const setImageIdIndex = bindStack();

    viewport.setViewReference({
      displaySetId,
      cameraFocalPoint: [100, 100, 516],
    });
    viewport.setViewReference({
      displaySetId,
      cameraFocalPoint: [100, 100, 16],
      viewPlaneNormal: [1, 0, 0],
    });
    expect(setImageIdIndex).not.toHaveBeenCalled();
  });

  // A reference that names only a point goes to the image that holds it, as
  // a volume of the images goes to its slice: the stack takes it with
  // navigation.
  it('moves a stack to the image closest to a reference of only a point', () => {
    const setImageIdIndex = bindStack();

    viewport.setViewReference({ cameraFocalPoint: [100, 100, 16] });
    expect(setImageIdIndex).toHaveBeenLastCalledWith(8);
  });

  it('shows the frames with a volume labelmap, on one plane, and below the labelmap', async () => {
    await mount();
    await viewport.addDisplaySet(segId, { role: 'overlay' });
    await releaseFrames();

    expect(frameRendering().actor.getVisibility()).toBe(true);
    // The overlay counts only the volume slice of the source below it.
    const actors = viewport.getActors();
    expect(actors.map((entry) => entry.displaySetId)).toEqual([
      displaySetId,
      displaySetId,
      segId,
    ]);
    expect(actors[1].actor).toBe(frameRendering().actor);
    expect(
      viewport
        .getRenderPlan()
        .map((layer) => [layer.displaySetId, layer.reslice])
    ).toEqual([
      [displaySetId, 'texture3d'],
      [segId, 'texture3d'],
    ]);
    // The frame entry gives no second measurement target.
    expect(actors[1].referencedId).toBeUndefined();
    expect(viewport.getDefaultActor().uid).toBe(`${displaySetId}-volume`);
    // Both source actors are below the labelmap in the depth order.
    expect(getImageSliceOverlayOrder(renderer, actors[2].actor)).toBe(1);
    const laterOverlay = vtkImageSlice.newInstance();
    renderer.addActor(laterOverlay);
    expect(getImageSliceOverlayOrder(renderer, laterOverlay)).toBe(2);

    // Slices are 2 mm apart. On a frame (z = 10) and between two frames
    // (z = 11, 13), the frame is the nearest voxel slice, as a labelmap with
    // nearest sampling on the volume grid reads it.
    for (const [z, frame] of [
      [10, 5],
      [11, 6],
      [13, 7],
    ]) {
      expect(
        acquiredFrameIndexOfVolumePoint(volume, imageIds, [100, 100, z])
      ).toBe(frame);
    }
  });

  // The labelmap texture has the spacing `labelmapSpacing`; the full grid has 1 x 1 x 2.
  async function fidelityOfFrameWithLabelmap(labelmapSpacing) {
    await mount();
    await viewport.addDisplaySet(segId, { role: 'overlay' });
    const segRendering = viewport.bindings.get(segId).rendering;
    segRendering.voxelQuality = {
      ...segRendering.voxelQuality,
      grid: { ...fullGrid, spacing: labelmapSpacing },
    };
    await releaseFrames();

    expect(frameRendering().actor.getVisibility()).toBe(true);
    return viewport.getFidelityLines().map((line) => dataKindOf(line));
  }

  it('reports a reduced labelmap that draws over the full-resolution frame', async () => {
    expect(await fidelityOfFrameWithLabelmap([1, 1, 4])).toEqual([
      'full',
      'reduced',
    ]);
  });

  it('adds no line for a full-resolution labelmap over the frame', async () => {
    expect(await fidelityOfFrameWithLabelmap([1, 1, 2])).toEqual(['full']);
  });
});
