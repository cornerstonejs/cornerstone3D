import { metaData } from '@cornerstonejs/core';
import { projectPrompts } from './projectPrompts';
import { predictedVoxels } from './predictedVoxels';

const plane = {
  origin: [0, 0, 0],
  downVector: [0, 1, 0],
  rightVector: [1, 0, 0],
} as const;
const image = (indices: number[]) => {
  const data = new Uint8ClampedArray(4 * 8 * 5);
  for (const i of indices) data[4 * i] = 255;
  return { width: 8, height: 5, data };
};

it('runs component removal and hole filling on a private mask with the decoder row stride', () => {
  const values = [9, 10, 11, 17, 19, 25, 26, 27, 31];
  const predicted = predictedVoxels(
    {} as never,
    image(values),
    plane as never,
    [8, 5, 1],
    (p) => p,
    64,
    [[1, 1, 0]],
    { maxInternalRemove: 3, fillInternalEdge: false }
  );
  expect(predicted).toEqual(new Set([9, 10, 11, 17, 18, 19, 25, 26, 27]));
});

it('projects into the mask geometry, clips out-of-bounds points and leaves box prompts intact', () => {
  const result = predictedVoxels(
    {} as never,
    image([0, 1, 2, 3, 4, 6, 8, 9, 19]),
    plane as never,
    [3, 2, 1],
    (p) => [p[0] - 1, p[1], 0],
    64,
    [],
    { maxInternalRemove: 3, fillInternalEdge: true }
  );
  expect(result).toEqual(new Set([0, 1, 2, 3]));
});

it('projects onto the next stack image’s plane, without moving the original or waiting for its render', () => {
  const reference = {
    cameraFocalPoint: [0, 0, 7],
    viewPlaneNormal: [0, 0, 1],
    sliceIndex: 3,
  };
  const record = {
    metadata: { referencedImageId: 'old' },
    data: {
      handles: {
        points: [
          [1, 2, 3],
          [4, 5, 3],
        ],
      },
    },
  };
  const provider = (type: string, id: string) =>
    type === 'imagePlaneModule' && id === 'next'
      ? {
          rowCosines: [1, 0, 0],
          columnCosines: [0, 0, 1],
          imagePositionPatient: [0, 9, 0],
        }
      : undefined;
  metaData.addProvider(provider, 10000);
  try {
    const [stack] = projectPrompts(
      [record as never],
      reference as never,
      'next'
    );
    expect(stack.data.handles.points).toEqual([
      [1, 9, 3],
      [4, 9, 3],
    ]);
    expect(stack.metadata.referencedImageId).toBe('next');
    const [volume] = projectPrompts(
      [
        {
          ...record,
          metadata: {
            ...record.metadata,
            referencedImageId: 'old',
            referencedImageURI: 'old',
          },
        } as never,
      ],
      reference as never
    );
    expect(volume.metadata.referencedImageId).toBeUndefined();
    expect(volume.metadata.referencedImageURI).toBeUndefined();
    expect(volume.data.handles.points).toEqual([
      [1, 2, 7],
      [4, 5, 7],
    ]);
    expect(record.data.handles.points).toEqual([
      [1, 2, 3],
      [4, 5, 3],
    ]);
  } finally {
    metaData.removeProvider(provider);
  }
});
