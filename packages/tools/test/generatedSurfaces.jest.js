import { cache, geometryLoader, Enums } from '@cornerstonejs/core';
import {
  mountedSurfaceByActor,
  observe,
  unobserve,
} from '../src/display/mounted';
import { annotation } from '../src';
import { getConfig, setConfig } from '../src/config';
import {
  generatedSurfaceFor,
  usesGeneratedSurface,
} from '../src/stateManagement/segmentation/generatedSurfaces';
import { getSegmentation } from '../src/stateManagement/segmentation/getSegmentation';
import { addSegmentations } from '../src/stateManagement/segmentation/addSegmentations';
import { addRepresentationData } from '../src/stateManagement/segmentation/internalAddRepresentationData';
import { removeSegmentation } from '../src/stateManagement/segmentation/removeSegmentation';
import { triggerSegmentationDataModified } from '../src/stateManagement/segmentation/events/triggerSegmentationDataModified';
import { updateSegmentations } from '../src/stateManagement/segmentation/updateSegmentations';
import { segmentationId, setup, volume } from './labelmapEditSetup';

const original = getConfig();
const mask = () => getSegmentation(segmentationId);
const read = () => generatedSurfaceFor(mask(), {});
const stored = () => mask().representationData.Surface;
const replace = (type, data) =>
  addRepresentationData({ segmentationId, type, data });
let compute;
let pixels;

function mesh(id) {
  geometryLoader.createAndCacheGeometry(id, {
    type: Enums.GeometryType.SURFACE,
    geometryData: {
      id,
      segmentIndex: 7,
      color: [0, 255, 0],
      frameOfReferenceUID: 'roi',
      points: [0, 0, 0, 1, 0, 0, 1, 1, 0],
      polys: [3, 0, 1, 2],
    },
  });
  return { geometryIds: new Map([[7, id]]) };
}

function converter() {
  compute = jest.fn(async () => mesh('mesh-' + compute.mock.calls.length));
  setConfig({
    ...original,
    addons: { polySeg: { init: jest.fn(), computeSurfaceData: compute } },
  });
}

beforeEach(() => {
  pixels = setup(Uint8Array.of(1, 1, 0, 0, 0, 0, 0, 0));
  converter();
});
afterEach(() => setConfig(original));

test('shares work, ignores presentation changes and retries a failed conversion', async () => {
  compute.mockRejectedValueOnce(new Error('worker failed'));
  await expect(read()).rejects.toThrow('worker failed');
  const first = read(),
    second = read();
  expect(await second).toBe(await first);
  expect(compute).toHaveBeenCalledTimes(2);
  const data = stored();
  updateSegmentations([
    {
      segmentationId,
      payload: { segments: { 7: { label: 'Left', color: [0, 0, 255] } } },
    },
  ]);
  triggerSegmentationDataModified(segmentationId, undefined, undefined, {
    voxelsUnchanged: true,
  });
  expect(await read()).toBe(data);
  expect(compute).toHaveBeenCalledTimes(2);
  cache.removeGeometryLoadObject(data.geometryIds.get(7));
  expect(await read()).not.toBe(data);
  expect(compute).toHaveBeenCalledTimes(3);
});

