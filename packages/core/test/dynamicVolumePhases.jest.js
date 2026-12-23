import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import cache from '../src/cache/cache';
import StreamingDynamicImageVolume from '../src/cache/classes/StreamingDynamicImageVolume';
import { Events, ImageQualityStatus } from '../src/enums';
import eventTarget from '../src/eventTarget';
import {
  registerImageLoader,
  unregisterAllImageLoaders,
} from '../src/loaders/imageLoader';
import { decimatedVolumeLoader } from '../src/loaders/decimatedVolumeLoader';
import * as volumeLoader from '../src/loaders/volumeLoader';
import { cornerstoneStreamingDynamicImageVolumeLoader } from '../src/loaders/cornerstoneStreamingDynamicImageVolumeLoader';
import * as metaData from '../src/metaData';
import { getShownVolume } from '../src/RenderingEngine/Viewports/volumeDimensionGroup';
import { isShownDataLoading } from '../src/RenderingEngine/Viewports/renderingFidelity';
import splitImageIdsBy4DTags from '../src/utilities/splitImageIdsBy4DTags';
import VoxelManager from '../src/utilities/VoxelManager';

// What a 4D volume knows of each of its phases while it loads, with the real
// split, loader, cache and request pool. The phases can miss slices, there can
// be one phase only, and a load can be cancelled, fail and start again. The image
// loader answers a request only when the test says so.

const BASE = 'nm:object?frame=1';
const SIZE = 4;
const frameOf = (imageId) => Number(/frame=(\d+)/.exec(imageId)[1]);

let object;
let requests;
let listeners;

const provider = (type, imageId) => {
  if (!String(imageId).startsWith('nm:object')) {
    return;
  }

  const { slots, slices, position, step = 1 } = object;
  const slice = slices[frameOf(imageId) - 1];

  return {
    instance: {
      NumberOfFrames: slots.length,
      TimeSlotVector: slots,
      ...(object.isNumbered !== false && { SliceVector: slices }),
    },
    imagePixelModule: {
      photometricInterpretation: 'MONOCHROME2',
      rows: SIZE,
      columns: SIZE,
      samplesPerPixel: 1,
      bitsAllocated: 16,
      bitsStored: 16,
      highBit: 15,
      pixelRepresentation: 1,
    },
    generalSeriesModule: { modality: 'NM', seriesInstanceUID: 'nm' },
    imagePlaneModule: {
      frameOfReferenceUID: 'frame',
      rows: SIZE,
      columns: SIZE,
      rowCosines: [1, 0, 0],
      columnCosines: [0, 1, 0],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      imagePositionPatient: position?.(slice) ?? [0, 0, 10 + step * slice],
      pixelSpacing: [1, 1],
      rowPixelSpacing: 1,
      columnPixelSpacing: 1,
      sliceThickness: Math.abs(step),
    },
  }[type];
};

/** Voxels of phase p on slice s hold 100 p + s. */
const valueOf = (frame) =>
  100 * object.slots[frame - 1] + object.slices[frame - 1];

function makeImage(imageId, quality) {
  const pixels = new Int16Array(SIZE * SIZE).fill(valueOf(frameOf(imageId)));

  return {
    imageId,
    imageQualityStatus: quality,
    width: SIZE,
    height: SIZE,
    rows: SIZE,
    columns: SIZE,
    numberOfComponents: 1,
    dataType: 'Int16Array',
    minPixelValue: pixels[0],
    maxPixelValue: pixels[0],
    sizeInBytes: pixels.byteLength,
    getPixelData: () => pixels,
    voxelManager: VoxelManager.createImageVoxelManager({
      width: SIZE,
      height: SIZE,
      numberOfComponents: 1,
      scalarData: pixels,
    }),
  };
}

