import { cache, eventTarget, utilities } from '@cornerstonejs/core';
import { display, Enums, segmentation, setReadOnly, unload } from '../src';
import { draftFor, visibleIn } from '../src/display/draft';
import { draftPixels } from '../src/display/draftProjection';
import { prepareMask } from '../src/display/maskPreview';
import { history, openBrushScene, SIZE } from './brushScene';

const { SEGMENTATION_DATA_MODIFIED } = Enums.Events;
const { triggerSegmentationDataModified } =
  segmentation.triggerSegmentationEvents;
const line = [
  [4, 4],
  [6, 4],
];
const away = [
  [10, 11],
  [12, 11],
];
const grid = {
  dimensions: [SIZE, SIZE, 1],
  origin: [0, 0, 0],
  spacing: [1, 1, 1],
  direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
};
const at = (x, y, z = 0) => (z * SIZE + y) * SIZE + x;

const scenes = [];
async function open(options) {
  const scene = await openBrushScene(options);
  scenes.push(scene);
  return scene;
}
afterEach(() => {
  for (const scene of scenes.splice(0)) scene.close();
  history.size = 50;
});

const preview = (scene) => segmentation.getPreview(scene.viewport);
const group = (callback) => {
  history.startGroupRecording();
  try {
    callback();
  } finally {
    history.endGroupRecording();
  }
};
const copyOf = (scene, index) =>
  segmentation.copySegment({
    from: { segmentationId: scene.key, segmentIndex: index },
    to: { segmentationId: scene.key },
  });

/** Run the actions and compare the scene after every Undo and every Redo.
 * Each action is one step. */
async function replays(scene, actions) {
  const states = [scene.state()];
  for (const action of actions) {
    await action();
    states.push(scene.state());
  }
  for (let round = 0; round < 2; round++) {
    for (let n = actions.length - 1; n >= 0; n--) {
      expect([n, history.undo()]).toEqual([n, true]);
      expect([n, scene.state()]).toEqual([n, states[n]]);
    }
    expect(history.canUndo).toBe(false);
    for (let n = 1; n <= actions.length; n++) {
      expect([n, history.redo()]).toEqual([n, true]);
      expect([n, scene.state()]).toEqual([n, states[n]]);
    }
    expect(history.canRedo).toBe(false);
  }
}

/** The mask of a model on the grid of the scene. */
async function predict(scene, indices, options = {}) {
  const { index = 1, ...rest } = options;
  return segmentation.modifySegment(
    scene.segment(index),
    'set',
    ({ mask }) => {
      mask.fill(0);
      for (const i of indices) mask[i] = 1;
      return mask;
    },
    { viewport: scene.viewport, preview: true, ...rest }
  );
}

describe('segments that come back', () => {
  it('a deleted segment returns after its number was used again (#13)', async () => {
    const scene = await open();
    scene.select(3);
    scene.stroke('paint', line);
    history.clear();
    await replays(
      scene,
      [
        () => segmentation.removeSegment(scene.key, 3),
        () => expect(segmentation.addSegment(scene.key)).toBe(3),
        () => scene.stroke('paint', away),
        () => segmentation.removeSegment(scene.key, 3),
        () => copyOf(scene, 1) === false || undefined,
      ].slice(0, 4)
    );
  });

  it('a number that the application used again ends the older delete', async () => {
    const scene = await open();
    scene.select(3);
    scene.stroke('paint', line);
    segmentation.removeSegment(scene.key, 3);
    // Loading a row is no edit of the user.
    segmentation.updateSegmentations([
      { segmentationId: scene.key, payload: { segments: { 3: {} } } },
    ]);
    const loaded = scene.state();
    segmentation.removeSegment(scene.key, 3);
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(loaded);
    // The voxels of the first segment 3 never come back into this one.
    expect(history.undo()).toBe(false);
    expect(scene.state()).toEqual(loaded);
  });

  it.each([
    [
      'add and paint',
      (scene) => {
        segmentation.addSegment(scene.key);
        scene.stroke('paint', away);
      },
    ],
    [
      'delete and add at the same number',
      (scene) => {
        segmentation.removeSegment(scene.key, 2);
        segmentation.addSegment(scene.key, { segmentIndex: 2 });
      },
    ],
    [
      'copy, clear and delete',
      (scene) => {
        const copy = copyOf(scene, 2);
        segmentation.helpers.clearSegmentValue(scene.key, 2);
        segmentation.removeSegment(scene.key, copy);
      },
    ],
    [
      'preview and Accept',
      (scene) => {
        scene.stroke('previewPaint', away);
        expect(preview(scene).accept()).toBe(true);
      },
    ],
  ])('a group is one step: %s', async (_name, actions) => {
    const scene = await open();
    scene.select(2);
    await replays(scene, [
      () => scene.stroke('paint', line),
      () => group(() => actions(scene)),
    ]);
  });

  it('unloading one part of a group leaves the other part alone', async () => {
    const first = await open();
    const second = await open();
    first.select(2);
    second.select(2);
    group(() => {
      first.stroke('previewPaint', line);
      second.stroke('paint', away);
    });
    const before = second.state();
    expect(unload({ segmentationId: first.key })).toBe(true);
    expect(history.undo()).toBe(false);
    expect(second.state()).toEqual(before);
  });
});

