import { cache, eventTarget, imageLoader } from '@cornerstonejs/core';
import { display, Enums, segmentation, setReadOnly, unload } from '../src';
import { draftFor } from '../src/display/draft';
import {
  getLabelmaps,
  resolveLabelmapForSegment,
} from '../src/stateManagement/segmentation/labelmapModel';
import { editEntry, getEntry, isCurrent } from '../src/stateManagement/records';
import { history, openBrushScene, SIZE } from './brushScene';
import {
  area,
  corners,
  eventsOf,
  Freehand,
  openContourScene,
  settled,
} from './contourScene';

// Edits of whole segments, with real brushes and previews around them. Each
// one is a step on the same timeline, and what an application loads or stores
// itself is none.

const { SEGMENTATION_DATA_MODIFIED, SEGMENTATION_MODIFIED, CHANGE_REFUSED } =
  Enums.Events;
const { helpers } = segmentation;
const line = [
  [4, 4],
  [6, 4],
];
const away = [
  [10, 11],
  [12, 11],
];
const NEW = 4;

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
const maskOf = (scene) => segmentation.state.getSegmentation(scene.key);
const copy = (scene, from, to) =>
  segmentation.copySegment({
    from: { segmentationId: scene.key, segmentIndex: from },
    to: { segmentationId: scene.key, segmentIndex: to },
  });
const group = (callback) => {
  history.startGroupRecording();
  try {
    callback();
  } finally {
    history.endGroupRecording();
  }
};
/** The image that stores a segment on a slice, and its label there. */
function placeOf(scene, index, slice = 0) {
  const { labelmaps, segmentBindings } =
    maskOf(scene).representationData.Labelmap;
  const { labelmapId, labelValue } = segmentBindings[index];
  const { voxelManager } = cache.getImage(
    labelmaps[labelmapId].imageIds[slice]
  );
  return { pixels: voxelManager, labelValue };
}
/** An application gives the mask other images, without a step. */
function replaceImages(scene) {
  const images = imageLoader.createAndCacheDerivedLabelmapImages(
    scene.imageIds
  );
  segmentation.updateSegmentations([
    {
      segmentationId: scene.key,
      payload: {
        representationData: {
          Labelmap: {
            imageIds: images.map(({ imageId }) => imageId),
            referencedImageIds: scene.imageIds,
          },
        },
      },
    },
  ]);
  return images;
}
function listen(type) {
  const heard = jest.fn();
  eventTarget.addEventListener(type, heard);
  return {
    heard,
    stop: () => eventTarget.removeEventListener(type, heard),
  };
}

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

describe('every edit of a whole segment is one step', () => {
  it('without a request, in order with strokes and previews', async () => {
    const scene = await open({ slices: 2 });
    scene.select(1);
    await replays(scene, [
      () => scene.stroke('paint', line),
      () => expect(segmentation.addSegment(scene.key)).toBe(NEW),
      () => scene.stroke('previewPaint', away),
      () => expect(copy(scene, 1)).toBe(NEW + 1),
      () => expect(preview(scene).accept()).toBe(true),
      () => expect(helpers.clearSegmentValue(scene.key, 1)).toBe(true),
      () => expect(copy(scene, NEW, 1)).toBe(1),
      () => expect(segmentation.removeSegment(scene.key, NEW)).toBe(true),
    ]);
  });

  it('and nothing else is one', async () => {
    const scene = await open();
    scene.select(1);
    scene.stroke('paint', line);
    history.clear();
    // Rows and images that an application loads, and changes of the storage.
    segmentation.updateSegmentations([
      { segmentationId: scene.key, payload: { segments: { 9: {} } } },
    ]);
    helpers.moveSegmentToPrivateLabelmap(scene.key, 1);
    await helpers.convertStackToVolumeLabelmap({ segmentationId: scene.key });
    await helpers.convertVolumeToStackLabelmap({ segmentationId: scene.key });
    // Edits without an effect.
    expect(helpers.clearSegmentValue(scene.key, 2)).toBe(false);
    expect(copy(scene, 1, 1)).toBe(1);
    expect(copy(scene, 2, 1)).toBe(1);
    expect(copy(scene, 2)).toBe(false);
    expect(Object.keys(maskOf(scene).segments)).toEqual(['1', '2', '3', '9']);
    expect(history.canUndo).toBe(false);
  });

  it('tells about each one once, when it is complete', async () => {
    const scene = await open();
    scene.select(1);
    scene.stroke('paint', line);
    const data = listen(SEGMENTATION_DATA_MODIFIED);
    const rows = listen(SEGMENTATION_MODIFIED);
    try {
      const counts = () => {
        const now = [
          data.heard.mock.calls.length,
          rows.heard.mock.calls.length,
        ];
        data.heard.mockClear();
        rows.heard.mockClear();
        return now;
      };
      segmentation.addSegment(scene.key);
      expect(counts()).toEqual([0, 1]);
      copy(scene, 1);
      expect(counts()).toEqual([1, 1]);
      copy(scene, 1, 2);
      expect(counts()).toEqual([1, 0]);
      helpers.clearSegmentValue(scene.key, 2);
      expect(counts()).toEqual([1, 0]);
      segmentation.removeSegment(scene.key, 1);
      expect(counts()).toEqual([1, 1]);
      history.undo();
      expect(counts()).toEqual([1, 1]);
    } finally {
      data.stop();
      rows.stop();
    }
  });
});

