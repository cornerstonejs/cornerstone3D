import { segmentation } from '../src';
import { getConfig } from '../src/config';
import { setReadOnly } from '../src/stateManagement/records';
import {
  changed,
  closeScene,
  grid,
  history,
  imageOf,
  imagePixels,
  lastRefusal,
  layerCount,
  openScene,
  pane,
  refused,
  segment,
  segmentationId,
  setMode,
  shown,
  strokeOf,
  voxels,
} from './labelmapScene';

const { modifySegment, modifySegments } = segmentation;
const organs = {
  layers: { A: undefined, B: undefined },
  segments: { 1: ['A', 1], 2: ['A', 2], 3: ['B', 1] },
};
const fill = (layer, label, indices) => {
  for (const i of indices)
    imagePixels(layer, Math.floor(i / 16)).setAtIndex(i % 16, label);
};
/** Undo and redo give exactly the states before and after the edit. */
function expectOneStep(before, after) {
  expect(voxels()).toEqual(after);
  const steps = changed.mock.calls.length;
  for (let round = 0; round < 2; round++) {
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual(before);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(voxels()).toEqual(after);
  }
  expect(changed).toHaveBeenCalledTimes(steps + 4);
}
afterEach(closeScene);

describe('one segment', () => {
  it('add extends, remove erases only the target and set replaces its shape', async () => {
    openScene();
    fill('A', 1, [0, 1, 17]);
    fill('A', 2, [2, 3]);
    const liver = segment(1);
    expect(await modifySegment(liver, 'add', imageOf([1, 4, 20]))).toBe(true);
    expectOneStep(
      { 1: [0, 1, 17], 2: [2, 3] },
      { 1: [0, 1, 4, 17, 20], 2: [2, 3] }
    );
    // The spleen voxel 2 is under the region and stays.
    expect(await modifySegment(liver, 'remove', strokeOf(1, 3, 17, 18))).toBe(
      true
    );
    expect(voxels()).toEqual({ 1: [0, 4, 20], 2: [2, 3] });
    expect(await modifySegment(liver, 'set', imageOf([3, 4]))).toBe(true);
    expect(voxels()).toEqual({ 1: [3, 4], 2: [2] });
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 1: [0, 4, 20], 2: [2, 3] });
  });

  it('is always a step, and sends one event after the step exists', async () => {
    openScene();
    let canUndo;
    changed.mockImplementationOnce(() => (canUndo = history.canUndo));
    expect(await modifySegment(segment(1), 'add', strokeOf(0, 2))).toBe(true);
    expect(canUndo).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(changed.mock.calls[0][0].detail).toMatchObject({
      segmentationId,
      segmentIndex: 1,
      modifiedSlicesToUse: [0],
    });
    // There is no way around history, also not with an unknown option.
    expect(
      await modifySegment(segment(1), 'add', strokeOf(5, 6), {
        recordHistory: false,
      })
    ).toBe(true);
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 1: [0, 1] });
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({});
    expect(history.canUndo).toBe(false);
  });

  it('returns false without a step or an event when nothing changes', async () => {
    openScene();
    fill('A', 1, [0]);
    for (const [operation, input] of [
      ['add', strokeOf(0, 1)],
      ['remove', strokeOf(4, 9)],
      ['set', imageOf([0])],
      ['add', strokeOf()],
    ])
      expect(await modifySegment(segment(1), operation, input)).toBe(false);
    expect(await modifySegments([])).toBe(false);
    expect(changed).not.toHaveBeenCalled();
    expect(refused).not.toHaveBeenCalled();
    expect(history.canUndo).toBe(false);
  });

  it('works on a run over several slices and on numbers from another array type', async () => {
    openScene();
    await modifySegment(segment(1), 'add', {
      grid: grid(),
      runs: Uint32Array.of(14, 18, 30, 32),
    });
    expect(voxels()).toEqual({ 1: [14, 15, 16, 17, 30, 31] });
    const { data } = imageOf([7]);
    await modifySegment(segment(1), 'set', { grid: grid(), data: [...data] });
    expect(voxels()).toEqual({ 1: [7] });
  });
});