describe('storage that changes under a step', () => {
  it('redoes a paint fill on a segment with its own layer (#28)', async () => {
    const scene = await open();
    scene.select(1);
    await replays(scene, [
      () => scene.stroke('paint', line),
      () => scene.select(copyOf(scene, 1)),
      () => expect(scene.fill(13, 2)).toBe(true),
    ]);
  });

  it('redoes an accepted preview on a copied segment (#28)', async () => {
    const scene = await open();
    scene.select(1);
    await replays(scene, [
      () => scene.stroke('paint', line),
      () => scene.select(copyOf(scene, 1)),
      () => scene.stroke('previewPaint', away),
      () => expect(preview(scene).accept()).toBe(true),
    ]);
  });

  it('redoes a preview stroke after its segment (#31)', async () => {
    const scene = await open();
    await replays(scene, [
      () => segmentation.addSegment(scene.key),
      () => scene.stroke('previewPaint', line),
      () => expect(preview(scene).accept()).toBe(true),
    ]);
  });

  it.each(['none', 'visible'])(
    'redoes a preview stroke after a layer move (#31, %s)',
    async (mode) => {
      const scene = await open();
      scene.setMode(mode);
      scene.select(2);
      scene.stroke('paint', line);
      if (mode === 'visible')
        scene.segment(2).display.forViewport(scene.viewport).setVisible(false);
      scene.select(1);
      history.clear();
      await replays(scene, [
        () => scene.stroke('paint', line),
        () => scene.stroke('previewPaint', away),
      ]);
      expect(scene.layerCount()).toBe(2);
    }
  );

  it.each([
    ['delete', (scene) => segmentation.removeSegment(scene.key, 2)],
    ['clear', (scene) => segmentation.helpers.clearSegmentValue(scene.key, 2)],
    [
      'edit',
      (scene) => predict(scene, [at(1, 1), at(2, 1, 1)], { preview: false }),
    ],
  ])('undoes a %s after the volume became images (#32)', async (_name, act) => {
    const scene = await open({ slices: 2 });
    const { helpers } = segmentation;
    await helpers.convertStackToVolumeLabelmap({ segmentationId: scene.key });
    scene.select(2);
    scene.stroke('paint', line);
    history.clear();
    const before = scene.state();
    await act(scene);
    const after = scene.state();
    expect(
      await helpers.convertVolumeToStackLabelmap({
        segmentationId: scene.key,
        options: { removeOriginal: true },
      })
    ).toBe(true);
    expect(history.canUndo).toBe(true);
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(before);
    expect(history.redo()).toBe(true);
    expect(scene.state()).toEqual(after);
  });

  it('undoes an added segment after the images became a volume', async () => {
    const scene = await open({ slices: 2 });
    scene.select(2);
    scene.stroke('paint', line);
    const before = scene.state();
    segmentation.addSegment(scene.key);
    await segmentation.helpers.convertStackToVolumeLabelmap({
      segmentationId: scene.key,
    });
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(before);
  });

  it('keeps an open preview when the mask changes its storage', async () => {
    const scene = await open({ slices: 2 });
    const { helpers } = segmentation;
    expect(await predict(scene, [at(1, 1), at(2, 1, 1)])).toBe(true);
    const { shown } = scene.state();
    await helpers.convertStackToVolumeLabelmap({ segmentationId: scene.key });
    expect(scene.state().shown).toEqual(shown);
    // The panes draw the new volume, so the marks have to be on that one.
    const { volumeId } = Object.values(
      segmentation.state.getSegmentation(scene.key).representationData.Labelmap
        .labelmaps
    )[0];
    const { voxelManager } = cache.getVolume(volumeId);
    expect(draftPixels(voxelManager).getAtIndex(at(2, 1, 1))).toBe(1);
    await helpers.convertVolumeToStackLabelmap({
      segmentationId: scene.key,
      options: { removeOriginal: true },
    });
    expect(scene.state().shown).toEqual(shown);
    expect(preview(scene).accept()).toBe(true);
    expect(scene.state().stored).toEqual(shown);
  });
});

