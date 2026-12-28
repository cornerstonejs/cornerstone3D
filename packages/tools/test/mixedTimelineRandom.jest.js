import { cache, eventTarget, imageLoader } from '@cornerstonejs/core';
import { timelineOf } from '@cornerstonejs/core/utilities/historyMemo/bridge';
import { annotation, context, Enums, segmentation } from '../src';
import { draftPixels } from '../src/display/draftProjection';
import { proposalsOf } from '../src/display/proposals';
import { segmentationEntry } from '../src/stateManagement/records';
import { setAnnotationLabel } from '../src/utilities';
import { SIZE } from './brushScene';
import { Freehand, history, openContourScene, settled } from './contourScene';
import { random } from './editTimelineRandom';

// One timeline for everything: two masks, contours with interpolation, and
// measurements. Groups hold any of them, also a step of the application that
// fails or refuses, and a listener can edit in the middle of an event. Every
// position in history has to give the same scene at each visit, also in a 4D
// series. `SEEDS=500` runs more, and `FIRST_SEED` names where they begin.
const count = Number(process.env.SEEDS ?? 8);
const first = Number(process.env.FIRST_SEED ?? 1);
// Each of these found a bug. In 44780 a step of the application fails during
// Undo, after its group moved the segment of a proposal to another layer.
const KNOWN = [44780];
jest.setTimeout(Math.max(60000, count * 3000));

const SLICES = 3;
const LENGTH = SIZE * SIZE * SLICES;
const recorded = { recordHistory: true };
const CONTOURS = [
  ...['ring', 'ring', 'ring', 'cut', 'erase', 'move', 'thin'],
  ...['addRow', 'removeRow', 'copyRow'],
];
const MASKS = [
  ...['paint', 'paint', 'eraser', 'edit', 'edit', 'group2', 'clear', 'copy'],
  ...['propose', 'propose', 'propose2', 'propose2', 'accept', 'accept'],
  ...['reject', 'addSegment', 'removeSegment', 'layer', 'lock', 'rename'],
];
const MEASUREMENTS = ['length', 'drag', 'label', 'eraseLength'];
const NESTED = [...CONTOURS, ...MASKS, ...MEASUREMENTS];
const KINDS = [
  ...NESTED,
  ...['group', 'group', 'application', 'application', 'convert'],
  ...['undo', 'undo', 'undo', 'redo', 'redo'],
];

function actionsOf(seed) {
  const next = random(seed);
  const int = (n) => Math.floor(next() * n);
  const action = (nested) => {
    const kinds = nested ? NESTED : KINDS;
    const kind = kinds[int(kinds.length)];
    return {
      kind,
      z: int(SLICES),
      phase: int(2),
      pick: int(60),
      at: [5 + int(6), 5 + int(6)],
      radius: 2 + int(3),
      start: int(LENGTH - 60),
      size: 4 + int(50),
      // The event of this action that a listener answers with an edit.
      listens: !nested && int(6) === 0 ? 1 + int(4) : 0,
      // Undo of a step of the application that refuses or fails right away.
      breaks: kind === 'application' && int(3) > 0,
      ...(['group', 'application'].includes(kind) && {
        members: Array.from({ length: 2 + int(2) }, () => action(true)),
      }),
    };
  };
  return Array.from({ length: 6 + (seed % 9) }, () => action(false));
}

const nameOf = (action) =>
  `${action.kind} z${action.z}/${action.phase} p${action.pick} (${action.at}) r${action.radius}` +
  ` ${action.start}+${action.size}` +
  (action.listens ? ` heard at ${action.listens}` : '') +
  (action.breaks ? ' breaks' : '') +
  (action.members ? ` [${action.members.map(nameOf).join(', ')}]` : '');

const round = (value) =>
  Array.isArray(value) || ArrayBuffer.isView(value)
    ? Array.from(value, round)
    : Math.round(value * 100) / 100 + 0;