describe('overlap', () => {
  const both = { 1: [0, 1], 2: [8], 3: [1, 2] };
  function overlapping() {
    openScene(organs);
    fill('A', 1, both[1]);
    fill('A', 2, both[2]);
    fill('B', 1, both[3]);
  }

  it.each(['add', 'set'])(
    '%s takes a shared voxel from another layer although the target already has it',
    async (operation) => {
      overlapping();
      expect(await modifySegment(segment(1), operation, imageOf([0, 1]))).toBe(
        true
      );
      expect(changed.mock.calls[0][0].detail.segmentIndex).toBe(3);
      expectOneStep(both, { ...both, 3: [2] });
    }
  );

  it.each([
    ['none', undefined, both],
    ['all', undefined, { ...both, 3: [2] }],
    // A mode for one action wins over the configuration.
    ['none', 'all', { ...both, 3: [2] }],
    ['all', 'none', both],
  ])(
    'configured %s, requested %s',
    async (configured, overwriteMode, expected) => {
      overlapping();
      setMode(configured);
      const result = await modifySegment(segment(1), 'add', imageOf([0, 1]), {
        overwriteMode,
      });
      expect(result).toBe(expected !== both);
      expect(voxels()).toEqual(expected);
      expect(getConfig().segmentation.overwriteMode).toBe(configured);
    }
  );

  it('uses all without a configuration, and never for remove', async () => {
    overlapping();
    expect(await modifySegment(segment(1), 'remove', imageOf([1]))).toBe(true);
    expect(voxels()).toEqual({ ...both, 1: [0] });
    expect(await modifySegment(segment(1), 'add', imageOf([2, 8]))).toBe(true);
    expect(voxels()).toEqual({ 1: [0, 2, 8], 3: [1] });
  });

  it('moves the target to its own layer for a real overlap and restores the layers on undo', async () => {
    openScene();
    fill('A', 1, [0, 1, 20]);
    fill('A', 2, [2, 3]);
    const before = voxels();
    expect(
      await modifySegment(segment(1), 'add', strokeOf(1, 3), {
        overwriteMode: 'none',
      })
    ).toBe(true);
    expect(layerCount()).toBe(2);
    expectOneStep(before, { 1: [0, 1, 2, 20], 2: [2, 3] });
    // Removing the overlap later leaves the other segment complete.
    expect(await modifySegment(segment(1), 'remove', strokeOf(2, 3))).toBe(
      true
    );
    expect(voxels()).toEqual(before);
    expect(history.undo(2)).toBe(true);
    expect(layerCount()).toBe(1);
    expect(voxels()).toEqual(before);
  });

  it('reads and writes a sparse layer by source image, not by its position', async () => {
    openScene({
      slices: 3,
      layers: { A: undefined, B: [2] },
      segments: { 1: ['A', 1], 3: ['B', 1] },
    });
    imagePixels('B', 2).setAtIndex(5, 1);
    const region = { grid: grid(3), runs: [5, 6, 37, 38] };
    segment(3).lock();
    expect(await modifySegment(segment(1), 'add', region)).toBe(true);
    expect(voxels()).toEqual({ 1: [5], 3: [37] });
    segment(3).unlock();
    history.clear();
    expect(await modifySegment(segment(1), 'add', region)).toBe(true);
    expect(voxels()).toEqual({ 1: [5, 37] });
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 1: [5], 3: [37] });
  });
});

