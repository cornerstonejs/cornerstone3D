import {
  cache,
  displaySetRegistry,
  imageLoader,
  metaData,
} from '@cornerstonejs/core';
import { segmentation, utilities } from '../src';
import { resetDisplay } from '../src/display';
import {
  getLabelmaps,
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
} from '../src/stateManagement/segmentation/labelmapModel';
import {
  labelmapFrameGroup,
  labelmapReferenceGroups,
} from '../src/stateManagement/segmentation/labelmapModel/labelmapFrames';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';

// Whether a mask is 4D is in the headers of its source images. A mask can be
// asked for before they arrive, and then the answer must not stay.

const { getOrCreateSegmentationVolume, getUniqueSegmentIndices } =
  utilities.segmentation;
const { convertStackToVolumeLabelmap } = segmentation.helpers;
const SLICES = 3;
const PHASES = [1, 2, 3, 4];

/** What the provider knows about a source image. */
let known;
let asked = 0;
const plane = (z) => ({
  imagePositionPatient: [0, 0, Number(z)],
  imageOrientationPatient: [1, 0, 0, 0, 1, 0],
  pixelSpacing: [1, 1],
  rows: 2,
  columns: 2,
  frameOfReferenceUID: 'frame',
});
function provider(type, imageId) {
  const [name, phase, z] = String(imageId).split(':');
  if (name === 'mask' && type === 'generalSeriesModule')
    return { modality: 'SEG', seriesInstanceUID: 'mask' };
  if (name !== 'pet') return;
  asked++;
  const { position, tag, header } = known(Number(phase), Number(z));
  if (type === 'imagePlaneModule' && position)
    return plane(position === true ? z : position);
  if (type === 'TemporalPositionIdentifier' && tag) return Number(phase);
  if (type === 'instance' && header) return { SOPInstanceUID: imageId };
}
const all = () => ({ position: true, tag: true });

/** A gated NM object says the time slot and the slice of each frame itself. */
let slots;
const frameId = (frame) => `nm:object?frame=${frame}`;
function gated(type, imageId) {
  if (!String(imageId).startsWith('nm:object')) return;
  const frame = Number(/frame=(\d+)/.exec(imageId)[1]) - 1;
  const [TimeSlotVector, SliceVector] = [0, 1].map((n) =>
    slots.map((slot) => slot[n])
  );
  if (type === 'instance')
    return { NumberOfFrames: slots.length, TimeSlotVector, SliceVector };
  if (type === 'imagePlaneModule') return plane(SliceVector[frame]);
}
const none = () => ({});

const idsOf = (name, phases = PHASES, slices = SLICES) =>
  phases.flatMap((phase) =>
    Array.from({ length: slices }, (_, z) => `${name}:${phase}:${z}`)
  );

/** Every image of phase `n` is filled with segment `n`. */
function addMask({ phases = PHASES, slices, z = (value) => value } = {}) {
  const imageIds = idsOf('mask', phases, slices);
  for (const imageId of imageIds) {
    const [, phase, slice] = imageId.split(':');
    imageLoader.createAndCacheLocalImage(imageId, {
      dimensions: [2, 2],
      spacing: [1, 1],
      origin: [0, 0, z(Number(slice))],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      frameOfReferenceUID: 'frame',
      scalarData: new Uint8Array(4).fill(Number(phase)),
      referencedImageId: imageId.replace('mask', 'pet'),
    });
  }
  segmentation.addSegmentations([
    {
      segmentationId: 'seg',
      segments: Object.fromEntries(phases.map((phase) => [phase, {}])),
      representation: {
        type: 'Labelmap',
        data: { imageIds, referencedImageIds: idsOf('pet', phases, slices) },
      },
    },
  ]);
  return layer();
}
const mask = () => masks.getSegmentation('seg');
const layer = () => getLabelmaps(mask())[0];

beforeAll(() => {
  metaData.addProvider(provider, 100000);
  metaData.addProvider(gated, 100000);
});
afterAll(() => {
  metaData.removeProvider(provider);
  metaData.removeProvider(gated);
});
beforeEach(() => (known = all));
afterEach(() => {
  resetDisplay();
  masks.resetState();
  displaySetRegistry.remove('pet');
  cache.purgeCache();
});