test('bounds cine meshes, reuses recent phases and keeps the displayed peer', async () => {
  pixels.isDynamicVolume = () => true;
  pixels.numDimensionGroups = 12;
  const actor = {};
  const peer = {
    type: Enums.ViewportType.VOLUME_3D,
    getActors: () => [{ actor }],
    getViewState: () => ({ dimensionGroupNumber: 1 }),
  };
  let phase = 2;
  const current = { getViewState: () => ({ dimensionGroupNumber: phase }) };
  const surface = async (pane) =>
    (await generatedSurfaceFor(mask(), pane)).geometryIds.get(7);
  observe(peer, {
    current: [{ segmentationId, type: 'Surface' }],
    cleanup: new Set(),
    dispose() {},
  });
  try {
    const fixed = await surface(peer);
    // The peer still draws phase 2 while waiting for phase 1 to mount.
    mountedSurfaceByActor.set(actor, { segmentationId, group: 2 });
    const keys = [];
    for (phase = 2; phase <= 12; phase++) {
      keys.push(await surface(current));
    }
    expect(cache.getGeometry(keys[0])).toBeDefined();
    expect(cache.getGeometry(keys[1])).toBeUndefined();
    expect(
      keys.filter((key) => cache.getGeometry(key)).length
    ).toBeLessThanOrEqual(3);
    expect(await surface(peer)).toBe(fixed);
    phase = 11;
    expect(await surface(current)).toBe(keys.at(-2));
    mountedSurfaceByActor.delete(actor);
    phase = 3;
    expect(await surface(current)).not.toBe(keys[1]);
    expect(cache.getGeometry(keys[0])).toBeUndefined();
    expect(cache.getGeometry(keys.at(-1))).toBeUndefined();
    expect(cache.getGeometry(keys.at(-2))).toBeDefined();
  } finally {
    unobserve(peer);
  }
});

test('evicting and reusing a geometry ID never lets a stale conversion delete its replacement', async () => {
  const first = await read();
  const id = first.geometryIds.get(7);
  cache.removeGeometryLoadObject(id);
  mesh(id);
  const replacement = cache.getGeometry(id);
  const next = await read();
  expect(next.geometryIds.get(7)).not.toBe(id);
  expect(cache.getGeometry(id)).toBe(replacement);
  expect(compute).toHaveBeenCalledTimes(2);
});

test('a late worker cannot revive an evicted source', async () => {
  const first = read();
  cache.removeVolumeLoadObject('mask');
  expect(await first).toBeUndefined();
  expect(stored()).toBeUndefined();
  expect(cache.getVolume('mask')).toBeUndefined();
});

test('an uncached geometry is discarded and retried on demand', async () => {
  compute.mockResolvedValueOnce({ geometryIds: new Map([[7, 'missing']]) });
  expect(await read()).toBeUndefined();
  expect(stored()).toBeUndefined();
  expect((await read()).geometryIds.get(7)).toBe('mesh-2');
});

test('a second viewport never mounts a shared result after it closes', async () => {
  const pane = { isDestroyed: false };
  const first = read();
  const second = generatedSurfaceFor(mask(), pane);
  pane.isDestroyed = true;
  expect(await first).toBe(stored());
  expect(await second).toBeUndefined();
  expect(compute).toHaveBeenCalledTimes(1);
});

test('retries for a remaining viewport when the original viewport closes mid-conversion', async () => {
  const pane = { isDestroyed: false };
  const first = generatedSurfaceFor(mask(), pane);
  const second = read();
  pane.isDestroyed = true;
  expect(await first).toBeUndefined();
  expect(await second).toBe(stored());
  expect(stored().geometryIds.get(7)).toBe('mesh-2');
  expect(cache.getGeometry('mesh-1')).toBeUndefined();
  expect(compute).toHaveBeenCalledTimes(2);
});

test.each(['edit', 'reuse', 'source', 'geometry', 'converter', 'import'])(
  'does not publish a late mesh after a change to %s',
  async (change) => {
    let resolve;
    const delayed = new Promise((done) => {
      resolve = done;
    });
    compute.mockReturnValueOnce(delayed);
    const first = read();
    const { isCurrent } = compute.mock.calls[0][1];
    expect(isCurrent()).toBe(true);
    if (change === 'edit') triggerSegmentationDataModified(segmentationId);
    if (change === 'reuse') {
      expect(removeSegmentation(segmentationId)).toBe(true);
      addSegmentations([
        {
          segmentationId,
          segments: { 7: {} },
          representation: {
            type: 'Labelmap',
            data: { volumeId: pixels.volumeId },
          },
        },
      ]);
    }
    if (change === 'source') {
      volume('replacement', new Uint8Array(8));
      expect(replace('Labelmap', { volumeId: 'replacement' })).toBe(true);
    }
    if (change === 'geometry') pixels.origin[0] += 3;
    if (change === 'converter') converter();
    if (change === 'import')
      expect(replace('Surface', mesh('imported'))).toBe(true);
    expect(isCurrent()).toBe(false);
    const latest = change === 'import' ? stored() : await read();
    resolve(mesh('late'));
    expect(await first).toBeUndefined();
    expect(stored()).toBe(latest);
    expect(cache.getGeometry('late')).toBeUndefined();
    expect(cache.getGeometry(latest.geometryIds.get(7))).toBeDefined();
  }
);

