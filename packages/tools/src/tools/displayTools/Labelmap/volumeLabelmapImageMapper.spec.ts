jest.mock('@cornerstonejs/core', () => ({
  Enums: {
    BlendModes: {
      COMPOSITE: 0,
    },
    ViewportType: {
      PLANAR: 'planar',
    },
  },
  utilities: { getViewportDimensionGroup: jest.fn() },
}));

jest.mock(
  '../../../stateManagement/segmentation/helpers/labelmapImageMapperSupport',
  () => ({
    canRenderVolumeViewportLabelmapAsImage: jest.fn(),
    getVolumeViewportLabelmapImageMapperState: jest.fn(() => ({ key: 'z=0' })),
  })
);

jest.mock('../../../stateManagement/segmentation/getSegmentation', () => ({
  getSegmentation: jest.fn(),
}));

jest.mock(
  '../../../stateManagement/segmentation/getSegmentationRepresentation',
  () => ({ getSegmentationRepresentations: jest.fn() })
);

jest.mock(
  '../../../stateManagement/segmentation/helpers/labelmapSegmentationState',
  () => ({
    getLabelmap: jest.fn(),
    getOrCreateLabelmapVolume: jest.fn(),
    getLabelmaps: jest.fn(),
    getLabelmapForImageId: jest.fn(),
    getLabelmapForVolumeId: jest.fn(),
  })
);

jest.mock('./volumeLabelmapSliceData', () => ({
  applyPlanarOverlayDepthOffset: jest.fn(),
  createSliceImageData: jest.fn(),
  getSliceRenderingCamera: jest.fn(),
}));

jest.mock('./volumeLabelmapResampledSliceData', () => ({
  createEmptySliceImageData: jest.fn(),
  createPlanarSliceImageData: jest.fn(),
}));

import {
  addVolumeLabelmapImageMapperActors,
  getLabelmapForActorReference,
  getVolumeLabelmapImageMapperRepresentationUIDs,
  updateVolumeLabelmapImageMapperActors,
} from './volumeLabelmapImageMapper';
import { invalidateLabelmapCuts } from '../../../stateManagement/segmentation/helpers/labelmapCutRevision';

const {
  canRenderVolumeViewportLabelmapAsImage,
  getVolumeViewportLabelmapImageMapperState,
} = jest.requireMock(
  '../../../stateManagement/segmentation/helpers/labelmapImageMapperSupport'
);
const { getViewportDimensionGroup } = jest.requireMock(
  '@cornerstonejs/core'
).utilities;
const { getSegmentation } = jest.requireMock(
  '../../../stateManagement/segmentation/getSegmentation'
);
const { getSegmentationRepresentations } = jest.requireMock(
  '../../../stateManagement/segmentation/getSegmentationRepresentation'
);
const {
  getLabelmap,
  getLabelmapForImageId,
  getLabelmapForVolumeId,
  getLabelmaps,
  getOrCreateLabelmapVolume,
} = jest.requireMock(
  '../../../stateManagement/segmentation/helpers/labelmapSegmentationState'
);
const {
  applyPlanarOverlayDepthOffset,
  createSliceImageData,
  getSliceRenderingCamera,
} = jest.requireMock('./volumeLabelmapSliceData');
const { createEmptySliceImageData, createPlanarSliceImageData } =
  jest.requireMock('./volumeLabelmapResampledSliceData');

const camera = {
  focalPoint: [0, 0, 10],
  viewPlaneNormal: [0, 0, 1],
  viewUp: [0, 1, 0],
};

function makeSegmentation() {
  return {
    segmentationId: 'seg-1',
    representationData: { Labelmap: {} },
  } as never;
}

/**
 * The render plan layer of each labelmap display set of a test, and what
 * `getCurrentMode` of it says: `stack` for a labelmap drawn as images,
 * `volume` for one drawn from its volume.
 */
const labelmapLayers = new Map<
  string,
  { reslice: string; draw: string; mode: string }
>();

afterEach(() => {
  labelmapLayers.clear();
});

