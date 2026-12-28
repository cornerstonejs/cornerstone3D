import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  init,
  RenderingEngine,
  type Types,
  type VideoViewport,
  type WSIViewport,
} from '@cornerstonejs/core';
import * as tools from '@cornerstonejs/tools';
import {
  drawnMount,
  frameOnScreen,
  GREY_STEPS,
  registerGreyStepsVideo,
  type GreyStepsVideo,
} from './harness/greyStepsVideo';
import { readScreen } from './harness/screenPixels';
import {
  importMicroscopyViewer,
  loadMicroscopyViewer,
  registerSlide,
} from './harness/slide';

// The window and the white balance of slides and videos, measured on the
// screen. The browser draws both by itself, with a filter beside the picture.
// Safari ignored the one that was a `data:` URL: run this file with
// `CS3D_TEST_BROWSER=webkit` to test its engine.

const { ViewportType } = Enums;
const ID = GREY_STEPS.imageId;
const CENTRE = [160, 120] as const;
const WHITE: Types.RGB = [255, 200, 160];

let engine: RenderingEngine;
let video: GreyStepsVideo;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const filtersIn = (root: ParentNode = document) =>
  root.querySelectorAll('filter[id^="cornerstone-color-"]').length;

beforeAll(loadMicroscopyViewer, 60000);

beforeEach(() => {
  init({ peerImport: importMicroscopyViewer });
  tools.init();
  engine = new RenderingEngine('colours');
  video = registerGreyStepsVideo();
});

afterEach(() => {
  engine.destroy();
  tools.destroy();
  video.unregister();
  cache.purgeCache();
  displaySetRegistry.clear();
  document.body.innerHTML = '';
  document.querySelector('base')?.remove();
});

function makeElement(parent: Node = document.body) {
  const element = document.createElement('div');

  element.style.width = '320px';
  element.style.height = '240px';
  parent.appendChild(element);

  return element;
}

async function openVideo(
  viewportId: string,
  appearance: Parameters<VideoViewport['setDisplaySetAppearance']>[1] = {},
  element = makeElement()
) {
  engine.enableElement({ viewportId, type: ViewportType.VIDEO, element });

  const viewport = engine.getViewport(viewportId) as unknown as VideoViewport;

  await viewport.setDisplaySets({ displaySetId: ID, options: { appearance } });
  await drawnMount();
  await viewport.setFrameNumber(30);

  return viewport;
}

async function openSlide(viewportId: string, element = makeElement()) {
  engine.enableElement({
    viewportId,
    type: ViewportType.WHOLE_SLIDE,
    element,
  });

  const viewport = engine.getViewport(viewportId) as unknown as WSIViewport;

  await viewport.setDisplaySets({ displaySetId: 'slide' });
  await expect
    .poll(() => viewport.viewportStatus, { timeout: 10000 })
    .toBe('rendered');

  return viewport;
}

/** The colour of a video at its centre, before any filter. */
function colorOfFile({ element }: { element: HTMLElement }): Types.RGB {
  const context = document.createElement('canvas').getContext('2d');

  context.drawImage(element.querySelector('video'), 0, 0);

  const [red, green, blue] = context.getImageData(80, 60, 1, 1).data;

  return [red, green, blue];
}

async function onScreen(element: HTMLElement) {
  await wait(80);

  return (await readScreen(element))(...CENTRE);
}

function expectColor(actual: number[], expected: number[]) {
  actual.forEach((value, channel) =>
    expect(
      Math.abs(value - Math.min(Math.max(expected[channel], 0), 255)),
      `${actual} against ${expected}`
    ).toBeLessThanOrEqual(3)
  );
}

const windowed = (color: Types.RGB, { lower, upper }: Types.VOIRange) =>
  color.map((value) => (255 * (value - lower)) / (upper - lower)) as Types.RGB;
const balanced = (color: Types.RGB, white: Types.RGB) =>
  color.map(
    (value, channel) => (value * Math.max(...white)) / white[channel]
  ) as Types.RGB;