describe('groups with whole segments', () => {
  const GROUPS = {
    'add and paint (G1)': (scene) => {
      segmentation.addSegment(scene.key);
      scene.stroke('paint', away);
    },
    'delete and add at the same number (G2)': (scene) => {
      segmentation.removeSegment(scene.key, 2);
      segmentation.addSegment(scene.key, { segmentIndex: 2 });
      scene.stroke('paint', away);
    },
    'copy, clear and delete': (scene) => {
      copy(scene, 2);
      copy(scene, 2, 1);
      helpers.clearSegmentValue(scene.key, 2);
      segmentation.removeSegment(scene.key, 2);
    },
    'a first stroke and a copy of it': (scene) => {
      scene.select(NEW);
      scene.stroke('paint', away);
      copy(scene, NEW);
      segmentation.removeSegment(scene.key, NEW);
    },
  };

  it.each(Object.keys(GROUPS))(
    '%s: nobody hears of a half replayed group',
    async (name) => {
      const scene = await open({ slices: 2 });
      scene.select(2);
      scene.stroke('paint', line);
      const before = scene.state();
      group(() => GROUPS[name](scene));
      const after = scene.state();
      const seen = [];
      const listener = () => seen.push([scene.state(), history.undo()]);
      const types = [SEGMENTATION_DATA_MODIFIED, SEGMENTATION_MODIFIED];
      for (const type of types) eventTarget.addEventListener(type, listener);
      try {
        for (const [move, state] of [
          ['undo', before],
          ['redo', after],
          ['undo', before],
        ]) {
          expect(history[move]()).toBe(true);
          expect(seen.length).toBeGreaterThan(0);
          for (const entry of seen.splice(0))
            expect(entry).toEqual([state, false]);
          expect(scene.state()).toEqual(state);
        }
      } finally {
        for (const type of types)
          eventTarget.removeEventListener(type, listener);
      }
    }
  );

  it('undoes the paint of a group in a segment that the application uses too', async () => {
    const scene = await open();
    group(() => {
      segmentation.addSegment(scene.key);
      scene.stroke('paint', line);
    });
    const painted = scene.state();
    const { pixels, labelValue } = placeOf(scene, NEW);
    pixels.setAtIndex(0, labelValue);
    expect(history.undo()).toBe(true);
    // The row stays for the voxel that the user did not make.
    expect(scene.state().stored).toEqual({ [NEW]: [0] });
    expect(scene.state().rows).toContain(NEW);
    expect(history.redo()).toBe(true);
    expect(scene.state().stored[NEW]).toEqual([0, ...painted.stored[NEW]]);
  });

  it('leaves another mask alone when one of the two was unloaded (G4)', async () => {
    const first = await open();
    const second = await open();
    for (const scene of [first, second]) {
      scene.select(1);
      scene.stroke('paint', line);
    }
    group(() => {
      copy(first, 1);
      segmentation.removeSegment(second.key, 1);
    });
    const before = second.state();
    expect(unload({ segmentationId: first.key })).toBe(true);
    // The group ended as a whole. The stroke before it is still a step.
    expect(second.state()).toEqual(before);
    expect(history.undo()).toBe(false);
    expect(second.state()).toEqual(before);
  });
});

describe('storage that changes between an edit and its Undo (C1)', () => {
  const EDITS = {
    add: (scene) => segmentation.addSegment(scene.key),
    copy: (scene) => copy(scene, 2),
    'copy onto another segment': (scene) => copy(scene, 2, 1),
    clear: (scene) => helpers.clearSegmentValue(scene.key, 2),
    delete: (scene) => segmentation.removeSegment(scene.key, 2),
  };
  const toVolume = (scene) =>
    helpers.convertStackToVolumeLabelmap({ segmentationId: scene.key });
  const toImages = (scene) =>
    helpers.convertVolumeToStackLabelmap({
      segmentationId: scene.key,
      options: { removeOriginal: true },
    });

  it.each(
    Object.keys(EDITS).flatMap((name) => [
      [name, 'images became a volume', false],
      [name, 'volume became images', true],
    ])
  )('%s, after the %s', async (name, _change, startsAsVolume) => {
    const scene = await open({ slices: 2 });
    if (startsAsVolume) expect(await toVolume(scene)).toBe(true);
    scene.select(2);
    scene.stroke('paint', line);
    const before = scene.state();
    EDITS[name](scene);
    const after = scene.state();
    const change = startsAsVolume ? toImages : toVolume;
    const back = startsAsVolume ? toVolume : toImages;
    expect(await change(scene)).toBe(true);
    expect(scene.state()).toEqual(after);
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(before);
    expect(await back(scene)).toBe(true);
    expect(history.redo()).toBe(true);
    expect(scene.state()).toEqual(after);
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(before);
  });
});