describe('a preview while its segment moves to another layer', () => {
  const near = [at(4, 4), at(5, 4)];
  /** Segment 1 is stored under `line`. The proposal for 2 lies apart. */
  async function proposal(kind) {
    const scene = await open({ slices: 2 });
    scene.select(1);
    scene.stroke('paint', line);
    scene.select(2);
    // With 'none' the proposal would have its own layer from the start.
    scene.setMode('all');
    if (kind === 'stroke') scene.stroke('previewPaint', away);
    else
      expect(
        await predict(scene, [at(11, 11), at(11, 11, 1)], { index: 2 })
      ).toBe(true);
    expect(scene.layerCount()).toBe(1);
    scene.setMode('none');
    return scene;
  }

  it.each(['stroke', 'prediction'])(
    'the %s follows an overlapping stroke and never reaches a locked neighbor',
    async (kind) => {
      const scene = await proposal(kind);
      const pending = scene.state().shown[2];
      const stale = preview(scene);
      expect(scene.stroke('paint', line)).toBe(true);
      expect(scene.layerCount()).toBe(2);
      const moved = scene.state();
      expect(moved.shown[2]).toEqual(
        [...new Set([...pending, ...moved.stored[2]])].sort((a, b) => a - b)
      );
      expect(moved.shown[2]).toEqual(expect.arrayContaining(near));
      expect(stale.accept()).toBe(false);
      setReadOnly({ segmentationId: scene.key, segmentIndex: 1 }, true);
      expect(preview(scene).accept()).toBe(true);
      expect(scene.state().stored).toEqual({
        1: moved.stored[1],
        2: moved.shown[2],
      });
      setReadOnly({ segmentationId: scene.key, segmentIndex: 1 }, false);
      expect(history.undo()).toBe(true);
      expect(scene.state()).toEqual(moved);
    }
  );

  it.each(['stroke', 'prediction'])(
    'the %s follows both directions of the move',
    async (kind) => {
      const scene = await proposal(kind);
      history.clear();
      await replays(scene, [
        () => scene.stroke('paint', line),
        () => scene.stroke('previewPaint', [[8, 14]].concat([[9, 14]])),
        () => expect(preview(scene).accept()).toBe(true),
      ]);
    }
  );

  it('follows a move that the application asked for', async () => {
    const scene = await proposal('prediction');
    const before = scene.state();
    const stale = preview(scene);
    segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, 2);
    expect(scene.layerCount()).toBe(2);
    expect(scene.state()).toEqual(before);
    expect(stale.accept()).toBe(false);
    expect(preview(scene).accept()).toBe(true);
    expect(scene.state().stored).toEqual(before.shown);
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(before);
  });

  it.each([
    [
      'signed off',
      (scene) =>
        setReadOnly({ segmentationId: scene.key, segmentIndex: 2 }, true),
    ],
    [
      'changed by the application',
      (scene) => {
        const { labelmaps, segmentBindings } =
          segmentation.state.getSegmentation(scene.key).representationData
            .Labelmap;
        const { imageIds } = labelmaps[segmentBindings[2].labelmapId];
        cache.getImage(imageIds[0]).voxelManager.setAtIndex(at(1, 1), 1);
      },
    ],
  ])(
    'a hidden move never costs the step before it, also if the segment is %s',
    async (_name, change) => {
      const scene = await open();
      scene.select(2);
      scene.stroke('paint', line);
      history.clear();
      scene.select(1);
      scene.stroke('paint', away);
      segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, 2);
      expect(scene.layerCount()).toBe(2);
      change(scene);
      const { stored } = scene.state();
      expect(history.canUndo).toBe(true);
      expect(history.undo()).toBe(true);
      const { 1: _undone, ...others } = stored;
      expect(scene.state().stored).toEqual(others);
      expect(history.canUndo).toBe(false);
      expect(history.redo()).toBe(true);
      expect(scene.state().stored).toEqual(stored);
    }
  );

  it('still shows what it takes from a segment that moved away', async () => {
    const scene = await open();
    scene.select(1);
    scene.stroke('paint', line);
    scene.select(2);
    scene.stroke('previewPaint', line);
    const before = scene.state();
    segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, 1);
    expect(scene.layerCount()).toBe(2);
    expect(scene.state()).toEqual(before);
    expect(preview(scene).accept()).toBe(true);
    const accepted = scene.state();
    expect(accepted.stored).toEqual(before.shown);
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(before);
    // The move takes no press. It leaves with the step before it.
    expect(scene.layerCount()).toBe(2);
    expect(history.undo()).toBe(true);
    expect(scene.layerCount()).toBe(1);
    expect(history.redo()).toBe(true);
    expect(scene.layerCount()).toBe(2);
    expect(scene.state()).toEqual(before);
    expect(history.redo()).toBe(true);
    expect(scene.state()).toEqual(accepted);
  });

  it('ends when the application points the segment at other storage', async () => {
    const scene = await proposal('stroke');
    const mask = segmentation.state.getSegmentation(scene.key);
    const { labelmaps, segmentBindings, primaryLabelmapId } =
      mask.representationData.Labelmap;
    const source = labelmaps[primaryLabelmapId];
    const { imageLoader } = require('@cornerstonejs/core');
    const images = imageLoader.createAndCacheDerivedLabelmapImages(
      source.referencedImageIds
    );
    labelmaps.other = {
      labelmapId: 'other',
      storageKind: 'stack',
      imageIds: images.map(({ imageId }) => imageId),
      referencedImageIds: source.referencedImageIds,
      labelToSegmentIndex: { 1: 2 },
    };
    segmentBindings[2] = { labelmapId: 'other', labelValue: 1 };
    const stale = preview(scene);
    expect(preview(scene)).toBeUndefined();
    expect(stale?.accept() ?? false).toBe(false);
    expect(scene.state().stored[2]).toBeUndefined();
  });
});