const settle = async () => {
  for (let i = 0; i < 4; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
};

/** Answers the waiting requests of these images, in this order. */
async function answer(
  imageIds = [...requests.keys()],
  { error, quality = ImageQualityStatus.FULL_RESOLUTION } = {}
) {
  await settle();
  for (const imageId of imageIds) {
    const request = requests.get(imageId);

    requests.delete(imageId);
    if (error) {
      request?.reject(new Error(error));
    } else {
      request?.resolve(makeImage(imageId, quality));
    }
    await settle();
  }
}

function listen(type) {
  const details = [];
  const listener = (evt) => details.push(evt.detail);

  eventTarget.addEventListener(type, listener);
  listeners.push(() => eventTarget.removeEventListener(type, listener));

  return details;
}

/** An object whose phases hold these slice numbers. */
function describeObject(phases, options = {}) {
  object = {
    slots: phases.flatMap((slices, i) => slices.map(() => i + 1)),
    slices: phases.flat(),
    ...options,
  };
}

const createVolume = () =>
  volumeLoader.createAndCacheVolume('dynamic:nm', { imageIds: [BASE] });
const phasesOf = (volume) =>
  Array.from({ length: volume.numDimensionGroups }, (_, i) => i + 1);
const loadedPhases = (volume) =>
  phasesOf(volume).filter((phase) => volume.isDimensionGroupLoaded(phase));
const framesOf = (volume, phase) => volume.getDimensionGroupImageIds(phase);
const viewOf = (volume, phase) =>
  getShownVolume(volume, { dimensionGroupNumber: phase });
/** The value of each slice of a phase, as a pane on that phase samples it. */
const slicesOf = (volume, phase) =>
  Array.from({ length: volume.dimensions[2] }, (_, k) =>
    viewOf(volume, phase).voxelManager.getAtIJK(1, 1, k)
  );
/** The slices of a phase that have arrived, by the record a pane asks. */
const arrivedSlices = (volume, phase) =>
  Array.from({ length: volume.dimensions[2] }, (_, k) => k).filter(
    (k) =>
      viewOf(volume, phase).getVoxelQuality({
        region: [
          [0, SIZE - 1],
          [0, SIZE - 1],
          [k, k],
        ],
      }).missing === 0
  );

beforeEach(() => {
  requests = new Map();
  listeners = [];
  metaData.addProvider(provider, 10000);
  registerImageLoader('nm', (imageId) => ({
    promise: new Promise((resolve, reject) =>
      requests.set(imageId, { resolve, reject })
    ),
  }));
  volumeLoader.registerVolumeLoader(
    'dynamic',
    cornerstoneStreamingDynamicImageVolumeLoader
  );
});

afterEach(async () => {
  cache.purgeCache();
  await answer();
  listeners.forEach((remove) => remove());
  unregisterAllImageLoaders();
  metaData.removeProvider(provider);
});

const range = (count) => Array.from({ length: count }, (_, i) => i + 1);
const full = [1, 2, 3];
const LAYOUTS = [
  ['a short phase in the middle', [full, [1, 3], full]],
  ['a short first phase', [[2, 3], full, full]],
  ['a short last phase', [full, full, [1]]],
  [
    'a short phase that is the middle one of four',
    [range(4), range(4), [1, 2, 4], range(4)],
  ],
  ['phases that miss slices of each other', [[1, 2], [2, 3], [4]]],
  [
    'phases of one size on other slices',
    [
      [1, 2, 4],
      [1, 3, 4],
    ],
  ],
  [
    'a slice that no phase has',
    [
      [1, 2, 5],
      [1, 2],
    ],
  ],
  ['even phases', [full, full, full]],
  ['one phase', [full]],
  ['one phase of one slice', [[1]]],
];

describe.each(LAYOUTS)('a 4D volume with %s', (_name, phases) => {
  const lowest = Math.min(...phases.flat());
  const depth = Math.max(...phases.flat()) - lowest + 1;

  it('puts every image on its own slice of its own phase', async () => {
    describeObject(phases);
    const volume = await createVolume();
    expect(volume.dimensions[2]).toBe(depth);
    expect(volume.numDimensionGroups).toBe(phases.length);
    expect(volume.spacing[2]).toBeCloseTo(1);
    expect(volume.origin[2]).toBeCloseTo(10 + lowest);

    volume.load();
    await answer();

    phases.forEach((slices, i) => {
      const expected = Array.from({ length: depth }, (_, k) =>
        slices.includes(k + lowest) ? 100 * (i + 1) + k + lowest : null
      );
      expect(slicesOf(volume, i + 1)).toEqual(expected);
      expect(framesOf(volume, i + 1)).toHaveLength(slices.length);
    });
    volume.imageIds.forEach((imageId, index) => {
      const frame = frameOf(imageId);
      expect(volume.flatImageIdIndexToDimensionGroupNumber(index)).toBe(
        object.slots[frame - 1]
      );
      expect(volume.flatImageIdIndexToImageIdIndex(index)).toBe(
        object.slices[frame - 1] - lowest
      );
    });
  });

  it.each([
    ['in order', (ids) => ids],
    ['from the back', (ids) => [...ids].reverse()],
    [
      'mixed',
      (ids) =>
        [...ids].sort(
          (a, b) => ((frameOf(a) * 5) % 7) - ((frameOf(b) * 5) % 7)
        ),
    ],
  ])(
    'reports each phase once, when its last image is there (%s)',
    async (_order, orderOf) => {
      describeObject(phases);
      const volume = await createVolume();
      const events = listen(Events.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED);
      const errors = listen(Events.IMAGE_LOAD_ERROR);
      const results = [];
      volume.load((result) => results.push(result));

      const left = phases.map((slices) => slices.length);
      for (const imageId of orderOf(volume.imageIds)) {
        await answer([imageId]);
        left[object.slots[frameOf(imageId) - 1] - 1]--;
        const complete = left.flatMap((count, i) => (count ? [] : [i + 1]));

        expect(loadedPhases(volume)).toEqual(complete);
        expect(
          events.map(({ dimensionGroupNumber }) => dimensionGroupNumber).sort()
        ).toEqual(complete);
      }

      expect(errors).toEqual([]);
      expect(results).toEqual([
        expect.objectContaining({
          success: true,
          framesLoaded: volume.imageIds.length,
          framesProcessed: volume.imageIds.length,
        }),
      ]);
      expect(events.every(({ volumeId }) => volumeId === 'dynamic:nm')).toBe(
        true
      );
    }
  );

  it('records what arrived of each phase, whichever phase the volume shows', async () => {
    describeObject(phases);
    const volume = await createVolume();
    volume.load();
    // One reader asks before anything is there, the others later.
    expect(arrivedSlices(volume, 1)).toEqual([]);

    const arrived = phases.map(() => []);
    for (const imageId of [...volume.imageIds].reverse()) {
      await answer([imageId]);
      const frame = frameOf(imageId);
      const phase = object.slots[frame - 1];
      arrived[phase - 1].unshift(object.slices[frame - 1] - lowest);

      expect(arrivedSlices(volume, phase)).toEqual(arrived[phase - 1]);
      volume.dimensionGroupNumber = (phase % phases.length) + 1;
      expect(phasesOf(volume).map((n) => arrivedSlices(volume, n))).toEqual(
        arrived
      );
      // Without a phase of its own, a reader follows the volume.
      expect(volume.getVoxelQuality().missing).toBe(
        viewOf(volume, volume.dimensionGroupNumber).getVoxelQuality().missing
      );
    }
  });
});

describe('the grid of uneven phases', () => {
  it('follows slices that run against the scan axis', async () => {
    describeObject(
      [
        [1, 2, 3],
        [1, 3],
      ],
      { step: -2 }
    );
    const volume = await createVolume();
    volume.load();
    await answer();

    expect(volume.dimensions[2]).toBe(3);
    expect(volume.spacing[2]).toBeCloseTo(2);
    expect(volume.origin[2]).toBeCloseTo(4);
    expect(slicesOf(volume, 1)).toEqual([103, 102, 101]);
    expect(slicesOf(volume, 2)).toEqual([203, null, 201]);
  });

  it('keeps the tilt of the acquisition when the longest phase misses the first slice', async () => {
    const position = (slice) => [0, 3 * slice, 10 + 4 * slice];
    describeObject(
      [
        [2, 3, 5],
        [1, 2],
      ],
      { position }
    );
    const volume = await createVolume();

    expect(volume.dimensions[2]).toBe(5);
    expect(volume.spacing[2]).toBeCloseTo(5);
    [1, 5].forEach((slice) => {
      const world = volume.imageData.indexToWorld([0, 0, slice - 1]);
      position(slice).forEach((value, axis) =>
        expect(world[axis]).toBeCloseTo(value, 4)
      );
    });
  });

  it('gives every image a slice when the object does not number them', async () => {
    describeObject(
      [
        [1, 2],
        [1, 2, 3],
      ],
      { isNumbered: false }
    );
    const volume = await createVolume();
    volume.load();
    await answer();

    expect(volume.dimensions[2]).toBe(3);
    expect(slicesOf(volume, 1)).toEqual([101, 102, null]);
    expect(slicesOf(volume, 2)).toEqual([201, 202, 203]);
    expect(loadedPhases(volume)).toEqual([1, 2]);
  });

  it('is asked of the split only when the phases differ', () => {
    describeObject([full, full]);
    expect(splitImageIdsBy4DTags([BASE])).not.toHaveProperty('sliceNumbers');
    describeObject([full, [1, 3]]);
    expect(splitImageIdsBy4DTags([BASE]).sliceNumbers).toEqual([full, [1, 3]]);
    // Two detectors give every slice of a time slot twice.
    describeObject([
      [1, 1, 2, 2],
      [1, 1],
    ]);
    expect(splitImageIdsBy4DTags([BASE])).not.toHaveProperty('sliceNumbers');
  });

  it('takes the groups of an application in the order of the slices', () => {
    const groups = [['a0', 'a1', 'a2'], ['b0'], ['c0', undefined, 'c2']];
    const imageIds = groups.flat().filter(Boolean);
    const dimensions = [2, 2, 3];
    const volume = new StreamingDynamicImageVolume(
      {
        volumeId: 'own-groups',
        metadata: { FrameOfReferenceUID: 'frame' },
        dimensions,
        spacing: [1, 1, 1],
        origin: [0, 0, 0],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        dataType: 'Int16Array',
        imageIds,
        imageIdGroups: groups,
        splittingTag: 'phase',
        numberOfComponents: 1,
        voxelManager: VoxelManager.createScalarDynamicVolumeVoxelManager({
          dimensions,
          imageIdGroups: groups,
          numberOfComponents: 1,
          dataType: 'Int16Array',
        }),
      },
      { imageIds, loadStatus: { loaded: false, loading: false, callbacks: [] } }
    );

    expect(
      imageIds.map((_, i) => [
        volume.flatImageIdIndexToDimensionGroupNumber(i),
        volume.flatImageIdIndexToImageIdIndex(i),
      ])
    ).toEqual([
      [1, 0],
      [1, 1],
      [1, 2],
      [2, 0],
      [3, 0],
      [3, 2],
    ]);
    expect(volume.getDimensionGroupImageIds(3)).toEqual(['c0', 'c2']);
    expect(volume.getDimensionGroupSliceImageIds(3)).toEqual(groups[2]);
    expect(volume.getDimensionGroupSliceImageIds(4)).toEqual([]);
    expect(volume.isDimensionGroupLoaded(4)).toBe(false);
    const { voxelManager } = viewOf(volume, 3);
    expect(voxelManager.getRange()).toEqual([0, 0]);
    expect(() => voxelManager.clear()).not.toThrow();
  });

  it('is that of the longest phase when the slices have no numbers', async () => {
    describeObject([full, [1, 2]], { isNumbered: false });
    const volume = await createVolume();
    volume.load();
    await answer();

    expect(volume.dimensions[2]).toBe(3);
    expect(slicesOf(volume, 1)).toEqual([101, 102, 103]);
  });
});

describe.each([
  ['even', [full, full, full]],
  ['uneven', [full, [1, 3], full]],
  ['one', [full]],
])('a load that does not go through, with %s phases', (_name, phases) => {
  const last = phases.length;

  it('completes no phase after a cancel, and tells a phase again only when it was lost', async () => {
    describeObject(phases);
    const volume = await createVolume();
    const events = listen(Events.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED);
    const frames = framesOf(volume, last);
    volume.load();
    await answer(frames.slice(1));
    volume.cancelLoading();
    await answer();

    expect(events).toEqual([]);
    expect(loadedPhases(volume)).toEqual([]);
    expect(arrivedSlices(volume, last)).toHaveLength(frames.length - 1);

    volume.load();
    await answer();
    expect(loadedPhases(volume)).toEqual(phasesOf(volume));
    expect(events).toHaveLength(phases.length);

    volume.load();
    await answer();
    expect(events).toHaveLength(phases.length);

    cache.removeImageLoadObject(frames[0], { force: true });
    expect(loadedPhases(volume)).toEqual(phasesOf(volume).slice(0, -1));
    volume.load();
    await answer();
    expect(loadedPhases(volume)).toEqual(phasesOf(volume));
    expect(events).toHaveLength(phases.length + 1);
    expect(events[events.length - 1].dimensionGroupNumber).toBe(last);
  });

  it('completes every phase but the one of a failed image, until a retry brings it', async () => {
    describeObject(phases);
    const volume = await createVolume();
    const events = listen(Events.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED);
    const [failing] = framesOf(volume, last);
    volume.load();
    await answer([failing], { error: 'HTTP 500' });
    await answer();

    expect(volume.loadStatus).toMatchObject({ loaded: false, loading: false });
    expect(loadedPhases(volume)).toEqual(phasesOf(volume).slice(0, -1));
    expect(events).toHaveLength(phases.length - 1);
    expect(arrivedSlices(volume, last)).not.toContain(0);

    volume.load();
    await answer();
    expect(loadedPhases(volume)).toEqual(phasesOf(volume));
    expect(events).toHaveLength(phases.length);
  });

  it('does not take a reduced image for a complete phase', async () => {
    describeObject(phases);
    const volume = await createVolume();
    const events = listen(Events.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED);
    volume.load();
    await answer(framesOf(volume, last), {
      quality: ImageQualityStatus.LOSSY,
    });

    expect(loadedPhases(volume)).toEqual([]);
    expect(events).toEqual([]);
  });
});

describe('a mask over a 4D volume', () => {
  it('has the image of another phase where the one on display misses a slice', async () => {
    describeObject([full, [1, 3]]);
    const volume = await createVolume();
    volume.dimensionGroupNumber = 2;
    const mask = volumeLoader.createAndCacheDerivedLabelmapVolume(
      'dynamic:nm',
      {
        volumeId: 'mask',
      }
    );

    expect(mask.dimensions[2]).toBe(3);
    expect(mask.imageIds).toHaveLength(3);
    expect(mask.referencedImageIds.map(frameOf)).toEqual([4, 2, 5]);
    volume.dimensionGroupNumber = 1;
    expect(
      volumeLoader
        .createAndCacheDerivedLabelmapVolume('dynamic:nm', {
          volumeId: 'other',
        })
        .referencedImageIds.map(frameOf)
    ).toEqual([1, 2, 3]);
  });

  it('is refused when no phase has an image of a slice', async () => {
    describeObject([
      [1, 2, 5],
      [1, 2],
    ]);
    await createVolume();

    expect(() =>
      volumeLoader.createAndCacheDerivedLabelmapVolume('dynamic:nm', {
        volumeId: 'mask',
      })
    ).toThrow(/no dimension group has an image of slice 2/);
  });
});

describe('the pane of one phase', () => {
  it('shares one record with every reader of that phase', async () => {
    describeObject([full, full]);
    const volume = await createVolume();
    const recordOf = (phase) => viewOf(volume, phase).compositeVoxelManager;
    const [first, second] = [recordOf(1), recordOf(2)];

    expect(second).not.toBe(first);
    expect(recordOf(1)).toBe(first);
    expect(recordOf(2)).toBe(second);
    expect(volume.compositeVoxelManager).toBe(first);
  });

  it('waits for its own phase only', async () => {
    describeObject([full, [1, 3], full]);
    const volume = await createVolume();
    volume.load();
    await answer(framesOf(volume, 2));

    expect(volume.loadStatus.loading).toBe(true);
    expect(isShownDataLoading(viewOf(volume, 2))).toBe(false);
    expect(isShownDataLoading(viewOf(volume, 3))).toBe(true);
    expect(isShownDataLoading(volume)).toBe(true);
    volume.dimensionGroupNumber = 2;
    expect(isShownDataLoading(volume)).toBe(false);

    await answer();
    expect(isShownDataLoading(viewOf(volume, 3))).toBe(false);
  });

  it('loses the record of an image that leaves the cache during the load', async () => {
    describeObject([full, full]);
    const volume = await createVolume();
    volume.load();
    await answer(framesOf(volume, 2));
    expect(arrivedSlices(volume, 2)).toEqual([0, 1, 2]);

    cache.removeImageLoadObject(framesOf(volume, 2)[1], { force: true });
    expect(arrivedSlices(volume, 2)).toEqual([0, 2]);
    expect(volume.isDimensionGroupLoaded(2)).toBe(false);
  });
});

describe('a phase without the image of slice 0', () => {
  it('has the type and the length of the images that it has', () => {
    describeObject([[0, 1], [1]]);
    const ids = object.slots.map((_, i) => `nm:object?frame=${i + 1}`);
    for (const imageId of ids)
      cache.putImageSync(
        imageId,
        makeImage(imageId, ImageQualityStatus.FULL_RESOLUTION)
      );
    const manager = VoxelManager.createScalarDynamicVolumeVoxelManager({
      dimensions: [SIZE, SIZE, 2],
      // eslint-disable-next-line no-sparse-arrays
      imageIdGroups: [ids.slice(0, 2), [, ids[2]]],
      numberOfComponents: 1,
    });
    const second = manager.getDimensionGroupVoxelManager(2);
    const slice = SIZE * SIZE;

    expect(second.getConstructor()).toBe(Int16Array);
    expect(second.getScalarDataLength()).toBe(2 * slice);
    expect(second.getAtIndex(0)).toBeNull();
    expect(second.getAtIndex(slice)).toBe(201);
    const all = second.getCompleteScalarDataArray();
    expect(all).toBeInstanceOf(Int16Array);
    expect([all.length, all[0], all[slice]]).toEqual([2 * slice, 0, 201]);
    expect(second.setAtIndex(slice, 5)).toBe(true);
    expect(cache.getImage(ids[2]).voxelManager.getAtIndex(0)).toBe(5);
  });
});

describe('a 3D volume of the images of a 4D series', () => {
  const allFrames = () =>
    object.slots.map((_, i) => `nm:object?frame=${i + 1}`);
  const cacheAll = (imageIds) =>
    imageIds.forEach((imageId) =>
      cache.putImageSync(
        imageId,
        makeImage(imageId, ImageQualityStatus.FULL_RESOLUTION)
      )
    );
  const make = {
    'the streaming scheme': (imageIds) =>
      volumeLoader.createAndCacheVolume('cornerstoneStreamingImageVolume:3d', {
        imageIds,
      }),
    'the decimating loader': (imageIds) =>
      decimatedVolumeLoader('3d', { imageIds, ijkDecimation: [1, 1, 1] })
        .promise,
    'cached images': (imageIds) => {
      cacheAll(imageIds);
      return volumeLoader.createAndCacheVolumeFromImages('3d', imageIds);
    },
    'cached images at once': async (imageIds) => {
      cacheAll(imageIds);
      return volumeLoader.createAndCacheVolumeFromImagesSync('3d', imageIds);
    },
  };

  it('is refused before the loader leaves out every second image', async () => {
    describeObject([
      [0, 1, 2],
      [0, 1, 2],
    ]);

    await expect(
      decimatedVolumeLoader('3d', {
        imageIds: allFrames(),
        ijkDecimation: [1, 1, 2],
      }).promise
    ).rejects.toThrow('are 2 dimension groups of a 4D series');
  });

  it.each(Object.keys(make))(
    'is refused with several phases, and holds one: %s',
    async (name) => {
      describeObject([
        [0, 1, 2],
        [0, 1, 2],
      ]);
      const imageIds = allFrames();

      await expect(make[name](imageIds)).rejects.toThrow(
        'its 6 images are 2 dimension groups of a 4D series (TimeSlotVector)'
      );
      expect(cache.getVolumes()).toEqual([]);
      cache.purgeCache();

      const volume = await make[name](imageIds.slice(3));
      expect(volume.dimensions).toEqual([SIZE, SIZE, 3]);
      expect(volume.spacing).toEqual([1, 1, 1]);
      expect(volume.isDynamicVolume()).toBe(false);
      expect(volume.imageIds).toEqual(imageIds.slice(3));
    }
  );
});