describe('a mask that the application replaced (A1)', () => {
  it.each([
    ['a stroke', (scene) => scene.stroke('paint', away)],
    ['a copy', (scene) => copy(scene, 2)],
    ['a clear', (scene) => helpers.clearSegmentValue(scene.key, 2)],
    ['a delete', (scene) => segmentation.removeSegment(scene.key, 2)],
    [
      'an accepted preview',
      (scene) => {
        scene.stroke('previewPaint', away);
        expect(preview(scene).accept()).toBe(true);
      },
    ],
  ])('takes no Undo for %s in the old images', async (_name, act) => {
    const scene = await open({ slices: 2 });
    scene.select(2);
    scene.stroke('paint', line);
    act(scene);
    const old = getLabelmaps(maskOf(scene)).flatMap(({ imageIds }) => imageIds);
    const values = () =>
      old.map((id) => [...cache.getImage(id).voxelManager.getScalarData()]);
    const before = values();
    const images = replaceImages(scene);
    images[0].voxelManager.setAtIndex(4 * SIZE + 4, 1);
    const replaced = scene.state();
    expect(history.canUndo).toBe(false);
    expect(history.undo()).toBe(false);
    expect(scene.state()).toEqual(replaced);
    expect(values()).toEqual(before);
  });

  it.each(['undo', 'redo'])(
    'never replays into the old images, also for %s of a layer move',
    async (direction) => {
      const scene = await open({ slices: 2 });
      scene.setMode('none');
      scene.select(1);
      scene.stroke('paint', line);
      scene.select(2);
      scene.stroke('paint', line);
      expect(scene.layerCount()).toBe(2);
      if (direction === 'redo') history.undo();
      replaceImages(scene);
      const replaced = scene.state();
      expect(history[direction]()).toBe(false);
      expect(scene.state()).toEqual(replaced);
      expect(scene.layerCount()).toBe(1);
    }
  );

  it.each([
    ['stroke', (scene) => scene.stroke('previewPaint', line)],
    [
      'stroke on one image',
      (scene) => {
        const [imageId] = getLabelmaps(maskOf(scene))[0].imageIds;
        const draft = draftFor({
          viewport: scene.viewport,
          target: { segmentationId: scene.key, segmentIndex: 2 },
          imageId,
          pixels: cache.getImage(imageId).voxelManager,
        });
        draft.view.setAtIndex(SIZE, 2);
        draft.finishStroke();
      },
    ],
    [
      'prediction',
      (scene) =>
        segmentation.modifySegment(
          scene.segment(2),
          'set',
          ({ mask }) => {
            mask[SIZE] = 1;
            return mask;
          },
          { viewport: scene.viewport, preview: true }
        ),
    ],
  ])('ends a pending %s instead of accepting it', async (_name, act) => {
    const scene = await open({ slices: 2 });
    scene.select(2);
    await act(scene);
    const stale = preview(scene);
    expect(stale).toBeDefined();
    replaceImages(scene);
    expect(preview(scene)).toBeUndefined();
    expect(stale.accept()).toBe(false);
    expect(scene.state().stored).toEqual({});
  });

  it('keeps steps and previews when the new data has the same images', async () => {
    const scene = await open({ slices: 2 });
    scene.select(2);
    scene.stroke('paint', line);
    scene.stroke('previewPaint', away);
    const before = scene.state();
    const { imageIds, referencedImageIds } =
      maskOf(scene).representationData.Labelmap;
    segmentation.updateSegmentations([
      {
        segmentationId: scene.key,
        payload: {
          representationData: {
            Labelmap: { imageIds: [...imageIds], referencedImageIds },
          },
        },
      },
    ]);
    expect(scene.state()).toEqual(before);
    expect(preview(scene).accept()).toBe(true);
    expect(history.undo(3)).toBe(true);
    expect(scene.state().stored).toEqual({});
  });
});

