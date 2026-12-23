import 'jest-canvas-mock';
import {
  cache,
  displaySetRegistry,
  Enums as CoreEnums,
  eventTarget,
  imageLoader,
  metaData,
  RenderingEngine,
  setRenderBackend,
  init as initCore,
  utilities,
  volumeLoader,
} from '@cornerstonejs/core';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  jest,
} from '@jest/globals';
import {
  destroy as destroyTools,
  init as initTools,
  segmentation,
  unload,
} from '../src';
import {
  getLabelmaps,
  getOrCreateLabelmapVolume,
} from '../src/stateManagement/segmentation/labelmapModel';
import { moveSegmentToPrivateLabelmap } from '../src/stateManagement/segmentation/labelmapModel/privateLabelmap';
import getOrCreateSegmentationVolume from '../src/utilities/segmentation/getOrCreateSegmentationVolume';

// The images of a mask have no loader, so they stay in the cache until the
// application removes the segmentation. Then the cache may evict them, and the
// volumes that the library made of them go as soon as no pane draws them.

const SIZE = 10;
const COUNT = 4;
const maxCacheSize = cache.getMaxCacheSize();
const wait = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
const series = (name, count = COUNT) =>
  Array.from({ length: count }, (_, k) => `test:${name}:${k}`);

/** `test:<name>:<slice>`; the slices of `4d<phase>` are phases of one series. */
function metadata(type, imageId) {
  if (typeof imageId !== 'string' || !imageId.startsWith('test:')) return;
  const [, name, slice] = imageId.split(':');
  if (type === 'imagePlaneModule')
    return {
      frameOfReferenceUID: 'frame',
      rows: SIZE,
      columns: SIZE,
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      imagePositionPatient: [0, 0, Number(slice)],
      pixelSpacing: [1, 1],
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      sliceThickness: 1,
    };
  if (type === 'imagePixelModule')
    return {
      bitsAllocated: 16,
      bitsStored: 16,
      highBit: 15,
      samplesPerPixel: 1,
      pixelRepresentation: 1,
      photometricInterpretation: 'MONOCHROME2',
    };
  if (type === 'generalSeriesModule')
    return { modality: 'MR', seriesInstanceUID: name };
  if (type === 'voiLutModule')
    return { windowCenter: [50], windowWidth: [100] };
  if (type === 'TemporalPositionIdentifier' && name.startsWith('4d'))
    return Number(name.slice(2));
}

function makeImage(imageId) {
  const pixels = new Int16Array(SIZE * SIZE).fill(1);
  return {
    imageId,
    width: SIZE,
    height: SIZE,
    rows: SIZE,
    columns: SIZE,
    numberOfComponents: 1,
    slope: 1,
    intercept: 0,
    windowCenter: 50,
    windowWidth: 100,
    minPixelValue: 1,
    maxPixelValue: 1,
    rowPixelSpacing: 1,
    columnPixelSpacing: 1,
    dataType: 'Int16Array',
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    voxelManager: utilities.VoxelManager.createImageVoxelManager({
      width: SIZE,
      height: SIZE,
      scalarData: pixels,
      numberOfComponents: 1,
    }),
  };
}

/** Browses other images until the cache had to give up each one that it may. */
async function browseUntilFull() {
  cache.setMaxCacheSize(cache.getCacheSize() + 2 * SIZE * SIZE * 2);
  for (const imageId of series('browsed', 12)) {
    await imageLoader.loadAndCacheImage(imageId);
    await wait(0);
  }
  cache.setMaxCacheSize(maxCacheSize);
}

const cached = (imageIds) => imageIds.filter((id) => cache.getImage(id));

function addMask(segmentationId, data, segments = { 1: { label: 'one' } }) {
  segmentation.addSegmentations([
    { segmentationId, segments, representation: { type: 'Labelmap', data } },
  ]);
}

/** A mask of one image for each image, with one painted voxel. */
function paintedImages(referencedImageIds) {
  const images =
    imageLoader.createAndCacheDerivedLabelmapImages(referencedImageIds);
  images[1].voxelManager.setAtIndex(5, 1);
  return images.map(({ imageId }) => imageId);
}
const painted = (imageIds) =>
  cache.getImage(imageIds[1])?.voxelManager.getAtIndex(5);

let engine;
function openPane(orientation) {
  const element = document.createElement('div');
  for (const key of [
    'offsetWidth',
    'offsetHeight',
    'clientWidth',
    'clientHeight',
  ])
    Object.defineProperty(element, key, { value: 100 });
  element.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    width: 100,
    height: 100,
    right: 100,
    bottom: 100,
  });
  document.body.appendChild(element);
  engine = new RenderingEngine('engine');
  engine.enableElement({
    viewportId: 'pane',
    type: CoreEnums.ViewportType.PLANAR,
    element,
    defaultOptions: { orientation },
  });
  return engine.getViewport('pane');
}

beforeAll(() => {
  window.devicePixelRatio = 1;
  global.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  initCore({});
  setRenderBackend('cpu');
});