const asks = {
  getUniqueSegmentIndices: () => getUniqueSegmentIndices('seg'),
  getOrCreateSegmentationVolume: () => getOrCreateSegmentationVolume('seg'),
  labelmapReferenceGroups: () => labelmapReferenceGroups(layer()),
  getOrCreateDynamicLabelmapVolume: () =>
    getOrCreateDynamicLabelmapVolume(mask()),
  getOrCreateLabelmapVolume: () => getOrCreateLabelmapVolume(layer()),
  convertStackToVolumeLabelmap: () =>
    convertStackToVolumeLabelmap({ segmentationId: 'seg' }),
};
const early = {
  'no header': none,
  'positions only': () => ({ position: true }),
  'headers of the first phase': (phase) => (phase === 1 ? all() : {}),
  'headers of the first slices': (_, z) => (z === 0 ? all() : {}),
  'phases of the first slices': (_, z) => ({ position: true, tag: z === 0 }),
};

describe.each(Object.keys(early))('a 4D mask asked for with %s', (state) => {
  it.each(Object.keys(asks))('by %s is 4D afterwards', async (ask) => {
    known = early[state];
    addMask();
    const before = await asks[ask]();
    // Nothing that is made too early may hold the slices of every phase.
    if (ask === 'convertStackToVolumeLabelmap') expect(before).toBe(false);
    if (ask === 'getUniqueSegmentIndices') expect(before).toEqual(PHASES);
    expect(cache.getVolumes()).toEqual([]);

    known = all;
    // First, while no volume can tell the phases.
    expect(labelmapReferenceGroups(layer())).toHaveLength(PHASES.length);
    expect(getUniqueSegmentIndices('seg')).toEqual([1]);
    expect(labelmapFrameGroup(layer(), 'pet:3:1')).toBe(3);
    expect(await asks.convertStackToVolumeLabelmap()).toBe(true);
    const volume = getOrCreateSegmentationVolume('seg');
    expect(volume.dimensions).toEqual([2, 2, SLICES]);
    expect(volume.numDimensionGroups).toBe(PHASES.length);
    expect(cache.getVolumes()).toEqual([volume]);
  });
});

it('is found as the headers arrive one by one', () => {
  const arrived = new Set();
  known = (phase, z) => (arrived.has(`pet:${phase}:${z}`) ? all() : {});
  addMask();
  const found = [];
  for (const id of idsOf('pet').reverse()) {
    found.push(!!getOrCreateDynamicLabelmapVolume(mask()));
    arrived.add(id);
  }
  expect(found).toEqual(found.map(() => false));
  expect(getOrCreateDynamicLabelmapVolume(mask())).toBeDefined();
});

describe('the cost of asking again', () => {
  const cost = () => {
    asked = 0;
    getOrCreateDynamicLabelmapVolume(mask());
    labelmapReferenceGroups(layer());
    return asked;
  };

  it.each([
    ['a 3D mask', { phases: [1], slices: 200 }, all],
    [
      'images without a position or a phase',
      { phases: [1], slices: 200 },
      () => ({ header: true }),
    ],
    [
      'images at one position that are no phases',
      { slices: 50 },
      () => ({ header: true, position: true }),
    ],
  ])('is nothing for %s with known headers', (_, options, state) => {
    known = state;
    addMask(options);
    cost();
    expect(cost()).toBe(0);
  });

  it.each([
    ['no header', none],
    ['positions only', () => ({ position: true })],
  ])('does not grow with the number of images for %s', (_, state) => {
    known = state;
    addMask({ slices: 5 });
    cost();
    const few = cost();
    masks.resetState();
    cache.purgeCache();
    addMask({ slices: 50 });
    cost();
    expect(cost()).toBe(few);
  });

  it('is nothing for phases that are no regular grid', () => {
    known = (_, z) => ({ position: z * z + 1, tag: true });
    addMask({ slices: 50, z: (value) => value * value + 1 });
    expect(getOrCreateDynamicLabelmapVolume(mask())).toBeUndefined();
    expect(labelmapReferenceGroups(layer())).toHaveLength(PHASES.length);
    displaySetRegistry.add('pet', { imageIds: idsOf('pet', PHASES, 50) });
    cost();
    expect(cost()).toBe(0);
  });
});

it('still converts images at one position that are no phases', async () => {
  known = () => ({ header: true, position: true });
  addMask();
  expect(await asks.convertStackToVolumeLabelmap()).toBe(true);
});

it('converts a 3D mask before any header arrives', async () => {
  known = none;
  addMask({ phases: [1] });
  expect(await asks.convertStackToVolumeLabelmap()).toBe(true);
  expect(getOrCreateSegmentationVolume('seg').dimensions).toEqual([
    2,
    2,
    SLICES,
  ]);
});