describe('the lifetime of a segment number', () => {
  it('returns through recorded edits only', async () => {
    const scene = await open();
    scene.select(3);
    scene.stroke('paint', line);
    history.clear();
    const old = scene.segment(3);
    await replays(
      scene,
      [
        () => segmentation.removeSegment(scene.key, 3),
        () => expect(copy(scene, 1)).toBe(false),
        () => expect(segmentation.addSegment(scene.key)).toBe(3),
        () => scene.stroke('paint', away),
        () => segmentation.removeSegment(scene.key, 3),
        () => {
          scene.select(3);
          scene.stroke('paint', [[8, 8]]);
        },
      ].filter((_, n) => n !== 1)
    );
    expect(old.label).toBeUndefined();
    history.undo(5);
    expect(old.label).toBe('Segment 3');
    expect(scene.segment(3)).toBe(old);
  });

  it('waits while the application protects a segment that a step made', async () => {
    const scene = await open();
    const index = segmentation.addSegment(scene.key);
    const target = { segmentationId: scene.key, segmentIndex: index };
    setReadOnly(target, true);
    expect(history.canUndo).toBe(false);
    expect(history.undo()).toBe(false);
    expect(scene.state().rows).toContain(index);
    setReadOnly(target, false);
    expect(history.undo()).toBe(true);
    expect(scene.state().rows).not.toContain(index);
    expect(history.redo()).toBe(true);
    expect(scene.state().rows).toContain(index);
  });

  it('keeps a destination while Undo passes the segment that had its number', async () => {
    const scene = await open();
    const target = { segmentationId: scene.key, segmentIndex: 3 };
    segmentation.removeSegment(scene.key, 3);
    scene.select(3);
    const place = editEntry(target);
    expect(isCurrent(place)).toBe(true);
    expect(history.undo()).toBe(true);
    expect([isCurrent(place), editEntry(target) === place]).toEqual([
      false,
      false,
    ]);
    // The delete selects another segment again.
    expect(history.redo()).toBe(true);
    expect(isCurrent(place)).toBe(true);
    scene.select(3);
    expect(editEntry(target)).toBe(place);
    // A segment that the application loads there ends it for good.
    segmentation.updateSegmentations([
      { segmentationId: scene.key, payload: { segments: { 3: {} } } },
    ]);
    segmentation.removeSegment(scene.key, 3);
    expect(isCurrent(place)).toBe(false);
  });

  it('ends Redo of an added segment when another one took its label', async () => {
    const scene = await open();
    // Bytes store no 300, so the segment gets a free label.
    expect(segmentation.addSegment(scene.key, { segmentIndex: 300 })).toBe(300);
    const { labelValue } = placeOf(scene, 300);
    expect(history.undo()).toBe(true);
    segmentation.updateSegmentations([
      { segmentationId: scene.key, payload: { segments: { 301: {} } } },
    ]);
    expect(placeOf(scene, 301).labelValue).toBe(labelValue);
    expect(history.redo()).toBe(false);
    expect(scene.state().rows).toEqual([1, 2, 3, 301]);
    expect(placeOf(scene, 301).labelValue).toBe(labelValue);
  });

  it('never gives an old handle to a new segment', async () => {
    const scene = await open();
    segmentation.addSegment(scene.key);
    const taken = scene.segment(NEW);
    expect(history.undo()).toBe(true);
    // The same number twice, by a stroke and by a call.
    scene.select(NEW);
    scene.stroke('paint', line);
    expect(scene.segment(NEW)).not.toBe(taken);
    expect(
      await segmentation.modifySegment(taken, 'add', ({ mask }) => mask.fill(1))
    ).toBe(false);
    expect(history.undo()).toBe(true);
    segmentation.addSegment(scene.key, { segmentIndex: NEW });
    expect(scene.segment(NEW)).not.toBe(taken);
    expect(taken.label).toBeUndefined();
  });

  it('is not free for older work while a later segment stays there', async () => {
    const scene = await open();
    scene.select(NEW);
    scene.stroke('previewPaint', line);
    expect(preview(scene).accept()).toBe(true);
    expect(history.undo()).toBe(true);
    expect(preview(scene).reject()).toBe(true);
    // Another segment at the same number, which the application uses too.
    scene.stroke('paint', away);
    scene.write(NEW, 0);
    expect(history.undo()).toBe(true);
    const kept = scene.state();
    expect(kept.stored).toEqual({ [NEW]: [0] });
    while (history.undo());
    expect(scene.state()).toEqual(kept);
    expect(preview(scene)).toBeUndefined();
  });

  it('gets no label from an eraser or a question about the first layer', async () => {
    const scene = await open();
    scene.select(3);
    for (const brush of ['erase', 'eraseSphere']) scene.stroke(brush, line);
    const layer = resolveLabelmapForSegment(maskOf(scene), undefined);
    expect(layer).toBe(getLabelmaps(maskOf(scene))[0]);
    segmentation.addSegment(scene.key);
    expect(placeOf(scene, NEW).labelValue).toBe(NEW);
  });

  it('keeps the changes that the application made to a new row', async () => {
    const scene = await open();
    segmentation.addSegment(scene.key, { label: 'Lesion' });
    const uid = scene.segment(NEW).segmentUID;
    segmentation.updateSegmentations([
      {
        segmentationId: scene.key,
        payload: { segments: { [NEW]: { label: 'Renamed' } } },
      },
    ]);
    expect(history.undo()).toBe(true);
    expect(history.redo()).toBe(true);
    expect(scene.segment(NEW)).toMatchObject({
      label: 'Renamed',
      segmentUID: uid,
    });
  });

  it('keeps a name that the application gave between Undo and Redo of a delete', async () => {
    const scene = await open();
    segmentation.removeSegment(scene.key, 2);
    expect(history.undo()).toBe(true);
    segmentation.updateSegmentations([
      {
        segmentationId: scene.key,
        payload: { segments: { 2: { label: 'Renamed' } } },
      },
    ]);
    expect(history.redo()).toBe(true);
    expect(history.undo()).toBe(true);
    expect(scene.segment(2).label).toBe('Renamed');
  });

  it('adds nothing when the storage has no free label and the cache no room for a layer', async () => {
    const scene = await open({
      segments: Object.fromEntries(
        Array.from({ length: 255 }, (_, i) => [i + 1, {}])
      ),
    });
    const before = scene.state();
    const create = jest
      .spyOn(imageLoader, 'createAndCacheDerivedImages')
      .mockImplementation(() => {
        throw new Error('Cache size exceeded');
      });
    const { heard, stop } = listen(CHANGE_REFUSED);
    try {
      expect(() => segmentation.addSegment(scene.key)).toThrow(RangeError);
      expect(create).toHaveBeenCalledTimes(1);
      // A press is refused, and says so once.
      scene.select(256);
      expect(scene.stroke('paint', line)).toBe(false);
      expect(heard.mock.calls.map(([evt]) => evt.detail.reason)).toEqual([
        'representation',
      ]);
      scene.select(before.rows[0]);
    } finally {
      create.mockRestore();
      stop();
    }
    expect(scene.layerCount()).toBe(1);
    expect(scene.state()).toEqual(before);
    expect(getEntry({ segmentationId: scene.key, segmentIndex: 256 })).toBe(
      undefined
    );
    expect(history.canUndo).toBe(false);
  });
});