describe('one order for every source of edits', () => {
  const small = [at(8, 8), at(9, 8)];
  const large = [at(8, 8), at(9, 8), at(10, 8), at(8, 9)];

  it.each(['accept', 'reject'])(
    'stroke, prediction, correction and %s',
    async (decision) => {
      const model = jest.fn();
      const scene = await open();
      scene.select(1);
      await replays(scene, [
        () => scene.stroke('paint', line),
        async () => {
          model();
          expect(await predict(scene, large)).toBe(true);
        },
        () => scene.stroke('previewErase', [[8, 8]].concat([[8.2, 8]])),
        () => expect(preview(scene)[decision]()).toBe(true),
        () => scene.stroke('paint', away),
      ]);
      expect(model).toHaveBeenCalledTimes(1);
    }
  );

  it('a prediction that replaced another one gives it back', async () => {
    const scene = await open();
    await replays(scene, [
      async () => expect(await predict(scene, small)).toBe(true),
      async () => expect(await predict(scene, large)).toBe(true),
      async () => expect(await predict(scene, large, { index: 2 })).toBe(true),
      () => expect(preview(scene).accept()).toBe(true),
    ]);
  });

  it('a direct result, a group and a direct edit under a proposal', async () => {
    const scene = await open();
    const { modifySegments } = segmentation;
    const both = (options) =>
      modifySegments(
        [1, 2].map((index) => ({
          target: scene.segment(index),
          operation: 'add',
          input: ({ mask }) => {
            mask.fill(0);
            mask[at(2, index)] = 1;
            return mask;
          },
        })),
        { viewport: scene.viewport, ...options }
      );
    scene.select(3);
    await replays(
      scene,
      [
        async () => expect(await both({})).toBe(true),
        async () => expect(await predict(scene, large)).toBe(true),
        () => scene.stroke('paint', [[9, 8]].concat([[9.2, 8]])),
        () => expect(preview(scene).reject()).toBe(true),
        async () => expect(await both({ preview: true })).toBe(false),
      ].slice(0, 4)
    );
  });

  it('erasing only pending voxels is one step', async () => {
    const scene = await open();
    scene.select(1);
    await replays(scene, [
      async () => expect(await predict(scene, large)).toBe(true),
      () => scene.stroke('erase', [[8, 8]].concat([[8.2, 8]])),
    ]);
  });

  it('a new edit ends redo, whether it is stored or shown', async () => {
    const scene = await open();
    scene.select(1);
    scene.stroke('paint', line);
    history.undo();
    expect(history.canRedo).toBe(true);
    expect(await predict(scene, small)).toBe(true);
    expect(history.canRedo).toBe(false);
    history.undo();
    scene.stroke('paint', line);
    expect(history.canRedo).toBe(false);
    expect(history.undo()).toBe(true);
    expect(history.canUndo).toBe(false);
  });

  it('hover and a cancelled calculation leave no step', async () => {
    const scene = await open();
    const { viewport } = scene;
    const target = { segmentationId: scene.key, segmentIndex: 1 };
    scene.select(1);
    scene.stroke('paint', line);
    history.undo();
    const imageId = Object.values(
      segmentation.state.getSegmentation(scene.key).representationData.Labelmap
        .labelmaps
    )[0].imageIds[0];
    const pixels = cache.getImage(imageId).voxelManager;
    const hover = draftFor({ viewport, target, imageId, pixels, hover: true });
    hover.view.setAtIndex(at(8, 8), 1);
    expect(await predict(scene, [], {})).toBe(false);
    expect(
      await segmentation.modifySegment(scene.segment(1), 'set', () => undefined)
    ).toBe(false);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(scene.state().stored[1].length).toBeGreaterThan(0);
  });

  it('one click of a preview brush is one step (#33)', async () => {
    const scene = await open();
    scene.select(1);
    await replays(scene, [
      () => scene.stroke('paint', line),
      () => scene.stroke('previewPaint', away.slice(0, 1)),
    ]);
    history.size = 1;
    const before = scene.state();
    scene.stroke('previewPaint', [[12, 3]]);
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(before);
    expect(history.canUndo).toBe(false);
  });
});