function difference(a, b, path = '') {
  if (JSON.stringify(a) === JSON.stringify(b)) return [];
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object')
    return [`${path}: ${JSON.stringify(a)} is now ${JSON.stringify(b)}`];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].flatMap((key) =>
    difference(a[key], b[key], `${path}.${key}`)
  );
}

const APPLICATION = 'the application failed';
const HEARD =
  /SEGMENTATION_DATA_MODIFIED|SEGMENTATION_MODIFIED|ANNOTATION_MODIFIED|ANNOTATION_ADDED/;

async function play(actions, overwriteMode, phases) {
  const scene = await openContourScene({ slices: SLICES, phases });
  /** The image of an action in the stack. */
  const imageOf = ({ z, phase }) => z + (phase % phases) * SLICES;
  const { viewport, key: contours, maskKey, imageIds, group } = scene;
  const second = maskKey + '-second';
  const images = imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
  segmentation.addSegmentations([
    {
      segmentationId: second,
      segments: { 1: {}, 2: {} },
      representation: {
        type: 'Labelmap',
        data: {
          imageIds: images.map(({ imageId }) => imageId),
          referencedImageIds: imageIds,
        },
      },
    },
  ]);
  segmentation.setOverwriteMode(overwriteMode);
  history.clear();

  const maskOf = (id) => segmentation.state.getSegmentation(id);
  const rowsOf = (id) => Object.keys(maskOf(id).segments).map(Number);
  /** The voxels of every segment, stored or as the panes show them. */
  function read(id, view) {
    const { labelmaps, segmentBindings } =
      maskOf(id).representationData.Labelmap;
    const result = {};
    for (const [index, binding] of Object.entries(segmentBindings)) {
      const { imageIds: own, volumeId } = labelmaps[binding.labelmapId];
      const voxels = [];
      for (const imageId of own ?? cache.getVolume(volumeId).imageIds) {
        const image = cache.getImage(imageId);
        const pixels = view(image.voxelManager);
        const z = imageIds.indexOf(image.referencedImageId);
        for (let i = 0; i < SIZE * SIZE; i++)
          if (pixels.getAtIndex(i) === binding.labelValue)
            voxels.push(z * SIZE * SIZE + i);
      }
      if (voxels.length) result[index] = voxels.sort((a, b) => a - b).join();
    }
    return result;
  }
  const measurements = () =>
    annotation.state
      .getAllAnnotations()
      .filter(({ data }) => !data.segmentation);
  const look = () => ({
    contours: scene.state(),
    masks: [maskKey, second].map((id) => ({
      stored: read(id, (pixels) => pixels),
      shown: read(id, draftPixels),
      order: [...(maskOf(id).segmentOrder ?? [])],
      rows: Object.entries(maskOf(id).segments).map(([index, row]) => [
        index,
        row.label,
        !!row.locked,
      ]),
      // An open request without a result has none.
      strokes: [...proposalsOf(segmentationEntry(id))]
        .map(({ strokes }) => strokes.size)
        .filter(Boolean),
    })),
    measurements: measurements()
      .map(({ annotationUID, data }) => [
        annotationUID,
        data.label,
        round(data.handles.points),
      ])
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  });

  const activate = (activeSegmentationId) =>
    context.forViewport(viewport).configure({ activeSegmentationId });
  const maskFor = ({ pick }) => (pick % 4 ? maskKey : second);
  const rowOf = (id, { pick }) => rowsOf(id)[pick % rowsOf(id).length];
  const segmentOf = (id, action) =>
    rowOf(id, action) && segmentation.get(id).segment(rowOf(id, action));
  const other = (action) => ({
    ...action,
    pick: action.pick + 1,
    start: action.start + 5,
  });
  const region = ({ start, size }) => ({
    grid: {
      dimensions: [SIZE, SIZE, SLICES],
      origin: [0, 0, 0],
      spacing: [1, 1, 1],
      direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    },
    data: new Uint8Array(LENGTH).fill(1, start, start + size),
  });
  const contourOf = ({ pick }) =>
    scene.contours()[pick % scene.contours().length];
  const measurementOf = ({ pick }) =>
    measurements()[pick % measurements().length];
  /** Two segments of one mask in one edit. */
  function both(action, options) {
    const id = maskFor(action);
    if (rowsOf(id).length < 2) return;
    return segmentation.modifySegments(
      [
        {
          target: segmentOf(id, action),
          operation: 'add',
          input: region(action),
        },
        {
          target: segmentOf(id, other(action)),
          operation: action.pick % 2 ? 'set' : 'add',
          input: region(other(action)),
        },
      ],
      options
    );
  }
  let serial = 0;
  let fails = false;
  const run = {
    async ring(action, options) {
      if (!rowsOf(contours).length) return;
      activate(contours);
      group.setToolActive(Freehand.toolName, {
        bindings: [
          { mouseButton: 1 },
          { mouseButton: 1, modifierKey: Enums.KeyboardBindings.Shift },
        ],
      });
      await scene.go(imageOf(action));
      segmentation.segmentIndex.setActiveSegmentIndex(
        contours,
        rowOf(contours, action)
      );
      scene.ring(action.at, action.radius, options);
    },
    cut: (action) => run.ring(action, { cut: true }),
    erase: (action) =>
      contourOf(action) &&
      annotation.state.removeAnnotation(
        contourOf(action).annotationUID,
        recorded
      ),
    move(action) {
      const target = contourOf(action);
      if (!target) return;
      const { contour } = target.data;
      const polyline = contour.polyline.map(([x, y, z]) => [x + 0.5, y, z]);
      annotation.state.updateAnnotationData(
        target.annotationUID,
        { contour: { ...contour, polyline } },
        recorded
      );
    },
    thin: (action) =>
      rowOf(contours, action) &&
      segmentation.utilities.decimateContours(
        contours,
        rowOf(contours, action),
        { epsilon: 0.3 }
      ),
    addRow: () => segmentation.addSegment(contours),
    removeRow: (action) =>
      rowsOf(contours).length > 1 &&
      segmentation.removeSegment(contours, rowOf(contours, action)),
    copyRow: (action) =>
      rowOf(contours, action) &&
      segmentation.copySegment({
        from: scene.target(rowOf(contours, action)),
        to: { segmentationId: contours },
      }),

    async paint(action, brush = 'paint') {
      const index = rowOf(maskKey, action);
      if (!index) return;
      activate(maskKey);
      await viewport.setImageIdIndex(imageOf(action));
      if (maskOf(maskKey).activeSegmentIndex !== index)
        segmentation.segmentIndex.setActiveSegmentIndex(maskKey, index);
      const [x, y] = action.at;
      scene.stroke(brush, [action.at, [x + 3, y + 1]]);
    },
    eraser: (action) => run.paint(action, 'erase'),
    edit(action) {
      const segment = segmentOf(maskFor(action), action);
      const operation = ['add', 'remove', 'set'][action.pick % 3];
      return (
        segment &&
        segmentation.modifySegment(segment, operation, region(action), {
          viewport,
        })
      );
    },
    group2: (action) => both(action, { viewport }),
    propose(action) {
      const id = maskFor(action);
      activate(id);
      return (
        segmentOf(id, action) &&
        segmentation.modifySegment(
          segmentOf(id, action),
          action.pick % 2 ? 'set' : 'add',
          region(action),
          { viewport, preview: true }
        )
      );
    },
    propose2(action) {
      activate(maskFor(action));
      return both(action, { viewport, preview: true });
    },
    accept(action) {
      const id = maskFor(action);
      activate(id);
      const shown = JSON.stringify(read(id, draftPixels));
      if (!segmentation.getPreview(viewport)?.accept()) return;
      // Another phase can still have a proposal of its own.
      const now = JSON.stringify(read(id, draftPixels));
      if (!action.listens && now !== shown)
        throw new Error('Accept stored something else than the panes showed');
    },
    reject(action) {
      activate(maskFor(action));
      segmentation.getPreview(viewport)?.reject();
    },
    addSegment: (action) => segmentation.addSegment(maskFor(action)),
    removeSegment(action) {
      const id = maskFor(action);
      if (rowsOf(id).length > 1)
        segmentation.removeSegment(id, rowOf(id, action));
    },
    clear(action) {
      const id = maskFor(action);
      if (rowOf(id, action))
        segmentation.helpers.clearSegmentValue(id, rowOf(id, action));
    },
    copy(action) {
      const id = maskFor(action);
      if (!rowOf(id, action)) return;
      segmentation.copySegment({
        from: { segmentationId: id, segmentIndex: rowOf(id, action) },
        to: { segmentationId: action.pick % 2 ? maskKey : second },
      });
    },
    layer(action) {
      const id = maskFor(action);
      if (rowOf(id, action))
        segmentation.helpers.moveSegmentToPrivateLabelmap(
          id,
          rowOf(id, action)
        );
    },
    lock(action) {
      const id = [maskKey, second, contours][action.pick % 3];
      const segment = segmentOf(id, action);
      if (segment) segment[segment.isLocked ? 'unlock' : 'lock']();
    },
    rename(action) {
      const id = [maskKey, second, contours][action.pick % 3];
      const target = { segmentationId: id, segmentIndex: rowOf(id, action) };
      if (target.segmentIndex)
        segmentation.updateSegment(target, { label: 'name ' + action.start });
    },
    convert(action) {
      const options = { segmentationId: maskFor(action) };
      return action.pick % 2
        ? segmentation.helpers.convertStackToVolumeLabelmap(options)
        : segmentation.helpers.convertVolumeToStackLabelmap({
            ...options,
            options: { removeOriginal: true },
          });
    },

    length({ at: [x, y], z }) {
      const points = [
        [x, y, z],
        [x + 4, y, z],
      ];
      annotation.state.addAnnotation(
        {
          annotationUID: `length-${serial++}`,
          highlighted: false,
          isVisible: true,
          invalidated: true,
          metadata: { toolName: 'Length', ...viewport.getViewReference() },
          data: {
            label: '',
            cachedStats: {},
            handles: { points, activeHandleIndex: null },
          },
        },
        { viewport, ...recorded }
      );
    },
    drag(action) {
      const target = measurementOf(action);
      if (!target) return;
      const { handles } = target.data;
      const points = handles.points.map(([x, y, z]) => [x + 1, y, z]);
      annotation.state.updateAnnotationData(
        target.annotationUID,
        { handles: { ...handles, points } },
        recorded
      );
    },
    label: (action) =>
      measurementOf(action) &&
      setAnnotationLabel(
        measurementOf(action),
        undefined,
        'label ' + action.start,
        recorded
      ),
    eraseLength: (action) =>
      measurementOf(action) &&
      annotation.state.removeAnnotation(
        measurementOf(action).annotationUID,
        recorded
      ),

    async group({ members }, before = () => {}) {
      history.startGroupRecording();
      try {
        for (const [n, member] of members.entries()) {
          before(n);
          await run[member.kind](member);
        }
      } finally {
        history.endGroupRecording();
      }
    },
    /** A group with a member that can refuse Undo and Redo, or fail there. */
    application(action) {
      const refuses = action.pick % 3 === 0;
      return run.group(action, (n) => {
        if (n !== action.pick % 2) return;
        history.push({
          canRestore: () => !(fails && refuses),
          restoreMemo() {
            if (fails && !refuses) throw new Error(APPLICATION);
          },
        });
      });
    },
  };

  let problem;
  const states = [look()];
  /** The first visit of a position tells what every later one has to give. */
  function visit(label) {
    const position = history.cursor;
    const now = look();
    states[position] ??= now;
    const changes = difference(states[position], now).slice(0, 4);
    if (changes.length)
      problem ??= `${label}, at step ${position}: ${changes.join('; ')}`;
  }
  /** Returns whether history moved. */
  async function walk(undo, label) {
    const { cursor } = history;
    const before = look();
    const steps = history.entries.length;
    let moved;
    try {
      moved = undo ? history.undo() : history.redo();
    } catch (error) {
      if (error.message !== APPLICATION) throw error;
    }
    await settled();
    if (moved) {
      if (history.cursor !== cursor + (undo ? -1 : 1))
        problem ??= `${label} went from step ${cursor} to ${history.cursor}`;
      visit(label);
      return true;
    }
    // Refused, or failed halfway: nothing of the step may stay.
    const changes = difference(before, look()).slice(0, 4);
    if (changes.length) problem ??= `${label} left ${changes.join('; ')}`;
    if (moved === undefined) {
      if (history.entries.length !== steps - 1)
        problem ??= `${label}: the broken step is still there`;
      // The steps around it have lost their neighbor.
      history.clear();
      states.splice(0, Infinity, look());
    }
    return false;
  }

  let heard = 0;
  let listener;
  const send = eventTarget.dispatchEvent;
  eventTarget.dispatchEvent = function (event) {
    if (timelineOf(history).replaying() && !/_CACHE_/.test(event.type))
      problem ??= `${event.type} in the middle of a replay`;
    const result = send.call(this, event);
    if (heard && HEARD.test(event.type) && --heard === 0) listener();
    return result;
  };
  try {
    for (const [n, action] of actions.entries()) {
      const label = `${n} ${action.kind}`;
      if (['undo', 'redo'].includes(action.kind)) {
        fails = action.pick % 2 === 0;
        await walk(action.kind === 'undo', label);
        fails = false;
      } else {
        const { cursor } = history;
        const steps = history.entries.length;
        heard = action.listens;
        listener = () =>
          run[['edit', 'rename', 'label', 'drag'][action.pick % 4]](action);
        await run[action.kind](action);
        await settled();
        await settled();
        heard = 0;
        // A listener can add steps that nobody has visited yet.
        if (history.cursor !== cursor || history.entries.length !== steps) {
          states.length = Math.min(states.length, cursor + 1);
          states[history.cursor] = undefined;
        } else if (!history.canRedo) states.length = cursor + 1;
        visit(label);
        if (action.breaks && !problem) {
          fails = true;
          await walk(true, `${label} that breaks`);
          fails = false;
        }
      }
      if (problem) break;
    }
    for (let trip = 0; trip < 2 && !problem; trip++) {
      while (!problem && (await walk(true, 'back')));
      if (history.cursor) problem ??= `Undo stopped at ${history.cursor}`;
      while (!problem && (await walk(false, 'forth')));
      if (history.cursor !== states.length - 1)
        problem ??= `Redo stopped at ${history.cursor} of ${states.length - 1}`;
    }
  } catch (error) {
    problem = error.stack;
  } finally {
    eventTarget.dispatchEvent = send;
    segmentation.setOverwriteMode('all');
    scene.close();
  }
  return problem;
}

/** Drop actions while the sequence still fails. */
async function shorten(actions, mode, phases) {
  let list = actions;
  for (let n = list.length - 1; n >= 0; n--) {
    const rest = list.filter((_, i) => i !== n);
    if (await play(rest, mode, phases)) list = rest;
  }
  return [...list.map(nameOf), await play(list, mode, phases)].join('\n');
}

it.each([
  ['all', 1],
  ['none', 1],
  ['all', 2],
  ['none', 2],
])(
  `${count} random sequences of every kind of edit replay exactly, with overwriteMode %s and %i phases`,
  async (mode, phases) => {
    const failures = [];
    const seeds = Array.from({ length: count }, (_, n) => first + n);
    for (const seed of new Set([...KNOWN, ...seeds])) {
      const actions = actionsOf(seed);
      if (!(await play(actions, mode, phases))) continue;
      failures.push(`seed ${seed}:\n${await shorten(actions, mode, phases)}`);
      if (failures.length === 2) break;
    }
    expect(failures).toEqual([]);
  }
);
