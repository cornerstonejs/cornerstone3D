import {
  cache,
  displaySetRegistry,
  eventTarget,
  imageLoader,
  metaData,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';
import { annotation, Enums, segmentation, unload } from '../src';
import { getConfig, setConfig } from '../src/config';
import { observe, unobserve } from '../src/display/mounted';
import {
  generatedLabelmapFor,
  usesGeneratedLabelmap,
} from '../src/stateManagement/segmentation/generatedLabelmaps';
import { getSegmentation } from '../src/stateManagement/segmentation/getSegmentation';
import { isSegmentationOverlayCompatible } from '../src/stateManagement/segmentation/helpers/isSegmentationOverlayCompatible';
import { addRepresentationData } from '../src/stateManagement/segmentation/internalAddRepresentationData';
import { retainMaskImages } from '../src/stateManagement/segmentation/labelmapModel/maskImageLifetime';
import {
  getLabelmaps,
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
} from '../src/stateManagement/segmentation/labelmapModel';
import { triggerSegmentationDataModified } from '../src/stateManagement/segmentation/events/triggerSegmentationDataModified';
import { updateSegmentations } from '../src/stateManagement/segmentation/updateSegmentations';

// The mask that a contour segmentation shows as a labelmap: one for each phase
// of a 4D series, made when a pane shows the phase. The converter is a stand-in
// that fills each mask with a number, so a test sees which conversion made it.
const SIZE = 4;
const original = getConfig();
const id = (phase, k) => `cine:${phase}:${k}`;
const phaseIds = (phase) => [0, 1].map((k) => id(phase, k));
let ids, provider, compute, waiting, release, value, Pixels;

function loadSeries(phases) {
  ids = phases.flatMap(phaseIds);
  provider = (type, imageId) => {
    if (!ids.includes(imageId)) return;
    const [, phase, k] = imageId.split(':').map(Number);
    return {
      imagePlaneModule: {
        frameOfReferenceUID: 'frame',
        imagePositionPatient: [0, 0, k],
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        pixelSpacing: [1, 1],
        rows: SIZE,
        columns: SIZE,
      },
      generalSeriesModule: { modality: 'MR', seriesInstanceUID: 'cine' },
      TemporalPositionIdentifier: phase || undefined,
    }[type];
  };
  metaData.addProvider(provider, 1e6);
  displaySetRegistry.add('cine', { imageIds: ids });
}

/** Contours of segment 1 on the given phases. */
function draw(...phases) {
  return phases.map((phase) =>
    annotation.state.addAnnotation({
      metadata: {
        toolName: 'PlanarFreehandContourSegmentationTool',
        FrameOfReferenceUID: 'frame',
        displaySetId: 'cine',
        referencedImageId: id(phase, 0),
      },
      data: {
        segmentation: { segmentationId: 'seg', segmentIndex: 1 },
        handles: { points: [] },
        contour: { closed: true, polyline: [] },
      },
    })
  );
}

function makePane(phase) {
  const viewport = {
    phase,
    type: 'planar',
    getDisplaySets: () => [{ displaySetId: 'cine' }],
    getViewReference: () => ({
      displaySetId: 'cine',
      dimensionGroupNumber: viewport.phase || undefined,
    }),
    getViewState: () => ({
      dimensionGroupNumber: viewport.phase || undefined,
    }),
    getImageIds: () => ids,
  };
  const mount = {
    current: [{ segmentationId: 'seg', type: 'Labelmap' }],
    cleanup: new Set(),
    dispose() {},
  };
  observe(viewport, mount);
  panes.push(viewport);
  return Object.assign(viewport, {
    mount,
    drawn: jest.fn((viewports) => viewports.forEach((v) => v.show())),
    /** What a render of the pane finds. */
    show: () => {
      viewport.state = generatedLabelmapFor('seg', viewport, viewport.drawn);
      return viewport.state;
    },
  });
}

const mask = () => getSegmentation('seg');
const data = () => mask().representationData.Labelmap;
const edited = () => triggerSegmentationDataModified('seg');
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};
const called = () =>
  compute.mock.calls.map(([, options]) => options.dimensionGroupNumber);