describe('markers', () => {
  function markers(scene) {
    const mask = segmentation.state.getSegmentation(scene.key);
    const [{ imageIds }] = Object.values(
      mask.representationData.Labelmap.labelmaps
    );
    const restore = jest.fn();
    const source = () => ({
      draft: draftFor({
        viewport: scene.viewport,
        target: { segmentationId: scene.key, segmentIndex: 1 },
        imageId: imageIds[0],
        pixels: cache.getImage(imageIds[0]).voxelManager,
      }),
      segmentationImageData: { worldToIndex: (point) => point },
    });
    return {
      restore,
      place: (key, viewport = scene.viewport, retry) =>
        prepareMask(
          viewport,
          source,
          {
            key,
            annotations: [...key].map((id) => ({ id })),
            restore,
          },
          retry
        ),
      last: () => restore.mock.lastCall?.[0].map(({ id }) => id).join(''),
    };
  }

  function replaceImage(scene) {
    const { Labelmap } = segmentation.state.getSegmentation(
      scene.key
    ).representationData;
    const [{ imageIds }] = Object.values(Labelmap.labelmaps);
    const image = cache.getImage(imageIds[0]);
    image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
      width: SIZE,
      height: SIZE,
      scalarData: new Uint8Array(SIZE * SIZE),
      numberOfComponents: 1,
    });
    triggerSegmentationDataModified(scene.key);
  }

  it('Reject before the first result leaves nothing to undo', async () => {
    const scene = await open();
    const { place } = markers(scene);
    scene.select(1);
    scene.stroke('paint', line);
    const before = scene.state();
    const request = place('A');
    expect(preview(scene).reject()).toBe(true);
    expect(request.publish(new Set([1]))).toBe(false);
    expect(scene.state()).toEqual(before);
    expect(history.undo()).toBe(true);
    expect(scene.state().stored).toEqual({});
  });

  it('Undo takes back a marker that still waits for its result', async () => {
    const scene = await open();
    const { place, last } = markers(scene);
    expect(place('A').publish(new Set([1, 2]))).toBe(true);
    const shown = scene.state();
    const late = place('AB');
    expect(history.canUndo).toBe(true);
    expect(history.undo()).toBe(true);
    expect(last()).toBe('A');
    expect(late.publish(new Set([3]))).toBe(false);
    expect(scene.state()).toEqual(shown);
    expect(history.canRedo).toBe(false);
    expect(history.undo()).toBe(true);
    expect(last()).toBe('');
    expect(preview(scene)).toBeUndefined();
  });

  it('Reject while a newer request runs reopens the finished result', async () => {
    const scene = await open();
    const { place, last } = markers(scene);
    expect(place('A').publish(new Set([1]))).toBe(true);
    const shown = scene.state();
    const late = place('AB');
    expect(preview(scene).reject()).toBe(true);
    expect(last()).toBe('');
    expect(late.publish(new Set([5]))).toBe(false);
    expect(history.undo()).toBe(true);
    expect(last()).toBe('A');
    expect(scene.state()).toEqual(shown);
    expect(history.undo()).toBe(true);
    expect(preview(scene)).toBeUndefined();
    expect(history.canUndo).toBe(false);
  });

  it('keeps every result and its markers in order around corrections', async () => {
    const scene = await open();
    const { place, last } = markers(scene);
    scene.select(1);
    const seen = [];
    const step = async (action) => {
      await action();
      seen.push(last());
    };
    await replays(scene, [
      () => step(() => place('A').publish(new Set([at(8, 8), at(9, 8)]))),
      () => step(() => scene.stroke('previewPaint', line)),
      () => step(() => place('AB').publish(new Set([at(9, 8), at(9, 9)]))),
      () => step(() => preview(scene).accept()),
    ]);
  });

  it('leave with a deleted segment, and Undo brings them back', async () => {
    const scene = await open();
    const { place, last } = markers(scene);
    scene.select(1);
    scene.stroke('paint', line);
    expect(place('A').publish(new Set([1]))).toBe(true);
    const shown = scene.state();
    place('AB');
    segmentation.removeSegment(scene.key, 1);
    expect([last(), preview(scene)]).toEqual(['', undefined]);
    expect(history.undo()).toBe(true);
    expect([last(), scene.state()]).toEqual(['A', shown]);
    expect(history.redo()).toBe(true);
    expect(last()).toBe('');
  });

  it.each([
    ['is unloaded', (scene) => segmentation.removeSegmentation(scene.key)],
    ['loses its collection', () => display.cancel({ collectionId: 'default' })],
    ['gets other images', replaceImage],
  ])('leave with a mask that %s', async (_, end) => {
    const scene = await open();
    const { place, last } = markers(scene);
    expect(place('A').publish(new Set([1]))).toBe(true);
    end(scene);
    expect([last(), preview(scene)]).toEqual(['', undefined]);
  });

  it('that wait for a mask leave when the mask gets other images', async () => {
    const scene = await open();
    const { place, last } = markers(scene);
    const late = place('A');
    replaceImage(scene);
    expect([last(), preview(scene)]).toEqual(['', undefined]);
    expect(late.publish(new Set([1]))).toBe(false);
  });

  it('that wait for a mask leave with its segment', async () => {
    const scene = await open();
    const { place, last } = markers(scene);
    scene.select(1);
    scene.stroke('paint', line);
    const late = place('A');
    segmentation.removeSegment(scene.key, 1);
    expect([last(), preview(scene)]).toEqual(['', undefined]);
    expect(late.publish(new Set([1]))).toBe(false);
  });

  it('of a closed pane do not keep the pane while a step remembers them', async () => {
    const scene = await open();
    const { place } = markers(scene);
    require('v8').setFlagsFromString('--expose_gc');
    const collect = require('vm').runInNewContext('gc');
    const pane = (() => {
      const copy = Object.create(scene.viewport);
      const retry = () => copy;
      expect(place('A', copy, retry).publish(new Set([1]))).toBe(true);
      return new WeakRef(copy);
    })();
    for (let n = 0; n < 20 && pane.deref(); n++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      collect();
    }
    expect(pane.deref()).toBeUndefined();
    expect(history.undo()).toBe(true);
    expect(history.redo()).toBe(true);
    expect(preview(scene)).toBeDefined();
  });

  it('keeps a result only while a step or the screen needs it', async () => {
    const scene = await open();
    const { place } = markers(scene);
    require('v8').setFlagsFromString('--expose_gc');
    const collect = require('vm').runInNewContext('gc');
    const results = [];
    const show = (n) => {
      place('A'.repeat(n)).publish(new Set([n]));
      results.push(new WeakRef(visibleIn(scene.viewport)[0]));
    };
    const alive = async () => {
      // A weak reference is only released after the current task.
      await new Promise((resolve) => setTimeout(resolve, 0));
      collect();
      return results.flatMap((ref, n) => (ref.deref() ? n : []));
    };
    /** Work in progress, such as a frame, can hold a result for a moment more.
     * One that nobody lets go of is still there after many of them. */
    const expectAlive = async (expected) => {
      let now = await alive();
      for (let n = 0; n < 20 && String(now) !== String(expected); n++) {
        await scene.rendered();
        now = await alive();
      }
      expect(now).toEqual(expected);
    };
    history.size = 2;
    for (let n = 1; n <= 6; n++) show(n);
    // Two steps and the state before the older one.
    await expectAlive([3, 4, 5]);
    history.undo(2);
    show(9);
    await expectAlive([3, 6]);
    history.clear();
    await expectAlive([6]);
    expect(preview(scene).accept()).toBe(true);
    history.clear();
    await expectAlive([]);
  });
});

