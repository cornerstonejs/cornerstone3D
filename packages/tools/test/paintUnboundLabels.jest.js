import { cache, eventTarget } from '@cornerstonejs/core';
import { Enums, segmentation } from '../src';
import { draftPixels } from '../src/display/draftProjection';
import { volumeEdit } from '../src/utilities/segmentation/labelmapWrite';
import { history as timeline, openBrushScene, SIZE } from './brushScene';
import { random } from './editTimelineRandom';
import {
  changed,
  closeScene,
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
  voxels,
} from './labelmapScene';

// A label without a segment is data of an application. With overwriteMode
// "none" paint leaves it alone, as it leaves every other segment. The layers of
// the mask must make no difference, so each case runs with the segment alone on
// its layer and with a neighbor there.

const { modifySegment, modifySegments } = segmentation;
const { triggerSegmentationDataModified } =
  segmentation.triggerSegmentationEvents;
const ROOM = cache.getMaxCacheSize();
/** From here on nobody can make a layer. */
const fillCache = () => cache.setMaxCacheSize(1);
const emptyCache = () => cache.setMaxCacheSize(ROOM);
afterEach(emptyCache);

const count = Number(process.env.SEEDS ?? 120);
const first = Number(process.env.FIRST_SEED ?? 1);
jest.setTimeout(Math.max(30000, count * 100));

const LOOSE = 9;
const none = { overwriteMode: 'none' };
const row = (layer, ...labels) =>
  labels.forEach((label, i) => imagePixels(layer).setAtIndex(i, label));
const read = (layer, z = 0, view = (pixels) => pixels) =>
  Array.from({ length: 16 }, (_, i) =>
    view(imagePixels(layer, z)).getAtIndex(i)
  );
const preview = (viewport) => segmentation.getPreview(viewport);
const bindings = () =>
  segmentation.state.getSegmentation(segmentationId).representationData.Labelmap
    .segmentBindings;
const rows = () =>
  Object.keys(segmentation.state.getSegmentation(segmentationId).segments);

const STORAGE = {
  'alone on its layer': { segments: { 1: ['A', 1] } },
  'beside another segment': { segments: { 1: ['A', 1], 2: ['A', 2] } },
  'alone on another layer': {
    layers: { C: undefined, A: undefined },
    segments: { 1: ['A', 1], 2: ['C', 2] },
  },
};