beforeEach(() => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  initTools();
  metaData.addProvider(metadata, 10000);
  imageLoader.registerImageLoader('test', (imageId) => ({
    promise: Promise.resolve(makeImage(imageId)),
  }));
});

afterEach(async () => {
  engine?.destroy();
  engine = undefined;
  destroyTools();
  await wait();
  cache.setMaxCacheSize(maxCacheSize);
  cache.purgeCache();
  displaySetRegistry.clear();
  metaData.removeProvider(metadata);
  document.body.innerHTML = '';
  jest.restoreAllMocks();
});

afterAll(() => imageLoader.unregisterAllImageLoaders());

it('keeps a painted mask while the user browses, and lets it go after its removal', async () => {
  const imageIds = paintedImages(series('ct'));
  addMask('mask', { imageIds });

  await browseUntilFull();
  expect(painted(imageIds)).toBe(1);

  segmentation.removeSegmentation('mask');
  // Nothing is deleted before the space is needed.
  expect(cached(imageIds)).toEqual(imageIds);
  await browseUntilFull();
  expect(cached(imageIds)).toEqual([]);
});

it.each([
  ['removeAllSegmentations', () => segmentation.removeAllSegmentations()],
  ['unload', () => unload({ segmentationId: 'mask' })],
  ['destroy', () => destroyTools()],
])('lets the images go after %s too', async (_, remove) => {
  const imageIds = paintedImages(series('ct'));
  addMask('mask', { imageIds });

  remove();

  await browseUntilFull();
  expect(cached(imageIds)).toEqual([]);
});

it('keeps images that a second segmentation uses', async () => {
  const imageIds = paintedImages(series('ct'));
  addMask('first', { imageIds });
  addMask('second', { imageIds });

  segmentation.removeSegmentation('first');
  await browseUntilFull();
  expect(painted(imageIds)).toBe(1);

  segmentation.removeSegmentation('second');
  await browseUntilFull();
  expect(cached(imageIds)).toEqual([]);
});

it('keeps the images of a mask whose volume becomes a stack', async () => {
  await volumeLoader
    .createAndCacheVolume('cornerstoneStreamingImageVolume:ct', {
      imageIds: series('ct'),
    })
    .then((volume) => volume.load());
  await wait();
  const volume = volumeLoader.createAndCacheDerivedLabelmapVolume(
    'cornerstoneStreamingImageVolume:ct',
    { volumeId: 'mask-volume' }
  );
  const { imageIds } = volume;
  cache.getImage(imageIds[1]).voxelManager.setAtIndex(5, 1);
  addMask('mask', { volumeId: 'mask-volume' });

  await segmentation.helpers.convertVolumeToStackLabelmap({
    segmentationId: 'mask',
    options: { removeOriginal: true },
  });

  expect(cache.getVolume('mask-volume')).toBeUndefined();
  await browseUntilFull();
  expect(painted(imageIds)).toBe(1);
  segmentation.removeSegmentation('mask');
  await browseUntilFull();
  expect(cached(imageIds)).toEqual([]);
});

it('keeps every phase of a 4D mask, also one added while another volume is made', async () => {
  const phases = [series('4d1'), series('4d2')].flat();
  const imageIds = paintedImages(phases);
  let finish;
  const promise = new Promise((resolve) => (finish = resolve));
  cache.putVolumeLoadObject('pending', { promise });

  addMask('mask', { imageIds, referencedImageIds: phases });
  const volume = getOrCreateSegmentationVolume('mask');
  expect(volume.isDynamicVolume()).toBe(true);
  expect(volume.imageIds).toHaveLength(COUNT);

  await browseUntilFull();
  expect(cached(imageIds)).toEqual(imageIds);

  segmentation.removeSegmentation('mask');
  expect(cache.getVolume(volume.volumeId)).toBeUndefined();
  await browseUntilFull();
  expect(cached(imageIds)).toEqual([]);
  finish(undefined);
});

it('removes the merged copy of overlapping layers with the segmentation', async () => {
  const references = series('ct');
  const imageIds = [...paintedImages(references), ...paintedImages(references)];
  addMask('mask', {
    imageIds,
    referencedImageIds: [...references, ...references],
  });
  const [layer] = getLabelmaps(segmentation.state.getSegmentation('mask'));
  const merged = getOrCreateLabelmapVolume(layer);
  expect(merged.imageIds.some((id) => imageIds.includes(id))).toBe(false);
  await browseUntilFull();
  expect(cached(merged.imageIds)).toHaveLength(COUNT);

  segmentation.removeSegmentation('mask');

  expect(cache.getVolume(merged.volumeId)).toBeUndefined();
  await browseUntilFull();
  expect(cached([...merged.imageIds, ...imageIds])).toEqual([]);
});

