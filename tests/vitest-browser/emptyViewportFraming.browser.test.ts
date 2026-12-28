import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  Enums,
  init,
  RenderingEngine,
  utilities,
  type Types,
} from '@cornerstonejs/core';

const { ViewportType } = Enums;

let engine: RenderingEngine | undefined;
const elements: HTMLDivElement[] = [];

beforeEach(() => {
  init();
  engine = new RenderingEngine(`empty-framing-${utilities.uuidv4()}`);
});

afterEach(() => {
  engine?.destroy();
  cache.purgeCache();
  elements.splice(0).forEach((element) => element.remove());
  engine = undefined;
});

/** A viewport of a family on a 200 by 150 element, with nothing mounted. */
function emptyViewport(type: Enums.ViewportType): Types.IViewport {
  const element = document.createElement('div');
  const viewportId = `empty-${type}`;

  element.style.width = '200px';
  element.style.height = '150px';
  document.body.appendChild(element);
  elements.push(element);
  engine.enableElement({ viewportId, type, element });

  return engine.getViewport(viewportId);
}

function expectPoint(actual: number[] | undefined, expected: number[]) {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((value, index) => expect(actual[index]).toBeCloseTo(value));
}

/**
 * A viewport that shows nothing reads and writes the framing of its view
 * state, except what only content can measure, as `getViewFraming` and
 * `setViewFraming` say for each family.
 */
describe('The framing of a viewport that shows nothing', () => {
  test('a planar viewport gives zoom 1 and pan [0, 0], and takes the zoom, the pan, the rotation and the flips', () => {
    const viewport = emptyViewport(ViewportType.PLANAR);

    expect(viewport.getViewFraming()).toMatchObject({
      zoom: 1,
      pan: [0, 0],
      rotation: 0,
      flipHorizontal: false,
    });

    viewport.setViewFraming({ zoom: 2 });
    viewport.setViewFraming({ pan: [10, 5] });
    viewport.setViewFraming({ rotation: 90 });

    const framing = viewport.getViewFraming();

    expect(framing.zoom).toBeCloseTo(2);
    expectPoint(framing.pan, [10, 5]);
    expect(framing.rotation).toBeCloseTo(90);

    viewport.setViewFraming({ flipHorizontal: true });

    expect(viewport.getViewFraming().flipHorizontal).toBe(true);
  });

  test('a video viewport takes the zoom and the rotation, and no pan', () => {
    const viewport = emptyViewport(ViewportType.VIDEO);

    expect(viewport.getViewFraming()).toEqual({
      rotation: 0,
      zoom: 1,
      pan: [0, 0],
    });

    viewport.setViewFraming({ zoom: 2 });
    viewport.setViewFraming({ pan: [10, 5] });
    viewport.setViewFraming({ rotation: 90 });

    expect(viewport.getViewFraming()).toEqual({
      rotation: 90,
      zoom: 2,
      pan: [0, 0],
    });
  });

  test('an ECG viewport takes the zoom, and no pan', () => {
    const viewport = emptyViewport(ViewportType.ECG);

    expect(viewport.getViewFraming()).toEqual({ zoom: 1, pan: [0, 0] });

    viewport.setViewFraming({ zoom: 2 });
    viewport.setViewFraming({ pan: [10, 5] });

    expect(viewport.getViewFraming()).toEqual({ zoom: 2, pan: [0, 0] });
  });

  test('a 3D viewport gives no zoom and pan, and takes the rotation only', () => {
    const viewport = emptyViewport(ViewportType.VOLUME_3D);
    const framing = viewport.getViewFraming() as Types.ViewFraming & {
      camera?: Types.ICamera;
    };

    expect(framing.zoom).toBeUndefined();
    expect(framing.pan).toBeUndefined();
    expect(framing.rotation).toBe(0);
    expect(framing.camera?.parallelScale).toBe(1);

    viewport.setViewFraming({ zoom: 2, pan: [10, 5] });
    viewport.setViewFraming({ rotation: 90 });

    const after = viewport.getViewFraming() as typeof framing;

    expect(after.zoom).toBeUndefined();
    expect(after.pan).toBeUndefined();
    expect(after.rotation).toBeCloseTo(90, 4);
    expect(after.camera?.parallelScale).toBe(1);
    expectPoint(after.camera?.focalPoint, [0, 0, 0]);
  });

  test('a whole slide viewport gives no zoom, and takes the rotation only', () => {
    const viewport = emptyViewport(ViewportType.WHOLE_SLIDE);

    expect(viewport.getViewFraming()).toEqual({ rotation: 0, pan: [0, 0] });

    viewport.setViewFraming({ zoom: 2 });
    viewport.setViewFraming({ pan: [10, 5] });
    viewport.setViewFraming({ rotation: 90 });

    expect(viewport.getViewFraming()).toEqual({ rotation: 90, pan: [0, 0] });
  });
});
