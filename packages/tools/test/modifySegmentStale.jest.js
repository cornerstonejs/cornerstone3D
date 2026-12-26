import { imageLoader } from '@cornerstonejs/core';
import { segmentation } from '../src';
import {
  changed,
  closeScene,
  history,
  imagePixels,
  openScene,
  pane,
  refused,
  segment,
  segmentationId,
  shown,
  strokeOf,
  voxels,
} from './labelmapScene';

// A calculation inside modifySegment works on the segmentation of its start.
// These cases change something while it runs. The result is refused as a whole
// when that belongs to the same segmentation, at any time point, and stored
// when it does not.

const { modifySegment, updateSegmentations } = segmentation;
const PHASES = [1, 2, 3];
const RUNNING = 2;
const stored = () => PHASES.map((group) => voxels(group));

/** Another segmentation on images of its own, with one segment. */
function openOther() {
  const imageIds = ['other:0'];
  imageLoader.createAndCacheLocalImage(imageIds[0], {
    dimensions: [4, 4],
    spacing: [1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    frameOfReferenceUID: 'other',
    scalarData: new Uint8Array(16),
  });
  segmentation.addSegmentations([
    {
      segmentationId: 'other',
      segments: { 1: {} },
      representation: {
        type: 'Labelmap',
        data: { imageIds, referencedImageIds: imageIds },
      },
    },
  ]);
  return { imageIds };
}

const paint = (index, run, dimensionGroupNumber, options) =>
  modifySegment(segment(index), 'add', strokeOf(...run), {
    dimensionGroupNumber,
    ...options,
  });
const patch = (payload, id = segmentationId, suppressEvents) =>
  updateSegmentations([{ segmentationId: id, payload }], suppressEvents);

/** A pane that can go to another time point. */
function movingPane() {
  const viewport = pane('moving');
  let dimensionGroupNumber = RUNNING;
  const { getViewReference } = viewport;
  viewport.getViewState = () => ({ dimensionGroupNumber });
  viewport.getViewReference = () => ({
    ...getViewReference(),
    dimensionGroupNumber,
  });
  return {
    viewport,
    goTo: (group) => {
      dimensionGroupNumber = group;
      return true;
    },
  };
}

/** Segment 1 of the running phase becomes voxels 5 and 21, and `meanwhile`
 * runs before the calculation has its answer. */
async function during(meanwhile, options = { dimensionGroupNumber: RUNNING }) {
  const run = () => {
    let finish;
    const answer = new Promise((resolve) => (finish = resolve));
    const result = modifySegment(
      segment(1),
      'set',
      async ({ mask }) => {
        await answer;
        return mask.fill(0).map((_, i) => (i === 5 || i === 21 ? 1 : 0));
      },
      options
    );
    return { finish, result };
  };
  const { finish, result } = run();
  await Promise.resolve();
  expect(await meanwhile()).toBe(true);
  // From here on only the answer can change anything.
  const before = { voxels: stored(), cursor: history.cursor };
  changed.mockClear();
  refused.mockClear();
  finish();
  return { run, before, answer: await result };
}

beforeEach(() => {
  openScene({ groups: PHASES.length });
  for (const group of PHASES) {
    imagePixels('A', 0, group).setAtIndex(0, 1);
    imagePixels('A', 0, group).setAtIndex(1, 2);
  }
});
afterEach(closeScene);

describe('refuses the result of a calculation after', () => {
  it.each([
    ['an edit at an earlier time point', () => paint(2, [9, 11], 1)],
    ['an edit at a later time point', () => paint(2, [9, 11], 3)],
    ['an edit of its own segment at another one', () => paint(1, [9, 11], 3)],
    [
      'voxels that the application writes at another time point',
      () => {
        imagePixels('A', 1, 3).setAtIndex(9, 2);
        return true;
      },
    ],
    ['a new name of the segmentation', () => patch({ label: 'Organs' })],
    ['a saved report', () => patch({ predecessorImageId: 'saved' })],
    ['a selection in a patch', () => patch({ activeSegmentIndex: 2 })],
    ['a patch of another segment', () => patch({ segments: { 2: {} } })],
    [
      'a patch without an event',
      () => patch({ label: 'Organs' }, segmentationId, true),
    ],
  ])('%s', async (_name, meanwhile) => {
    const { run, before, answer } = await during(meanwhile);
    expect(answer).toBe(false);
    expect(refused).toHaveBeenCalledTimes(1);
    expect(refused.mock.calls[0][0].detail).toMatchObject({
      reason: 'changedWhileRunning',
      target: { segmentationId, segmentIndex: 1 },
    });
    // Nothing of the result is stored, and the other change stays.
    expect(stored()).toEqual(before.voxels);
    expect(history.cursor).toBe(before.cursor);
    expect(changed).not.toHaveBeenCalled();
    // The same work can run again on what is there now.
    const again = run();
    again.finish();
    expect(await again.result).toBe(true);
    expect(voxels(RUNNING)[1]).toEqual([5, 21]);
  });
});

describe('stores the result of a calculation after', () => {
  it.each([
    ['nothing', () => true],
    [
      'an edit of another segmentation',
      () => {
        const grid = openOther();
        const other = segmentation.get('other').segment(1);
        return modifySegment(other, 'add', { grid, runs: [1, 3] });
      },
    ],
    [
      'a patch of another segmentation',
      () => {
        openOther();
        return patch({ label: 'Other' }, 'other');
      },
    ],
    [
      'a preview at another time point',
      () => paint(2, [9, 11], 3, { preview: true }),
    ],
    [
      'new statistics, another selection, a lock and an eye of a neighbor',
      () => {
        segment(2).lock();
        segment(2).display.setVisible(false);
        segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, 2);
        return segmentation.updateSegment(
          { segmentationId, segmentIndex: 1 },
          { cachedStats: { volume: 1 } }
        );
      },
    ],
  ])('%s', async (_name, meanwhile) => {
    const { before, answer } = await during(meanwhile);
    expect(answer).toBe(true);
    expect(refused).not.toHaveBeenCalled();
    // One step, for the phase that the calculation was started for.
    const [first, running, last] = before.voxels;
    const after = [first, { ...running, 1: [5, 21] }, last];
    expect(stored()).toEqual(after);
    expect(history.cursor).toBe(before.cursor + 1);
    expect(history.undo()).toBe(true);
    expect(stored()).toEqual(before.voxels);
    expect(history.redo()).toBe(true);
    expect(stored()).toEqual(after);
  });
});

describe('a pane that goes to another time point meanwhile', () => {
  it('stops an edit that takes its time point from the pane', async () => {
    const { viewport, goTo } = movingPane();
    const { before, answer } = await during(() => goTo(3), { viewport });
    expect(answer).toBe(false);
    expect(refused.mock.lastCall[0].detail.reason).toBe('changedWhileRunning');
    expect(stored()).toEqual(before.voxels);
  });

  it.each([false, true])(
    'does not concern an edit that names its time point (preview: %s)',
    async (preview) => {
      const { viewport, goTo } = movingPane();
      const options = { viewport, dimensionGroupNumber: RUNNING, preview };
      const { before, answer } = await during(() => goTo(3), options);
      expect(answer).toBe(true);
      expect(refused).not.toHaveBeenCalled();
      const [first, running, last] = before.voxels;
      const after = [first, { ...running, 1: [5, 21] }, last];
      expect(PHASES.map((group) => shown(group))).toEqual(after);
      expect(stored()).toEqual(preview ? before.voxels : after);
    }
  );
});