describe.each(Object.entries(STORAGE))('a segment %s', (name, storage) => {
  const shares = name === 'beside another segment';
  let before;
  beforeEach(() => {
    openScene(storage);
    row('A', 1, LOOSE, 7, 0, LOOSE);
    imagePixels('A', 1).setAtIndex(1, LOOSE);
    // The neighbor is not under any mark.
    if (shares) imagePixels('A').setAtIndex(15, 2);
    if (name === 'alone on another layer') imagePixels('C').setAtIndex(15, 2);
    before = look();
  });
  afterEach(closeScene);

  const labels = (view) => {
    const own = [read('A', 0, view), read('A', 1, view)];
    return own.map((slice) => slice.map((label) => (label > 2 ? label : 0)));
  };
  const look = () => ({ own: voxels(), loose: labels(), layers: layerCount() });
  const marks = imageOf([1, 2, 3]);

  it.each([
    ['add', [0, 1, 2, 3]],
    ['set', [1, 2, 3]],
  ])('keeps them under %s, as one step', async (operation, own) => {
    expect(await modifySegment(segment(1), operation, marks, none)).toBe(true);
    const after = look();
    expect(after).toEqual({
      own: { ...before.own, 1: own },
      loose: before.loose,
      layers: before.layers + 1,
    });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(refused).not.toHaveBeenCalled();
    for (let round = 0; round < 2; round++) {
      expect(history.undo()).toBe(true);
      expect(look()).toEqual(before);
      expect(history.canUndo).toBe(false);
      expect(history.redo()).toBe(true);
      expect(look()).toEqual(after);
      expect(history.canRedo).toBe(false);
    }
  });

  it.each(['add', 'set'])(
    'shows both in a preview of %s',
    async (operation) => {
      const viewport = pane();
      const options = { ...none, preview: true };
      expect(await modifySegment(segment(1), operation, marks, options)).toBe(
        true
      );
      const pending = { stored: look(), shown: shown() };
      expect(pending.stored.own).toEqual(before.own);
      expect(pending.stored.loose).toEqual(before.loose);
      expect(labels(draftPixels)).toEqual(before.loose);
      expect(pending.shown[1]).toEqual(expect.arrayContaining([1, 2, 3]));
      // Accept keeps the mode of the proposal.
      setMode('all');
      expect(preview(viewport).accept()).toBe(true);
      const after = look();
      expect(after.own).toEqual(pending.shown);
      expect(after.loose).toEqual(before.loose);
      expect(history.undo()).toBe(true);
      expect({ stored: look(), shown: shown() }).toEqual(pending);
      expect(history.undo()).toBe(true);
      expect(look()).toEqual(before);
      expect(history.redo(2)).toBe(true);
      expect(look()).toEqual(after);
    }
  );

  it('is left as it was by Reject', async () => {
    const viewport = pane();
    await modifySegment(segment(1), 'add', marks, { ...none, preview: true });
    expect(preview(viewport).reject()).toBe(true);
    expect(look().own).toEqual(before.own);
    expect(look().loose).toEqual(before.loose);
    expect(history.undo(2)).toBe(true);
    expect(look()).toEqual(before);
  });

  it.each([true, false])(
    'needs no layer when nothing is in the way (preview: %s)',
    async (proposes) => {
      const viewport = pane();
      // A neighbor needs one for a preview, wherever it is.
      if (shares) segmentation.removeSegment(segmentationId, 2);
      const { layers } = look();
      const free = imageOf([0, 3, 5, 6]);
      const options = { ...none, preview: proposes };
      expect(await modifySegment(segment(1), 'add', free, options)).toBe(true);
      if (proposes) expect(preview(viewport).accept()).toBe(true);
      expect(look()).toEqual({
        own: { ...voxels(), 1: [0, 3, 5, 6] },
        loose: before.loose,
        layers,
      });
    }
  );

  it.each(['all', 'visible'])(
    'takes the ones on its layer with overwriteMode %s',
    async (overwriteMode) => {
      const options = { overwriteMode, viewport: pane() };
      expect(await modifySegment(segment(1), 'add', marks, options)).toBe(true);
      const after = look();
      expect(after.own[1]).toEqual([0, 1, 2, 3]);
      expect(after.loose[0].slice(0, 5)).toEqual([0, 0, 0, 0, LOOSE]);
      expect(after.layers).toBe(before.layers);
      expect(history.undo()).toBe(true);
      expect(look()).toEqual(before);
    }
  );

  it('loses nothing to a background brush or to Remove', async () => {
    const edit = volumeEdit({ segmentationId, segmentIndex: 1 }, none);
    const paint = { visit: (slice, pen) => slice || [1, 2, 3].map(pen.paint) };
    expect(edit.commit([{ marks: paint, scope: 'background' }])).toBe(true);
    expect(look()).toEqual({ ...before, own: { ...before.own, 1: [0, 3] } });
    expect(await modifySegment(segment(1), 'remove', marks, none)).toBe(true);
    expect(look()).toEqual(before);
  });

  it('writes nothing when the new layer has no room', async () => {
    const viewport = pane();
    fillCache();
    for (const proposes of [false, true]) {
      const options = { ...none, preview: proposes };
      expect(await modifySegment(segment(1), 'add', marks, options)).toBe(
        false
      );
      expect(lastRefusal()).toBe('representation');
    }
    expect(look()).toEqual(before);
    expect(changed).not.toHaveBeenCalled();
    expect(history.canUndo).toBe(false);
    expect(preview(viewport)).toBeUndefined();
    emptyCache();
    expect(await modifySegment(segment(1), 'add', marks, none)).toBe(true);
    expect(look().loose).toEqual(before.loose);
  });
});

