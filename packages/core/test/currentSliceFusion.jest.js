import { afterEach, expect, it } from '@jest/globals';
import { utilities } from '../src/index';
import {
  cleanUp,
  createCpuViewport,
  createLocalVolume,
  destroyViewport,
} from './utils/cpuPlanarViewport';

// The scenario "a fusion" of the contributor pull request #3153: the slice is
// that of the source, also when the volume over it has thinner slices. A slice
// index of one volume names another place, or nothing, in the other one.
const SOURCE = { dimensions: [5, 6, 4], spacing: [1, 1, 4] };
const OVERLAY = { dimensions: [5, 6, 16], spacing: [1, 1, 1] };
const FIRST_OVERLAY_VALUE = 1000;

let viewport;

afterEach(() => {
  destroyViewport(viewport);
  cleanUp();
});

/** A volume whose voxels hold the number of their slice, from `first` on. */
function addVolume(volumeId, geometry, first) {
  const volume = createLocalVolume(volumeId, geometry);
  const [width, height, depth] = geometry.dimensions;

  for (let k = 0; k < depth; k++) {
    for (let j = 0; j < height; j++) {
      for (let i = 0; i < width; i++) {
        volume.voxelManager.setAtIJK(i, j, k, first + k);
      }
    }
  }
}

it('gives the slice of the source under a volume with thinner slices', async () => {
  viewport = createCpuViewport('pane');
  addVolume('source', SOURCE, 1);
  addVolume('overlay', OVERLAY, FIRST_OVERLAY_VALUE);
  await viewport.setDisplaySets(
    { displaySetId: 'source', options: { orientation: 'axial' } },
    {
      displaySetId: 'overlay',
      options: { orientation: 'axial', role: 'overlay' },
    }
  );
  await viewport.ensureVolume();

  const { imageData } = viewport.getImageData();

  for (let k = 0; k < SOURCE.dimensions[2]; k++) {
    viewport.setViewState({
      slice: {
        kind: 'volumePoint',
        sliceWorldPoint: [...imageData.indexToWorld([2, 2, k])],
      },
    });

    const { width, height, scalarData } =
      utilities.getCurrentSliceData(viewport);

    expect([width, height]).toEqual([5, 6]);
    expect([...new Set(scalarData)]).toEqual([1 + k]);
  }
});
