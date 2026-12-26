import { cache, volumeLoader } from '@cornerstonejs/core';
import { segmentation } from '../src';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';
import {
  changed,
  closeScene,
  history,
  lastRefusal,
  openScene,
  pane,
  segment,
  segmentationId,
} from './labelmapScene';

// A mask can lack an image for a while, as when an application still loads it.
// A calculation that runs meanwhile must notice each write into an image that is
// there, and each mark that arrives with a missing one.

afterEach(closeScene);

/** Segment 1 is on layer A and segment 2 on layer B. Both have three slices. */
const open = () =>
  openScene({
    slices: 3,
    layers: { A: undefined, B: undefined },
    segments: { 1: ['A', 1], 2: ['B', 1] },
  });
/** Takes an image out of the cache. The result puts it back. */
function remove(id) {
  const image = cache.getImage(id);
  cache.removeImageLoadObject(id, { force: true });
  return () => cache.putImageSync(id, image);
}
/** The voxels of a mask image. An application can write into them. */
const pixels = (id) => cache.getImage(id).voxelManager.getScalarData();

/** Segment 1 gets voxel 3 of slice 0, and `meanwhile` runs before the answer. */
async function calculate(meanwhile, options) {
  let answer;
  const waits = new Promise((resolve) => (answer = resolve));
  const result = segmentation.modifySegment(
    segment(1),
    'add',
    async ({ mask }) => {
      await waits;
      mask[3] = 1;
      return mask;
    },
    options
  );
  await Promise.resolve();
  meanwhile();
  answer();
  return result;
}
function expectRefused(result) {
  expect(result).toBe(false);
  expect(lastRefusal()).toBe('changedWhileRunning');
  expect(pixels('A:1:0')[3]).toBe(0);
  expect(changed).not.toHaveBeenCalled();
  expect(history.canUndo).toBe(false);
}

const PLACES = [
  ['another layer', 'B'],
  ['the same layer', 'A'],
];
describe.each([
  ['stored at once', () => undefined],
  ['a proposal', () => ({ preview: true, viewport: pane() })],
])('a result that is %s', (_name, options) => {
  function expectStored(result) {
    expect(result).toBe(true);
    segmentation.getPreview(pane())?.accept();
    expect(pixels('A:1:0')[3]).toBe(1);
  }

  it.each(PLACES)(
    'is refused after a write into an image of %s, which misses another one',
    async (_place, layer) => {
      open();
      remove(`${layer}:1:1`);
      // On the place of the mark, and somewhere else.
      const write = () => {
        pixels(`${layer}:1:2`)[9] = 1;
        if (layer === 'B') pixels('B:1:0')[3] = 1;
      };
      expectRefused(await calculate(write, options()));
      expect(pixels(`${layer}:1:2`)[9]).toBe(1);
      if (layer === 'B') expect(pixels('B:1:0')[3]).toBe(1);
    }
  );

  it.each(PLACES)(
    'is refused after the missing image of %s has arrived with a mark',
    async (_place, layer) => {
      open();
      const arrive = remove(`${layer}:1:1`);
      expectRefused(
        await calculate(() => {
          arrive();
          pixels(`${layer}:1:1`)[3] = 1;
        }, options())
      );
      expect(pixels(`${layer}:1:1`)[3]).toBe(1);
      // Nothing is missing any more, so the same calculation is stored now.
      expect(await calculate(() => {}, options())).toBe(true);
    }
  );

  it.each(PLACES)(
    'is stored after the missing image of %s has arrived without a mark',
    async (_place, layer) => {
      open();
      expectStored(await calculate(remove(`${layer}:1:1`), options()));
    }
  );

  it.each(PLACES)(
    'is stored when nobody touches %s, which misses an image',
    async (_place, layer) => {
      open();
      remove(`${layer}:1:1`);
      pixels('B:1:0')[7] = 1;
      expectStored(await calculate(() => {}, options()));
      expect(pixels('B:1:0')[7]).toBe(1);
      expect(cache.getImage(`${layer}:1:1`)).toBeUndefined();
    }
  );
});

describe('two images of a mask that share their voxels', () => {
  it.each([
    ['at once', () => undefined],
    ['as a proposal', () => ({ preview: true, viewport: pane() })],
  ])('refuse a result %s when one gets its own', async (_name, options) => {
    openScene({
      slices: 3,
      layers: { A: undefined, B: undefined, C: undefined },
      segments: { 1: ['A', 1], 2: ['B', 1], 3: ['C', 1] },
    });
    const [first, second] = ['B:1:0', 'C:1:0'].map((id) => cache.getImage(id));
    const own = first.voxelManager;
    first.voxelManager = second.voxelManager;
    // The layer of the first one also misses an image.
    remove('B:1:1');
    expectRefused(
      await calculate(() => {
        own.setAtIndex(3, 1);
        second.voxelManager = own;
      }, options())
    );
    expect(pixels('C:1:0')[3]).toBe(1);
  });
});

describe.each([
  ['first', 0, 2],
  ['last', 2, 0],
])(
  'a layer that is given as a volume and misses its %s image',
  (_n, gone, z) => {
    it('refuses a result after a write into another image', async () => {
      open();
      const { labelmaps } =
        masks.getSegmentation(segmentationId).representationData.Labelmap;
      const { imageIds } = labelmaps.B;
      volumeLoader.createAndCacheVolumeFromImagesSync('b', imageIds);
      // The volume names the images, and the layer names only the volume.
      labelmaps.B = { labelmapId: 'B', storageKind: 'volume', volumeId: 'b' };
      remove(imageIds[gone]);
      expectRefused(await calculate(() => (pixels(`B:1:${z}`)[9] = 1)));
    });
  }
);