describe('labels without a segment', () => {
  afterEach(closeScene);

  it('go by the binding and not by the number', async () => {
    // Segment 5 is stored as 2, so the labels 1 and 5 belong to nobody.
    openScene({ segments: { 5: ['A', 2] } });
    row('A', 2, 5, 1);
    const own = imageOf([0, 1, 2]);
    expect(await modifySegment(segment(5), 'add', own, none)).toBe(true);
    expect(read('A').slice(0, 3)).toEqual([0, 5, 1]);
    expect(voxels()).toEqual({ 5: [0, 1, 2] });
    // The new layer stores it as 1. That is not the label 1 of the old one.
    expect(await modifySegment(segment(5), 'set', imageOf([2]), none)).toBe(
      true
    );
    expect(read('A').slice(0, 3)).toEqual([0, 5, 1]);
    expect(history.undo(2)).toBe(true);
    expect(read('A').slice(0, 3)).toEqual([2, 5, 1]);
  });

  it('can be above 255', async () => {
    openScene({ wide: true, segments: { 1: ['A', 300] } });
    row('A', 300, 301, 65535);
    expect(await modifySegment(segment(1), 'add', imageOf([5]), none)).toBe(
      true
    );
    expect(layerCount()).toBe(1);
    expect(history.undo()).toBe(true);
    expect(await modifySegment(segment(1), 'add', imageOf([1, 2]), none)).toBe(
      true
    );
    expect(read('A').slice(0, 3)).toEqual([0, 301, 65535]);
    expect(voxels()).toEqual({ 1: [0, 1, 2] });
  });

  it('stay on every phase, and on each one the segment keeps its voxels', async () => {
    openScene({ groups: 2, segments: { 1: ['A', 1] } });
    for (const group of [1, 2]) {
      imagePixels('A', 0, group).setAtIndex(0, 1);
      imagePixels('A', 0, group).setAtIndex(1, LOOSE + group);
    }
    const phase = { ...none, dimensionGroupNumber: 2 };
    expect(await modifySegment(segment(1), 'add', imageOf([1]), phase)).toBe(
      true
    );
    const loose = () =>
      [1, 2].map((group) => imagePixels('A', 0, group).getAtIndex(1));
    expect(loose()).toEqual([LOOSE + 1, LOOSE + 2]);
    expect([voxels(1), voxels(2)]).toEqual([{ 1: [0] }, { 1: [0, 1] }]);
    expect(history.undo()).toBe(true);
    expect(loose()).toEqual([LOOSE + 1, LOOSE + 2]);
    expect([voxels(1), voxels(2)]).toEqual([{ 1: [0] }, { 1: [0] }]);
  });

  it('stay under a group of edits, which is stored as a whole or not at all', async () => {
    openScene({ segments: { 1: ['A', 1], 2: ['A', 2], 3: ['A', 3] } });
    row('A', 1, 2, 3, LOOSE);
    const before = [read('A'), voxels()];
    const edits = [
      { target: segment(1), operation: 'set', input: imageOf([4]) },
      { target: segment(2), operation: 'add', input: imageOf([3, 4]) },
    ];
    fillCache();
    expect(await modifySegments(edits, none)).toBe(false);
    emptyCache();
    expect([read('A'), voxels()]).toEqual(before);
    expect(changed).not.toHaveBeenCalled();
    expect(await modifySegments(edits, none)).toBe(true);
    const after = { 1: [4], 2: [1, 3, 4], 3: [2] };
    expect(voxels()).toEqual(after);
    expect(read('A')[3]).toBe(LOOSE);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(history.undo()).toBe(true);
    expect([read('A'), voxels()]).toEqual(before);
    expect(history.canUndo).toBe(false);
    expect(history.redo()).toBe(true);
    expect(voxels()).toEqual(after);
    expect(read('A')[3]).toBe(LOOSE);
  });

  it('stay below a mark that waits for a lock', async () => {
    openScene({
      layers: { A: undefined, C: undefined },
      segments: { 1: ['A', 1], 2: ['C', 2] },
    });
    row('A', 1, LOOSE);
    row('C', 0, 2);
    segment(2).lock();
    const viewport = pane();
    const options = { ...none, preview: true };
    const marks = imageOf([1, 2]);
    expect(await modifySegment(segment(1), 'add', marks, options)).toBe(true);
    expect(shown()[1]).toEqual([0, 2]);
    segment(2).unlock();
    expect(shown()).toEqual({ 1: [0, 1, 2], 2: [1] });
    expect(read('A', 0, draftPixels)[1]).toBe(LOOSE);
    expect(preview(viewport).accept()).toBe(true);
    expect(voxels()).toEqual({ 1: [0, 1, 2], 2: [1] });
    expect(read('A').slice(0, 3)).toEqual([0, LOOSE, 0]);
  });

  it('give no reason for a layer where a lock blocks every mark', async () => {
    openScene({
      layers: { A: undefined, C: undefined },
      segments: { 1: ['A', 1], 2: ['C', 2] },
    });
    row('A', 1, LOOSE);
    row('C', 0, 2);
    segment(2).lock();
    history.clear();
    expect(await modifySegment(segment(1), 'add', imageOf([1]), none)).toBe(
      false
    );
    expect(lastRefusal()).toBe('locked');
    expect(layerCount()).toBe(2);
    expect(read('A').slice(0, 2)).toEqual([1, LOOSE]);
    expect(history.canUndo).toBe(false);
  });

  describe('that an application writes under an open proposal', () => {
    let viewport;
    beforeEach(async () => {
      openScene({ segments: { 1: ['A', 1] } });
      row('A', 1);
      viewport = pane();
      const options = { ...none, preview: true };
      await modifySegment(segment(1), 'add', imageOf([1, 2]), options);
      expect(layerCount()).toBe(1);
      imagePixels('A').setAtIndex(1, LOOSE);
    });
    const accept = () => {
      expect(preview(viewport).accept()).toBe(true);
      expect(voxels()).toEqual({ 1: [0, 1, 2] });
      expect(read('A')[1]).toBe(LOOSE);
    };

    it('stay beside it after Accept, Undo and Redo', () => {
      accept();
      expect(history.undo()).toBe(true);
      expect(shown()).toEqual({ 1: [0, 1, 2] });
      expect(read('A', 0, draftPixels)[1]).toBe(LOOSE);
      expect(history.undo()).toBe(true);
      expect(voxels()).toEqual({ 1: [0] });
      expect(read('A')[1]).toBe(LOOSE);
      expect(history.redo(2)).toBe(true);
      expect(voxels()).toEqual({ 1: [0, 1, 2] });
    });

    it('stay when Accept has no room for a layer', () => {
      fillCache();
      expect(preview(viewport).accept()).toBe(false);
      expect(lastRefusal()).toBe('representation');
      emptyCache();
      expect(read('A').slice(0, 3)).toEqual([1, LOOSE, 0]);
      accept();
    });
  });

  it('that come while a result is calculated refuse it', async () => {
    openScene({ segments: { 1: ['A', 1] } });
    row('A', 1);
    const job = modifySegment(
      segment(1),
      'add',
      ({ mask }) => {
        mask.fill(0);
        mask[1] = 1;
        return mask;
      },
      none
    );
    imagePixels('A').setAtIndex(1, LOOSE);
    expect(await job).toBe(false);
    expect(read('A').slice(0, 2)).toEqual([1, LOOSE]);
    expect(layerCount()).toBe(1);
    expect(history.canUndo).toBe(false);
  });

  describe('never become a part of a new segment', () => {
    // The labels 2 and 3 are in use, so the number 2 needs another one.
    beforeEach(() => {
      openScene({ segments: { 1: ['A', 1], 5: ['A', 2] } });
      row('A', 1, 2, 3, 0, 0);
    });

    it('that a first stroke makes', () => {
      segmentation.segmentIndex.setActiveSegmentIndex(segmentationId, 2);
      const edit = volumeEdit({ segmentationId, segmentIndex: 2 }, none);
      const marks = { visit: (slice, { paint }) => slice || paint(4) };
      expect(edit.commit([{ marks }])).toBe(true);
      expect(voxels()).toEqual({ 1: [0], 2: [4], 5: [1] });
      expect(bindings()[2]).toEqual({ labelmapId: 'A', labelValue: 4 });
      expect(read('A')[2]).toBe(3);
      expect(history.undo()).toBe(true);
      // Nothing of the segment is left, and nothing keeps its row.
      expect(rows()).toEqual(['1', '5']);
      expect(read('A').slice(0, 5)).toEqual([1, 2, 3, 0, 0]);
      expect(history.redo()).toBe(true);
      expect(voxels()).toEqual({ 1: [0], 2: [4], 5: [1] });
    });

    it('that an application adds and fills', async () => {
      segmentation.addSegment(segmentationId, { segmentIndex: 2 });
      expect(voxels()).toEqual({ 1: [0], 5: [1] });
      const own = imageOf([4]);
      expect(await modifySegment(segment(2), 'set', own, none)).toBe(true);
      expect(read('A').slice(0, 5)).toEqual([1, 2, 3, 0, 4]);
    });

    it('but still belong to the number that they are', () => {
      segmentation.addSegment(segmentationId, { segmentIndex: 3 });
      expect(voxels()).toEqual({ 1: [0], 3: [2], 5: [1] });
    });
  });

  // The rule is short with this mode: an edit changes its own segment, and
  // nothing else in the mask.
  it(`stay in ${count} random sequences, and the storage makes no difference`, async () => {
    const LENGTH = 32;
    const layouts = Object.values({
      ...STORAGE,
      'two layers with labels': {
        layers: { A: undefined, C: undefined },
        segments: { 1: ['A', 1], 2: ['C', 1] },
      },
    });
    for (let seed = first; seed < first + count; seed++) {
      const results = [];
      for (const layout of layouts) {
        const next = random(seed);
        const int = (n) => Math.floor(next() * n);
        openScene({
          ...layout,
          segments: { 2: [layout.layers ? 'C' : 'A', 2], ...layout.segments },
        });
        setMode('none');
        const viewport = pane();
        const layers = Object.keys(layout.layers ?? { A: undefined });
        // Labels of nobody on every layer, where no segment is.
        const loose = [];
        for (let i = 0; i < LENGTH; i++) {
          const label = [0, 0, 1, 2, 7, 8, LOOSE][int(7)];
          if (label === 1) imagePixels('A', i >> 4).setAtIndex(i % 16, 1);
          else if (label > 2)
            for (const layer of layers) {
              imagePixels(layer, i >> 4).setAtIndex(i % 16, label);
              loose.push([layer, i, label]);
            }
        }
        const found = (view = (pixels) => pixels) =>
          loose.map(([layer, i]) => [
            layer,
            i,
            view(imagePixels(layer, i >> 4)).getAtIndex(i % 16),
          ]);
        const look = () =>
          [voxels(), shown()].map(({ 1: a = [], 2: b = [] }) => [a, b]);
        const states = [look()];
        const trace = [];
        for (let n = 0; n < 8; n++) {
          const kind = int(8);
          const index = 1 + int(2);
          const from = int(LENGTH - 8);
          const region = Array.from({ length: 1 + int(8) }, (_, i) => from + i);
          const { cursor } = history;
          const options = { preview: !int(2) };
          const operation = ['add', 'add', 'set', 'remove'][kind];
          const [[...stored], was] = look();
          let result;
          if (operation) {
            result = await modifySegment(
              segment(index),
              operation,
              imageOf(region),
              options
            );
          } else if (kind === 4) {
            const target = { segmentationId, segmentIndex: index };
            const erase = {
              visit: (slice, pen) =>
                region.forEach(
                  (i) => i >> 4 === slice && pen.erase(i - slice * 16)
                ),
            };
            result = !!volumeEdit(target)?.commit([
              { marks: erase, scope: 'everySegment' },
            ]);
          } else if (kind === 5) result = !!preview(viewport)?.accept();
          else if (kind === 6) result = !!preview(viewport)?.reject();
          else segment(index)[segment(index).isLocked ? 'unlock' : 'lock']();
          const now = look();
          trace.push([kind, index, result, now]);
          expect([seed, n, found()]).toEqual([seed, n, loose]);
          expect([seed, n, found(draftPixels)]).toEqual([seed, n, loose]);
          if (kind === 5 && result) expect(now[0]).toEqual(was);
          // Another segment never changes.
          if (kind < 5) expect(now[0][2 - index]).toEqual(stored[2 - index]);
          if (history.cursor > cursor) states.push(now);
        }
        for (let n = states.length - 2; n >= 0; n--) {
          expect([seed, n, history.undo()]).toEqual([seed, n, true]);
          expect([seed, n, look()[0]]).toEqual([seed, n, states[n][0]]);
          expect([seed, n, found()]).toEqual([seed, n, loose]);
        }
        for (let n = 1; n < states.length; n++) {
          expect([seed, n, history.redo()]).toEqual([seed, n, true]);
          expect([seed, n, look()[0]]).toEqual([seed, n, states[n][0]]);
          expect([seed, n, found()]).toEqual([seed, n, loose]);
        }
        results.push(trace);
        closeScene();
      }
      for (const trace of results.slice(1))
        expect([seed, trace]).toEqual([seed, results[0]]);
    }
  });
});

