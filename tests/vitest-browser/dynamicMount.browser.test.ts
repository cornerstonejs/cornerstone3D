import { test, expect, afterEach } from 'vitest';
import {
  Enums,
  imageLoader,
  metaData,
  volumeLoader,
  cornerstoneStreamingDynamicImageVolumeLoader,
  displaySetRegistry,
  cache,
  type Types,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  createPlanarViewport,
  renderAndWait,
  type PlanarViewportContext,
} from './harness';

const scheme = 'cornerstoneStreamingDynamicImageVolume';
const { ACQUISITION, AXIAL, SAGITTAL } = Enums.OrientationAxis;
const panes: PlanarViewportContext[] = [];
const phases = new Map<string, number>();
const provider = (type: string, id: string) => {
  if (!phases.has(id)) return;
  if (type === 'TemporalPositionIdentifier') return phases.get(id);
  if (type === 'generalSeriesModule')
    return { modality: 'MR', seriesInstanceUID: id.split(':')[0] };
  if (type === 'voiLutModule')
    return { windowWidth: 256, windowCenter: 128, voiLUTFunction: 'LINEAR' };
};
afterEach(() => {
  panes.splice(0).forEach((p) => p.cleanup());
  metaData.removeProvider(provider);
  phases.clear();
});
async function pane(orientation = ACQUISITION) {
  const result = await createPlanarViewport({
    skipDisplaySets: true,
    orientation,
    width: 160,
    height: 160,
  });
  panes.push(result);
  return result.viewport;
}

function register(name: string, groups = 1, sagittal = false, plain = false) {
  const imageIds = Array.from({ length: groups * 5 }, (_, i) => {
    const phase = 1 + Math.floor(i / 5);
    const id = name + ':' + phase + ':' + (i % 5);
    phases.set(id, phase);
    const depth = 2 * (i % 5);
    imageLoader.createAndCacheLocalImage(id, {
      dimensions: [64, 64],
      spacing: [1, 1],
      origin: sagittal ? [depth, 0, 0] : [0, 0, depth],
      direction: sagittal ? [0, 1, 0, 0, 0, 1, 1, 0, 0] : undefined,
      frameOfReferenceUID: 'cineFrame',
      scalarData: new Uint8Array(4096).fill(phase * 10),
    });
    return id;
  });
  const volumeId = scheme + ':' + name;
  displaySetRegistry.add(name, {
    imageIds,
    ...(groups > 1 && !plain ? { volumeId } : {}),
  });
  return { imageIds, volumeId };
}
async function checkPhase(v: PlanarViewport, group: number) {
  await renderAndWait(v.element, v);
  const intensity = () => {
    const canvas = v.getCanvas();
    return canvas
      .getContext('2d')
      .getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data[0];
  };
  expect(v.getNumberOfSlices()).toBe(5);
  expect(v.getViewState().dimensionGroupNumber).toBe(group);
  expect(v.getViewReference().dimensionGroupNumber).toBe(group);
  await expect.poll(() => Math.abs(intensity() - group * 10)).toBeLessThan(3);
}

test.each([ACQUISITION, AXIAL])(
  'first 4D mount in %s uses the registered scheme and keeps viewport phases independent',
  async (first) => {
    const left = await pane(first);
    const right = await pane(first === AXIAL ? ACQUISITION : AXIAL);
    metaData.addProvider(provider, 10000);
    const { volumeId } = register('cine', 20);
    expect(cache.getVolume(volumeId)).toBeUndefined();
    await left.setDisplaySets({ displaySetId: 'cine' });
    const volume = cache.getVolume(volumeId) as Types.IDynamicImageVolume;
    expect(volume?.numDimensionGroups).toBe(20);
    left.setDisplaySetAppearance('cine', {
      voiRange: { lower: 0, upper: 255 },
    });
    left.setViewState({ dimensionGroupNumber: 10 });
    await checkPhase(left, 10);
    await right.setDisplaySets({ displaySetId: 'cine' });
    expect(cache.getVolume(volumeId)).toBe(volume);
    right.setDisplaySetAppearance('cine', {
      voiRange: { lower: 0, upper: 255 },
    });
    right.setViewState({ dimensionGroupNumber: 20 });
    await checkPhase(right, 20);
    await checkPhase(left, 10);
    for (const invalid of [0, 1.5, 21, NaN]) {
      expect(() =>
        left.setViewState({
          dimensionGroupNumber: invalid,
          orientation: SAGITTAL,
        })
      ).toThrow(RangeError);
      expect(() => {
        volume.dimensionGroupNumber = invalid;
      }).toThrow(RangeError);
    }
    expect(volume.dimensionGroupNumber).toBe(1);
    expect(left.getViewState().orientation).toBe(first);
    await checkPhase(left, 10);
    await checkPhase(right, 20);
  }
);

