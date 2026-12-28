import { cache, imageLoader } from '@cornerstonejs/core';
import { annotation, segmentation } from '../src';
import { add } from '../src/utilities/contourSegmentation/logicalOperators';
import { insertSegment } from '../src/stateManagement/segmentation/segmentRow';
import { volumeEdit } from '../src/utilities/segmentation/labelmapWrite';
import { history, openBrushScene } from './brushScene';
import { openContourScene, settled } from './contourScene';

// A byte holds 255 labels. The segments after that get a layer that the library
// adds, and nobody sees a difference: not the other segments, not Undo and not
// the panes.

const FULL = 255;
const NEW = FULL + 1;
const line = [
  [4, 4],
  [6, 4],
];
const away = [
  [10, 11],
  [12, 11],
];
const rowsOf = (count) =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, {}]));

const scenes = [];
async function open(options) {
  const scene = await openBrushScene({ segments: rowsOf(FULL), ...options });
  scenes.push(scene);
  // The first and the last one have voxels next to the new strokes.
  for (const [index, points] of [
    [1, line],
    [FULL, away],
  ]) {
    scene.select(index);
    scene.stroke('paint', points);
  }
  return scene;
}
afterEach(() => {
  for (const scene of scenes.splice(0)) scene.close();
  history.size = 50;
});

const preview = (scene) => segmentation.getPreview(scene.viewport);
const labelmapOf = (scene) =>
  segmentation.state.getSegmentation(scene.key).representationData.Labelmap;
const layerOf = (scene, index) =>
  labelmapOf(scene).segmentBindings[index]?.labelmapId;
const labelOf = (scene, index) =>
  segmentation.helpers.getLabelValueForSegment(
    segmentation.state.getSegmentation(scene.key),
    index
  );
const copy = (scene, from) =>
  segmentation.copySegment({
    from: { segmentationId: scene.key, segmentIndex: from },
    to: { segmentationId: scene.key },
  });
/** Draw on a number that has no segment. */
const first = (scene, index, brush, points) => {
  scene.select(index);
  expect(scene.stroke(brush, points)).toBe(true);
};
/** No label is out of the range of the voxels, and no two segments share one. */
function checkLabels(scene) {
  const { labelmaps, segmentBindings } = labelmapOf(scene);
  const used = Object.values(segmentBindings).map(
    ({ labelmapId, labelValue }) => `${labelmapId}:${labelValue}`
  );
  expect(new Set(used).size).toBe(used.length);
  for (const { labelmapId, labelValue } of Object.values(segmentBindings)) {
    const [imageId] = labelmaps[labelmapId].imageIds;
    const Values = cache.getImage(imageId).voxelManager.getConstructor();
    expect(Values.of(labelValue)[0]).toBe(labelValue);
  }
}

/** Compare the scene after every Undo and every Redo. */
async function replays(scene, actions) {
  const { cursor } = history;
  const states = [scene.state()];
  for (const action of actions) {
    await action();
    states.push(scene.state());
    checkLabels(scene);
  }
  expect(history.cursor).toBe(cursor + actions.length);
  for (let round = 0; round < 2; round++) {
    for (let n = actions.length - 1; n >= 0; n--) {
      expect([n, history.undo()]).toEqual([n, true]);
      expect([n, scene.state()]).toEqual([n, states[n]]);
    }
    for (let n = 1; n <= actions.length; n++) {
      expect([n, history.redo()]).toEqual([n, true]);
      expect([n, scene.state()]).toEqual([n, states[n]]);
    }
    expect(history.canRedo).toBe(false);
  }
}