test('invalidates a finished conversion on source replacement without changing stored contours or an imported mesh', async () => {
  const contours = { geometryIds: ['contour'] };
  expect(replace('Contour', contours)).toBe(true);
  const before = await read();
  const replacement = volume('second', new Uint8Array(8));
  expect(replace('Labelmap', { volumeId: replacement.volumeId })).toBe(true);
  expect(stored()).toBeUndefined();
  expect(cache.getGeometry(before.geometryIds.get(7))).toBeUndefined();
  expect(await read()).not.toBe(before);
  const imported = mesh('supplied');
  const original = cache.getGeometry('supplied');
  expect(replace('Surface', imported)).toBe(true);
  triggerSegmentationDataModified(segmentationId);
  expect(usesGeneratedSurface(mask())).toBe(false);
  expect(stored()).toBe(imported);
  expect(mask().representationData.Contour).toBe(contours);
  expect(cache.getGeometry('supplied')).toBe(original);
  expect(cache.getVolume('mask')).toBe(pixels);
  expect(cache.getVolume('second')).toBe(replacement);
});

describe('contours of a 4D series', () => {
  const contour = (dimensionGroupNumber) =>
    annotation.state.addAnnotation({
      metadata: {
        toolName: 'PlanarFreehandContourSegmentationTool',
        FrameOfReferenceUID: 'roi',
        dimensionGroupNumber,
      },
      data: {
        segmentation: { segmentationId: 'rt', segmentIndex: 7 },
        handles: { points: [] },
        contour: { closed: true, polyline: [] },
      },
    });
  const pane = (phase) => ({
    getViewReference: () => ({ dimensionGroupNumber: phase }),
  });
  const surface = async (viewport) =>
    (
      await generatedSurfaceFor(getSegmentation('rt'), viewport)
    )?.geometryIds.get(7);
  const add = (source) =>
    addSegmentations([
      {
        segmentationId: 'rt',
        segments: { 7: {} },
        source: { FrameOfReferenceUID: 'roi', ...source },
        representation: { type: 'Contour', data: {} },
      },
    ]);
  const phases = () =>
    compute.mock.calls.map(([, options]) => options.dimensionGroupNumber);
  afterEach(() => {
    annotation.state.removeAllAnnotations();
    removeSegmentation('rt');
  });

  test('give each phase its surface, once', async () => {
    add();
    contour(1);
    contour(2);
    const [a, b] = [1, 2].map(pane);
    const [first, second] = [await surface(a), await surface(b)];
    expect(first).not.toBe(second);
    expect(await surface(pane(1))).toBe(first);
    expect(phases()).toEqual([1, 2]);
    // No phase stands in for the whole segmentation.
    expect(getSegmentation('rt').representationData.Surface).toBeUndefined();
    // A new contour outdates the surface of its phase only.
    contour(2);
    expect(await surface(a)).toBe(first);
    expect(await surface(b)).not.toBe(second);
    expect(phases()).toEqual([1, 2, 2]);
    expect(cache.getGeometry(second)).toBeUndefined();
  });

  test('that belong to every phase give one surface of the segmentation', async () => {
    add();
    contour(undefined);
    const first = await surface(pane(1));
    expect(await surface(pane(2))).toBe(first);
    expect(phases()).toEqual([undefined]);
    expect(
      getSegmentation('rt').representationData.Surface.geometryIds.get(7)
    ).toBe(first);
  });

  test('of a segmentation of one phase give that phase in every pane', async () => {
    add({ dimensionGroupNumber: 2 });
    contour(2);
    const first = await surface(pane(1));
    expect(await surface(pane(2))).toBe(first);
    expect(phases()).toEqual([2]);
  });
});