function makePlanarViewport() {
  return {
    id: 'vp-planar',
    type: 'planar',
    addImages: jest.fn(async () => {}),
    getCurrentImageId: jest.fn(() => 'curr-image'),
    getActors: jest.fn(() => []),
    getCurrentMode: jest.fn(
      (displaySetId: string) => labelmapLayers.get(displaySetId)?.mode
    ),
    getRenderPlan: jest.fn(() =>
      [...labelmapLayers].map(([displaySetId, layer]) => ({
        displaySetId,
        role: 'overlay',
        reslice: layer.reslice,
        slab: 0,
        draw: layer.draw,
      }))
    ),
    render: jest.fn(),
  };
}

/**
 * An actor entry of an image slice that the viewport draws under or over a
 * labelmap slice, such as the CT or the PT layer of a fusion view.
 */
function makeImageSliceEntry(uid: string) {
  return {
    uid,
    actor: {
      getClassName: () => 'vtkImageSlice',
      getMapper: jest.fn(),
      modified: jest.fn(),
    },
  };
}

/**
 * An actor entry of a labelmap slice image on a planar viewport.
 */
function makeLabelmapSliceEntry(args: {
  representationUID: string;
  referencedId: string;
  imageData?: unknown;
  onVolume?: boolean;
  visible?: boolean;
}) {
  let { imageData } = args;
  const mapper = {
    setInputData: jest.fn((next: unknown) => {
      imageData = next;
    }),
    modified: jest.fn(),
    getInputData: jest.fn(() => imageData),
  };

  labelmapLayers.set(args.representationUID, {
    reslice: args.onVolume ? 'texture3d' : 'none',
    draw: 'webgl',
    mode: args.onVolume ? 'volume' : 'stack',
  });

  return {
    uid: args.representationUID,
    displaySetId: args.representationUID,
    representationUID: args.representationUID,
    referencedId: args.referencedId,
    actor: {
      getClassName: () => 'vtkImageSlice',
      getMapper: jest.fn(() => mapper),
      getVisibility: jest.fn(() => args.visible ?? true),
      modified: jest.fn(),
    },
  };
}

describe('getVolumeLabelmapImageMapperRepresentationUIDs', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getSliceRenderingCamera.mockReturnValue(camera);
  });

  it('returns [] when the viewport cannot render as image mapper', () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(false);
    expect(
      getVolumeLabelmapImageMapperRepresentationUIDs(
        makePlanarViewport() as never,
        'seg-1',
        makeSegmentation()
      )
    ).toEqual([]);
  });

  it('skips layers whose volume cannot be created', () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    getLabelmaps.mockReturnValue([{ labelmapId: 'a' }, { labelmapId: 'b' }]);
    getOrCreateLabelmapVolume
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce({
        imageIds: ['v-0'],
      });

    const uids = getVolumeLabelmapImageMapperRepresentationUIDs(
      makePlanarViewport() as never,
      'seg-1',
      makeSegmentation()
    );
    expect(uids).toHaveLength(1);
    expect(uids[0]).toContain('seg-1');
    expect(uids[0]).toContain('b');
  });

  it('names the layers of the labelmap, also for a plane beside its volume', () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    getLabelmaps.mockReturnValue([{ labelmapId: 'layer-1' }]);
    getOrCreateLabelmapVolume.mockReturnValue({ imageIds: ['v-0'] });
    createPlanarSliceImageData.mockReturnValue(undefined);

    expect(
      getVolumeLabelmapImageMapperRepresentationUIDs(
        makePlanarViewport() as never,
        'seg-1',
        makeSegmentation()
      )
    ).toEqual(['seg-1-Labelmap-layer-1']);
  });

  it('names no layer before the viewport has a camera', () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    getLabelmaps.mockReturnValue([{ labelmapId: 'layer-1' }]);
    getOrCreateLabelmapVolume.mockReturnValue({ imageIds: ['v-0'] });
    getSliceRenderingCamera.mockReturnValue(undefined);

    expect(
      getVolumeLabelmapImageMapperRepresentationUIDs(
        makePlanarViewport() as never,
        'seg-1',
        makeSegmentation()
      )
    ).toEqual([]);
  });
});

