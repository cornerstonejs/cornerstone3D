import * as comlink from 'comlink';
import * as core from '@cornerstonejs/core';
import * as tools from '@cornerstonejs/tools';
import '../src/workers/polySegConverters';
import * as polySeg from '../src';
import { convertLabelmapToSurfaces } from '../src/Surface/convertLabelmapToSurface';

jest.mock('comlink', () => ({
  expose: jest.fn(),
  transfer: (value) => value,
}));

// Contours keep to the phase of the 4D series that they were drawn on, a mask
// or surface holds the segments that the contours have now, and a conversion
// leaves nothing of its own in the cache. Only the thread boundary and the
// native surface code are replaced.
const worker = Object.assign({}, ...comlink.expose.mock.calls.map(([o]) => o));
const { cache, displaySetRegistry, imageLoader, metaData, utilities } = core;
const { segmentation, annotation } = tools;
const SIZE = 12;
const PHASES = [1, 2, 3];
const { computeLabelmapData, computeSurfaceData, convertContourToSurface } =
  polySeg;

let providers;
let sent;
/** Images `name:phase:slice`. Phase 0 is a 3D series. */
function series(name, positions, phases = PHASES) {
  const ids = phases.flatMap((p) =>
    positions.map((_, k) => `${name}:${p}:${k}`)
  );
  const provider = (type, id) => {
    if (!ids.includes(id)) return;
    const [, phase, k] = id.split(':').map(Number);
    return {
      imagePlaneModule: {
        frameOfReferenceUID: 'frame',
        imagePositionPatient: [0, 0, positions[k]],
        rowCosines: [1, 0, 0],
        columnCosines: [0, 1, 0],
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        pixelSpacing: [1, 1],
        rows: SIZE,
        columns: SIZE,
      },
      imagePixelModule: {
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        photometricInterpretation: 'MONOCHROME2',
        pixelRepresentation: 0,
      },
      generalSeriesModule: { modality: 'MR', seriesInstanceUID: name },
      TemporalPositionIdentifier: phase || undefined,
    }[type];
  };
  metaData.addProvider(provider, 1e6);
  providers.push(provider);
  displaySetRegistry.add(name, { imageIds: ids });
  for (const id of ids)
    imageLoader.createAndCacheLocalImage(id, {
      dimensions: [SIZE, SIZE],
      spacing: [1, 1],
      origin: [0, 0, positions[Number(id.split(':')[2])]],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: 'frame',
      targetBuffer: { type: 'Uint16Array' },
    });
  return ids;
}

/** A square of width x width voxels at x, on slice 1. */
function draw(
  name,
  phase,
  x,
  width,
  { segmentIndex = 1, z = 1, ...data } = {}
) {
  const [a, b] = [x - 0.5, x + width - 0.5];
  return annotation.state.addAnnotation({
    metadata: {
      toolName: 'PlanarFreehandContourSegmentationTool',
      FrameOfReferenceUID: 'frame',
      displaySetId: name,
      referencedImageId: `${name}:${phase}:1`,
      viewPlaneNormal: [0, 0, 1],
      ...data,
    },
    data: {
      segmentation: { segmentationId: 'seg', segmentIndex },
      handles: { points: [] },
      contour: {
        closed: true,
        polyline: [
          [a, a, z],
          [b, a, z],
          [b, b, z],
          [a, b, z],
        ],
      },
    },
  });
}

function addSegmentation(source) {
  segmentation.addSegmentations([
    {
      segmentationId: 'seg',
      segments: { 1: {}, 2: {} },
      source: { FrameOfReferenceUID: 'frame', ...source },
      representation: { type: 'Contour', data: {} },
    },
  ]);
}

const pane = (name, phase, ids) => ({
  id: 'pane',
  type: 'planar',
  element: document.createElement('div'),
  getViewReference: () => ({
    FrameOfReferenceUID: 'frame',
    displaySetId: name,
    ...(phase && { dimensionGroupNumber: phase }),
    referencedImageId: `${name}:${phase}:1`,
  }),
  getImageIds: () => ids,
  getDisplaySets: () => [{ displaySetId: name }],
  getFrameOfReferenceUID: () => 'frame',
});