describe('visible', () => {
  it('reads an eye that closed since the last render', async () => {
    openScene(organs);
    fill('A', 2, [4]);
    fill('B', 1, [5]);
    const viewport = pane();
    segment(2).display.forViewport(viewport).setVisible(false);
    const options = { viewport, overwriteMode: 'visible' };
    expect(
      await modifySegment(segment(1), 'add', strokeOf(4, 6), options)
    ).toBe(true);
    expect(voxels()).toEqual({ 1: [4, 5], 2: [4] });
    segment(2).display.forViewport(viewport).setVisible(true);
    expect(
      await modifySegment(segment(1), 'add', strokeOf(4, 5), options)
    ).toBe(true);
    expect(voxels()).toEqual({ 1: [4, 5] });
  });

  it('keeps the choice of the action until Accept', async () => {
    openScene(organs);
    fill('A', 2, [4]);
    const viewport = pane();
    const eye = segment(2).display.forViewport(viewport);
    await modifySegment(segment(1), 'add', strokeOf(4, 6), {
      viewport,
      overwriteMode: 'visible',
      preview: true,
    });
    eye.setVisible(false);
    setMode('none');
    expect(shown()).toEqual({ 1: [4, 5] });
    expect(segmentation.getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual({ 1: [4, 5] });
  });

  it('needs a view and fails before anything starts', async () => {
    openScene();
    const calculate = jest.fn();
    for (const options of [{ overwriteMode: 'visible' }, undefined]) {
      setMode('visible');
      await expect(
        modifySegment(segment(1), 'set', calculate, options)
      ).rejects.toThrow('viewport');
    }
    expect(calculate).not.toHaveBeenCalled();
    await expect(
      modifySegment(segment(1), 'set', calculate, { overwriteMode: 'some' })
    ).rejects.toThrow('overwriteMode');
  });
});

describe('locks', () => {
  it.each(['all', 'none'])(
    'a locked segment blocks the mark on every layer with %s, also for the others there',
    async (overwriteMode) => {
      openScene({ ...organs, segments: { ...organs.segments, 4: ['B', 2] } });
      fill('A', 2, [4]);
      fill('B', 1, [5]);
      fill('A', 2, [6]);
      fill('B', 2, [6]);
      segment(3).lock();
      setReadOnly({ segmentationId, segmentIndex: 4 }, true);
      expect(
        await modifySegment(segment(1), 'add', strokeOf(4, 8), {
          overwriteMode,
        })
      ).toBe(true);
      expect(voxels()).toEqual({
        1: [4, 7],
        2: overwriteMode === 'all' ? [6] : [4, 6],
        3: [5],
        4: [6],
      });
    }
  );

  it('refuses a locked target and a region that is locked entirely', async () => {
    openScene();
    fill('A', 2, [4]);
    segment(2).lock();
    const viewport = pane();
    for (const preview of [false, true]) {
      expect(
        await modifySegment(segment(2), 'remove', strokeOf(4, 5), { preview })
      ).toBe(false);
      expect(lastRefusal()).toBe('locked');
      refused.mockClear();
      expect(
        await modifySegment(segment(1), 'add', strokeOf(4, 5), { preview })
      ).toBe(false);
      expect(lastRefusal()).toBe('locked');
      refused.mockClear();
    }
    expect(segmentation.getPreview(viewport)).toBeUndefined();
    expect(voxels()).toEqual({ 2: [4] });
  });

  it('a lock on a displaced segment holds undo at this step', async () => {
    openScene();
    fill('A', 2, [4]);
    await modifySegment(segment(1), 'add', strokeOf(4, 5));
    setReadOnly({ segmentationId, segmentIndex: 2 }, true);
    expect(history.undo()).toBe(false);
    expect(voxels()).toEqual({ 1: [4] });
    setReadOnly({ segmentationId, segmentIndex: 2 }, false);
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({ 2: [4] });
  });
});

describe('the segment that the caller means', () => {
  it('rejects a handle whose index or segmentation was replaced', async () => {
    openScene();
    const old = segment(1);
    segmentation.removeSegment(segmentationId, 1);
    segmentation.addSegment(segmentationId, { segmentIndex: 1 });
    expect(segment(1)).toBeDefined();
    expect(await modifySegment(old, 'add', strokeOf(0, 1))).toBe(false);
    expect(lastRefusal()).toBe('noTarget');
    expect(voxels()).toEqual({});
    // The new segment is not affected by the refusal.
    expect(await modifySegment(segment(1), 'add', strokeOf(0, 1))).toBe(true);
  });

  it('accepts the same handle again after undo brings its segment back', async () => {
    openScene();
    const liver = segment(1);
    expect(segmentation.removeSegment(segmentationId, 1)).toBe(true);
    expect(await modifySegment(liver, 'add', strokeOf(0, 1))).toBe(false);
    expect(history.undo()).toBe(true);
    expect(await modifySegment(liver, 'add', strokeOf(0, 1))).toBe(true);
    expect(voxels()).toEqual({ 1: [0] });
  });

  it('does not take IDs, a whole segmentation or an unknown operation', async () => {
    openScene();
    for (const target of [
      { segmentationId, segmentIndex: 1 },
      segmentation.get(segmentationId),
      undefined,
    ])
      await expect(
        modifySegment(target, 'add', strokeOf(0, 1))
      ).rejects.toThrow(TypeError);
    await expect(
      modifySegment(segment(1), 'paint', strokeOf(0, 1))
    ).rejects.toThrow('operation');
  });
});

describe('aligned input', () => {
  it.each([
    ['another size', () => ({ ...imageOf([0]), grid: grid(3) })],
    ['missing values', () => ({ grid: grid(), data: new Uint8Array(31) })],
    [
      'a value of 2',
      () => ({ grid: grid(), data: new Uint8Array(32).fill(2) }),
    ],
    [
      'another position',
      () => ({ ...imageOf([0]), grid: { ...grid(), origin: [0, 0, 1] } }),
    ],
    [
      'another frame of reference',
      () => ({
        ...imageOf([0]),
        grid: { ...grid(), FrameOfReferenceUID: 'other' },
      }),
    ],
    ['no grid', () => ({ data: new Uint8Array(32) })],
    ['a stroke for set', () => strokeOf(0, 1)],
  ])('refuses %s', async (_name, input) => {
    openScene();
    await expect(modifySegment(segment(1), 'set', input())).rejects.toThrow();
    expect(voxels()).toEqual({});
    expect(history.canUndo).toBe(false);
  });

  it.each([[[3, 2]], [[0, 4, 3, 6]], [[0, 33]], [[-1, 2]], [[0]], [[0.5, 2]]])(
    'refuses the runs %j',
    async (runs) => {
      openScene();
      await expect(
        modifySegment(segment(1), 'add', { grid: grid(), runs })
      ).rejects.toThrow(RangeError);
      expect(voxels()).toEqual({});
    }
  );

  it('takes an image volume as the grid', async () => {
    openScene();
    const { FrameOfReferenceUID } = await new Promise((resolve) =>
      modifySegment(segment(1), 'set', (input) => {
        resolve(input);
        return undefined;
      })
    );
    expect(FrameOfReferenceUID).toBe('frame');
    expect(
      await modifySegment(segment(1), 'set', ({ signal, mask, ...own }) => {
        expect(own).toMatchObject(grid());
        expect(signal.aborted).toBe(false);
        mask[3] = 1;
        return mask;
      })
    ).toBe(true);
    expect(voxels()).toEqual({ 1: [3] });
  });
});

describe('groups', () => {
  const edits = (first, second) => [
    { target: segment(1), operation: 'set', input: first },
    { target: segment(3), operation: 'set', input: second },
  ];

  it('stores all targets as one step', async () => {
    openScene(organs);
    fill('A', 2, [4]);
    fill('B', 1, [9]);
    const before = voxels();
    expect(await modifySegments(edits(imageOf([0, 4]), imageOf([20])))).toBe(
      true
    );
    expect(changed).toHaveBeenCalledTimes(1);
    expectOneStep(before, { 1: [0, 4], 3: [20] });
  });

  it.each([
    ['all', { 1: [0], 2: [1, 2] }, 1],
    ['none', { 1: [0, 1], 2: [1, 2] }, 2],
  ])(
    'the later target wins a shared voxel with all, and both keep it with none (%s)',
    async (overwriteMode, expected, layers) => {
      openScene();
      const group = [
        { target: segment(1), operation: 'add', input: strokeOf(0, 2) },
        { target: segment(2), operation: 'add', input: strokeOf(1, 3) },
      ];
      expect(await modifySegments(group, { overwriteMode })).toBe(true);
      expect(layerCount()).toBe(layers);
      expectOneStep({}, expected);
    }
  );

  it.each([
    [
      'a stale target',
      (g) => segmentation.removeSegment(segmentationId, 3) && g,
    ],
    ['a locked target', (g) => segment(3).lock() && g],
    ['an invalid image', ([a, b]) => [a, { ...b, input: strokeOf(0, 1) }]],
    [
      'a misaligned image',
      ([a, b]) => [a, { ...b, input: { ...imageOf([1]), grid: grid(1) } }],
    ],
    [
      'a failed calculation',
      ([a, b]) => [a, { ...b, input: () => Promise.reject(new Error('GPU')) }],
    ],
    [
      'a cancelled calculation',
      ([a, b]) => [a, { ...b, input: () => undefined }],
    ],
    [
      'an invalid calculated image',
      ([a, b]) => [a, { ...b, input: ({ mask }) => mask.fill(7) }],
    ],
  ])('%s leaves every target alone', async (_name, change) => {
    openScene(organs);
    const group = change(edits(imageOf([0]), imageOf([1])));
    changed.mockClear();
    history.clear();
    const result = await modifySegments(group).catch(() => false);
    expect(result).toBe(false);
    expect(voxels()).toEqual({});
    expect(changed).not.toHaveBeenCalled();
    expect(history.canUndo).toBe(false);
  });

  it('takes a failed write back on every layer', async () => {
    openScene(organs);
    fill('A', 2, [4]);
    const before = voxels();
    const {
      getLabelmapForSegment,
    } = require('../src/stateManagement/segmentation/labelmapModel');
    const {
      default: volumeOf,
    } = require('../src/utilities/segmentation/getOrCreateSegmentationVolume');
    expect(getLabelmapForSegment).toBeDefined();
    const second = volumeOf(segmentationId, 3).voxelManager;
    const write = second.setAtIndex;
    second.setAtIndex = (index, value) => {
      if (index === 21) throw new Error('Out of memory');
      return write(index, value);
    };
    await expect(
      modifySegments(edits(imageOf([0, 4]), imageOf([20, 21])))
    ).rejects.toThrow('Out of memory');
    second.setAtIndex = write;
    expect(voxels()).toEqual(before);
    expect(history.canUndo).toBe(false);
    expect(changed).not.toHaveBeenCalled();
  });

  it('runs one model for several targets on the voxels of the start', async () => {
    openScene(organs);
    fill('A', 1, [0]);
    fill('B', 1, [16]);
    const inputs = [];
    let run;
    const model = (index) => async (input) => {
      inputs.push([...input.mask.keys()].filter((i) => input.mask[i]));
      run ??= Promise.resolve({ 1: imageOf([1]), 3: imageOf([17]) });
      return (await run)[index].data;
    };
    expect(await modifySegments(edits(model(1), model(3)))).toBe(true);
    expect(inputs).toEqual([[0], [16]]);
    expect(voxels()).toEqual({ 1: [1], 3: [17] });
    const late = modifySegments(edits(model(1), ({ mask }) => mask));
    imagePixels('B').setAtIndex(9, 1);
    expect(await late).toBe(false);
    expect(lastRefusal()).toBe('changedWhileRunning');
  });

  it('belongs to one segmentation', async () => {
    openScene();
    const other = 'other';
    segmentation.addSegmentations([
      {
        segmentationId: other,
        segments: { 1: {} },
        representation: {
          type: 'Labelmap',
          data: { imageIds: ['A:1:0', 'A:1:1'] },
        },
      },
    ]);
    await expect(
      modifySegments([
        { target: segment(1), operation: 'add', input: strokeOf(0, 1) },
        {
          target: segmentation.get(other).segment(1),
          operation: 'add',
          input: strokeOf(1, 2),
        },
      ])
    ).rejects.toThrow('one segmentation');
    expect(voxels()).toEqual({});
  });
});

describe('previews', () => {
  it('shows every affected segment, and Accept stores exactly that', async () => {
    openScene(organs);
    fill('A', 1, [0, 1]);
    fill('A', 2, [2]);
    fill('B', 1, [1, 3]);
    const before = voxels();
    const viewport = pane();
    expect(
      await modifySegments(
        [
          { target: segment(1), operation: 'set', input: imageOf([1, 2]) },
          { target: segment(3), operation: 'add', input: strokeOf(20, 22) },
        ],
        { preview: true, viewport }
      )
    ).toBe(true);
    const proposal = { 1: [1, 2], 3: [3, 20, 21] };
    expect(shown()).toEqual(proposal);
    expect(voxels()).toEqual(before);
    expect(changed).not.toHaveBeenCalled();
    expect(segmentation.getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual(proposal);
    expect(changed).toHaveBeenCalledTimes(1);

    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual(before);
    expect(shown()).toEqual(proposal);
    expect(history.undo()).toBe(true);
    expect(shown()).toEqual(before);
    expect(segmentation.getPreview(viewport)).toBeUndefined();
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(shown()).toEqual(proposal);
    expect(voxels()).toEqual(before);
    expect(history.redo()).toBe(true);
    expect(voxels()).toEqual(proposal);
    expect(segmentation.getPreview(viewport)).toBeUndefined();
  });

  it('rejects a whole group and leaves the stored segments', async () => {
    openScene(organs);
    fill('B', 1, [0]);
    const before = voxels();
    const viewport = pane();
    await modifySegment(segment(1), 'add', strokeOf(0, 2), { preview: true });
    expect(shown()).toEqual({ 1: [0, 1] });
    expect(segmentation.getPreview(viewport).reject()).toBe(true);
    expect(shown()).toEqual(before);
    expect(history.undo()).toBe(true);
    expect(shown()).toEqual({ 1: [0, 1] });
    expect(voxels()).toEqual(before);
  });

  it('keeps both segments of an overlapping group with none', async () => {
    openScene();
    const viewport = pane();
    await modifySegments(
      [
        { target: segment(1), operation: 'add', input: strokeOf(0, 2) },
        { target: segment(2), operation: 'add', input: strokeOf(1, 3) },
      ],
      { preview: true, overwriteMode: 'none' }
    );
    // Both are visible, so they are on different layers already.
    const both = { 1: [0, 1], 2: [1, 2] };
    expect(shown()).toEqual(both);
    expect(layerCount()).toBeGreaterThan(1);
    expect(changed).not.toHaveBeenCalled();
    expect(segmentation.getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual(both);
    expect(history.undo()).toBe(true);
    expect(voxels()).toEqual({});
    expect(shown()).toEqual(both);
    expect(segmentation.getPreview(viewport)).toBeDefined();
    expect(history.undo()).toBe(true);
    expect(layerCount()).toBe(1);
    expect(shown()).toEqual({});
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(shown()).toEqual(both);
    expect(history.redo()).toBe(true);
    expect(voxels()).toEqual(both);
  });

  it('is still open, and nothing is stored, when a write of Accept fails', async () => {
    openScene();
    const viewport = pane();
    const options = { viewport, preview: true };
    expect(await modifySegment(segment(1), 'add', imageOf([1, 2, 3, 20]))).toBe(
      true
    );
    // One slice at a time, straight from the rows of the result.
    expect(
      await modifySegment(segment(1), 'set', imageOf([2, 4, 5, 6]), options)
    ).toBe(true);
    const [stored, seen, { cursor }] = [voxels(), shown(), history];
    const manager = segmentation.getPreview(viewport) && imagePixels('A');
    const write = manager.setAtIndex;
    for (const failing of [1, 2, 3]) {
      let n = 0;
      manager.setAtIndex = function (...args) {
        if (++n === failing) throw new Error('no room');
        return write.apply(this, args);
      };
      try {
        expect(() => segmentation.getPreview(viewport).accept()).toThrow(
          'no room'
        );
      } finally {
        manager.setAtIndex = write;
      }
      expect(voxels()).toEqual(stored);
      expect(shown()).toEqual(seen);
      expect(history.cursor).toBe(cursor);
    }
    expect(segmentation.getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual(seen);
  });

  it('rechecks a sibling that was locked while the proposal was open', async () => {
    openScene(organs);
    fill('B', 1, [0]);
    const viewport = pane();
    await modifySegment(segment(1), 'add', strokeOf(0, 2), { preview: true });
    segment(3).lock();
    history.clear();
    expect(segmentation.getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual({ 1: [1], 3: [0] });
    // Undo reopens only what was accepted.
    expect(history.undo()).toBe(true);
    expect(shown()).toEqual({ 1: [1], 3: [0] });
  });

  it('gives up the voxels that a newer direct edit decides', async () => {
    openScene(organs);
    fill('B', 1, [3]);
    const viewport = pane();
    const accept = () => segmentation.getPreview(viewport).accept();
    await modifySegment(segment(1), 'add', strokeOf(0, 6), { preview: true });
    expect(shown()).toEqual({ 1: [0, 1, 2, 3, 4, 5] });
    // Another segment, on the same layer and on its own layer.
    await modifySegments([
      { target: segment(2), operation: 'add', input: strokeOf(0, 1) },
      { target: segment(3), operation: 'add', input: strokeOf(1, 2, 3, 4) },
    ]);
    // Nothing stored changes here: the edit only trims the proposal.
    const events = changed.mock.calls.length;
    expect(await modifySegment(segment(1), 'remove', strokeOf(5, 6))).toBe(
      true
    );
    expect(changed).toHaveBeenCalledTimes(events);
    const trimmed = { 1: [2, 4], 2: [0], 3: [1, 3] };
    expect(shown()).toEqual(trimmed);
    expect(accept()).toBe(true);
    expect(voxels()).toEqual(trimmed);

    expect(history.undo()).toBe(true);
    expect(shown()).toEqual(trimmed);
    expect(history.undo()).toBe(true);
    expect(shown()).toEqual({ ...trimmed, 1: [2, 4, 5] });
    expect(history.undo()).toBe(true);
    expect(shown()).toEqual({ 1: [0, 1, 2, 3, 4, 5] });
    expect(voxels()).toEqual({ 3: [3] });
    expect(history.undo()).toBe(true);
    expect(shown()).toEqual({ 3: [3] });
    expect(history.redo(4)).toBe(true);
    expect(voxels()).toEqual(trimmed);
  });

  it('replaces an untouched prediction, but not one with corrections', async () => {
    const { draftFor } = require('../src/display/draft');
    openScene();
    const viewport = pane();
    const predict = (...runs) =>
      modifySegment(segment(1), 'set', imageOf(runs), {
        preview: true,
        viewport,
      });
    expect(await predict(0, 1)).toBe(true);
    expect(await predict(4)).toBe(true);
    expect(shown()).toEqual({ 1: [4] });
    const correction = draftFor({
      viewport,
      target: { segmentationId, segmentIndex: 1 },
      pixels: imagePixels('A'),
      imageId: 'A:1:0',
    });
    correction.view.setAtIndex(7, 1);
    correction.finishStroke();
    expect(await predict(9)).toBe(false);
    expect(lastRefusal()).toBe('maskPending');
    expect(shown()).toEqual({ 1: [4, 7] });
    // The stroke is on one image and the prediction on the volume.
    expect(segmentation.getPreview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual({ 1: [4, 7] });
  });

  it('is dropped when an application replaces one of its images', async () => {
    const { cache } = require('@cornerstonejs/core');
    openScene(organs);
    const viewport = pane();
    const input = strokeOf(20, 22);
    const replaceImage = (id) => {
      const image = cache.getImage(id);
      const { utilities } = require('@cornerstonejs/core');
      cache.removeImageLoadObject(id, { force: true });
      cache.putImageSync(id, {
        ...image,
        voxelManager: utilities.VoxelManager.createImageVoxelManager({
          width: 4,
          height: 4,
          scalarData: new Uint8Array(16),
          numberOfComponents: 1,
        }),
      });
    };
    await modifySegment(segment(1), 'add', input, { preview: true });
    // A slice without a mark does not matter.
    replaceImage('A:1:0');
    const preview = segmentation.getPreview(viewport);
    expect(preview).toBeDefined();
    replaceImage('A:1:1');
    expect(preview.accept()).toBe(false);
    expect(segmentation.getPreview(viewport)).toBeUndefined();
    expect(voxels()).toEqual({});
  });
});

describe('time points', () => {
  it('writes the requested group without a pane, and only that one', async () => {
    openScene({ groups: 3 });
    imagePixels('A', 0, 2).setAtIndex(3, 2);
    const options = { dimensionGroupNumber: 2 };
    expect(
      await modifySegment(segment(1), 'add', strokeOf(3, 5), options)
    ).toBe(true);
    expect([1, 2, 3].map((g) => voxels(g))).toEqual([{}, { 1: [3, 4] }, {}]);
    expect(changed.mock.calls[0][0].detail.dimensionGroupNumber).toBe(2);
    expect(history.undo()).toBe(true);
    expect([1, 2, 3].map((g) => voxels(g))).toEqual([{}, { 2: [3] }, {}]);
    expect(history.redo()).toBe(true);
    expect(voxels(2)).toEqual({ 1: [3, 4] });
  });

  it('refuses a missing, unknown or unexpected time point', async () => {
    openScene({ groups: 2 });
    for (const options of [undefined, { dimensionGroupNumber: 7 }]) {
      expect(
        await modifySegment(segment(1), 'add', strokeOf(0, 1), options)
      ).toBe(false);
      expect(lastRefusal()).toBe('scope');
    }
    closeScene();
    openScene();
    expect(
      await modifySegment(segment(1), 'add', strokeOf(0, 1), {
        dimensionGroupNumber: 1,
      })
    ).toBe(false);
    expect(lastRefusal()).toBe('scope');
  });

  it('previews one group and moves a segment in all of them', async () => {
    openScene({ groups: 2 });
    imagePixels('A', 0, 1).setAtIndex(9, 1);
    imagePixels('A', 0, 2).setAtIndex(3, 2);
    const viewport = pane('second', 2);
    await modifySegment(segment(1), 'add', strokeOf(3, 4), {
      preview: true,
      overwriteMode: 'none',
      dimensionGroupNumber: 2,
    });
    expect(shown(2)).toEqual({ 1: [3], 2: [3] });
    expect(shown(1)).toEqual({ 1: [9] });
    expect(segmentation.getPreview(viewport).accept()).toBe(true);
    expect([voxels(1), voxels(2)]).toEqual([{ 1: [9] }, { 1: [3], 2: [3] }]);
    expect(history.undo()).toBe(true);
    expect([voxels(1), voxels(2)]).toEqual([{ 1: [9] }, { 2: [3] }]);
    expect(shown(2)).toEqual({ 1: [3], 2: [3] });
    expect(history.undo()).toBe(true);
    expect([shown(1), shown(2)]).toEqual([{ 1: [9] }, { 2: [3] }]);
    expect(layerCount()).toBe(1);
  });
});

it('gives a calculation the voxels of the other segments on request', async () => {
  openScene(organs);
  fill('A', 1, [0]);
  fill('A', 2, [1]);
  fill('B', 1, [0, 18]);
  expect(
    await modifySegment(segment(1), 'add', (_input, otherSegments) => {
      const others = otherSegments();
      expect([...others.keys()].filter((i) => others[i])).toEqual([0, 1, 18]);
      return undefined;
    })
  ).toBe(false);
});