describe('addVolumeLabelmapImageMapperActors', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getSliceRenderingCamera.mockReturnValue(camera);
  });

  it('is a no-op when the viewport cannot render as image mapper', async () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(false);
    const viewport = makePlanarViewport();

    await addVolumeLabelmapImageMapperActors({
      viewport: viewport as never,
      segmentation: makeSegmentation(),
      segmentationId: 'seg-1',
    });

    expect(getLabelmaps).not.toHaveBeenCalled();
    expect(viewport.addImages).not.toHaveBeenCalled();
  });

  it('skips a layer without a volume, and mounts an empty cut beside the volume', async () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    const viewport = makePlanarViewport();
    getLabelmaps.mockReturnValue([
      { labelmapId: 'a' },
      { labelmapId: 'b' },
      { labelmapId: 'c' },
    ]);
    getOrCreateLabelmapVolume
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce({ imageIds: ['v-0'] })
      .mockReturnValueOnce({ imageIds: ['v-0'] });
    const [empty, cut] = [{}, {}];
    createPlanarSliceImageData
      .mockReturnValueOnce(undefined)
      .mockReturnValueOnce({ imageData: cut, sliceIndex: 0 });
    createEmptySliceImageData.mockReturnValue({
      imageData: empty,
      sliceIndex: 0,
    });

    await addVolumeLabelmapImageMapperActors({
      viewport: viewport as never,
      segmentation: makeSegmentation(),
      segmentationId: 'seg-1',
    });

    const images = viewport.addImages.mock.calls.map(
      ([[{ imageData }]]: never[]) => imageData
    );
    expect(images).toHaveLength(2);
    expect(images[0]).toBe(empty);
    expect(images[1]).toBe(cut);
  });

  it('routes through addImages on planar-next viewports', async () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    const viewport = makePlanarViewport();
    getLabelmaps.mockReturnValue([{ labelmapId: 'layer-1' }]);
    getOrCreateLabelmapVolume.mockReturnValue({
      imageIds: ['v-0', 'v-1'],
    });
    createPlanarSliceImageData.mockReturnValue({
      imageData: {},
      sliceIndex: 0,
    });

    await addVolumeLabelmapImageMapperActors({
      viewport: viewport as never,
      segmentation: makeSegmentation(),
      segmentationId: 'seg-1',
    });

    expect(viewport.addImages).toHaveBeenCalledTimes(1);
    expect(viewport.render).toHaveBeenCalled();
    const [stackInputs] = viewport.addImages.mock.calls[0];
    expect(stackInputs[0].reference).toMatchObject({
      kind: 'segmentation',
      segmentationId: 'seg-1',
      labelmapId: 'layer-1',
    });

    // Exercise the per-actor callback to ensure the depth-offset path is wired.
    const fakeImageActor = {
      getMapper: () => ({ setInputData: jest.fn(), modified: jest.fn() }),
    };
    stackInputs[0].callback({ imageActor: fakeImageActor });
    expect(applyPlanarOverlayDepthOffset).toHaveBeenCalled();
  });

  it('asks the planar slice mapper for the label outline at the faces of the volume', async () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    const viewport = makePlanarViewport();
    getLabelmaps.mockReturnValue([{ labelmapId: 'layer-1' }]);
    getOrCreateLabelmapVolume.mockReturnValue({ imageIds: ['v-0'] });
    createPlanarSliceImageData.mockReturnValue({
      imageData: {},
      sliceIndex: 0,
    });

    await addVolumeLabelmapImageMapperActors({
      viewport: viewport as never,
      segmentation: makeSegmentation(),
      segmentationId: 'seg-1',
      outlineAtImageEdges: true,
    });

    const [stackInputs] = viewport.addImages.mock.calls[0];
    const mapper = {
      setInputData: jest.fn(),
      modified: jest.fn(),
      set: jest.fn(() => true),
    };

    stackInputs[0].callback({ imageActor: { getMapper: () => mapper } });

    expect(mapper.set).toHaveBeenCalledWith(
      { labelOutlineAtImageEdges: true },
      true
    );
    expect(mapper.modified).toHaveBeenCalledTimes(2);
  });

  it('places a new planar slice after the image slices that the viewport already draws', async () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    const viewport = makePlanarViewport();
    const sliceImageData = {};

    viewport.getActors = jest.fn(() => [
      makeImageSliceEntry('ct'),
      makeImageSliceEntry('pt'),
    ]) as never;
    getLabelmaps.mockReturnValue([{ labelmapId: 'layer-1' }]);
    getOrCreateLabelmapVolume.mockReturnValue({ imageIds: ['v-0'] });
    createPlanarSliceImageData.mockReturnValue({
      imageData: sliceImageData,
      sliceIndex: 0,
    });
    getSliceRenderingCamera.mockReturnValue(camera);

    await addVolumeLabelmapImageMapperActors({
      viewport: viewport as never,
      segmentation: makeSegmentation(),
      segmentationId: 'seg-1',
    });

    const [stackInputs] = viewport.addImages.mock.calls[0];
    const newImageActor = {
      getClassName: () => 'vtkImageSlice',
      getMapper: () => ({ setInputData: jest.fn(), modified: jest.fn() }),
    };

    stackInputs[0].callback({ imageActor: newImageActor });

    expect(applyPlanarOverlayDepthOffset).toHaveBeenCalledWith(
      newImageActor,
      sliceImageData,
      camera,
      4
    );
  });

  it('gives the planar slice image of an off-axis view to addImages', async () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    const viewport = makePlanarViewport();
    const resampledImageData = {};

    getLabelmaps.mockReturnValue([{ labelmapId: 'layer-1' }]);
    getOrCreateLabelmapVolume.mockReturnValue({
      imageIds: ['v-0', 'v-1'],
    });
    createPlanarSliceImageData.mockReturnValue({
      imageData: resampledImageData,
      sliceIndex: 1,
    });

    await addVolumeLabelmapImageMapperActors({
      viewport: viewport as never,
      segmentation: makeSegmentation(),
      segmentationId: 'seg-1',
    });

    const [stackInputs] = viewport.addImages.mock.calls[0];

    expect(createSliceImageData).not.toHaveBeenCalled();
    expect(stackInputs[0].imageData).toBe(resampledImageData);
    expect(stackInputs[0].useWorldCoordinateImageData).toBe(true);
  });

  it('falls back to the image of the slice index when the planar viewport has no current image', async () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    const viewport = makePlanarViewport();

    viewport.getCurrentImageId = jest.fn(() => undefined);
    getLabelmaps.mockReturnValue([{ labelmapId: 'layer-1' }]);
    getOrCreateLabelmapVolume.mockReturnValue({
      imageIds: ['v-0', 'v-1'],
    });
    createPlanarSliceImageData.mockReturnValue({
      imageData: {},
      sliceIndex: 1,
    });

    await addVolumeLabelmapImageMapperActors({
      viewport: viewport as never,
      segmentation: makeSegmentation(),
      segmentationId: 'seg-1',
    });

    const [stackInputs] = viewport.addImages.mock.calls[0];

    expect(stackInputs[0].imageId).toBe('v-1');
  });

  it('adds nothing before the viewport has a camera', async () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    const viewport = makePlanarViewport();

    getLabelmaps.mockReturnValue([{ labelmapId: 'layer-1' }]);
    getOrCreateLabelmapVolume.mockReturnValue({ imageIds: ['v-0'] });
    getSliceRenderingCamera.mockReturnValue(undefined);

    await addVolumeLabelmapImageMapperActors({
      viewport: viewport as never,
      segmentation: makeSegmentation(),
      segmentationId: 'seg-1',
    });

    expect(viewport.addImages).not.toHaveBeenCalled();
  });

  it('checks the cuts of the viewport before each of its draws, once', async () => {
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    const entry = makeLabelmapSliceEntry({
      representationUID: 'seg-1-Labelmap-layer-1',
      referencedId: 'layer-1',
    });
    const registerBeforeDrawTask = jest.fn();
    const viewport = { ...makePlanarViewport(), registerBeforeDrawTask };

    viewport.getActors = jest.fn(() => [entry]) as never;
    getLabelmaps.mockReturnValue([{ labelmapId: 'layer-1' }]);
    getOrCreateLabelmapVolume.mockReturnValue({ imageIds: ['v-0'] });
    createPlanarSliceImageData.mockReturnValue({
      imageData: {},
      sliceIndex: 0,
    });
    getSegmentation.mockReturnValue(makeSegmentation());
    getSegmentationRepresentations.mockReturnValue([
      { segmentationId: 'seg-1', type: 'Labelmap' },
      { segmentationId: 'seg-1', type: 'Contour' },
    ]);

    const add = async () => {
      await addVolumeLabelmapImageMapperActors({
        viewport: viewport as never,
        segmentation: makeSegmentation(),
        segmentationId: 'seg-1',
      });
      const [[input]] = viewport.addImages.mock.lastCall as never;
      (input as { callback: (args: unknown) => void }).callback({
        imageActor: entry.actor,
      });
    };

    await add();
    await add();
    expect(registerBeforeDrawTask).toHaveBeenCalledTimes(1);

    const [beforeDraw] = registerBeforeDrawTask.mock.lastCall;
    createPlanarSliceImageData.mockClear();
    // The mount cut the labelmap for this view already.
    beforeDraw();
    expect(createPlanarSliceImageData).not.toHaveBeenCalled();
    getVolumeViewportLabelmapImageMapperState.mockReturnValue({ key: 'z=1' });
    beforeDraw();
    beforeDraw();
    expect(createPlanarSliceImageData).toHaveBeenCalledTimes(1);
  });
});