const NARROW = { lower: 80, upper: 180 };
const WIDE = { lower: -60, upper: 320 };

test('a video shows its window, its white balance, both, and the negative of them', async () => {
  const viewport = await openVideo('pane');
  const file = colorOfFile(viewport);
  const show = async (
    appearance: Parameters<VideoViewport['setDisplaySetAppearance']>[1]
  ) => {
    viewport.setDisplaySetAppearance(ID, appearance);

    return onScreen(viewport.element);
  };

  expectColor(await onScreen(viewport.element), file);
  expect(filtersIn()).toBe(0);
  expectColor(await show({ voiRange: NARROW }), windowed(file, NARROW));
  expectColor(await show({ voiRange: WIDE }), windowed(file, WIDE));
  expectColor(
    await show({ averageWhite: WHITE }),
    windowed(balanced(file, WHITE), WIDE)
  );
  expectColor(await show({ voiRange: undefined }), balanced(file, WHITE));
  expectColor(
    await show({ invert: true }),
    balanced(file, WHITE).map((value) => 255 - Math.min(value, 255))
  );
  expectColor(await show({ invert: undefined, averageWhite: undefined }), file);
  expect(filtersIn()).toBe(0);

  // Off and on again before the browser draws.
  await show({ voiRange: WIDE });
  viewport.setDisplaySetAppearance(ID, { voiRange: undefined });
  expectColor(await show({ voiRange: NARROW }), windowed(file, NARROW));
});

describe('several panes', () => {
  test('each has its own window, and closing one leaves the others', async () => {
    registerSlide('slide', [140, 140, 140, 140]);

    const first = await openVideo('first', { voiRange: NARROW });
    const second = await openVideo('second', { averageWhite: WHITE });
    const slide = await openSlide('slide');
    const plain = await openVideo('plain');
    const file = colorOfFile(first);
    const slideColor = windowed(balanced([140, 140, 140], WHITE), WIDE);

    slide.setDisplaySetAppearance('slide', {
      voiRange: WIDE,
      averageWhite: WHITE,
    });
    expect(filtersIn()).toBe(3);
    expectColor(await onScreen(first.element), windowed(file, NARROW));
    expectColor(await onScreen(second.element), balanced(file, WHITE));
    expectColor(await onScreen(slide.element), slideColor);
    expectColor(await onScreen(plain.element), file);

    engine.disableElement('first');
    expect(filtersIn()).toBe(2);
    expect(filtersIn(first.element)).toBe(0);
    expectColor(await onScreen(second.element), balanced(file, WHITE));
    expectColor(await onScreen(slide.element), slideColor);

    engine.disableElement('second');
    engine.disableElement('slide');
    engine.disableElement('plain');
    expect(filtersIn()).toBe(0);
  });

  test('a pane that opens again under its id knows nothing of the window before', async () => {
    const before = await openVideo('pane', { voiRange: NARROW });
    const { element } = before;

    engine.disableElement('pane');

    const viewport = await openVideo('pane', {}, element);
    const file = colorOfFile(viewport);

    expect(filtersIn()).toBe(0);
    expectColor(await onScreen(element), file);
    viewport.setDisplaySetAppearance(ID, { voiRange: WIDE });
    expect(filtersIn()).toBe(1);
    expectColor(await onScreen(element), windowed(file, WIDE));
  });

  test('a video mounted again, or over a mount that never ended, has one filter', async () => {
    const viewport = await openVideo('pane', { voiRange: NARROW });
    const mount = () =>
      viewport.setDisplaySets({
        displaySetId: ID,
        options: { appearance: { voiRange: WIDE } },
      });

    await mount();
    expect(filtersIn()).toBe(1);

    const superseded = [mount(), mount()];

    await mount();
    await Promise.all(superseded);
    await drawnMount();
    await viewport.setFrameNumber(30);
    expect(filtersIn()).toBe(1);
    expectColor(
      await onScreen(viewport.element),
      windowed(colorOfFile(viewport), WIDE)
    );
  });

  test('two videos in one pane keep their order, their windows and the drawing layer over them', async () => {
    const viewport = await openVideo('pane', { voiRange: NARROW });
    const { element } = viewport;
    const other = ID.replace('/instances/3/', '/instances/3/copy/');

    await viewport.addDisplaySet(other, {
      appearance: { voiRange: WIDE },
    });
    await viewport.setFrameNumber(20);
    await viewport.setFrameNumber(30);
    expect(filtersIn(element)).toBe(2);
    expectColor(await onScreen(element), windowed(colorOfFile(viewport), WIDE));
    viewport.removeDisplaySet(other);
    expect(filtersIn(element)).toBe(1);
    expectColor(
      await onScreen(element),
      windowed(colorOfFile(viewport), NARROW)
    );
    // Applications take the first svg of a pane for the drawings.
    expect(element.querySelector('svg').classList).toContain('svg-layer');
  });
});

