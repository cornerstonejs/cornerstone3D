import { describe, it, expect, afterEach } from '@jest/globals';
import cache from '../src/cache/cache';
import VoxelManager from '../src/utilities/VoxelManager';

const width = 5;
const height = 4;
const depth = 3;
const gridLength = width * height * depth;
const groupCount = 24;

/** The images that a test put in the cache, which `afterEach` removes. */
const cachedImageIds = [];

/** The image ids of each dimension group of a test volume, one per slice. */
function imageIdGroupsOf(name) {
  return Array.from({ length: groupCount }, (_, group) =>
    Array.from({ length: depth }, (_, k) => `${name}:${group + 1}:${k}`)
  );
}

/** The value at an index of a slice of a dimension group. */
function valueOf(group, k, index) {
  return group * 1000 + k * 100 + index;
}

/**
 * Puts the images of one dimension group (1-based) in the cache, as its
 * frames arrive. A voxel holds `components` values.
 */
function putGroup(imageIdGroups, group, components = 1) {
  imageIdGroups[group - 1].forEach((imageId, k) => {
    const scalarData = Float32Array.from(
      { length: width * height * components },
      (_, index) => valueOf(group, k, index)
    );

    cache.putImageSync(imageId, {
      imageId,
      width,
      height,
      voxelManager: VoxelManager.createImageVoxelManager({
        width,
        height,
        scalarData,
        numberOfComponents: components,
      }),
      getPixelData: () => scalarData,
      sizeInBytes: scalarData.byteLength,
    });
    cachedImageIds.push(imageId);
  });
}

describe('the scalar data length of a dynamic volume', () => {
  afterEach(() => {
    cachedImageIds
      .splice(0)
      .forEach((imageId) => cache.removeImageLoadObject(imageId));
  });

  // A caller that reads other dimension groups, a sum of groups or the values
  // of a mask over the groups, sizes its buffer by this length. When it gave
  // the length of the active group, a sum gave no voxel at all while that
  // group was still loading.
  it('is the length of the grid while the active group of many has no image', () => {
    const imageIdGroups = imageIdGroupsOf('length-active-group-missing');
    const loadedGroups = [1, 2, 3, 4, 5, 6, 20];
    loadedGroups.forEach((group) => putGroup(imageIdGroups, group));

    const voxelManager = VoxelManager.createScalarDynamicVolumeVoxelManager({
      imageIdGroups,
      dimensions: [width, height, depth],
      dimensionGroupNumber: 13,
      dataType: 'Float32Array',
    });

    expect(voxelManager.getCurrentDimensionGroupNumber()).toBe(13);
    expect(voxelManager.getAtIndex(0)).toBeNull();
    expect(voxelManager.getScalarDataLength()).toBe(gridLength);

    for (const group of loadedGroups) {
      const scalarData = voxelManager.getDimensionGroupScalarData(group);

      expect(scalarData).toHaveLength(voxelManager.getScalarDataLength());
      expect(scalarData[0]).toBe(valueOf(group, 0, 0));
      expect(scalarData[gridLength - 1]).toBe(
        valueOf(group, depth - 1, width * height - 1)
      );
    }
  });

  it('does not change with the active group, before or after its images arrive', () => {
    const imageIdGroups = imageIdGroupsOf('length-any-active-group');
    const voxelManager = VoxelManager.createScalarDynamicVolumeVoxelManager({
      imageIdGroups,
      dimensions: [width, height, depth],
      dataType: 'Float32Array',
    });

    expect(voxelManager.getScalarDataLength()).toBe(gridLength);

    putGroup(imageIdGroups, 2);
    voxelManager.setDimensionGroupNumber(2);
    expect(voxelManager.getAtIndex(0)).toBe(valueOf(2, 0, 0));
    expect(voxelManager.getScalarDataLength()).toBe(gridLength);

    voxelManager.setDimensionGroupNumber(groupCount);
    expect(voxelManager.getScalarDataLength()).toBe(gridLength);
  });

  it('counts every component of a voxel', () => {
    const components = 3;
    const imageIdGroups = imageIdGroupsOf('length-components');
    putGroup(imageIdGroups, 4, components);

    const voxelManager = VoxelManager.createScalarDynamicVolumeVoxelManager({
      imageIdGroups,
      dimensions: [width, height, depth],
      dimensionGroupNumber: 9,
      numberOfComponents: components,
    });
    const scalarData = voxelManager.getDimensionGroupScalarData(4);

    expect(voxelManager.getScalarDataLength()).toBe(gridLength * components);
    expect(scalarData).toHaveLength(gridLength * components);
    expect(scalarData[gridLength * components - 1]).toBe(
      valueOf(4, depth - 1, width * height * components - 1)
    );
  });

  // The volume of one dimension group keeps its own rule: no length until the
  // image of its first slice arrives.
  it.each([1, 3])(
    'leaves a volume of one group of %i component(s) as it was',
    (components) => {
      const [imageIds] = imageIdGroupsOf(`length-one-group-${components}`);
      const voxelManager = VoxelManager.createImageVolumeVoxelManager({
        dimensions: [width, height, depth],
        imageIds,
        numberOfComponents: components,
      });

      expect(voxelManager.getScalarDataLength()).toBe(0);

      putGroup([imageIds], 1, components);

      expect(voxelManager.getScalarDataLength()).toBe(gridLength * components);
    }
  );
});