describe('updateVolumeLabelmapImageMapperActors', () => {
  const volume = { volumeId: 'mask', imageIds: ['v'] };
  let viewport: ReturnType<typeof makePlanarViewport>;
  let entry: ReturnType<typeof makeLabelmapSliceEntry>;

  const update = () =>
    updateVolumeLabelmapImageMapperActors({
      viewport: viewport as never,
      segmentation: makeSegmentation(),
      segmentationId: 'seg-1',
      outlineAtImageEdges: true,
    });

  beforeEach(() => {
    jest.clearAllMocks();
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(true);
    getVolumeViewportLabelmapImageMapperState.mockReturnValue({ key: 'z=0' });
    getSliceRenderingCamera.mockReturnValue(camera);
    getLabelmaps.mockReturnValue([
      { labelmapId: 'layer-a' },
      { labelmapId: 'without-actor' },
    ]);
    getOrCreateLabelmapVolume.mockReturnValue(volume);
    createPlanarSliceImageData.mockImplementation(() => ({
      imageData: {},
      sliceIndex: 0,
    }));
    entry = makeLabelmapSliceEntry({
      representationUID: 'seg-1-Labelmap-layer-a',
      referencedId: 'layer-a',
    });
    viewport = makePlanarViewport();
    viewport.getActors = jest.fn(() => [entry]) as never;
  });

  it('cuts the actors of the segmentation that are drawn as images', () => {
    const otherSegmentation = makeLabelmapSliceEntry({
      representationUID: 'seg-2-Labelmap-layer-a',
      referencedId: 'layer-a',
    });
    const onVolume = makeLabelmapSliceEntry({
      representationUID: 'seg-1-Labelmap-layer-c',
      referencedId: 'layer-a',
      onVolume: true,
    });

    viewport.getActors = jest.fn(() => [
      otherSegmentation,
      onVolume,
      entry,
    ]) as never;
    update();

    expect(entry.actor.getMapper().setInputData).toHaveBeenCalledTimes(1);
    expect(createSliceImageData).not.toHaveBeenCalled();
    expect(otherSegmentation.actor.getMapper).not.toHaveBeenCalled();
    expect(onVolume.actor.getMapper).not.toHaveBeenCalled();
  });

  it('cuts once for a view, and again for another plane, phase, volume or edit', () => {
    const cuts = () => createPlanarSliceImageData.mock.calls.length;

    update();
    update();
    expect(cuts()).toBe(1);

    getVolumeViewportLabelmapImageMapperState.mockReturnValue({ key: 'z=1' });
    update();
    update();
    expect(cuts()).toBe(2);

    getViewportDimensionGroup.mockReturnValue(2);
    update();
    update();
    expect(cuts()).toBe(3);

    getOrCreateLabelmapVolume.mockReturnValue({ ...volume, volumeId: 'next' });
    update();
    update();
    expect(cuts()).toBe(4);

    invalidateLabelmapCuts(viewport as never);
    update();
    update();
    expect(cuts()).toBe(5);
    getViewportDimensionGroup.mockReset();
  });

  it('shows an empty cut beside the volume and stays mounted', () => {
    const empty = {};

    createPlanarSliceImageData.mockReturnValue(undefined);
    createEmptySliceImageData.mockReturnValue({
      imageData: empty,
      sliceIndex: 0,
    });
    update();

    expect(entry.actor.getMapper().getInputData()).toBe(empty);
    expect(createEmptySliceImageData).toHaveBeenCalledWith(volume, camera);
  });

  it('leaves a hidden actor alone until it shows', () => {
    entry.actor.getVisibility.mockReturnValue(false);
    update();
    expect(createPlanarSliceImageData).not.toHaveBeenCalled();

    entry.actor.getVisibility.mockReturnValue(true);
    update();
    expect(createPlanarSliceImageData).toHaveBeenCalledTimes(1);
  });

  it('keeps the cut of a slab that waits for its volume at the plane of the view', () => {
    update();
    canRenderVolumeViewportLabelmapAsImage.mockReturnValue(false);
    getVolumeViewportLabelmapImageMapperState.mockReturnValue({ key: 'slab' });
    update();
    expect(createPlanarSliceImageData).toHaveBeenCalledTimes(2);

    // The labelmap of the images of a stack is not cut here.
    const paired = makeLabelmapSliceEntry({
      representationUID: 'seg-1-Labelmap-layer-a-stack',
      referencedId: 'layer-a',
    });
    viewport.getActors = jest.fn(() => [paired]) as never;
    update();
    expect(paired.actor.getMapper).not.toHaveBeenCalled();
  });

  it('does nothing when the viewport has no camera', () => {
    getSliceRenderingCamera.mockReturnValue(undefined);
    update();
    expect(entry.actor.getMapper).not.toHaveBeenCalled();
  });

  it('places the actor at each check, in front of every image slice of the viewport', () => {
    const [ct, pt, remounted] = ['ct', 'pt', 'remounted'].map(
      makeImageSliceEntry
    );
    const contour = {
      uid: 'contour',
      actor: { getClassName: () => 'vtkActor' },
    };
    const orderIn = (actors: unknown[]) => {
      viewport.getActors = jest.fn(() => actors) as never;
      update();

      return applyPlanarOverlayDepthOffset.mock.lastCall;
    };

    expect(orderIn([ct, contour, pt, entry])).toEqual([
      entry.actor,
      entry.actor.getMapper().getInputData(),
      camera,
      5,
    ]);
    // Without a new cut, after a remount moved a layer to the end.
    expect(orderIn([pt, entry, remounted])[3]).toBe(4);
    expect(createPlanarSliceImageData).toHaveBeenCalledTimes(1);
  });
});

