import { Enums as CoreEnums, eventTarget } from '@cornerstonejs/core';
import {
  addTool,
  annotation,
  context,
  Enums,
  LivewireContourSegmentationTool as Livewire,
  PlanarFreehandContourSegmentationTool as Freehand,
  segmentation,
  SplineContourSegmentationTool as Spline,
  ToolGroupManager,
  utilities,
} from '../src';
import { setPointerHeld } from '../src/eventListeners/pointerState';
import { history, openBrushScene } from './brushScene';
import { drawn, pass, passUntil, startVirtualTime } from './virtualTime';

const { Events } = Enums;
const { MOUSE_DOWN, MOUSE_DOWN_ACTIVATE, MOUSE_DRAG, MOUSE_UP } = Events;
const tools = [Freehand, Spline, Livewire];
let started = false;

export { Freehand, history, Livewire, Spline };
/** What waits for no time has run. */
export const settled = () => pass(0);

const round = (value) =>
  Array.isArray(value) || ArrayBuffer.isView(value)
    ? Array.from(value, round)
    : Math.round(value * 1000) / 1000 + 0;

/** Area in square millimetres of an outline on an axial slice. */
export const area = (polyline) =>
  Math.abs(
    polyline.reduce((sum, [x, y], i) => {
      const [u, v] = polyline[(i + 1) % polyline.length];
      return sum + (x * v - y * u) / 2;
    }, 0)
  );

/** A pane with the real contour tools over a stack of images of 16 x 16 mm.
 * Points are pixel positions of the image. With several `phases` it is a 4D
 * series, and the images of the second phase follow those of the first. */