describe('writes of the application', () => {
  const images = (scene) =>
    Object.values(
      segmentation.state.getSegmentation(scene.key).representationData.Labelmap
        .labelmaps
    ).flatMap(({ imageIds }) => imageIds.map((id) => cache.getImage(id)));
  const write = (scene, indices, value) => {
    const [{ voxelManager }] = images(scene);
    for (const i of indices) voxelManager.setAtIndex(i, value);
    segmentation.triggerSegmentationEvents.triggerSegmentationDataModified(
      scene.key
    );
  };

  it.each(['stroke', 'click', 'result'])(
    'Undo of a %s keeps later values and skips a replaced step',
    async (kind) => {
      const scene = await open();
      const act = {
        stroke: (points) => scene.stroke('paint', points),
        click: (points) => scene.stroke('previewPaint', points.slice(0, 1)),
        result: ([[x, y]]) =>
          predict(scene, [at(x, y), at(x + 1, y), at(x + 2, y)], {
            preview: false,
            index: 1,
          }),
      }[kind];
      scene.select(1);
      scene.stroke('paint', [
        [2, 13],
        [3, 13],
      ]);
      const oldest = scene.state().stored[1];
      history.clear();
      scene.select(1);
      await act(line);
      const first = scene.state();
      scene.select(2);
      expect(scene.stroke('paint', away)).toBe(true);
      const second = scene.state().stored[2];
      // Everything of the newest action, and one voxel of the one before it.
      write(scene, second, 3);
      const kept = first.stored[1].find((i) => !oldest.includes(i));
      write(scene, [kept], 3);
      expect(history.undo()).toBe(true);
      const { stored } = scene.state();
      expect(stored[3]).toEqual([...second, kept].sort((a, b) => a - b));
      if (kind !== 'result') expect(stored[1]).toEqual(oldest);
      expect(history.canUndo).toBe(false);
      expect(history.redo()).toBe(true);
      expect(scene.state().stored[1]).toEqual(
        first.stored[1].filter((i) => i !== kept)
      );
      expect(history.canRedo).toBe(false);
    }
  );

  it.each([
    [
      'a direct result',
      (scene) => predict(scene, [at(8, 8), at(9, 8)], { preview: false }),
    ],
    ['a fill', (scene) => scene.fill(8, 8)],
    [
      'a layer move with paint',
      (scene) => {
        scene.setMode('none');
        return scene.stroke('paint', line);
      },
    ],
    [
      'an accepted prediction',
      async (scene) => {
        await predict(scene, [at(8, 8), at(9, 8)]);
        preview(scene).accept();
      },
    ],
    [
      'an accepted stroke over a neighbor',
      (scene) => {
        scene.stroke('previewPaint', line);
        preview(scene).accept();
      },
    ],
    [
      'a clear',
      (scene) => {
        segmentation.helpers.clearSegmentValue(scene.key, 2);
      },
    ],
  ])(
    'takes no press for %s that was replaced completely',
    async (_name, act) => {
      const scene = await open();
      scene.select(2);
      scene.stroke('paint', line);
      scene.select(1);
      await act(scene);
      expect(history.canUndo).toBe(true);
      const all = Array.from({ length: SIZE * SIZE }, (_, i) => i);
      for (const { voxelManager } of images(scene))
        for (const i of all) voxelManager.setAtIndex(i, 3);
      const { stored } = scene.state();
      // Nothing is left of this action or of the stroke before it.
      expect(history.canUndo).toBe(false);
      expect(history.undo()).toBe(false);
      expect(preview(scene)).toBeUndefined();
      expect(scene.state().stored).toEqual(stored);
    }
  );

  it('a stroke is complete again when its own step is redone', async () => {
    const scene = await open();
    scene.select(2);
    scene.stroke('paint', line);
    scene.select(1);
    scene.stroke('previewPaint', [
      [6, 4],
      [9, 4],
    ]);
    const shown = scene.state();
    const target = { segmentationId: scene.key, segmentIndex: 2 };
    setReadOnly(target, true);
    expect(preview(scene).accept()).toBe(true);
    expect(history.undo()).toBe(true);
    // The preview shows what Redo would store while the lock is on.
    expect(scene.state().shown[1].length).toBeLessThan(shown.shown[1].length);
    setReadOnly(target, false);
    expect(history.undo()).toBe(true);
    expect(history.redo()).toBe(true);
    expect(scene.state()).toEqual(shown);
  });

  it('a lock holds the step even when an older one is free', async () => {
    const scene = await open();
    scene.select(1);
    scene.stroke('paint', line);
    scene.select(2);
    scene.stroke('previewPaint', away);
    const target = { segmentationId: scene.key, segmentIndex: 2 };
    const before = scene.state();
    setReadOnly(target, true);
    expect(history.canUndo).toBe(false);
    expect(history.undo()).toBe(false);
    expect(scene.state()).toEqual(before);
    setReadOnly(target, false);
    expect(history.undo()).toBe(true);
    expect(scene.state().shown[2]).toBeUndefined();
    expect(scene.state().stored).toEqual(before.stored);
  });

  it.each([
    [1, false],
    [0, true],
  ])(
    'a preview %# ends only when one of its own images is replaced',
    async (slice, stays) => {
      const scene = await open({ slices: 2 });
      expect(await predict(scene, [at(3, 3, 1)])).toBe(true);
      const image = images(scene).find(
        ({ referencedImageId }) =>
          referencedImageId === `brush:${scene.key}/${slice}`
      );
      image.voxelManager = utilities.VoxelManager.createImageVoxelManager({
        width: SIZE,
        height: SIZE,
        numberOfComponents: 1,
        scalarData: new Uint8Array(SIZE * SIZE),
      });
      expect(!!preview(scene)).toBe(stays);
      expect(preview(scene)?.accept() ?? false).toBe(stays);
      expect(image.voxelManager.getAtIndex(at(3, 3))).toBe(0);
    }
  );
});