/** The number of voxels of each label, and the images that hold them. */
function read(data) {
  const volume = data.volumeId && cache.getVolume(data.volumeId);
  const counts = {};
  (volume ?? data).imageIds.forEach((id) => {
    for (const v of cache.getImage(id).voxelManager.getScalarData())
      if (v) counts[v] = (counts[v] ?? 0) + 1;
  });
  return { counts, images: (volume ?? data).referencedImageIds };
}

const contourData = () =>
  segmentation.state.getSegmentation('seg').representationData.Contour;
const rings = () =>
  sent
    .splice(0)
    .filter(({ method }) => method === 'convertContourToSurface')
    .map(({ args }) => args.numPointsArray.length);

beforeEach(() => {
  providers = [];
  sent = [];
  jest
    .spyOn(core.getWebWorkerManager(), 'executeTask')
    .mockImplementation(async (_, method, args) => {
      sent.push({ method, args });
      return /Surface/.test(method) && !/Surfaces/.test(method)
        ? { points: new Float32Array(9), polys: new Uint32Array(4) }
        : worker[method](args);
    });
});
afterEach(() => {
  jest.restoreAllMocks();
  annotation.state.removeAllAnnotations();
  tools.unload({ segmentationId: 'seg' });
  displaySetRegistry.clear();
  providers.forEach((provider) => metaData.removeProvider(provider));
  cache.purgeCache();
});

describe.each([
  ['even', [0, 1, 2]],
  ['uneven', [0, 1, 3]],
])('contours on two phases of a 4D series with %s slices', (_, positions) => {
  let ids;
  const phaseIds = (phase) => ids.slice((phase - 1) * 3, phase * 3);
  beforeEach(() => {
    ids = series('mr', positions);
    addSegmentation();
    draw('mr', 1, 1, 3);
    draw('mr', 2, 5, 4);
  });

  it('give each phase a mask of its own contours', async () => {
    for (const [phase, counts] of [
      [1, { 1: 9 }],
      [2, { 1: 16 }],
      [3, {}],
    ]) {
      const viewport = pane('mr', phase, ids);
      const mask = await computeLabelmapData('seg', { viewport });
      expect(read(mask)).toEqual({ counts, images: phaseIds(phase) });
    }
  });

  it('follow the images of an explicit reference, whatever the pane shows', async () => {
    const options = { viewport: pane('mr', 1, ids) };
    const convert = async (reference) =>
      read(await computeLabelmapData('seg', { ...options, reference }));
    expect((await convert({ imageIds: phaseIds(2) })).counts).toEqual({
      1: 16,
    });
    expect((await convert({ imageIds: phaseIds(3) })).counts).toEqual({});
    // All phases at once, each contour on its own image.
    expect((await convert({ imageIds: ids })).counts).toEqual({ 1: 25 });
    delete options.viewport;
    expect((await convert({ imageIds: phaseIds(1) })).counts).toEqual({ 1: 9 });
  });

  it('give the phase that the caller names', async () => {
    const mask = await computeLabelmapData('seg', {
      viewport: pane('mr', 1, ids),
      dimensionGroupNumber: 2,
    });
    expect(read(mask)).toEqual({ counts: { 1: 16 }, images: phaseIds(2) });
    await expect(
      computeLabelmapData('seg', {
        viewport: pane('mr', 1, ids),
        dimensionGroupNumber: 9,
      })
    ).rejects.toThrow('dimension group');
  });

  it('give surfaces of one phase', async () => {
    draw('mr', 2, 1, 2, { segmentIndex: 2 });
    for (const [phase, count] of [
      [1, [1]],
      [2, [1, 1]],
      [3, []],
    ]) {
      const { geometryIds } = await computeSurfaceData('seg', {
        viewport: pane('mr', phase, ids),
      });
      expect(rings()).toEqual(count);
      expect(geometryIds.size).toBe(count.length);
    }
    await computeSurfaceData('seg', { dimensionGroupNumber: 1 });
    expect(rings()).toEqual([1]);
    await convertContourToSurface(contourData(), 1, {
      dimensionGroupNumber: 2,
    });
    expect(rings()).toEqual([1]);
  });

  it('never go into one result when nothing says which phase is meant', async () => {
    const ct = series('ct', positions, [0]);
    for (const convert of [
      () => computeLabelmapData('seg', { reference: { imageIds: ct } }),
      () => computeSurfaceData('seg'),
      () => convertContourToSurface(contourData(), 1),
    ])
      await expect(convert()).rejects.toThrow('2 phases');
    expect(rings()).toEqual([]);
  });

  it('belong to every phase if they were drawn on no phase', async () => {
    draw('ct', 0, 9, 1, {
      displaySetId: undefined,
      referencedImageId: undefined,
    });
    if (positions[2] === 2)
      for (const [phase, count] of [
        [1, 10],
        [2, 17],
      ]) {
        const viewport = pane('mr', phase, ids);
        const mask = await computeLabelmapData('seg', { viewport });
        expect(read(mask).counts).toEqual({ 1: count });
      }
    await computeSurfaceData('seg', { viewport: pane('mr', 1, ids) });
    expect(rings()).toEqual([2]);
  });

  it('leave no volume behind', async () => {
    for (const phase of [1, 2, 1])
      await computeLabelmapData('seg', { viewport: pane('mr', phase, ids) });
    expect(cache.getVolumes()).toEqual([]);
    // The source images can still leave the cache.
    cache.removeImageLoadObject(ids[0]);
  });
});