export async function openContourScene({
  slices = 5,
  phases = 1,
  interpolation = true,
} = {}) {
  await startVirtualTime();
  const scene = await passUntil(openBrushScene({ slices, phases }));
  const { viewport, imageIds } = scene;
  if (!started) for (const tool of tools) addTool(tool);
  started = true;
  const key = scene.key + '-contours';
  segmentation.addSegmentations([
    {
      segmentationId: key,
      segments: { 1: {}, 2: {} },
      representation: { type: 'Contour' },
      source: { displaySetId: scene.key },
    },
  ]);
  context.forViewport(viewport).configure({ activeSegmentationId: key });
  const group = ToolGroupManager.getToolGroup(scene.key);
  for (const { toolName } of tools) {
    group.addTool(toolName, {
      interpolation: { enabled: interpolation },
      calculateStats: false,
    });
    group.setToolPassive(toolName);
  }
  group.setToolActive(Freehand.toolName, {
    bindings: [
      { mouseButton: 1 },
      { mouseButton: 1, modifierKey: Enums.KeyboardBindings.Shift },
    ],
  });
  await settled();
  history.clear();

  const { element } = viewport;
  const slice = () => viewport.getCurrentImageIdIndex();
  const canvasOf = ([x, y]) => viewport.worldToCanvas([x, y, slice()]);
  let last;
  let shiftKey = false;
  function send(name, canvas) {
    const point = {
      page: canvas,
      client: canvas,
      canvas,
      world: viewport.canvasToWorld(canvas),
    };
    last ??= point;
    const delta = (of) => point[of].map((v, i) => v - last[of][i]);
    const event = new CustomEvent(name, {
      cancelable: true,
      detail: {
        eventName: name,
        element,
        viewportId: viewport.id,
        renderingEngineId: viewport.renderingEngineId,
        currentPoints: point,
        startPoints: point,
        lastPoints: last,
        deltaPoints: {
          page: delta('page'),
          client: delta('client'),
          canvas: delta('canvas'),
          world: delta('world'),
        },
        mouseButton: 1,
        event: {
          timeStamp: 1,
          shiftKey,
          preventDefault() {},
          stopPropagation() {},
        },
      },
    });
    last = point;
    element.dispatchEvent(event);
    return event;
  }

  /** Press on a pixel position. The result continues the drag. */
  function press(point, { shift = false } = {}) {
    const canvas = canvasOf(point);
    last = undefined;
    shiftKey = shift;
    setPointerHeld('mouse', true);
    if (!send(MOUSE_DOWN, canvas).defaultPrevented)
      send(MOUSE_DOWN_ACTIVATE, canvas);
    let at = canvas;
    return {
      move: (next) => send(MOUSE_DRAG, (at = canvasOf(next))),
      release() {
        send(MOUSE_UP, at);
        setPointerHeld('mouse', false);
        shiftKey = false;
      },
    };
  }
  /** Draw an outline by hand. With `cut` it takes the region away. */
  function draw(points, { cut = false } = {}) {
    // A new outline can start on a stored one. It must not edit that one.
    const instances = tools.map(({ toolName }) =>
      group.getToolInstance(toolName)
    );
    const own = instances.map(
      ({ isPointNearTool, getHandleNearImagePoint }) => ({
        isPointNearTool,
        getHandleNearImagePoint,
      })
    );
    for (const tool of instances)
      Object.assign(tool, {
        isPointNearTool: () => false,
        getHandleNearImagePoint: () => undefined,
      });
    try {
      const drag = press(points[0], { shift: cut });
      for (const point of points.slice(1)) drag.move(point);
      drag.release();
    } finally {
      instances.forEach((tool, i) => Object.assign(tool, own[i]));
    }
  }
  const circle = ([x, y], radius) =>
    Array.from({ length: 24 }, (_, i) => [
      x + radius * Math.cos((i / 24) * 2 * Math.PI),
      y + radius * Math.sin((i / 24) * 2 * Math.PI),
    ]);

  const contours = () =>
    annotation.state
      .getAllAnnotations()
      .filter((item) => item.data.segmentation?.segmentationId === key);
  const sliceOf = (item) => Math.round(item.data.contour.polyline[0][2]);
  const on = (z, segmentIndex = 1) =>
    contours().filter(
      (item) =>
        sliceOf(item) === z &&
        item.data.segmentation.segmentIndex === segmentIndex
    );

  /** Store a contour of a tool, as an import does. The outline of a spline
   * comes from its controls with the first drawing. */
  function store(
    toolName,
    points,
    { z = slice(), segmentIndex = 1, uid, ...rest } = {}
  ) {
    const world = points.map(([x, y]) => [x, y, z]);
    const record = {
      annotationUID: uid ?? `stored-${toolName}-${z}`,
      highlighted: false,
      isVisible: true,
      invalidated: true,
      metadata: {
        toolName,
        ...viewport.getViewReference({ sliceIndex: z }),
        sliceIndex: z,
      },
      data: {
        label: 'imported',
        cachedStats: {},
        handles: { points: world, activeHandleIndex: null },
        segmentation: { segmentationId: key, segmentIndex },
        contour: { closed: true, polyline: world.map((p) => [...p]) },
        ...(toolName === Spline.toolName && { spline: { type: 'CATMULLROM' } }),
      },
      ...rest,
    };
    annotation.state.addAnnotation(record, { viewport });
    return record;
  }

  /** Everything about the contours that Undo and Redo have to bring back. */
  function state() {
    const { segments, segmentOrder } = segmentation.state.getSegmentation(key);
    return {
      rows: Object.keys(segments).map(Number).filter(Boolean),
      order: [...(segmentOrder ?? [])],
      labels: Object.values(segments).map((row) => row.label),
      locked: Object.values(segments).map((row) => !!row.locked),
      contours: Object.fromEntries(
        contours()
          .map((item) => {
            const { data, metadata } = item;
            const { polyline, holes = [], closed } = data.contour;
            return [
              item.annotationUID,
              {
                z: sliceOf(item),
                segment: data.segmentation.segmentIndex,
                tool: metadata.toolName,
                made: metadata.originalToolName,
                image: metadata.referencedImageId,
                label: data.label,
                spline: data.spline?.type,
                generated: !!item.autoGenerated,
                completed: !!item.interpolationCompleted,
                link: item.interpolationUID || undefined,
                closed,
                // A spline draws its outline anew from the controls.
                line: round(data.spline ? data.handles.points : polyline),
                holes: holes.map((hole) => round(hole.polyline)),
              },
            ];
          })
          .sort(([a], [b]) => (a < b ? -1 : 1))
      ),
    };
  }

  /** The slices with contours, a star for the generated ones. */
  const summary = (segmentIndex = 1) =>
    contours()
      .filter((item) => item.data.segmentation.segmentIndex === segmentIndex)
      .map((item) => sliceOf(item) + (item.autoGenerated ? '*' : ''))
      .sort()
      .join(' ');

  return {
    ...scene,
    key,
    maskKey: scene.key,
    imageIds,
    group,
    contours,
    on,
    store,
    state,
    summary,
    press,
    draw,
    circle,
    ring: (center, radius, options) => draw(circle(center, radius), options),
    target: (segmentIndex = 1) => ({ segmentationId: key, segmentIndex }),
    /** Go to a slice and wait until it is drawn. */
    async go(z) {
      await viewport.setImageIdIndex(z);
      await drawn();
    },
    async redraw() {
      utilities.triggerAnnotationRender([viewport]);
      await drawn();
    },
    close() {
      annotation.state.removeAllAnnotations();
      scene.close();
    },
  };
}

