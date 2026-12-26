import { describe, it, expect, afterEach } from '@jest/globals';
import { utilities } from '../src';
import renderingEngineCache from '../src/RenderingEngine/renderingEngineCache';
import getCurrentSliceDataModule, {
  getCurrentSliceData,
} from '../src/utilities/getCurrentSliceData';
import getCurrentVolumeViewportSliceModule, {
  getCurrentVolumeViewportSlice,
} from '../src/utilities/getCurrentVolumeViewportSlice';
import getViewportsWithSameVolumes from '../src/utilities/getViewportsWithSameVolumes';
import getVolumeViewportsContainingSameVolumes from '../src/utilities/getVolumeViewportsContainingSameVolumes';

/**
 * 6.0 renames `utilities.getCurrentVolumeViewportSlice` to
 * `utilities.getCurrentSliceData` and
 * `utilities.getVolumeViewportsContainingSameVolumes` to
 * `utilities.getViewportsWithSameVolumes`. 6.x keeps each 5.x name, in
 * `utilities` and in its 5.x module, as a deprecated alias of the same
 * function.
 */
describe('the 5.x names of getCurrentSliceData and getViewportsWithSameVolumes', () => {
  it('are the same functions in utilities', () => {
    expect(typeof utilities.getCurrentSliceData).toBe('function');
    expect(utilities.getCurrentVolumeViewportSlice).toBe(
      utilities.getCurrentSliceData
    );
    expect(typeof utilities.getViewportsWithSameVolumes).toBe('function');
    expect(utilities.getVolumeViewportsContainingSameVolumes).toBe(
      utilities.getViewportsWithSameVolumes
    );
  });

  it('are the same functions in their modules, under the default and the named export', () => {
    expect(getCurrentSliceDataModule).toBe(getCurrentSliceData);
    expect(getCurrentVolumeViewportSliceModule).toBe(getCurrentSliceData);
    expect(getCurrentVolumeViewportSlice).toBe(getCurrentSliceData);
    expect(utilities.getCurrentSliceData).toBe(getCurrentSliceData);
    expect(getVolumeViewportsContainingSameVolumes).toBe(
      getViewportsWithSameVolumes
    );
    expect(utilities.getViewportsWithSameVolumes).toBe(
      getViewportsWithSameVolumes
    );
  });
});

/** A viewport with the members that the lookup reads: actors of shown data. */
function viewportShowing(id, ...shown) {
  return {
    id,
    hasVolumeId: () => false,
    getActors: () =>
      shown.map((referencedId, index) => ({
        uid: `${id}-actor-${index}`,
        referencedId,
      })),
  };
}

/** The ids of the viewports, sorted. */
function idsOf(viewports) {
  return viewports.map(({ id }) => id).sort();
}

describe('getViewportsWithSameVolumes and its 5.x name', () => {
  const engines = [];

  function addEngine(id, viewports) {
    const engine = { id, getViewports: () => viewports };

    renderingEngineCache.set(engine);
    engines.push(engine);
  }

  afterEach(() => {
    engines.splice(0).forEach(({ id }) => renderingEngineCache.delete(id));
  });

  const ct = viewportShowing('ct', 'ctVolume');
  const ctToo = viewportShowing('ctToo', 'ctVolume');
  const twice = viewportShowing('twice', 'ctVolume', 'ctVolume');
  const twiceToo = viewportShowing('twiceToo', 'ctVolume', 'ctVolume');
  const fused = viewportShowing('fused', 'ctVolume', 'ptVolume');
  const elsewhere = viewportShowing('elsewhere', 'ctVolume');
  const video = { id: 'video', getActors: () => [] };

  function addLayout() {
    addEngine('first', [ct, ctToo, twice, twiceToo, fused, video]);
    addEngine('second', [elsewhere]);
  }

  it('gives the viewports that show the same data the same number of times, in every rendering engine', () => {
    addLayout();

    expect(idsOf(getViewportsWithSameVolumes(ct))).toEqual([
      'ct',
      'ctToo',
      'elsewhere',
    ]);
    expect(idsOf(getViewportsWithSameVolumes(twice))).toEqual([
      'twice',
      'twiceToo',
    ]);
    expect(idsOf(getViewportsWithSameVolumes(fused))).toEqual(['fused']);
  });

  it('looks in one rendering engine when given its id', () => {
    addLayout();

    expect(idsOf(getViewportsWithSameVolumes(ct, 'first'))).toEqual([
      'ct',
      'ctToo',
    ]);
    expect(idsOf(getViewportsWithSameVolumes(ct, 'second'))).toEqual([
      'elsewhere',
    ]);
  });

  it('gives the same viewports under the 5.x name, alone and next to the new name', () => {
    addLayout();

    expect(idsOf(getVolumeViewportsContainingSameVolumes(ct))).toEqual([
      'ct',
      'ctToo',
      'elsewhere',
    ]);
    expect(idsOf(getVolumeViewportsContainingSameVolumes(ct, 'first'))).toEqual(
      ['ct', 'ctToo']
    );
    [ct, twice, fused].forEach((viewport) => {
      expect(
        idsOf(utilities.getVolumeViewportsContainingSameVolumes(viewport))
      ).toEqual(idsOf(utilities.getViewportsWithSameVolumes(viewport)));
    });
  });
});