describe('a brush over a label without a segment', () => {
  let scene;
  const at = (x, y) => y * SIZE + x;
  const loose = [6, 7, 8, 9].map((x) => at(x, 8));
  /** Segment 2 is on the same layer or was moved to one of its own. */
  async function open({ mode = 'none', alone = true, ...images } = {}) {
    scene = await openBrushScene({ ...images, segments: { 1: {}, 2: {} } });
    scene.select(2);
    scene.stroke('paint', [
      [3, 13],
      [3.2, 13],
    ]);
    if (alone) segmentation.helpers.moveSegmentToPrivateLabelmap(scene.key, 2);
    for (const voxel of loose) scene.pixels().setAtIndex(voxel, LOOSE);
    scene.select(1);
    scene.setMode(mode);
    timeline.clear();
  }
  afterEach(() => scene.close());

  const look = () => ({
    stored: scene.voxels(),
    shown: scene.shown(),
    loose: loose.map((voxel) => scene.pixels().getAtIndex(voxel)),
    layers: scene.layerCount(),
  });
  const drawn = () =>
    loose.map((voxel) => draftPixels(scene.pixels()).getAtIndex(voxel));
  const across = [
    [5, 7],
    [10, 8],
  ];
  const beside = [
    [11, 2],
    [12, 2],
  ];
  const brushes = {
    'a circle': () => scene.stroke('paint', across),
    'a sphere': () => scene.stroke('sphere', across),
    'a threshold': () => scene.stroke('threshold', across),
    'an island': () => scene.stroke('island', across),
    ...Object.fromEntries(
      ['Circle', 'Rectangle', 'Sphere'].map((shape) => [
        shape + ' scissors',
        () => scene.cut(shape, across),
      ])
    ),
  };

  it.each(Object.entries(brushes))(
    'gives the same with %s, whatever is on the layer',
    async (_name, paint) => {
      const results = [];
      for (const alone of [true, false]) {
        await open({ alone });
        const before = look();
        expect(paint()).toBe(true);
        const after = look();
        expect(after.loose).toEqual(before.loose);
        expect(after.stored[2]).toEqual(before.stored[2]);
        expect(after.stored[1]).toEqual(expect.arrayContaining([loose[1]]));
        for (let round = 0; round < 2; round++) {
          expect(timeline.undo()).toBe(true);
          expect(look()).toEqual(before);
          expect(timeline.canUndo).toBe(false);
          expect(timeline.redo()).toBe(true);
          expect(look()).toEqual(after);
        }
        results.push(after.stored);
        if (alone) scene.close();
      }
      expect(results[1]).toEqual(results[0]);
    }
  );

  it.each([true, false])(
    'shows both while it draws and while it waits (alone on the layer: %s)',
    async (alone) => {
      await open({ alone });
      const before = look();
      for (const brush of ['paint', 'previewPaint']) {
        const drag = scene.press(brush, across[0]);
        drag.move([8, 8]);
        drag.move(across[1]);
        expect(drawn()).toEqual(before.loose);
        expect(scene.state().shown[1]).toEqual(
          expect.arrayContaining([loose[1]])
        );
        drag.release();
        if (brush === 'paint') {
          expect(timeline.undo()).toBe(true);
          expect(look()).toEqual(before);
          expect(timeline.canUndo).toBe(false);
        }
      }
      const pending = look();
      expect(drawn()).toEqual(before.loose);
      expect(segmentation.getPreview(scene.viewport).accept()).toBe(true);
      expect(look().stored).toEqual(pending.shown);
      expect(look().loose).toEqual(before.loose);
      expect(timeline.undo()).toBe(true);
      expect(look()).toEqual(pending);
      expect(timeline.undo()).toBe(true);
      expect(look()).toEqual(before);
    }
  );

  it('makes one layer at the first overlap, and none before', async () => {
    await open();
    const { layers } = look();
    for (const brush of ['paint', 'previewPaint']) {
      expect(scene.stroke(brush, beside)).toBe(true);
      expect(look().layers).toBe(layers);
    }
    scene.hover('previewPaint', [7, 8]);
    expect(look().layers).toBe(layers);
    for (let n = 1; n < 4; n++) {
      scene.stroke('paint', [across[0], [10, 7 + n]]);
      expect(look().layers).toBe(layers + 1);
    }
    expect(look().loose).toEqual(loose.map(() => LOOSE));
  });

  it('leaves nothing behind when the gesture is cancelled', async () => {
    await open();
    const before = look();
    const drag = scene.press('paint', across[0]);
    drag.move(across[1]);
    scene.toolOf('paint').cancel(scene.viewport.element);
    expect(look()).toEqual(before);
    expect(timeline.canUndo).toBe(false);
    drag.release();
    expect(look()).toEqual(before);
  });

  it('follows a label that an application writes under a proposal', async () => {
    await open();
    scene.stroke('previewPaint', beside);
    const { layers, stored } = look();
    const [voxel] = scene.state().pending[0][1];
    const { cursor } = timeline;
    scene.pixels().setAtIndex(voxel, LOOSE);
    triggerSegmentationDataModified(scene.key);
    expect(look().layers).toBe(layers + 1);
    expect(draftPixels(scene.pixels()).getAtIndex(voxel)).toBe(LOOSE);
    expect(scene.state().shown[1]).toContain(voxel);
    // Nobody made an edit, so there is no step.
    expect(timeline.cursor).toBe(cursor);
    expect(segmentation.getPreview(scene.viewport).accept()).toBe(true);
    expect(scene.voxels()[1]).toContain(voxel);
    expect(scene.pixels().getAtIndex(voxel)).toBe(LOOSE);
    expect(timeline.undo(2)).toBe(true);
    expect(scene.voxels()).toEqual(stored);
    expect(scene.pixels().getAtIndex(voxel)).toBe(LOOSE);
    expect(timeline.canUndo).toBe(false);
  });

  it('needs no layer for one that comes under an erase mark', async () => {
    await open();
    scene.stroke('paint', beside);
    scene.stroke('previewErase', beside);
    const { layers } = look();
    const voxel = -scene.state().pending[0][1][0];
    scene.pixels().setAtIndex(voxel, LOOSE);
    triggerSegmentationDataModified(scene.key);
    expect(look().layers).toBe(layers);
    expect(draftPixels(scene.pixels()).getAtIndex(voxel)).toBe(LOOSE);
    expect(segmentation.getPreview(scene.viewport).accept()).toBe(true);
    expect(look().layers).toBe(layers);
    expect(scene.pixels().getAtIndex(voxel)).toBe(LOOSE);
    expect(scene.voxels()[1]).toBeUndefined();
  });

  it('follows one that came while the proposal was closed', async () => {
    await open();
    scene.stroke('previewPaint', beside);
    const { shown: pending, layers } = look();
    const [voxel] = scene.state().pending[0][1];
    expect(segmentation.getPreview(scene.viewport).reject()).toBe(true);
    scene.pixels().setAtIndex(voxel, LOOSE);
    triggerSegmentationDataModified(scene.key);
    expect(look().layers).toBe(layers);
    for (let round = 0; round < 2; round++) {
      expect(timeline.undo()).toBe(true);
      expect(look().shown).toEqual(pending);
      expect(look().layers).toBe(layers + 1);
      expect(draftPixels(scene.pixels()).getAtIndex(voxel)).toBe(LOOSE);
      expect(timeline.redo()).toBe(true);
      expect(segmentation.getPreview(scene.viewport)).toBeUndefined();
      expect(scene.pixels().getAtIndex(voxel)).toBe(LOOSE);
    }
    expect(timeline.undo(2)).toBe(true);
    expect(look().layers).toBe(layers);
  });

  it.each(['paint', 'previewPaint'])(
    'finds it on any image of a stroke (%s)',
    async (brush) => {
      // The images have no common volume, so each has marks of its own.
      await open({ slices: 3, heights: [0, 1, 6] });
      const before = look();
      const drag = scene.press(brush, across[0]);
      drag.move(across[1]);
      await scene.page(1);
      drag.move(across[0]);
      drag.release();
      if (brush === 'previewPaint') {
        expect(drawn()).toEqual(before.loose);
        expect(segmentation.getPreview(scene.viewport).accept()).toBe(true);
      }
      expect(look().loose).toEqual(before.loose);
      expect(scene.state().stored[1]).toEqual(
        expect.arrayContaining([loose[1], SIZE * SIZE + at(5, 7)])
      );
      while (timeline.undo());
      expect(look()).toEqual(before);
    }
  );

  it('sends one event for each step', async () => {
    await open();
    const listener = jest.fn();
    const { SEGMENTATION_DATA_MODIFIED } = Enums.Events;
    eventTarget.addEventListener(SEGMENTATION_DATA_MODIFIED, listener);
    try {
      scene.stroke('paint', across);
      expect(listener).toHaveBeenCalledTimes(1);
      timeline.undo();
      expect(listener).toHaveBeenCalledTimes(2);
      timeline.redo();
      expect(listener).toHaveBeenCalledTimes(3);
    } finally {
      eventTarget.removeEventListener(SEGMENTATION_DATA_MODIFIED, listener);
    }
  });
});