describe('a mask with as many segments as a byte has labels', () => {
  it('takes more of them, and each keeps its own voxels', async () => {
    const scene = await open();
    const { stored } = scene.state();
    await replays(scene, [
      () => expect(segmentation.addSegment(scene.key)).toBe(NEW),
      () => scene.stroke('paint', away),
      () => expect(segmentation.addSegment(scene.key)).toBe(NEW + 1),
      () => scene.stroke('paint', line),
    ]);
    const now = scene.state().stored;
    // The new ones take the voxels of the old ones, as on one layer.
    expect(now[NEW]).toEqual(stored[FULL]);
    expect(now[NEW + 1]).toEqual(stored[1]);
    expect(now[FULL]).toBeUndefined();
    expect(now[1]).toBeUndefined();
    // One more layer is enough for both.
    expect(scene.layerCount()).toBe(2);
    expect(layerOf(scene, NEW)).toBe(layerOf(scene, NEW + 1));
  });

  it.each(['paint', 'previewPaint'])(
    'takes the first stroke at the next numbers (%s)',
    async (brush) => {
      const scene = await open();
      const decide = () =>
        brush === 'previewPaint'
          ? [() => expect(preview(scene).accept()).toBe(true)]
          : [];
      await replays(scene, [
        () => first(scene, NEW, brush, line),
        () => first(scene, NEW + 1, brush, away),
        ...decide(),
      ]);
      const { rows, stored } = scene.state();
      expect(rows).toHaveLength(FULL + 2);
      expect(Object.keys(stored)).toEqual([`${NEW}`, `${NEW + 1}`]);
      expect(scene.layerCount()).toBe(2);
    }
  );

  it('gets no layer for a pointer that only rests on the image', async () => {
    const scene = await open();
    const before = scene.state();
    const picture = () => Object.keys(scene.picture());
    // A number with a label shows what a click would paint.
    scene.select(3);
    scene.hover('previewPaint', line[0]);
    expect(scene.state().shown).toHaveProperty('3');
    scene.select(NEW);
    scene.hover('previewPaint', line[0]);
    expect(scene.state().shown).toEqual(before.stored);
    expect(picture()).toEqual(Object.keys(before.stored));
    expect(scene.layerCount()).toBe(1);
    first(scene, NEW, 'previewPaint', line);
    expect(scene.layerCount()).toBe(2);
    expect(picture()).toContain(`${NEW}`);
  });

  it.each(['none', 'visible'])(
    'lets the new ones overlap with overwriteMode %s',
    async (mode) => {
      const scene = await open();
      scene.setMode(mode);
      const { stored } = scene.state();
      await replays(scene, [
        () => segmentation.addSegment(scene.key, {}, { select: false }),
        () => segmentation.addSegment(scene.key, {}, { select: false }),
        () => first(scene, NEW, 'previewPaint', line),
        () => first(scene, NEW + 1, 'previewPaint', line),
        () => expect(preview(scene).accept()).toBe(true),
      ]);
      const now = scene.state().stored;
      expect(now[NEW + 1]).toEqual(stored[1]);
      if (mode === 'none')
        expect([now[1], now[NEW]]).toEqual([stored[1], stored[1]]);
    }
  );

  it('takes a copy and gives a deleted one back', async () => {
    const scene = await open();
    const { stored } = scene.state();
    await replays(scene, [
      () => expect(copy(scene, 1)).toBe(NEW),
      () => expect(copy(scene, FULL)).toBe(NEW + 1),
      () => segmentation.removeSegment(scene.key, NEW),
      () => segmentation.removeSegment(scene.key, NEW + 1),
      () => expect(segmentation.addSegment(scene.key)).toBe(NEW),
    ]);
    expect(scene.state().stored).toEqual(stored);
    expect(history.undo(3)).toBe(true);
    expect(scene.state().stored).toEqual({
      ...stored,
      [NEW]: stored[1],
      [NEW + 1]: stored[FULL],
    });
  });

  it('keeps a waiting stroke while others come and go around it', async () => {
    const scene = await open();
    let pending;
    await replays(scene, [
      () => segmentation.addSegment(scene.key, {}, { select: false }),
      () => {
        first(scene, NEW + 1, 'previewPaint', line);
        ({ pending } = scene.state());
      },
      // Its only neighbor on the new layer goes.
      () => segmentation.removeSegment(scene.key, NEW),
      // The first layer gets room again.
      () => segmentation.removeSegment(scene.key, 7),
      () => segmentation.addSegment(scene.key, { segmentIndex: 300 }),
      () => expect(preview(scene).accept()).toBe(true),
    ]);
    expect(scene.state().stored[NEW + 1]).toEqual(pending[0][1]);
    expect(layerOf(scene, 300)).toBe(layerOf(scene, 1));
    expect(layerOf(scene, NEW + 1)).not.toBe(layerOf(scene, 1));
  });

  it('leaves no layer behind after Undo of the step that it came with', async () => {
    const scene = await open();
    segmentation.addSegment(scene.key);
    expect(scene.layerCount()).toBe(2);
    expect(history.undo()).toBe(true);
    // The step before it takes the layer along. An older one does not need it.
    expect(history.undo()).toBe(true);
    expect(scene.layerCount()).toBe(1);
    expect(history.redo(2)).toBe(true);
    expect(scene.layerCount()).toBe(2);
    expect(scene.state().rows).toContain(NEW);
    // Now an application uses it, so it stays with its voxels.
    scene.write(NEW, 5);
    while (history.undo());
    expect(scene.state().stored).toEqual({ [NEW]: [5] });
  });

  it('leaves the new layer to an application that uses it', async () => {
    const scene = await open();
    segmentation.addSegment(scene.key);
    const layer = labelmapOf(scene).labelmaps[layerOf(scene, NEW)];
    expect(history.undo()).toBe(true);
    // A label without a segment is data of the application too.
    const { voxelManager } = cache.getImage(layer.imageIds[0]);
    voxelManager.setAtIndex(7, 9);
    expect(history.undo()).toBe(true);
    expect(scene.layerCount()).toBe(2);
    voxelManager.setAtIndex(7, 0);
    expect(history.redo()).toBe(true);
    // So is a segment that it loads there, before anybody draws it.
    segmentation.updateSegmentations([
      { segmentationId: scene.key, payload: { segments: { [NEW]: {} } } },
    ]);
    expect(layerOf(scene, NEW)).toBe(layer.labelmapId);
    while (history.undo());
    expect(scene.layerCount()).toBe(2);
    expect(scene.state().rows).toContain(NEW);
    checkLabels(scene);
  });

  it('keeps the last label for a stroke that waits', async () => {
    const scene = await openBrushScene({ segments: rowsOf(FULL - 1) });
    scenes.push(scene);
    await replays(scene, [
      () => first(scene, FULL, 'previewPaint', line),
      () => first(scene, NEW, 'previewPaint', away),
      () => expect(preview(scene).accept()).toBe(true),
    ]);
    const [below, above] = [FULL, NEW].map((n) => scene.state().stored[n]);
    expect(below.filter((voxel) => above.includes(voxel))).toEqual([]);
    expect(layerOf(scene, FULL)).toBe(layerOf(scene, 1));
    expect(layerOf(scene, NEW)).not.toBe(layerOf(scene, 1));
  });

  it('keeps the last label for a stroke that Redo brings back', async () => {
    const scene = await openBrushScene({ segments: rowsOf(FULL - 1) });
    scenes.push(scene);
    first(scene, FULL, 'previewPaint', line);
    const pending = scene.state();
    expect(history.undo()).toBe(true);
    // The user only looks at the next number, which has no label there.
    scene.select(NEW);
    scene.hover('previewPaint', away[0]);
    expect(scene.layerCount()).toBe(1);
    scene.select(FULL);
    expect(history.redo()).toBe(true);
    expect(scene.state()).toEqual(pending);
  });

  it('gives the last label to a segment that the application loads', async () => {
    const scene = await openBrushScene({ segments: rowsOf(FULL - 1) });
    scenes.push(scene);
    first(scene, FULL, 'previewPaint', line);
    // There is no other label, so the stroke has no place any more.
    segmentation.updateSegmentations([
      { segmentationId: scene.key, payload: { segments: { [NEW]: {} } } },
    ]);
    expect(layerOf(scene, NEW)).toBe(layerOf(scene, 1));
    expect(preview(scene)).toBeUndefined();
    expect(scene.state().stored).toEqual({});
    checkLabels(scene);
  });

  it('takes an edit of a number without a segment, and never half a row', async () => {
    const scene = await open();
    const mask = segmentation.state.getSegmentation(scene.key);
    const row = { segmentIndex: NEW, segmentUID: 'new', label: 'New' };
    expect(() => insertSegment(mask, row)).toThrow(RangeError);
    expect(mask.segments[NEW]).toBeUndefined();
    expect(mask.segmentOrder ?? []).not.toContain(NEW);
    scene.select(NEW);
    const target = { segmentationId: scene.key, segmentIndex: NEW };
    const edit = volumeEdit(target, {
      viewport: scene.viewport,
      singleImage: {
        id: labelmapOf(scene).labelmaps[layerOf(scene, 1)].imageIds[0],
      },
    });
    expect(edit).toBeUndefined();
    const grid = { imageIds: scene.imageIds };
    const whole = volumeEdit(target, { grids: [grid] });
    const marks = { visit: (_slice, { paint }) => paint(3) };
    expect(whole.commit([{ marks }])).toBe(true);
    expect(scene.state().stored[NEW]).toEqual([3]);
  });

  // The 6.0 betas threw a RangeError where no label is free, and applications
  // used it to add a layer of their own.
  it('answers with the number while there is no label, and changes nothing', async () => {
    const scene = await open();
    const before = scene.state();
    const { cursor } = history;
    expect(labelOf(scene, FULL)).toBe(FULL);
    expect(labelOf(scene, NEW)).toBe(NEW);
    // So the answer is no label that these images can hold.
    expect(Uint8Array.of(labelOf(scene, NEW))[0]).toBe(0);
    expect(labelmapOf(scene).segmentBindings).not.toHaveProperty(`${NEW}`);
    expect(scene.state()).toEqual(before);
    expect(scene.layerCount()).toBe(1);
    expect(history.cursor).toBe(cursor);
  });

  it.each([
    ['a new row', (scene) => segmentation.addSegment(scene.key) === NEW],
    [
      'the first stroke',
      (scene) => {
        scene.select(NEW);
        return scene.stroke('paint', away);
      },
    ],
  ])('stores where the binding says after %s', async (_name, make) => {
    const scene = await open();
    const { stored } = scene.state();
    // A lock of another segment is no reason to refuse the layer.
    segmentation.get(scene.key).segment(1).lock();
    expect(make(scene)).toBe(true);
    const live = segmentation.get(scene.key).segment(NEW);
    const grid = { imageIds: scene.imageIds };
    expect(
      await segmentation.modifySegment(live, 'add', { grid, runs: [3, 5] })
    ).toBe(true);
    const { labelmaps, segmentBindings } = labelmapOf(scene);
    const { labelmapId, labelValue } = segmentBindings[NEW];
    expect(labelOf(scene, NEW)).toBe(labelValue);
    expect(labelValue).not.toBe(NEW);
    expect(labelmapId).not.toBe(layerOf(scene, 1));
    expect(scene.layerCount()).toBe(2);
    const { voxelManager } = cache.getImage(labelmaps[labelmapId].imageIds[0]);
    expect([3, 4].map((i) => voxelManager.getAtIndex(i))).toEqual([
      labelValue,
      labelValue,
    ]);
    // Nothing went into the full layer.
    expect(scene.state().stored[1]).toEqual(stored[1]);
    checkLabels(scene);
  });

  it('takes the wide layer of an application, and adds none', async () => {
    const scene = await open();
    const labelmap = labelmapOf(scene);
    const own = imageLoader.createAndCacheDerivedImages(scene.imageIds, {
      targetBuffer: { type: 'Uint16Array' },
    });
    segmentation.updateSegmentations([
      {
        segmentationId: scene.key,
        payload: {
          representationData: {
            Labelmap: {
              ...labelmap,
              primaryLabelmapId: 'own',
              labelmaps: {
                ...labelmap.labelmaps,
                own: {
                  labelmapId: 'own',
                  storageKind: 'stack',
                  imageIds: own.map(({ imageId }) => imageId),
                  referencedImageIds: scene.imageIds,
                },
              },
            },
          },
        },
      },
    ]);
    expect(labelOf(scene, NEW)).toBe(NEW);
    expect(segmentation.addSegment(scene.key)).toBe(NEW);
    expect(scene.stroke('paint', away)).toBe(true);
    expect(labelmapOf(scene).segmentBindings[NEW]).toEqual({
      labelmapId: 'own',
      labelValue: NEW,
    });
    expect(scene.layerCount()).toBe(2);
    checkLabels(scene);
  });

  it('ends a stroke that waits when the application replaces a full mask', async () => {
    const scene = await open();
    first(scene, NEW, 'previewPaint', line);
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
    expect(preview(scene)).toBeUndefined();
    expect(scene.layerCount()).toBe(1);
    first(scene, NEW, 'paint', line);
    expect(Object.keys(scene.state().stored)).toEqual([`${NEW}`]);
  });

  it('adds a layer whenever the last one is full', async () => {
    const scene = await open();
    history.size = 5;
    for (let n = 0; n <= FULL; n++) segmentation.addSegment(scene.key);
    expect(scene.layerCount()).toBe(3);
    checkLabels(scene);
    scene.stroke('paint', line);
    const last = 2 * FULL + 1;
    expect(scene.state().rows.at(-1)).toBe(last);
    expect(Object.keys(scene.state().stored)).toEqual([`${FULL}`, `${last}`]);
  });
});