test('plain image lists keep all images and a custom dynamic loader still wins', async () => {
  const v = await pane();
  metaData.addProvider(provider, 10000);
  register('ordinary', 2, false, true);
  await v.setDisplaySets({ displaySetId: 'ordinary' });
  expect(v.getNumberOfSlices()).toBe(10);
  const { volumeId } = register('custom', 2);
  let calls = 0;
  expect(volumeLoader.getVolumeLoaderSchemes()).toContain(scheme);
  const builtIn: Parameters<typeof volumeLoader.registerVolumeLoader>[1] = (
    id,
    options
  ) =>
    cornerstoneStreamingDynamicImageVolumeLoader(id, {
      imageIds: options.imageIds as string[],
    });
  volumeLoader.registerVolumeLoader(scheme, (id, options) => {
    calls++;
    return builtIn(id, options);
  });
  try {
    await v.setDisplaySets({ displaySetId: 'custom' });
    expect(calls).toBe(1);
    expect(cache.getVolume(volumeId)?.isDynamicVolume()).toBe(true);
    expect(v.getNumberOfSlices()).toBe(5);
  } finally {
    volumeLoader.registerVolumeLoader(
      scheme,
      cornerstoneStreamingDynamicImageVolumeLoader as unknown as typeof builtIn
    );
  }
});

test('saved patient axes stay fixed while acquisition follows the next series', async () => {
  const v = await pane(AXIAL);
  metaData.addProvider(provider, 10000);
  register('axial');
  register('sagittal', 1, true);
  register('overlay');
  await v.setDisplaySets({ displaySetId: 'axial' });
  await renderAndWait(v.element, v);
  const saved = v.getViewState().orientation;
  expect(saved).toBe(AXIAL);
  expect(v.canvasToWorld([80, 80])[2]).toBeCloseTo(4);
  await v.setDisplaySets({
    displaySetId: 'axial',
    options: { orientation: AXIAL, initialImageIdIndex: 1 },
  });
  await renderAndWait(v.element, v);
  expect(v.canvasToWorld([80, 80])[2]).toBeCloseTo(2);
  expect(v.getViewState().orientation).toBe(AXIAL);
  v.setOrientation(AXIAL);
  expect(v.canvasToWorld([80, 80])[2]).toBeCloseTo(2);
  v.setOrientation(SAGITTAL);
  v.resetViewState();
  expect(v.getViewState().orientation).toBe(AXIAL);
  await v.setDisplaySets({
    displaySetId: 'sagittal',
    options: { orientation: saved },
  });
  expect(Math.abs(v.getViewReference().viewPlaneNormal[2])).toBeCloseTo(1);
  await v.setDisplaySets({
    displaySetId: 'sagittal',
    options: { orientation: ACQUISITION },
  });
  expect(Math.abs(v.getViewReference().viewPlaneNormal[0])).toBeCloseTo(1);
  expect(v.getViewState().orientation).toBe(ACQUISITION);
  await v.setDisplaySets(
    { displaySetId: 'axial', options: { orientation: SAGITTAL } },
    {
      displaySetId: 'overlay',
      options: { orientation: Enums.OrientationAxis.CORONAL },
    }
  );
  expect(v.getViewState().orientation).toBe(SAGITTAL);
  expect(Math.abs(v.getViewReference().viewPlaneNormal[0])).toBeCloseTo(1);
});