describe('listeners', () => {
  const once = (callback) => {
    const listener = () => {
      eventTarget.removeEventListener(SEGMENTATION_DATA_MODIFIED, listener);
      callback();
    };
    eventTarget.addEventListener(SEGMENTATION_DATA_MODIFIED, listener);
  };

  it('an Undo from the event of Accept takes back that Accept', async () => {
    const scene = await open();
    scene.select(1);
    scene.stroke('previewPaint', line);
    const before = scene.state();
    let moved;
    once(() => {
      moved = history.undo();
    });
    expect(preview(scene).accept()).toBe(true);
    expect(moved).toBe(true);
    expect(scene.state()).toEqual(before);
    expect(history.redo()).toBe(true);
    expect(scene.state().stored).toEqual(before.shown);
  });

  it('see a finished step, and cannot start another one', async () => {
    const scene = await open();
    scene.select(1);
    const before = scene.state();
    group(() => {
      scene.stroke('paint', line);
      segmentation.addSegment(scene.key);
      scene.stroke('previewPaint', away);
      preview(scene).accept();
    });
    const seen = [];
    const listener = () => seen.push([scene.state(), history.undo()]);
    eventTarget.addEventListener(SEGMENTATION_DATA_MODIFIED, listener);
    try {
      expect(history.undo()).toBe(true);
    } finally {
      eventTarget.removeEventListener(SEGMENTATION_DATA_MODIFIED, listener);
    }
    expect(seen.length).toBeGreaterThan(0);
    for (const entry of seen) expect(entry).toEqual([before, false]);
    expect(history.canRedo).toBe(true);
  });

  it('can edit after an Undo, and that edit is the next step', async () => {
    const scene = await open();
    scene.select(1);
    scene.stroke('paint', line);
    scene.stroke('paint', away);
    const first = scene.state().stored[1];
    let edit;
    once(() => {
      // A finished region is stored right away, in the middle of a counted
      // Undo. A calculation would find other voxels when it ends.
      edit = segmentation.modifySegment(scene.segment(2), 'add', {
        grid,
        runs: [at(1, 14), at(2, 14)],
      });
    });
    expect(history.undo(2)).toBe(true);
    expect(await edit).toBe(true);
    const { stored } = scene.state();
    expect(stored[2]).toEqual([at(1, 14)]);
    expect(stored[1].length).toBeLessThan(first.length);
    expect(history.canRedo).toBe(false);
    expect(history.undo()).toBe(true);
    expect(scene.state().stored).toEqual({ 1: stored[1] });
    expect(history.undo()).toBe(true);
    expect(scene.state().stored).toEqual({});
  });

  it('an edit from inside a replay waits until the replay is complete', async () => {
    const scene = await open();
    let edit;
    history.push({
      restoreMemo(undo) {
        if (undo)
          edit = segmentation.modifySegment(scene.segment(1), 'add', {
            grid,
            runs: [3, 5],
          });
      },
    });
    expect(history.undo()).toBe(true);
    expect(scene.state().stored).toEqual({});
    expect(await edit).toBe(true);
    expect(scene.state().stored).toEqual({ 1: [3, 4] });
    expect(history.undo()).toBe(true);
    expect(scene.state().stored).toEqual({});
  });
});