describe('strokes that wait at a number without a segment', () => {
  it('stay while other segments are selected, painted and deleted', async () => {
    const scene = await open();
    await replays(scene, [
      () => {
        scene.select(NEW);
        scene.stroke('previewPaint', line);
      },
      () => {
        scene.select(1);
        scene.stroke('paint', away);
      },
      () => segmentation.removeSegment(scene.key, 2),
      () => expect(preview(scene).accept()).toBe(true),
    ]);
    expect(scene.state().rows).toEqual([1, 3, NEW]);
    expect(scene.state().pending).toEqual([]);
  });

  it('can be redone after another segment was selected', async () => {
    const scene = await open();
    scene.select(NEW);
    scene.stroke('previewPaint', line);
    const pending = scene.state();
    expect(history.undo()).toBe(true);
    scene.select(1);
    expect(history.redo()).toBe(true);
    expect(scene.state()).toEqual(pending);
  });

  it.each(['all', 'none'])(
    'wait at two numbers, and Accept creates both in one step (%s)',
    async (mode) => {
      const scene = await open();
      scene.setMode(mode);
      await replays(scene, [
        () => {
          scene.select(NEW);
          scene.stroke('previewPaint', line);
        },
        () => {
          scene.select(NEW + 1);
          scene.stroke('previewPaint', [
            [5, 4],
            [8, 4],
          ]);
        },
        () => {
          scene.select(1);
          expect(preview(scene).accept()).toBe(true);
        },
      ]);
      const { stored, rows } = scene.state();
      expect(rows).toEqual([1, 2, 3, NEW, NEW + 1]);
      const shared = stored[NEW].filter((i) => stored[NEW + 1].includes(i));
      expect(shared.length > 0).toBe(mode === 'none');
    }
  );

  it('wait with separate labels where the number is no label', async () => {
    // Bytes store no number above 255, so both need a free label.
    const scene = await open();
    for (const [index, points] of [
      [300, line],
      [301, away],
    ]) {
      scene.select(index);
      scene.stroke('previewPaint', points);
    }
    const { pending } = scene.state();
    expect(pending.map(([index]) => index)).toEqual([300, 301]);
    expect(preview(scene).accept()).toBe(true);
    expect(scene.state().stored).toEqual(
      Object.fromEntries(pending.map(([index, marks]) => [index, marks]))
    );
  });

  it('keep a layer of their own when the application loads a segment', async () => {
    const scene = await open();
    scene.setMode('none');
    scene.select(1);
    scene.stroke('paint', line);
    scene.select(NEW);
    scene.stroke('previewPaint', line);
    expect(scene.layerCount()).toBe(2);
    const { pending, shown } = scene.state();
    segmentation.updateSegmentations([
      { segmentationId: scene.key, payload: { segments: { 9: {} } } },
    ]);
    expect(scene.state()).toMatchObject({ pending, shown });
    expect(preview(scene).accept()).toBe(true);
    expect(scene.state().stored).toEqual({ ...shown, [NEW]: pending[0][1] });
    expect(history.undo(2)).toBe(true);
    expect(scene.state().stored).toEqual(shown);
    expect(scene.layerCount()).toBe(1);
  });

  it('keep their label from a segment that the application loads', async () => {
    const scene = await open();
    // Bytes store no 300, so the stroke has the next free label.
    scene.select(300);
    scene.stroke('previewPaint', line);
    const { pending } = scene.state();
    segmentation.updateSegmentations([
      { segmentationId: scene.key, payload: { segments: { 301: {} } } },
    ]);
    expect(scene.state().pending).toEqual(pending);
    scene.select(301);
    scene.stroke('paint', away);
    expect(preview(scene).accept()).toBe(true);
    expect(scene.state().stored[300]).toEqual(pending[0][1]);
    expect(placeOf(scene, 300).labelValue).not.toBe(
      placeOf(scene, 301).labelValue
    );
  });

  it('end when the application gives their label to another segment', async () => {
    const scene = await open();
    scene.select(300);
    scene.stroke('previewPaint', line);
    const { labelmaps, segmentBindings } =
      maskOf(scene).representationData.Labelmap;
    const [labelmapId] = Object.keys(labelmaps);
    segmentBindings[301] = { labelmapId, labelValue: NEW };
    segmentation.updateSegmentations([
      { segmentationId: scene.key, payload: { segments: { 301: {} } } },
    ]);
    expect(placeOf(scene, 301).labelValue).toBe(NEW);
    expect(preview(scene)).toBeUndefined();
    // The number is still good, with another label.
    scene.stroke('paint', line);
    expect(placeOf(scene, 300).labelValue).toBe(NEW + 1);
    expect(scene.state().stored).toHaveProperty('300');
    expect(scene.state().stored).not.toHaveProperty('301');
  });

  it('keep their number from a new segment, unless it is asked for', async () => {
    const scene = await open();
    scene.select(NEW);
    scene.stroke('previewPaint', line);
    const { pending } = scene.state();
    expect(segmentation.addSegment(scene.key)).toBe(NEW + 1);
    expect(copy(scene, 1)).toBe(false);
    expect(scene.state().pending).toEqual(pending);
    // The application makes the row that the stroke waits for.
    expect(segmentation.addSegment(scene.key, { segmentIndex: NEW })).toBe(NEW);
    expect(scene.state().pending).toEqual(pending);
    expect(preview(scene).accept()).toBe(true);
    expect(scene.state().stored).toEqual({ [NEW]: pending[0][1] });
    const accepted = scene.state();
    expect(history.undo(2)).toBe(true);
    expect(scene.state().rows).toEqual([1, 2, 3, NEW + 1]);
    expect(scene.state().pending).toEqual(pending);
    expect(history.redo(2)).toBe(true);
    expect(scene.state()).toEqual(accepted);
  });

  it('end when the application loads a segment there, or cancels them', async () => {
    const scene = await open();
    const start = () => {
      scene.select(NEW);
      scene.stroke('previewPaint', line);
      scene.select(1);
      expect(preview(scene)).toBeDefined();
    };
    start();
    display.cancel({ collectionId: 'default' });
    expect(preview(scene)).toBeUndefined();
    expect(history.canUndo).toBe(false);
    start();
    segmentation.updateSegmentations([
      { segmentationId: scene.key, payload: { segments: { [NEW]: {} } } },
    ]);
    expect(preview(scene)).toBeUndefined();
    expect(history.undo()).toBe(false);
    expect(scene.state().stored).toEqual({});
  });
});