describe('getLabelmapForActorReference', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('returns undefined when no referencedId is provided', () => {
    expect(
      getLabelmapForActorReference(makeSegmentation(), undefined)
    ).toBeUndefined();
  });

  it('prefers direct labelmapId match before falling back to image or volume lookups', () => {
    getLabelmap.mockReturnValue({ labelmapId: 'direct' });
    getLabelmapForImageId.mockReturnValue({ labelmapId: 'via-image' });

    const result = getLabelmapForActorReference(makeSegmentation(), 'some-id');
    expect(result).toEqual({ labelmapId: 'direct' });
    expect(getLabelmapForImageId).not.toHaveBeenCalled();
  });

  it('falls back through image → volume → layers when direct lookup fails', () => {
    getLabelmap.mockReturnValue(undefined);
    getLabelmapForImageId.mockReturnValue(undefined);
    getLabelmapForVolumeId.mockReturnValue(undefined);
    getLabelmaps.mockReturnValue([
      { labelmapId: 'a', volumeId: 'vol-other' },
      { labelmapId: 'b', volumeId: 'vol-match' },
    ]);

    const result = getLabelmapForActorReference(
      makeSegmentation(),
      'vol-match'
    );
    expect(result).toEqual({ labelmapId: 'b', volumeId: 'vol-match' });
  });
});