describe('a group with a step of the application', () => {
  it.each(['refuses', 'throws'])(
    'changes nothing when that step %s, and tells nobody',
    async (kind) => {
      const scene = await open();
      const changed = jest.fn();
      let ready = true;
      scene.select(1);
      group(() => {
        history.push({
          canRestore: (_undo, presence) => !!presence || ready,
          restoreMemo() {
            if (kind === 'throws' && !ready) throw new Error('no access');
          },
        });
        scene.stroke('paint', line);
        segmentation.addSegment(scene.key);
        scene.stroke('previewPaint', away);
      });
      const before = scene.state();
      ready = false;
      eventTarget.addEventListener(SEGMENTATION_DATA_MODIFIED, changed);
      try {
        expect(history.undo()).toBe(false);
      } finally {
        eventTarget.removeEventListener(SEGMENTATION_DATA_MODIFIED, changed);
      }
      expect(scene.state()).toEqual(before);
      expect(changed).not.toHaveBeenCalled();
      ready = true;
      expect(history.undo()).toBe(true);
      expect(scene.state().stored).toEqual({});
      expect(scene.state().rows).toEqual([1, 2, 3]);
    }
  );
});

it('a clear and a refill with the same voxels are two steps (A1)', async () => {
  const scene = await open();
  scene.select(2);
  const all = Array.from({ length: SIZE * SIZE }, (_, i) => i);
  await replays(scene, [
    () => scene.stroke('paint', line),
    () =>
      expect(segmentation.helpers.clearSegmentValue(scene.key, 2)).toBe(true),
    async () =>
      expect(await predict(scene, all, { index: 2, preview: false })).toBe(
        true
      ),
  ]);
});

it('Redo does not decide about a proposal that was cancelled meanwhile', async () => {
  const { display } = require('../src');
  const scene = await open();
  scene.select(1);
  scene.stroke('previewPaint', line);
  expect(preview(scene).accept()).toBe(true);
  expect(history.undo()).toBe(true);
  display.cancel({ collectionId: 'default' });
  expect(preview(scene)).toBeUndefined();
  expect(history.redo()).toBe(false);
  expect(scene.state().stored).toEqual({});
});
