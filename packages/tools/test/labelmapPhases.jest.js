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

beforeAll(() => metaData.addProvider(provider, 100000));
afterAll(() => metaData.removeProvider(provider));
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