describe('a mask of phases 2 and 4', () => {
  const groups = () =>
    ['pet:2:0', 'pet:4:0'].map((id) => labelmapFrameGroup(layer(), id));

  it.each([[false], [true]])(
    'takes the numbers of its series when that is registered (volume before: %s)',
    (made) => {
      addMask({ phases: [2, 4] });
      const volume = made && getOrCreateDynamicLabelmapVolume(mask());
      expect(groups()).toEqual([1, 2]);
      if (made) volume.dimensionGroupNumber = 2;

      displaySetRegistry.add('pet', { imageIds: idsOf('pet') });

      expect(groups()).toEqual([2, 4]);
      const now = getOrCreateDynamicLabelmapVolume(mask());
      expect(groups()).toEqual([2, 4]);
      expect(now.numDimensionGroups).toBe(PHASES.length);
      if (!made) return;
      // The same volume, which shows the same images as before.
      expect(now).toBe(volume);
      expect(now.dimensionGroupNumber).toBe(4);
      expect(now.voxelManager.getAtIndex(0)).toBe(4);
      expect(now.getDimensionGroupImageIds(2)).toEqual(idsOf('mask', [2]));
      expect(now.getDimensionGroupImageIds(1)).toEqual([]);
    }
  );

  it('grows by a phase that the layer gets', () => {
    displaySetRegistry.add('pet', { imageIds: idsOf('pet') });
    addMask();
    const own = layer();
    own.imageIds = idsOf('mask', [2, 4]);
    own.referencedImageIds = idsOf('pet', [2, 4]);
    const volume = getOrCreateDynamicLabelmapVolume(mask());
    expect(volume.getDimensionGroupImageIds(3)).toEqual([]);
    own.imageIds = idsOf('mask', [2, 3, 4]);
    own.referencedImageIds = idsOf('pet', [2, 3, 4]);
    expect(getOrCreateDynamicLabelmapVolume(mask())).toBe(volume);
    expect(volume.getDimensionGroupImageIds(3)).toEqual(idsOf('mask', [3]));
    // Another image for the same source image.
    own.imageIds[3] = 'mask:1:0';
    getOrCreateDynamicLabelmapVolume(mask());
    expect(volume.getDimensionGroupImageIds(3)).toEqual([
      'mask:1:0',
      'mask:3:1',
      'mask:3:2',
    ]);
  });
});