describe('the page around a pane', () => {
  test('a shadow root and a base URL do not hide the filter', async () => {
    const base = document.createElement('base');

    base.href = 'https://elsewhere.test/viewer/';

    const host = makeElement();
    const viewport = await openVideo(
      'pane',
      { voiRange: NARROW },
      makeElement(host.attachShadow({ mode: 'open' }))
    );

    document.head.append(base);
    viewport.setDisplaySetAppearance(ID, { voiRange: WIDE });
    expect(filtersIn(host.shadowRoot)).toBe(1);
    expect(filtersIn()).toBe(0);
    expectColor(await onScreen(host), windowed(colorOfFile(viewport), WIDE));
  });

  test('a pane that moves into another document takes its filter along, also under a policy without data: images', async () => {
    const viewport = await openVideo('pane', { voiRange: NARROW });
    const { element } = viewport;
    const host = makeElement();
    const frame = document.createElement('iframe');

    frame.style.cssText = 'border:0;width:320px;height:240px;display:block';
    frame.srcdoc = `<meta http-equiv="Content-Security-Policy"
      content="img-src 'none'"><body style="margin:0"></body>`;
    await new Promise((resolve) => {
      frame.onload = resolve;
      host.append(frame);
    });

    const inside = frame.contentDocument;

    inside.body.append(element);
    await viewport.setFrameNumber(20);
    await viewport.setFrameNumber(30);
    expect(filtersIn()).toBe(0);
    expect(filtersIn(inside)).toBe(1);
    expectColor(await onScreen(host), windowed(colorOfFile(viewport), NARROW));

    viewport.setDisplaySetAppearance(ID, { voiRange: undefined });
    expect(filtersIn(inside)).toBe(0);
    viewport.setDisplaySetAppearance(ID, { voiRange: WIDE });
    expect(filtersIn(inside)).toBe(1);
    expect(filtersIn()).toBe(0);
    expectColor(await onScreen(host), windowed(colorOfFile(viewport), WIDE));

    engine.disableElement('pane');
    expect(filtersIn(inside)).toBe(0);
  });
});

test('the screen shows the window of each frame after a scroll, a jump and a pause', async () => {
  const viewport = await openVideo('pane', { voiRange: NARROW });
  const expectShown = async (frameNumber = viewport.getFrameNumber()) => {
    expect(frameOnScreen(viewport.element)).toBe(frameNumber);
    expectColor(
      await onScreen(viewport.element),
      windowed(colorOfFile(viewport), NARROW)
    );
  };

  await viewport.setFrameNumber(22);
  await expectShown(22);

  for (let step = 0; step < 4; step++) {
    viewport.scroll(1);
    await wait(4);
  }

  await viewport.setFrameNumber(26);
  await expectShown(26);
  await viewport.play();
  await wait(250);
  viewport.pause();
  await wait(250);
  await expectShown();
});
