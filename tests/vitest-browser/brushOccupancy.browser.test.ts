import { expect, test } from 'vitest';
import { Enums, segmentation, unload } from '@cornerstonejs/tools';
import composition from '../../packages/tools/src/tools/segmentation/strategies/compositions/setValue';
import { setupTools } from './harness';

test('overwriting occupied pixels rechecks locks, including after a segment ID is reused', async () => {
  const ctx = await setupTools();
  const segmentationId =
    'test:brush:owner:segment:replacement:1.2.840.10008.3.1.2.3.4.5';
  const install = () => {
    segmentation.addSegmentations([
      {
        segmentationId,
        segments: { 1: {}, 2: {}, 3: {} },
        representation: { type: Enums.SegmentationRepresentations.Contour },
      },
    ]);
    return segmentation.get(segmentationId).segment(2);
  };
  try {
    const set = composition.setValue;
    let writes = 0;
    let existing = 8;
    const data = {
      segmentationId,
      segmentIndex: 1,
      labelValue: 7,
      segmentsLocked: [],
      labelToSegmentIndex: { 7: 1, 8: 2, 9: 3 },
      segmentationVoxelManager: { getAtIndex: () => existing },
      memo: { voxelManager: { setAtIndex: () => writes++ } },
    } as unknown as Parameters<typeof set>[0];
    const item = install();
    set(data, { index: 0 });
    item.lock();
    set(data, { index: 1 });
    expect(writes).toBe(1);
    item.unlock();
    set(data, { index: 2 });
    expect(writes).toBe(2);
    unload({ segmentationId });
    const other = install();
    other.lock();
    set(data, { index: 3 });
    expect(writes).toBe(2);
    other.unlock();
    set(data, { index: 4 });
    expect(writes).toBe(3);
    // Opt into the lookup benchmark separately from image rendering.
    if (import.meta.env.VITE_PREVIEW_BENCH === '1') {
      for (const shape of ['unoccupied', 'single', 'alternating']) {
        const times = [];
        for (let trial = 0; trial < 10; trial++) {
          const before = writes;
          const start = performance.now();
          for (let index = 0; index < 262144; index++) {
            existing =
              shape === 'unoccupied'
                ? 0
                : shape === 'single'
                  ? 8
                  : 8 + (index & 1);
            set(data, { index });
          }
          times.push(performance.now() - start);
          expect(writes - before).toBe(262144);
        }
        console.warn(
          'brush-occupant',
          JSON.stringify({
            shape,
            median: times.slice(1).sort((a, b) => a - b)[4],
          })
        );
      }
    }
  } finally {
    ctx.cleanup();
  }
});
