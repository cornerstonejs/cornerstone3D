import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import {
  metaData,
  registerDefaultProviders,
  utilities,
} from '@cornerstonejs/metadata';
import { getPlanarAcquisitionOrientation } from '../src/RenderingEngine/Viewports/Planar/PlanarRenderPathDecisionService';

const BASE = 'wadors:https://example.com/studies/1/series/2/instances/3';
const ds = (Value) => ({ vr: 'DS', Value });

describe('a negative Spacing Between Slices', () => {
  beforeEach(() => {
    metaData.removeAllProviders();
    utilities.clearCacheData();
    registerDefaultProviders();
  });
  afterEach(() => {
    metaData.removeAllProviders();
    utilities.clearCacheData();
  });

  // The value is negative for slices in reverse order. It was half the depth of
  // a slice in the test for the plane, so no plane passed and the pane showed a
  // reformat of the acquired images.
  it.each([
    ['of -3.3 mm', [-3.3]],
    ['of 3.3 mm', [3.3]],
    ['left out', []],
  ])('keeps the plane of an axial MR with a spacing %s', (_name, spacing) => {
    utilities.addDicomWebInstance(BASE, {
      '00080018': { vr: 'UI', Value: ['1.2.3'] },
      '00080060': { vr: 'CS', Value: ['MR'] },
      '00180050': ds([3]),
      '00180088': ds(spacing),
      '00200032': ds([-128, -128, 0]),
      '00200037': ds([1, 0, 0, 0, 1, 0]),
      '00280010': { vr: 'US', Value: [256] },
      '00280011': { vr: 'US', Value: [256] },
      '00280030': ds([1, 1]),
    });

    expect(getPlanarAcquisitionOrientation([`${BASE}/frames/1`], true)).toBe(
      'axial'
    );
  });
});