it('keeps the images of a layer that an edit split off while a step can bring it back', async () => {
  const imageIds = paintedImages(series('ct'));
  addMask(
    'mask',
    { imageIds, referencedImageIds: series('ct') },
    { 1: { label: 'one' }, 2: { label: 'two' } }
  );
  let step;
  const mask = segmentation.state.getSegmentation('mask');
  const layerImages = moveSegmentToPrivateLabelmap(mask, 1, {
    moveStepCallback: (value) => (step = value),
  }).imageIds;
  expect(layerImages).toHaveLength(COUNT);

  await browseUntilFull();
  expect(painted(layerImages)).toBe(1);

  step.undo();
  await browseUntilFull();
  expect(painted(imageIds)).toBe(1);
  // Nothing draws the layer now, but Redo needs its images.
  expect(cached(layerImages)).toHaveLength(COUNT);
  expect(step.canRestore(false)).toBe(true);
  step.redo();
  expect(painted(layerImages)).toBe(1);
  step.undo();

  // Without the step nobody can ask for them again.
  step = undefined;
  require('v8').setFlagsFromString('--expose_gc');
  const collect = require('vm').runInNewContext('gc');
  await wait(0);
  collect();
  await browseUntilFull();
  expect(cached(layerImages)).toEqual([]);
});

it('keeps a converted volume until its pane lets go of it, or the mask takes it again', async () => {
  const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  const references = series('ct');
  const imageIds = paintedImages(references);
  displaySetRegistry.add('ct', { imageIds: references });
  const viewport = openPane(CoreEnums.OrientationAxis.SAGITTAL);
  await viewport.setDisplaySets({
    displaySetId: 'ct',
    options: { orientation: CoreEnums.OrientationAxis.SAGITTAL },
  });
  await wait(50);
  addMask('mask', { imageIds, referencedImageIds: references });
  segmentation.get('mask').display.forViewport(viewport).setVisible(true);
  const { convertStackToVolumeLabelmap, convertVolumeToStackLabelmap } =
    segmentation.helpers;
  const toVolume = () =>
    convertStackToVolumeLabelmap({
      segmentationId: 'mask',
      options: { volumeId: 'converted' },
    });
  const toImages = () =>
    convertVolumeToStackLabelmap({
      segmentationId: 'mask',
      options: { removeOriginal: true },
    });
  const drawn = () => utilities.getViewportsWithVolumeId('converted').length;
  expect(await toVolume()).toBe(true);
  await wait(100);
  expect(drawn()).toBe(1);
  const volume = cache.getVolume('converted');
  expect(await toImages()).toBe(true);
  expect(cache.getVolume('converted')).toBe(volume);
  // The mask takes it back before the pane has drawn a frame.
  expect(await toVolume()).toBe(true);
  segmentation.get('mask').display.forViewport(viewport).setVisible(false);
  await wait(100);
  expect(cache.getVolume('converted')).toBe(volume);

  segmentation.get('mask').display.forViewport(viewport).setVisible(true);
  await wait(100);
  expect(await toImages()).toBe(true);
  await wait(100);
  expect(drawn()).toBe(0);
  expect(cache.getVolume('converted')).toBeUndefined();
  expect(
    errors.mock.calls.filter(([text]) => /Render path/.test(text))
  ).toEqual([]);
  errors.mockRestore();
});

it('keeps the volume of a removed mask until its pane lets go of it', async () => {
  const errors = jest.spyOn(console, 'error').mockImplementation(() => {});
  const references = series('ct');
  const imageIds = paintedImages(references);
  displaySetRegistry.add('ct', { imageIds: references });
  const viewport = openPane(CoreEnums.OrientationAxis.SAGITTAL);
  await viewport.setDisplaySets({
    displaySetId: 'ct',
    options: { orientation: CoreEnums.OrientationAxis.SAGITTAL },
  });
  await wait(50);
  addMask('mask', { imageIds, referencedImageIds: references });
  segmentation.get('mask').display.forViewport(viewport).setVisible(true);
  await wait(100);
  const [{ geometryVolumeId }] = getLabelmaps(
    segmentation.state.getSegmentation('mask')
  );
  expect(cache.getVolume(geometryVolumeId)).toBeDefined();
  const draws = () =>
    utilities.getViewportsWithVolumeId(geometryVolumeId).length;
  const drawnAtRemoval = draws();
  const removed = jest.fn();
  const onRemoved = ({ detail }) =>
    detail.volumeId === geometryVolumeId && removed(draws());
  eventTarget.addEventListener(
    CoreEnums.Events.VOLUME_CACHE_VOLUME_REMOVED,
    onRemoved
  );

  segmentation.removeSegmentation('mask');
  viewport.render();
  await wait(100);
  eventTarget.removeEventListener(
    CoreEnums.Events.VOLUME_CACHE_VOLUME_REMOVED,
    onRemoved
  );

  expect(drawnAtRemoval).toBe(1);
  expect(removed.mock.calls).toEqual([[0]]);
  expect(cache.getVolume(geometryVolumeId)).toBeUndefined();
  expect(errors).not.toHaveBeenCalled();
  await browseUntilFull();
  expect(cached(imageIds)).toEqual([]);
});
