import {
  cache,
  Enums as coreEnums,
  imageLoader,
  volumeLoader,
} from '@cornerstonejs/core';
import { segmentation } from '../src';
import { resetDisplay } from '../src/display';
import { defaultSegmentationStateManager as masks } from '../src/stateManagement/segmentation/SegmentationStateManager';
import { getSegmentIndexAtLabelmapBorder } from '../src/utilities/segmentation/getSegmentIndexAtLabelmapBorder';

// The edge of the image is no border between two segments. The cases come from
// the contributor pull request #3120. World, canvas and index are the same here.
const SIZE = 20;
const segmentationId = 'edge';
const grid = {
  spacing: [1, 1, 1],
  origin: [0, 0, 0],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
};
const viewport = {
  id: 'pane',
  type: 'planar',
  getFrameOfReferenceUID: () => 'frame',
  getCurrentImageId: () => 'source',
  getViewReference: () => ({ FrameOfReferenceUID: 'frame' }),
  getDisplaySets: () => [],
  worldToCanvas: ([x, y]) => [x, y],
  canvasToWorld: ([x, y]) => [x, y, 0],
};

const image = (voxelRepresentation) => {
  imageLoader.createAndCacheLocalImage('mask', {
    ...grid,
    dimensions: [SIZE, SIZE],
    spacing: [1, 1],
    scalarData: new Uint8Array(SIZE * SIZE),
    referencedImageId: 'source',
    frameOfReferenceUID: 'frame',
    voxelRepresentation,
  });
  return {
    data: { imageIds: ['mask'], referencedImageIds: ['source'] },
    pixels: cache.getImage('mask').voxelManager,
  };
};
const kinds = {
  image: () => image(),
  'run-length image': () => image(coreEnums.VoxelManagerEnum.RLE),
  volume: () => {
    const { volumeId, voxelManager } = volumeLoader.createLocalVolume('mask', {
      ...grid,
      dimensions: [SIZE, SIZE, 1],
      scalarData: new Uint8Array(SIZE * SIZE),
      metadata: { Modality: 'SEG', FrameOfReferenceUID: 'frame' },
    });
    return { data: { volumeId }, pixels: voxelManager };
  },
};

function open(kind, isPainted) {
  const { data, pixels } = kinds[kind]();
  for (let j = 0; j < SIZE; j++)
    for (let i = 0; i < SIZE; i++)
      if (isPainted(i, j)) pixels.setAtIJK(i, j, 0, 1);
  segmentation.addSegmentations([
    { segmentationId, representation: { type: 'Labelmap', data } },
  ]);
}
const at = (x, y, searchRadius) =>
  getSegmentIndexAtLabelmapBorder(segmentationId, [x, y, 0], {
    viewport,
    searchRadius,
  });

afterEach(() => {
  resetDisplay();
  masks.resetState();
  cache.purgeCache();
});

describe.each(Object.keys(kinds))('the border of a mask on a %s', (kind) => {
  it.each([1, 5])(
    'is nowhere in a segment that fills the image, radius %i',
    (radius) => {
      open(kind, () => true);
      const middle = SIZE / 2;
      const last = SIZE - 1;

      for (const [x, y] of [
        [0, middle],
        [last, middle],
        [middle, 0],
        [middle, last],
        [0, 0],
        [last, 0],
        [0, last],
        [last, last],
      ])
        expect([x, y, at(x, y, radius)]).toEqual([x, y, undefined]);
    }
  );

  it('is found at the image edge where the segment meets unpainted pixels', () => {
    open(kind, (i) => i <= 9);

    expect(at(0, 5, 1)).toBeUndefined();
    expect(at(5, 0, 1)).toBeUndefined();
    expect(at(9, 0, 1)).toBe(1);
    expect(at(9, SIZE - 1, 1)).toBe(1);
    expect(at(5, 0, 5)).toBe(1);
  });

  it('is searched within the radius and not in the rows on the other side', () => {
    open(kind, (_i, j) => j <= 9);

    expect(at(10, 2, 3)).toBeUndefined();
    expect(at(10, 8, 3)).toBe(1);
  });

  it('is searched in whole pixels, and at least in the pixels next to the point', () => {
    open(kind, (i, j) => i >= 5 && i <= 14 && j >= 5 && j <= 14);

    expect(at(13, 10, 2.5)).toBe(1);
    expect(at(12, 10, 2.5)).toBeUndefined();
    expect(at(14, 10, 0.5)).toBe(1);
    expect(at(13, 10, 0.5)).toBeUndefined();
  });

  it('is not found from a point outside the image', () => {
    open(kind, (i) => i >= 15);

    expect(at(-1, 5, 6)).toBeUndefined();
    expect(at(SIZE, 5, 6)).toBeUndefined();
  });
});
