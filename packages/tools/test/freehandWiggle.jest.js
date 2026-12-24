import { addTool, annotation, PlanarFreehandROITool } from '../src';
import { area, Freehand, history, openContourScene } from './contourScene';

/** Ten canvas pixels are one pixel of the image in this scene. */
const PX = 0.1;
const CENTER = [8, 8];

let scene;
beforeAll(async () => {
  addTool(PlanarFreehandROITool);
  scene = await openContourScene({ slices: 1, interpolation: false });
  scene.group.addTool(PlanarFreehandROITool.toolName, {
    calculateStats: false,
  });
  // One canvas pixel between two points, as on an image shown at full size.
  for (const { toolName } of [PlanarFreehandROITool, Freehand])
    scene.group.getToolInstance(toolName).configuration.subPixelResolution = 10;
});
afterAll(() => scene.close());
afterEach(() => {
  annotation.state.removeAllAnnotations();
  history.clear();
});

const random = (seed) => () =>
  (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
/** Small moves around a point, up to `reach` canvas pixels away. */
const wiggle = (seed, [x, y], count, reach = 4) => {
  const next = random(seed);
  const move = () => Math.round((next() - 0.5) * 2 * reach) * PX;
  return Array.from({ length: count }, () => [x + move(), y + move()]);
};
/** A circle by hand, from its first point to one step before it. */
const circle = (radius, steps) =>
  Array.from({ length: steps }, (_, i) => {
    const angle = (i / steps) * 2 * Math.PI;
    return [
      CENTER[0] + radius * PX * Math.cos(angle),
      CENTER[1] + radius * PX * Math.sin(angle),
    ];
  });

function use(tool) {
  const other = tool === Freehand ? PlanarFreehandROITool : Freehand;
  scene.group.setToolPassive(other.toolName);
  scene.group.setToolActive(tool.toolName, { bindings: [{ mouseButton: 1 }] });
}
function strokeOf(points) {
  const drag = scene.press(points[0]);
  for (const point of points.slice(1)) drag.move(point);
  drag.release();
  return annotation.state.getAllAnnotations();
}
const outlineOf = ([record]) => record.data.contour;
const fullArea = (radius) => Math.PI * (radius * PX) ** 2;

describe.each([
  ['PlanarFreehandROITool', PlanarFreehandROITool],
  ['PlanarFreehandContourSegmentationTool', Freehand],
])('a hand that rests at the end of a stroke of %s', (_name, tool) => {
  beforeEach(() => use(tool));

  it.each([
    ['its first point', 0, [20, 50, 70]],
    ['its last point', 15, [8, 12, 20]],
  ])('keeps the outline after small moves at %s', (_, at, radii) => {
    const lost = [];
    for (const moves of [0, 3, 15])
      for (const radius of radii)
        for (let k = 0; k < 6; k++) {
          const seed = k * 13 + radius;
          const outline = circle(radius, at ? 16 : Math.max(24, radius));
          const tail = wiggle(seed, outline[at], moves);
          const found = strokeOf([...outline, ...tail]);
          const kept =
            found.length === 1 &&
            area(outlineOf(found).polyline) > 0.7 * fullArea(radius);
          if (!kept) lost.push({ moves, radius, seed });
          annotation.state.removeAllAnnotations();
        }
    expect(lost).toEqual([]);
  });

  it('gives the same outline back after Undo and Redo', () => {
    const outline = circle(50, 50);
    const found = strokeOf([...outline, ...wiggle(50, outline[0], 15)]);
    const before = JSON.stringify(outlineOf(found));
    while (history.canUndo) expect(history.undo()).toBe(true);
    expect(annotation.state.getAllAnnotations()).toHaveLength(0);
    while (history.canRedo) expect(history.redo()).toBe(true);
    const again = annotation.state.getAllAnnotations();
    expect(JSON.stringify(outlineOf(again))).toBe(before);
  });

  it('still closes a stroke that crosses its beginning', () => {
    const outline = circle(40, 40);
    const found = strokeOf([...outline, ...outline.slice(0, 8)]);
    const { closed, polyline } = outlineOf(found);
    expect(closed).toBe(true);
    expect(area(polyline) / fullArea(40)).toBeCloseTo(1, 1);
  });

  it('still keeps both sides of a figure eight', () => {
    // From one tip, so that the lines cross far from the start
    const eight = Array.from({ length: 80 }, (_, i) => [
      8 + 4.5 * Math.cos((i * Math.PI) / 40),
      8 - 2.7 * Math.sin((i * Math.PI) / 20),
    ]);
    const { closed, polyline } = outlineOf(strokeOf(eight));
    const xs = polyline.map(([x]) => x);
    expect(closed).toBe(true);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(8.5);
  });
});

it('keeps the contour when an edit goes back on itself at once', () => {
  use(PlanarFreehandROITool);
  const found = strokeOf(circle(50, 60));
  const before = area(outlineOf(found).polyline);
  const errors = [];
  const onError = (event) => {
    errors.push(event.message);
    event.preventDefault();
  };
  window.addEventListener('error', onError);
  const at = [8 + 5 * Math.cos(368), 8 + 5 * Math.sin(368)];
  const drag = scene.press(at);
  for (const point of wiggle(369, at, 12)) drag.move(point);
  drag.release();
  window.removeEventListener('error', onError);
  expect(errors).toEqual([]);
  const now = annotation.state.getAllAnnotations();
  expect(now).toHaveLength(1);
  expect(area(outlineOf(now).polyline) / before).toBeCloseTo(1, 1);
});