/** Show the images of a scene in a second pane of the same tool group. */
export async function openSecondPane(
  { viewport, group, maskKey },
  size,
  options
) {
  const element = document.createElement('div');
  for (const side of [
    'offsetWidth',
    'offsetHeight',
    'clientWidth',
    'clientHeight',
  ])
    Object.defineProperty(element, side, { value: size });
  element.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    x: 0,
    y: 0,
    width: size,
    height: size,
    right: size,
    bottom: size,
  });
  document.body.appendChild(element);
  const engine = viewport.getRenderingEngine();
  const viewportId = maskKey + '-second';
  engine.enableElement({
    viewportId,
    type: CoreEnums.ViewportType.PLANAR,
    element,
  });
  const second = engine.getViewport(viewportId);
  await second.setDisplaySets({
    displaySetId: maskKey,
    options: { initialImageIdIndex: 0, ...options },
  });
  group.addViewport(viewportId, engine.id);
  return second;
}

/** The events of contours while a callback runs, each with what `look` reads
 * at that moment. */
export async function eventsOf(callback, look = () => undefined) {
  const names = [
    'ANNOTATION_ADDED',
    'ANNOTATIONS_ADDED',
    'ANNOTATION_MODIFIED',
    'ANNOTATION_REMOVED',
    'SEGMENTATION_MODIFIED',
    'SEGMENTATION_DATA_MODIFIED',
    'ANNOTATION_INTERPOLATION_PROCESS_COMPLETED',
    'INTERPOLATED_ANNOTATIONS_REMOVED',
  ];
  const seen = [];
  const listeners = names.map((name) => {
    const listener = ({ detail }) =>
      seen.push({ name, detail, state: look(detail) });
    eventTarget.addEventListener(Events[name], listener);
    return () => eventTarget.removeEventListener(Events[name], listener);
  });
  try {
    await callback();
  } finally {
    for (const stop of listeners) stop();
  }
  return seen;
}

/** The corners of a box and an outline through more points along its sides. */
export const corners = (from, to) => [
  [from, from],
  [to, from],
  [to, to],
  [from, to],
];
export const dense = (points, n = 10) =>
  points.flatMap(([x, y], i) => {
    const [u, v] = points[(i + 1) % points.length];
    return Array.from({ length: n }, (_, k) => [
      x + ((u - x) * k) / n,
      y + ((v - y) * k) / n,
    ]);
  });

/** Run the actions, each of them one step. Compare after every Undo and Redo,
 * also after the frame that draws the result. */
export async function replays(scene, actions) {
  const steps = () => history.cursor;
  const states = [scene.state()];
  const check = async (n) => {
    await settled();
    await scene.redraw();
    expect([n, steps()]).toEqual([n, n]);
    expect([n, scene.state()]).toEqual([n, states[n]]);
  };
  for (const action of actions) {
    await action();
    await settled();
    await scene.redraw();
    states.push(scene.state());
    expect(steps()).toBe(states.length - 1);
  }
  for (let round = 0; round < 2; round++) {
    for (let n = actions.length - 1; n >= 0; n--) {
      expect([n, history.undo()]).toEqual([n, true]);
      await check(n);
    }
    expect(history.canUndo).toBe(false);
    for (let n = 1; n <= actions.length; n++) {
      expect([n, history.redo()]).toEqual([n, true]);
      await check(n);
    }
    expect(history.canRedo).toBe(false);
  }
}