describe('previews around whole segments (M1 to M3)', () => {
  it.each(['copy onto it', 'move'])(
    'a proposal follows its segment when a %s changes the layer',
    async (kind) => {
      const scene = await open({ slices: 2 });
      scene.select(1);
      scene.stroke('paint', line);
      scene.select(2);
      // With 'none' the proposal would have its own layer from the start.
      scene.setMode('all');
      scene.stroke('previewPaint', away);
      scene.setMode('none');
      const { shown } = scene.state();
      const stale = preview(scene);
      if (kind === 'move') helpers.moveSegmentToPrivateLabelmap(scene.key, 2);
      else expect(copy(scene, 1, 2)).toBe(2);
      expect(scene.layerCount()).toBe(2);
      expect(stale.accept()).toBe(false);
      // The neighbor is signed off, so nothing may reach its layer.
      const neighbor = { segmentationId: scene.key, segmentIndex: 1 };
      setReadOnly(neighbor, true);
      const { stored } = scene.state();
      expect(preview(scene).accept()).toBe(true);
      const now = scene.state().stored;
      expect(now[1]).toEqual(stored[1]);
      expect(now[2]).toEqual(
        [...(stored[2] ?? []), ...shown[2]].sort((a, b) => a - b)
      );
    }
  );

  it('a copy wins the voxels that a pending erase of the same segment has', async () => {
    const scene = await open();
    for (const index of [1, 2]) {
      scene.setMode('none');
      scene.select(index);
      scene.stroke('paint', line);
    }
    scene.stroke('previewErase', line);
    expect(scene.state().shown[2]).toBeUndefined();
    const erased = scene.state();
    expect(copy(scene, 1, 2)).toBe(2);
    expect(scene.state().shown[2]).toEqual(scene.state().stored[1]);
    expect(history.undo()).toBe(true);
    expect(scene.state()).toEqual(erased);
  });

  it('deletes a segment with its proposal, and Undo brings both back', async () => {
    const scene = await open();
    scene.select(2);
    await replays(scene, [
      () => scene.stroke('paint', line),
      () => scene.stroke('previewPaint', away),
      () => segmentation.removeSegment(scene.key, 2),
    ]);
  });
});

