import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import { getLabelmapLayerImageId } from './matchingFrames';

describe('mask frame identity', () => {
  const sourceLayer: LabelmapLayer = {
    labelmapId: 'src',
    storageKind: 'stack',
    imageIds: ['a', 'b', 'c'],
    referencedImageIds: ['ct1', 'ct2', 'ct3'],
  };
  const sparse: LabelmapLayer = {
    labelmapId: 'sparse',
    storageKind: 'stack',
    imageIds: ['z', 'x'],
    referencedImageIds: ['ct3', 'ct1'],
  };
  it('maps siblings by reference across sparse, reordered layers', () => {
    expect(getLabelmapLayerImageId(sparse, { imageId: 'a', sourceLayer })).toBe(
      'x'
    );
    expect(getLabelmapLayerImageId(sparse, { imageId: 'c', sourceLayer })).toBe(
      'z'
    );
    expect(getLabelmapLayerImageId(sparse, { imageId: 'ct3' })).toBe('z');
  });
  it('refuses missing and ambiguous matches instead of guessing a slice', () => {
    expect(
      getLabelmapLayerImageId(sparse, { imageId: 'b', sourceLayer })
    ).toBeUndefined();
    expect(getLabelmapLayerImageId(sparse, { imageId: 'pet' })).toBeUndefined();
    expect(getLabelmapLayerImageId(sparse)).toBeUndefined();
    expect(
      getLabelmapLayerImageId(
        { ...sparse, referencedImageIds: ['ct1', 'ct1'] },
        { imageId: 'ct1' }
      )
    ).toBeUndefined();
    expect(getLabelmapLayerImageId(sparse, { imageId: 'x' })).toBe('x');
  });
});