it('fills contours of a 4D series on that series when a fusion shows another one first', async () => {
  const ids = series('pt', [0, 1, 2]);
  const ct = series('ct', [0, 1, 2], [0]);
  addSegmentation();
  draw('pt', 2, 5, 4);
  const viewport = {
    ...pane('ct', 0, ct),
    getDisplaySets: () => [{ displaySetId: 'ct' }, { displaySetId: 'pt' }],
  };
  const mask = await computeLabelmapData('seg', {
    viewport,
    dimensionGroupNumber: 2,
  });
  expect(read(mask)).toEqual({ counts: { 1: 16 }, images: ids.slice(3, 6) });
});

it('gives a segmentation that belongs to one phase its contours in any pane', async () => {
  const ids = series('mr', [0, 1, 2]);
  addSegmentation({ displaySetId: 'mr', dimensionGroupNumber: 2 });
  draw('mr', 2, 5, 4);
  const viewport = pane('mr', 1, ids);
  expect(read(await computeLabelmapData('seg', { viewport }))).toEqual({
    counts: { 1: 16 },
    images: ids.slice(3, 6),
  });
  await computeSurfaceData('seg', { viewport });
  expect(rings()).toEqual([1]);
});

describe('a segment that was added after the first conversion', () => {
  let ids, viewport;
  beforeEach(async () => {
    ids = series('ct', [0, 1, 2], [0]);
    viewport = pane('ct', 0, ids);
    addSegmentation();
    draw('ct', 0, 1, 3);
    const first = await computeLabelmapData('seg', { viewport });
    // As the display keeps it.
    segmentation.state.getSegmentation('seg').representationData.Labelmap =
      first;
    draw('ct', 0, 5, 4, { segmentIndex: 2 });
  });

  it('is in the next labelmap, surface and list of segments', async () => {
    expect(
      tools.utilities.segmentation.getUniqueSegmentIndices('seg', viewport)
    ).toEqual([1, 2]);
    for (const options of [{ viewport }, { reference: { imageIds: ids } }]) {
      const mask = await computeLabelmapData('seg', options);
      expect(read(mask).counts).toEqual({ 1: 9, 2: 16 });
    }
    const { geometryIds } = await computeSurfaceData('seg', { viewport });
    expect([...geometryIds.keys()]).toEqual([1, 2]);
  });

  it('is not made up from an old labelmap after its contours are gone', async () => {
    const [uid] = contourData().annotationUIDsMap.get(1);
    annotation.state.removeAnnotation(uid);
    const mask = await computeLabelmapData('seg', { viewport });
    expect(read(mask).counts).toEqual({ 2: 16 });
  });
});