/** The number that filled the mask which a pane shows, or undefined. */
function shown(viewport) {
  if (!viewport.state.data) return;
  const [layer] = getLabelmaps(mask());
  const volume = getOrCreateLabelmapVolume(layer, viewport);
  const { imageIds } = volume.isDynamicVolume?.()
    ? utilities.getViewportVolume(viewport, volume)
    : volume;
  if (!imageIds.length) return;
  const values = new Set(
    imageIds.flatMap((key) => [
      ...cache.getImage(key).voxelManager.getScalarData(),
    ])
  );
  expect(values.size).toBe(1);
  return [...values][0];
}

let panes, unretain;
beforeEach(() => {
  panes = [];
  waiting = [];
  value = 10;
  Pixels = 'Uint8Array';
  release = async () => {
    waiting.splice(0).forEach((resolve) => resolve());
    await settle();
  };
  compute = jest.fn(async (_, { dimensionGroupNumber, isCurrent }) => {
    const filled = value++;
    await new Promise((resolve) => waiting.push(resolve));
    if (!isCurrent()) return;
    const referencedImageIds = phaseIds(dimensionGroupNumber ?? 0);
    const images = imageLoader.createAndCacheDerivedImages(referencedImageIds, {
      targetBuffer: { type: Pixels },
    });
    images.forEach((i) => i.voxelManager.getScalarData().fill(filled));
    return { imageIds: images.map((i) => i.imageId), referencedImageIds };
  });
  setConfig({
    ...original,
    addons: {
      polySeg: {
        init: jest.fn(),
        computeLabelmapData: compute,
        canComputeRequestedRepresentation: () => true,
      },
    },
  });
  loadSeries([1, 2, 3]);
  segmentation.addSegmentations([
    {
      segmentationId: 'seg',
      segments: { 1: {} },
      representation: { type: 'Contour', data: {} },
    },
  ]);
  unretain = retainMaskImages();
});
afterEach(async () => {
  unload({ segmentationId: 'seg' });
  await release();
  // Nothing that the display made outlives the segmentation.
  expect(cache.getVolumes()).toEqual([]);
  expect(cache.getCacheSize()).toBe(0);
  unretain();
  panes.forEach(unobserve);
  setConfig(original);
  displaySetRegistry.clear();
  metaData.removeProvider(provider);
  cache.purgeCache();
});

it('makes the mask of a phase when a pane shows it, and shares it', async () => {
  draw(1, 2);
  const [a, b, c] = [1, 1, 2].map(makePane);
  expect(a.show()).toEqual({ data: undefined, pending: true });
  b.show();
  expect(called()).toEqual([1]);
  await release();
  expect([a, b].map(shown)).toEqual([10, 10]);
  expect(a.drawn).toHaveBeenCalledTimes(1);
  expect(a.drawn).toHaveBeenCalledWith([a, b], false);
  const volume = cache.getVolume(getLabelmaps(mask())[0].geometryVolumeId);
  expect(volume.numDimensionGroups).toBe(3);

  // The mask of phase 1 must not show on phase 2 while that one is made.
  expect(c.show().data).toBeUndefined();
  expect(shown(a)).toBe(10);
  await release();
  expect([a, b, c].map(shown)).toEqual([10, 10, 11]);
  // The actors of the first panes keep their volume and layer.
  expect(cache.getVolume(volume.volumeId)).toBe(volume);
  expect(getLabelmaps(mask())).toHaveLength(1);

  // Back and forth costs nothing.
  a.phase = 2;
  a.show();
  expect(shown(a)).toBe(11);
  a.phase = 1;
  expect(a.show()).toEqual({ data: data() });
  expect(called()).toEqual([1, 2]);
});