describe('contours of a mask that also has a full labelmap', () => {
  const recorded = { recordHistory: true };
  async function openContours() {
    const scene = await openContourScene({ slices: 2 });
    scenes.push(scene);
    const { key: segmentationId, imageIds } = scene;
    segmentation.updateSegmentations([
      { segmentationId, payload: { segments: rowsOf(FULL) } },
    ]);
    const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
    segmentation.addRepresentationData({
      segmentationId,
      type: 'Labelmap',
      data: {
        imageIds: images.map(({ imageId }) => imageId),
        referencedImageIds: imageIds,
      },
    });
    history.clear();
    await scene.go(0);
    for (const index of [1, 2]) {
      segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, index);
      scene.ring([7 + index, 8], 4);
    }
    return scene;
  }

  it.each([
    [
      'a drawing',
      (scene) => {
        segmentation.segmentIndex.setActiveSegmentIndex(scene.key, NEW);
        scene.ring([8, 8], 3);
      },
    ],
    ['a copy', (scene) => expect(copy(scene, 1)).toBe(NEW)],
    [
      'a combination',
      (scene) =>
        expect(
          add(scene.target(1), scene.target(2), { segmentationId: scene.key })
        ).toBe(NEW),
    ],
    [
      'an import',
      (scene) => {
        const contour = JSON.parse(JSON.stringify(scene.contours()[0]));
        contour.annotationUID = 'imported';
        contour.data.segmentation.segmentIndex = NEW;
        annotation.state.addAnnotation(contour, recorded);
      },
    ],
  ])('get a label for the next segment with %s', async (_name, edit) => {
    const scene = await openContours();
    const { cursor } = history;
    const before = scene.state();
    edit(scene);
    await settled();
    const after = scene.state();
    expect(history.cursor).toBe(cursor + 1);
    expect(after.rows).toContain(NEW);
    expect(scene.on(0, NEW)).toHaveLength(1);
    checkLabels(scene);
    expect(layerOf(scene, NEW)).not.toBe(layerOf(scene, 1));
    for (let round = 0; round < 2; round++) {
      expect(history.undo()).toBe(true);
      expect(scene.state()).toEqual(before);
      expect(history.redo()).toBe(true);
      expect(scene.state()).toEqual(after);
      checkLabels(scene);
    }
  });

  it('change nothing when no layer can be added', async () => {
    const scene = await openContours();
    const { cursor } = history;
    const before = scene.state();
    // Nobody can tell where the slices of another layer have to be.
    const [layer] = Object.values(labelmapOf(scene).labelmaps);
    cache.removeImageLoadObject(layer.imageIds[1], { force: true });
    expect(() =>
      add(scene.target(1), scene.target(2), { segmentationId: scene.key })
    ).toThrow(RangeError);
    expect(scene.state()).toEqual(before);
    expect(history.cursor).toBe(cursor);
  });
});