describe('a labelmap of images as surfaces', () => {
  let ids, masks, data;
  beforeEach(() => {
    ids = series('ct', [0, 1, 2], [0]);
    masks = imageLoader.createAndCacheDerivedLabelmapImages(ids);
    masks.forEach(({ voxelManager }) => voxelManager.setAtIndex(40, 1));
    data = {
      imageIds: masks.map((m) => m.imageId),
      referencedImageIds: ids,
    };
  });
  const expectFree = () => {
    expect(cache.getVolumes()).toEqual([]);
    // A volume that took the images over would refuse this.
    for (const { imageId } of masks) cache.removeImageLoadObject(imageId);
  };

  it('leaves no volume after any number of conversions', async () => {
    for (let i = 0; i < 3; i++) {
      const [surface] = await convertLabelmapToSurfaces(data, [1]);
      expect(surface.points).toHaveLength(9);
    }
    expectFree();
  });

  it('leaves no volume when the worker fails or the segment is empty', async () => {
    core
      .getWebWorkerManager()
      .executeTask.mockRejectedValueOnce(new Error('worker died'));
    expect(await convertLabelmapToSurfaces(data, [1])).toEqual([undefined]);
    expect(await convertLabelmapToSurfaces(data, [7])).toEqual([
      { points: [], polys: [] },
    ]);
    // A frame that cannot be read ends the conversion of the layer.
    jest
      .spyOn(utilities.VoxelManager.prototype, 'getConstructor')
      .mockImplementationOnce(() => {
        throw new Error('no voxels');
      });
    await convertLabelmapToSurfaces(data, [1]);
    expectFree();
  });

  it('keeps a volume that it did not make, and one that took the place of its own', async () => {
    core.volumeLoader.createAndCacheVolumeFromImagesSync('mine', data.imageIds);
    await convertLabelmapToSurfaces({ ...data, volumeId: 'mine' }, [1]);
    expect(cache.getVolume('mine')).toBeDefined();
    cache.removeVolumeLoadObject('mine');

    core.getWebWorkerManager().executeTask.mockImplementationOnce(async () => {
      const [{ volumeId }] = cache.getVolumes();
      cache.removeVolumeLoadObject(volumeId);
      core.volumeLoader.createAndCacheVolumeFromImagesSync(
        volumeId,
        data.imageIds
      );
      return { points: new Float32Array(9), polys: new Uint32Array(4) };
    });
    await convertLabelmapToSurfaces(data, [1]);
    expect(cache.getVolumes()).toHaveLength(1);
  });
});

it('drops an outdated request without packing or sending it', async () => {
  const ids = series('ct', [0, 1, 2], [0]);
  addSegmentation();
  draw('ct', 0, 1, 3);
  let finish;
  core
    .getWebWorkerManager()
    .executeTask.mockImplementationOnce(
      () => new Promise((resolve) => (finish = () => resolve(undefined)))
    );
  const reference = { imageIds: ids };
  const first = computeLabelmapData('seg', { reference });
  while (!finish) await new Promise((resolve) => setTimeout(resolve));
  let isCurrent = true;
  const queued = computeLabelmapData('seg', {
    reference,
    isCurrent: () => isCurrent,
  });
  isCurrent = false;
  finish();
  await first;
  expect(await queued).toBeUndefined();
  expect(core.getWebWorkerManager().executeTask).toHaveBeenCalledTimes(1);
});

it('fills a labelmap before the surfaces that wait for the worker', async () => {
  const ids = series('ct', [0, 1, 2], [0]);
  addSegmentation();
  for (let segmentIndex = 1; segmentIndex <= 4; segmentIndex++)
    draw('ct', 0, segmentIndex, 3, { segmentIndex });
  const { executeTask } = core.getWebWorkerManager();
  const send = executeTask.getMockImplementation();
  let free;
  executeTask.mockImplementationOnce(async (...args) => {
    await new Promise((resolve) => (free = resolve));
    return send(...args);
  });
  const surfaces = computeSurfaceData('seg');
  while (!free) await new Promise((resolve) => setTimeout(resolve));
  const mask = computeLabelmapData('seg', { reference: { imageIds: ids } });
  free();
  await Promise.all([surfaces, mask]);
  const order = sent.map(({ method }) =>
    method.replace('convertContourTo', '')
  );
  expect(order).toHaveLength(5);
  expect(order.indexOf('StackLabelmap')).toBe(1);
});