describe('locks and copies', () => {
  it('leaves out what a locked segment has, and says how much', async () => {
    const scene = await open();
    // The same pixels, in the mask of another reader.
    segmentation.addSegmentations([
      {
        segmentationId: 'reader',
        segments: { 1: {}, 2: {} },
        representation: {
          type: 'Labelmap',
          data: {
            imageIds: imageLoader
              .createAndCacheDerivedLabelmapImages(scene.imageIds)
              .map(({ imageId }) => imageId),
            referencedImageIds: scene.imageIds,
          },
        },
      },
    ]);
    scene.select(1);
    scene.stroke('paint', line);
    const all = scene.state().stored[1];
    const reader = { key: 'reader' };
    const { pixels, labelValue } = placeOf(reader, 1);
    for (const i of all.slice(0, 5)) pixels.setAtIndex(i, labelValue);
    segmentation.get('reader').segment(1).lock();
    const data = listen(SEGMENTATION_DATA_MODIFIED);
    const refused = listen(CHANGE_REFUSED);
    const into = (segmentIndex) =>
      segmentation.copySegment({
        from: { segmentationId: scene.key, segmentIndex: 1 },
        to: { segmentationId: 'reader', segmentIndex },
      });
    try {
      expect(into(2)).toBe(2);
      expect(data.heard.mock.lastCall[0].detail).toMatchObject({
        segmentIndex: 2,
        skippedVoxelCount: 5,
      });
      expect(refused.heard).not.toHaveBeenCalled();
      // Only the locked voxels are missing now.
      expect(into(2)).toBe(false);
      expect(refused.heard.mock.lastCall[0].detail.reason).toBe('locked');
      expect(history.undo()).toBe(true);
      expect(data.heard.mock.lastCall[0].detail.skippedVoxelCount).toBe(
        undefined
      );
      for (const i of all) pixels.setAtIndex(i, labelValue);
      expect(into(2)).toBe(false);
      expect(into()).toBe(false);
      expect(refused.heard.mock.lastCall[0].detail.reason).toBe('locked');
      setReadOnly({ segmentationId: 'reader', segmentIndex: 1 }, true);
      expect(into(2)).toBe(false);
      expect(refused.heard.mock.lastCall[0].detail.reason).toBe('readOnly');
    } finally {
      data.stop();
      refused.stop();
    }
  });

  it('counts a locked new segment as a step like any other', async () => {
    const scene = await open();
    scene.select(1);
    await replays(scene, [
      () => scene.stroke('paint', line),
      () => segmentation.addSegment(scene.key, { locked: true }),
    ]);
  });
});

describe('a step of the application that edits whole segments', () => {
  it('leaves the older steps their storage when a proposal has to make room', async () => {
    const scene = await open({ segments: { 3: {} } });
    scene.setMode('none');
    scene.select(3);
    const states = [scene.state()];
    const push = (action) => {
      action();
      states.push(scene.state());
    };
    push(() => scene.stroke('paint', line));
    // Alone on the layer, until the application adds a segment there.
    push(() => scene.stroke('previewPaint', away));
    push(() => {
      history.push({
        restoreMemo(undo) {
          if (undo) segmentation.removeSegment(scene.key, NEW);
          else segmentation.addSegment(scene.key, { segmentIndex: NEW });
        },
      });
      expect([history.undo(), history.redo()]).toEqual([true, true]);
    });
    expect(states[3].rows).toEqual([3, NEW]);
    expect(scene.layerCount()).toBe(2);
    for (let round = 0; round < 2; round++) {
      for (const state of states.slice(0, 3).reverse()) {
        expect(history.undo()).toBe(true);
        expect(scene.state()).toEqual(state);
      }
      expect(scene.layerCount()).toBe(1);
      for (const state of states.slice(1)) {
        expect(history.redo()).toBe(true);
        expect(scene.state()).toEqual(state);
      }
    }
  });

  it('adds and deletes without steps of its own', async () => {
    const scene = await open();
    const push = () => {
      const run = (undo) => {
        if (undo) segmentation.removeSegment(scene.key, NEW);
        else segmentation.addSegment(scene.key, { segmentIndex: NEW });
      };
      run(false);
      history.clear();
      history.push({ restoreMemo: run });
    };
    push();
    scene.select(NEW);
    scene.stroke('paint', line);
    const painted = scene.state();
    expect(history.undo()).toBe(true);
    expect(history.undo()).toBe(true);
    expect(scene.state().rows).toEqual([1, 2, 3]);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(scene.state().rows).toEqual([1, 2, 3, NEW]);
    // That is another segment, so the stroke does not go into it.
    expect(history.redo()).toBe(false);
    expect(scene.state().stored).toEqual({});
    expect(painted.stored[NEW].length).toBeGreaterThan(0);
    expect(history.undo()).toBe(true);
    expect(scene.state().rows).toEqual([1, 2, 3]);
  });
});