it('draws nothing on a phase without contours, and converts nothing for it', async () => {
  draw(1);
  const [a, empty] = [1, 3].map(makePane);
  a.show();
  await release();
  expect(empty.show()).toEqual({});
  expect(called()).toEqual([1]);
  const [uid] = draw(3);
  expect(empty.show().pending).toBe(true);
  await release();
  expect(shown(empty)).toBe(11);
  // The last contour of the phase is gone, and so is its mask.
  annotation.state.removeAnnotation(uid);
  expect(empty.show()).toEqual({});
  expect(a.show().pending).toBeUndefined();
});

it('lets a stack of one phase show it, though the mask holds another one so far', async () => {
  draw(1, 2);
  const [a, b] = [1, 2].map(makePane);
  b.getImageIds = () => phaseIds(2);
  const canShow = () => isSegmentationOverlayCompatible(b, 'seg', 'Labelmap');
  a.show();
  await release();
  expect(canShow()).toBe(true);
  b.show();
  await release();
  expect(canShow()).toBe(true);
  expect(shown(b)).toBe(11);
  // Images of no phase of the mask, on a stack that cannot cut it.
  b.getImageIds = () => ['other'];
  expect(canShow()).toBe(false);
});

it('takes over the shared phase when the mask of that phase joins', async () => {
  draw(1, 2);
  const playback = { imageIds: ids, dimensionGroupNumber: 1 };
  const getVolumes = jest.spyOn(cache, 'getVolumes').mockReturnValue([
    {
      getCurrentDimensionGroupImageIds: () =>
        phaseIds(playback.dimensionGroupNumber),
    },
  ]);
  const [a, b] = [1, 2].map(makePane);
  a.show();
  await release();
  playback.dimensionGroupNumber = 2;
  b.show();
  await release();
  const volume = cache.getVolume(getLabelmaps(mask())[0].geometryVolumeId);
  expect(volume.dimensionGroupNumber).toBe(2);
  expect(volume.imageIds).toEqual(data().imageIds.slice(2));
  getVolumes.mockRestore();
});

it('makes one mask of a 3D series, also for a segmentation of one phase', async () => {
  displaySetRegistry.clear();
  metaData.removeProvider(provider);
  loadSeries([0]);
  draw(0);
  const [a, b] = [0, 0].map(makePane);
  a.show();
  await release();
  b.show();
  expect([a, b].map(shown)).toEqual([10, 10]);
  expect(called()).toEqual([undefined]);
  expect(data().referencedImageIds).toEqual(phaseIds(0));
});

it('converts phases side by side, so a stalled one blocks no other', async () => {
  draw(1, 2);
  const [a, b] = [1, 2].map(makePane);
  a.show();
  const stalled = waiting.splice(0);
  b.show();
  await release();
  expect(shown(b)).toBe(11);
  a.phase = 2;
  a.show();
  expect(shown(a)).toBe(11);
  waiting.push(...stalled);
  await release();
  // Nobody shows phase 1 now, yet a cine comes back to it.
  a.phase = 1;
  expect(a.show().pending).toBeUndefined();
  expect(shown(a)).toBe(10);
});

it('keeps the mask on screen during an edit, and never starves under many edits', async () => {
  draw(1);
  const a = makePane(1);
  a.show();
  await release();
  const { volumeId } = getOrCreateLabelmapVolume(getLabelmaps(mask())[0], a);
  for (let round = 1; round < 4; round++) {
    // Edits arrive faster than the conversions end.
    for (let i = 0; i < 5; i++) {
      edited();
      expect(a.show()).toEqual({ data: data(), pending: true });
      expect(shown(a)).toBe(9 + round);
    }
    expect(compute).toHaveBeenCalledTimes(1 + round);
    await release();
    expect(shown(a)).toBe(10 + round);
  }
  expect(a.drawn).toHaveBeenLastCalledWith([a], true);
  await release();
  expect(a.state.pending).toBeUndefined();
  // The voxels changed in place, for the actors that show them.
  expect(cache.getVolume(volumeId)).toBeDefined();
  expect(cache.getVolumes()).toHaveLength(1);
});