describe('a mask with other slices in each phase', () => {
  /** `frames` of the object have a mask image, filled with their number. */
  function addGatedMask(frames) {
    const imageIds = frames.map((frame) => `mask:gated:${frame}`);
    frames.forEach((frame, n) =>
      imageLoader.createAndCacheLocalImage(imageIds[n], {
        dimensions: [2, 2],
        spacing: [1, 1],
        origin: [0, 0, slots[frame - 1][1]],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        frameOfReferenceUID: 'frame',
        scalarData: new Uint8Array(4).fill(frame),
        referencedImageId: frameId(frame),
      })
    );
    segmentation.addSegmentations([
      {
        segmentationId: 'seg',
        segments: { 1: {} },
        representation: {
          type: 'Labelmap',
          data: { imageIds, referencedImageIds: frames.map(frameId) },
        },
      },
    ]);
    return getOrCreateSegmentationVolume('seg');
  }
  const label = (volume, group, z) =>
    volume.voxelManager.getAtIndexAndDimensionGroup(4 * z, group) || 0;

  it('lies on the slices that a gated object names', () => {
    // Slot 2 has no frame for slice 1, and slot 3 only that one.
    slots = [
      [1, 0],
      [1, 1],
      [1, 2],
      [2, 0],
      [2, 2],
      [3, 1],
    ];
    const volume = addGatedMask([1, 2, 3, 4, 5, 6]);
    expect(volume.dimensions).toEqual([2, 2, 3]);
    expect(volume.numDimensionGroups).toBe(3);
    const seen = [1, 2, 3].map((g) =>
      [0, 1, 2].map((z) => label(volume, g, z))
    );
    // No phase shows the image of another one in a gap.
    expect(seen).toEqual([
      [1, 2, 3],
      [4, 0, 5],
      [0, 6, 0],
    ]);
    expect(labelmapFrameGroup(layer(), frameId(5))).toBe(2);
    expect(labelmapReferenceGroups(layer()).map((ids) => ids.length)).toEqual([
      3, 2, 1,
    ]);
  });

  it('keeps the numbers of the phases that it covers', () => {
    slots = [
      [1, 0],
      [1, 1],
      [2, 0],
      [2, 1],
      [3, 0],
      [3, 1],
    ];
    const volume = addGatedMask([3, 4, 6]);
    expect(labelmapFrameGroup(layer(), frameId(3))).toBe(2);
    expect(labelmapFrameGroup(layer(), frameId(6))).toBe(3);
    expect(volume.getDimensionGroupImageIds(1)).toEqual([]);
    expect([0, 1].map((z) => label(volume, 3, z))).toEqual([0, 6]);
  });

  it('is told by the series when its own images do not say so', () => {
    displaySetRegistry.add('pet', { imageIds: idsOf('pet') });
    addMask();
    const own = layer();
    // As many images in both phases, but on different slices.
    own.imageIds = ['mask:2:0', 'mask:2:1', 'mask:4:1', 'mask:4:2'];
    own.referencedImageIds = own.imageIds.map((id) =>
      id.replace('mask', 'pet')
    );
    const volume = getOrCreateSegmentationVolume('seg');
    expect(volume.dimensions).toEqual([2, 2, 3]);
    expect(volume.getDimensionGroupSliceImageIds(2)).toEqual([
      'mask:2:0',
      'mask:2:1',
      undefined,
    ]);
    expect(volume.getDimensionGroupSliceImageIds(4)).toEqual([
      undefined,
      'mask:4:1',
      'mask:4:2',
    ]);
  });

  it('has a 3D source volume for the images of one phase only', () => {
    const { getOrCreateImageVolume } = utilities;
    const seriesOf = (type) =>
      ({
        generalSeriesModule: { modality: 'PT', seriesInstanceUID: 'series' },
        imagePixelModule: {
          photometricInterpretation: 'MONOCHROME2',
          bitsAllocated: 16,
          bitsStored: 16,
          pixelRepresentation: 0,
        },
      })[type];
    metaData.addProvider(seriesOf, 20000);
    slots = [
      [1, 0],
      [1, 1],
      [2, 0],
      [2, 1],
    ];

    expect(getOrCreateImageVolume(idsOf('pet'))).toBeUndefined();
    expect(getOrCreateImageVolume([1, 2, 3, 4].map(frameId))).toBeUndefined();
    expect(getOrCreateImageVolume(idsOf('pet', [2])).dimensions).toEqual([
      2,
      2,
      SLICES,
    ]);
    expect(getOrCreateImageVolume([3, 4].map(frameId)).dimensions).toEqual([
      2, 2, 2,
    ]);
    metaData.removeProvider(seriesOf);
  });

  it('belongs to every phase when it has one image for each slice', () => {
    displaySetRegistry.add('pet', { imageIds: idsOf('pet') });
    addMask({ phases: [2] });
    const volume = getOrCreateSegmentationVolume('seg');
    expect(volume.isDynamicVolume()).toBe(false);
    expect(labelmapFrameGroup(layer(), 'pet:2:0')).toBeUndefined();
  });

  it('is no volume when a phase has two images on a slice', () => {
    displaySetRegistry.add('pet', { imageIds: idsOf('pet') });
    addMask({ z: (z) => Math.min(z, 1) });
    expect(getOrCreateDynamicLabelmapVolume(mask())).toBeUndefined();
  });

  it('takes no edit of the whole mask before its phases are known', async () => {
    known = early['positions only'];
    addMask();
    const { modifySegment } = segmentation;
    const one = segmentation.get('seg').segment(1);
    expect(await modifySegment(one, 'add', ({ mask }) => mask.fill(1))).toBe(
      false
    );
    const grid = { imageIds: idsOf('pet', [1]) };
    const erase = { grid, runs: [0, 1] };
    expect(await modifySegment(one, 'remove', erase)).toBe(false);
    expect(cache.getImage('mask:1:0').voxelManager.getAtIndex(0)).toBe(1);
    // One image needs no phase.
    const first = { imageIds: ['pet:1:2'] };
    expect(
      await modifySegment(one, 'remove', { grid: first, runs: [0, 1] })
    ).toBe(true);
    known = all;
    expect(await modifySegment(one, 'remove', { grid, runs: [0, 1] })).toBe(
      true
    );
    expect(cache.getImage('mask:1:0').voxelManager.getAtIndex(0)).toBe(0);
    expect(cache.getImage('mask:2:0').voxelManager.getAtIndex(0)).toBe(2);
  });
});