describe('segments with contours', () => {
  async function draw() {
    const scene = await openContourScene({ slices: 5 });
    scenes.push(scene);
    await scene.go(0);
    scene.ring([8, 8], 3);
    await settled();
    await scene.go(4);
    scene.ring([8, 8], 5);
    return scene;
  }
  const duplicate = (scene, to) =>
    segmentation.copySegment({
      from: scene.target(1),
      to: { segmentationId: scene.key, segmentIndex: to },
    });

  it('are copied and deleted in a group that nobody sees half done', async () => {
    const scene = await draw();
    await settled();
    history.clear();
    const before = scene.state();
    group(() => {
      segmentation.addSegment(scene.key);
      expect(duplicate(scene)).toBe(NEW);
      expect(duplicate(scene, 2)).toBe(2);
      segmentation.removeSegment(scene.key, 1);
    });
    const after = scene.state();
    expect(after.rows).toEqual([2, 3, NEW]);
    for (const [move, state] of [
      ['undo', before],
      ['redo', after],
      ['undo', before],
    ]) {
      const seen = await eventsOf(
        () => expect(history[move]()).toBe(true),
        () => [scene.state(), history.undo()]
      );
      const names = seen.map(({ name }) => name);
      expect(names).toEqual(
        expect.arrayContaining(['ANNOTATION_ADDED', 'ANNOTATION_REMOVED'])
      );
      for (const { state: now } of seen) expect(now).toEqual([state, false]);
      await settled();
      expect(scene.state()).toEqual(state);
    }
  });

  it('send nothing when their group cannot finish', async () => {
    const scene = await draw();
    await settled();
    history.clear();
    let ready = true;
    group(() => {
      history.push({
        canRestore: (_undo, presence) => !!presence || ready,
        restoreMemo() {},
      });
      expect(duplicate(scene)).toBe(3);
      segmentation.removeSegment(scene.key, 1);
    });
    const before = scene.state();
    ready = false;
    expect(await eventsOf(() => expect(history.undo()).toBe(false))).toEqual(
      []
    );
    expect(scene.state()).toEqual(before);
    ready = true;
    expect(history.undo()).toBe(true);
    expect(scene.state().rows).toEqual([1, 2]);
  });

  it('take along what interpolation still has to add', async () => {
    const scene = await draw();
    await settled();
    const between = () => area(scene.on(3)[0].data.contour.polyline);
    const before = between();
    // The slices between two contours follow after the stroke.
    scene.ring([11, 8], 4);
    expect(segmentation.removeSegment(scene.key, 1)).toBe(true);
    await settled();
    expect(scene.contours()).toEqual([]);
    expect(history.undo()).toBe(true);
    await settled();
    expect(scene.summary()).toBe('0 1* 2* 3* 4');
    expect(between()).toBeGreaterThan(before + 1);
    expect(history.redo()).toBe(true);
    await settled();
    expect(scene.contours()).toEqual([]);
  });

  it('keep a contour that the application put into the copy', async () => {
    const scene = await draw();
    await settled();
    expect(duplicate(scene)).toBe(3);
    const copied = scene.state();
    scene.store(Freehand.toolName, corners(1, 3), {
      z: 2,
      segmentIndex: 3,
      uid: 'loaded',
    });
    const loaded = scene.state();
    expect(history.undo()).toBe(true);
    expect(scene.state().rows).toEqual([1, 2, 3]);
    expect(scene.summary(3)).toBe('2');
    expect(history.redo()).toBe(true);
    expect(scene.state()).toEqual(loaded);
    expect(copied.rows).toEqual([1, 2, 3]);
  });
});

it('keeps the images of a deleted overlapping segment only for its step', async () => {
  const scene = await open();
  scene.select(1);
  scene.stroke('paint', line);
  const index = copy(scene, 1);
  expect(scene.layerCount()).toBe(2);
  const layers = getLabelmaps(maskOf(scene));
  const [imageId] = layers.at(-1).imageIds;
  layers.length = 0;
  segmentation.removeSegment(scene.key, index);
  expect(scene.layerCount()).toBe(1);
  // The cache may need room, but Undo has to find the images.
  expect(cache.isImageEvictable(imageId)).toBe(false);
  expect(history.undo()).toBe(true);
  expect(scene.layerCount()).toBe(2);
  segmentation.removeSegmentation(scene.key);
  expect(cache.isImageEvictable(imageId)).toBe(true);
});