it('makes the mask once more when the contours changed during its conversion', async () => {
  draw(1);
  const a = makePane(1);
  a.show();
  edited();
  await release();
  // The first result shows, and the pane already asked for the next one.
  expect(shown(a)).toBe(10);
  expect(a.state.pending).toBe(true);
  await release();
  expect(shown(a)).toBe(11);
  expect(a.state.pending).toBeUndefined();
  expect(compute).toHaveBeenCalledTimes(2);
});

it('notices a contour that joins without an edit event, on its phase only', async () => {
  draw(1, 2);
  const [a, b] = [1, 2].map(makePane);
  a.show();
  b.show();
  await release();
  draw(2);
  expect(a.show().pending).toBeUndefined();
  expect(b.show()).toEqual({ data: data(), pending: true });
  await release();
  expect([a, b].map(shown)).toEqual([10, 12]);
  // A name or a color changes no voxel.
  updateSegmentations([
    { segmentationId: 'seg', payload: { segments: { 1: { label: 'L' } } } },
  ]);
  expect(a.show().pending).toBeUndefined();
});

it('reads the contours once, not at every render', async () => {
  draw(1, 2);
  const a = makePane(1);
  const { Contour } = mask().representationData;
  const { get } = Object.getOwnPropertyDescriptor(Contour, 'annotationUIDsMap');
  const read = jest.fn(get);
  Object.defineProperty(Contour, 'annotationUIDsMap', {
    get: read,
    configurable: true,
  });
  a.show();
  await release();
  const { length } = read.mock.calls;
  for (let i = 0; i < 10; i++) {
    a.phase = 1 + (i % 3);
    a.show();
  }
  expect(read).toHaveBeenCalledTimes(length);
  await release();
});

it('gives the voxels back when no pane shows them and the contours change', async () => {
  draw(1);
  const a = makePane(1);
  a.show();
  await release();
  a.mount.current = [];
  // Hidden or on another representation, it can come back as it was.
  expect(data()).toBeDefined();
  edited();
  expect(data()).toBeUndefined();
  expect(cache.getVolumes()).toEqual([]);
  expect(cache.getCacheSize()).toBe(0);
});

it('drops a result that nobody waits for, and the pane that comes back gets its own', async () => {
  draw(1);
  const a = makePane(1);
  const { current } = a.mount;
  a.show();
  a.mount.current = [];
  await release();
  expect(data()).toBeUndefined();
  expect(cache.getCacheSize()).toBe(0);
  a.mount.current = current;
  a.show();
  a.mount.current = [];
  // It turns away while the converter asks, and back before the job ends.
  waiting.splice(0).forEach((resolve) => resolve());
  await Promise.resolve();
  a.mount.current = current;
  a.show();
  await settle();
  await release();
  expect(shown(a)).toBe(12);
});

it.each(['unload', 'reload', 'supplied'])(
  'publishes nothing after the segmentation is gone: %s',
  async (change) => {
    draw(1);
    const a = makePane(1);
    a.show();
    let supplied;
    if (change === 'supplied') {
      const images = imageLoader.createAndCacheDerivedLabelmapImages(
        phaseIds(1)
      );
      supplied = {
        imageIds: images.map((i) => i.imageId),
        referencedImageIds: phaseIds(1),
      };
      addRepresentationData({
        segmentationId: 'seg',
        type: 'Labelmap',
        data: supplied,
      });
      expect(usesGeneratedLabelmap(mask())).toBe(false);
    } else {
      unload({ segmentationId: 'seg' });
      if (change === 'reload')
        segmentation.addSegmentations([
          {
            segmentationId: 'seg',
            segments: { 1: {} },
            representation: { type: 'Contour', data: {} },
          },
        ]);
    }
    await release();
    expect(a.drawn).not.toHaveBeenCalled();
    if (change === 'supplied') {
      expect(data().imageIds).toEqual(supplied.imageIds);
      edited();
      expect(data().imageIds).toEqual(supplied.imageIds);
      unload({ segmentationId: 'seg' });
      supplied.imageIds.forEach((key) => cache.removeImageLoadObject(key));
    } else expect(mask()?.representationData.Labelmap).toBeUndefined();
  }
);

it('reports a failure once and tries again with the next render', async () => {
  draw(1);
  const a = makePane(1);
  const log = utilities.logger.toolsLog.getLogger('generatedLabelmaps');
  const error = jest.spyOn(log, 'error').mockImplementation(() => {});
  compute.mockRejectedValueOnce(new Error('worker died'));
  a.show();
  await settle();
  expect(error).toHaveBeenCalledTimes(1);
  expect(a.drawn).not.toHaveBeenCalled();
  expect(compute).toHaveBeenCalledTimes(1);
  a.show();
  await release();
  expect(shown(a)).toBe(10);
  error.mockRestore();
});

it('makes a new layer, which every pane mounts, when the voxel type grows', async () => {
  draw(1);
  const a = makePane(1);
  a.show();
  await release();
  const [{ labelmapId, geometryVolumeId }] = getLabelmaps(mask());
  Pixels = 'Uint16Array';
  edited();
  a.show();
  await release();
  const [layer] = getLabelmaps(mask());
  expect(layer.labelmapId).not.toBe(labelmapId);
  expect(shown(a)).toBe(11);
  expect(cache.getImage(layer.imageIds[0]).dataType).toBe('Uint16Array');
  expect(cache.getVolume(geometryVolumeId)).toBeUndefined();
});

it('makes the masks again after a purge of the cache', async () => {
  draw(1, 2);
  const [a, b] = [1, 2].map(makePane);
  a.show();
  b.show();
  await release();
  cache.purgeCache();
  expect(a.show()).toEqual({ data: undefined, pending: true });
  await release();
  expect(shown(a)).toBe(12);
});

it('takes a result that comes as a volume, and removes that volume', async () => {
  const stack = compute.getMockImplementation();
  compute.mockImplementation(async (...args) => {
    const result = await stack(...args);
    const volumeId = 'result-' + result.imageIds[0];
    volumeLoader.createAndCacheVolumeFromImagesSync(volumeId, result.imageIds);
    cache.getVolume(volumeId).referencedImageIds = result.referencedImageIds;
    return { volumeId };
  });
  draw(1, 2);
  const [a, b] = [1, 2].map(makePane);
  a.show();
  await release();
  expect(shown(a)).toBe(10);
  expect(cache.getVolumes()).toHaveLength(1);
  b.show();
  await release();
  expect([a, b].map(shown)).toEqual([10, 11]);
  expect(cache.getVolumes()).toHaveLength(1);
  edited();
  a.show();
  await release();
  expect(shown(a)).toBe(12);
  expect(cache.getVolumes()).toHaveLength(1);
});

it('survives an update that clones the record', async () => {
  draw(1);
  const a = makePane(1);
  a.show();
  await release();
  const before = data();
  updateSegmentations([
    { segmentationId: 'seg', payload: { segments: { 5: { label: 'New' } } } },
  ]);
  expect(data()).not.toBe(before);
  expect(usesGeneratedLabelmap(mask())).toBe(true);
  expect(a.show().pending).toBeUndefined();
  edited();
  a.show();
  await release();
  expect(shown(a)).toBe(11);
});

it('does not name a phase when the contours are edited', async () => {
  draw(1, 2);
  const a = makePane(1);
  a.show();
  await release();
  // As the statistics and the phase listener read it.
  expect(getOrCreateDynamicLabelmapVolume(mask())).toBeDefined();
  const events = [];
  const listen = ({ detail }) => events.push(detail);
  const name = Enums.Events.SEGMENTATION_DATA_MODIFIED;
  eventTarget.addEventListener(name, listen);
  edited();
  eventTarget.removeEventListener(name, listen);
  expect(events).toHaveLength(1);
  expect(events[0].dimensionGroupNumber).toBeUndefined();
});
