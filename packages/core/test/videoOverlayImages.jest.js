import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import CanvasActor from '../src/RenderingEngine/CanvasActor';
import { cache, Enums, imageLoader } from '../src/index';
import {
  FIRST,
  PANE,
  SECOND,
  VIDEO,
  animationFrames,
  createVideoPane,
} from './utils/videoStandIn';

const { Events } = Enums;

/** Caches a labelmap image of the size of the video. */
function cacheMask(imageId) {
  imageLoader.createAndCacheLocalImage(imageId, {
    scalarData: new Uint8Array(VIDEO.width * VIDEO.height),
    dimensions: [VIDEO.width, VIDEO.height],
    spacing: [1, 1],
    origin: [0, 0, 0],
    direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
  });
}

describe('Images drawn over a video', () => {
  let pane;
  let viewport;
  /** What each draw of an image drew: the image, its layer and its place. */
  let draws;

  const drawnImages = () => draws.map(({ actor }) => actor);
  const actorOf = (uid) =>
    viewport.getActors().find((entry) => entry.uid === uid).actor;
  /** The canvas just after the last video element. */
  const layerOf = () =>
    Array.from(pane.element.querySelectorAll('video')).at(-1)
      .nextElementSibling;

  /** Draws once, and gives the images of that draw. */
  async function draw() {
    draws.length = 0;
    viewport.render();
    await animationFrames();

    return draws;
  }

  beforeEach(async () => {
    draws = [];
    jest
      .spyOn(CanvasActor.prototype, 'render')
      .mockImplementation(function (_viewport, context) {
        draws.push({
          actor: this,
          canvas: context.canvas,
          transform: context.getTransform(),
        });
      });
    ['mask:1', 'mask:2'].forEach(cacheMask);
    pane = createVideoPane();
    ({ viewport } = pane);
    await pane.setDisplaySets({ displaySetId: FIRST });
  });

  afterEach(() => {
    pane.close();
    cache.purgeCache();
    jest.restoreAllMocks();
    window.devicePixelRatio = 1;
  });

  it('lie on one layer over the video and under the drawings, which lets the mouse through', async () => {
    expect(pane.element.querySelectorAll('canvas')).toHaveLength(1);

    viewport.addImages([{ imageId: 'mask:1' }, { imageId: 'mask:2' }]);
    await draw();

    const layer = layerOf();

    expect(pane.element.querySelectorAll('canvas')).toHaveLength(2);
    expect(layer.tagName).toBe('CANVAS');
    expect(layer.nextElementSibling).toBe(pane.drawings);
    expect(layer.style.pointerEvents).toBe('none');
    expect(draws.map(({ canvas }) => canvas)).toEqual([layer, layer]);
  });

  it('lie over a second video that is added later', async () => {
    viewport.addImages([{ imageId: 'mask:1' }]);
    await draw();
    await pane.addDisplaySet(SECOND);
    await draw();

    expect(pane.videoOf(FIRST).nextElementSibling).toBe(pane.videoOf(SECOND));
    expect(pane.videoOf(SECOND).nextElementSibling).toBe(layerOf());
    expect(layerOf().tagName).toBe('CANVAS');
    expect(layerOf().nextElementSibling).toBe(pane.drawings);
    expect(draws).toHaveLength(1);
  });

  it.each([
    ['the fit', () => undefined],
    ['a zoom about a point', () => viewport.setZoom(3, [70, 40])],
    ['a pan', () => viewport.setPan([35, -20])],
    [
      'a zoom, a pan and a turn',
      () => {
        viewport.setZoom(1.7);
        viewport.setPan([-12, 44]);
        viewport.setViewState({ rotation: 30 });
      },
    ],
    [
      'the video stretched to the viewport',
      () => viewport.setDisplaySetAppearance({ objectFit: 'fill' }),
    ],
    ['another size of the viewport', () => pane.resizeTo(251, 333)],
  ])(
    'are drawn on the pixels of the video at %s, also on a screen of 1.5 device pixels',
    async (_name, change) => {
      window.devicePixelRatio = 1.5;
      viewport.addImages([{ imageId: 'mask:1' }]);
      change();
      await draw();

      const [{ canvas, transform }] = draws;
      const box = pane.element.getBoundingClientRect();

      expect(canvas.width).toBe(Math.round(box.width * 1.5));
      expect(canvas.height).toBe(Math.round(box.height * 1.5));

      for (const [x, y] of [
        [0, 0],
        [VIDEO.width, 0],
        [0, VIDEO.height],
        [130, 20],
      ]) {
        const [canvasX, canvasY] = viewport.worldToCanvas([x, y, 0]);

        expect(transform.a * x + transform.c * y + transform.e).toBeCloseTo(
          (canvasX * canvas.width) / box.width,
          3
        );
        expect(transform.b * x + transform.d * y + transform.f).toBeCloseTo(
          (canvasY * canvas.height) / box.height,
          3
        );
      }
    }
  );

  it('are drawn in the order that they were added, and an image with the id of another takes its place on top', async () => {
    viewport.addImages([
      { imageId: 'mask:1', displaySetId: 'a' },
      { imageId: 'mask:2', displaySetId: 'b' },
    ]);
    await draw();
    expect(drawnImages()).toEqual([actorOf('a'), actorOf('b')]);

    const replaced = actorOf('a');

    viewport.addImages([{ imageId: 'mask:2', displaySetId: 'a' }]);
    await draw();

    expect(viewport.getActors().map(({ uid }) => uid)).toEqual(['b', 'a']);
    expect(drawnImages()).toEqual([actorOf('b'), actorOf('a')]);
    expect(actorOf('a')).not.toBe(replaced);
  });

  it('are listed with their id, their image and what the caller gave, and each caller gets its actor', () => {
    const callback = jest.fn();

    viewport.addImages([
      {
        imageId: 'mask:1',
        displaySetId: 'set',
        representationUID: 'representation',
        reference: { kind: 'segmentation' },
        excludeFromFidelity: true,
        callback,
      },
      { imageId: 'mask:2', representationUID: 'representation' },
      { imageId: 'mask:1' },
      { imageId: 'not in the cache' },
    ]);

    const [first, second, third, ...others] = viewport.getActors();

    expect(first).toEqual({
      uid: 'set',
      actor: expect.any(CanvasActor),
      displaySetId: 'set',
      referencedId: 'mask:1',
      representationUID: 'representation',
      reference: { kind: 'segmentation' },
      excludeFromFidelity: true,
    });
    expect(second.uid).toBe('representation');
    expect(second.excludeFromFidelity).toBe(false);
    expect('displaySetId' in second).toBe(false);
    expect(third.uid).toBe('mask:1');
    expect(others).toEqual([]);
    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback).toHaveBeenCalledWith({
      imageActor: first.actor,
      imageId: 'mask:1',
    });
  });

  it('start hidden when the caller says so', () => {
    viewport.addImages([
      { imageId: 'mask:1', visibility: false },
      { imageId: 'mask:2' },
    ]);

    expect(actorOf('mask:1').getVisibility()).toBe(false);
    expect(actorOf('mask:2').getVisibility()).toBe(true);
  });

  it('go one by one with removeDisplaySet, which leaves the video, and the last one leaves an empty layer', async () => {
    const changes = pane.recordEvents(Events.DISPLAY_SETS_CHANGED);

    viewport.addImages([
      { imageId: 'mask:1', displaySetId: 'a' },
      { imageId: 'mask:2', displaySetId: 'b' },
    ]);
    await draw();

    const cleared = jest.spyOn(layerOf().getContext('2d'), 'clearRect');

    draws.length = 0;
    viewport.removeDisplaySet('a');
    await animationFrames();
    expect(drawnImages()).toEqual([actorOf('b')]);

    draws.length = 0;
    cleared.mockClear();
    viewport.removeDisplaySet('b');
    await animationFrames();

    expect(drawnImages()).toEqual([]);
    expect(viewport.getActors()).toEqual([]);
    expect(cleared).toHaveBeenCalledWith(0, 0, PANE.width, PANE.height);
    expect(viewport.getSourceDisplaySetId()).toBe(FIRST);
    expect(viewport.getDisplaySets()).toHaveLength(1);
    expect(changes).toEqual([]);
  });

  it('go with the video when another one opens', async () => {
    viewport.addImages([{ imageId: 'mask:1' }]);
    await draw();

    const cleared = jest.spyOn(layerOf().getContext('2d'), 'clearRect');

    draws.length = 0;
    await pane.setDisplaySets({ displaySetId: SECOND });
    await animationFrames();

    expect(viewport.getActors()).toEqual([]);
    expect(draws).toEqual([]);
    expect(cleared).toHaveBeenCalledWith(0, 0, PANE.width, PANE.height);
  });

  it.each([
    ['is removed', () => viewport.removeDisplaySet(FIRST)],
    [
      'makes way for another one, before that one has loaded',
      () => viewport.setDisplaySets({ displaySetId: SECOND }),
    ],
  ])('leave the screen at once when the video %s', async (_name, change) => {
    viewport.addImages([{ imageId: 'mask:1' }]);
    await draw();

    const cleared = jest.spyOn(layerOf().getContext('2d'), 'clearRect');

    draws.length = 0;
    cleared.mockClear();
    void change();

    expect(cleared).toHaveBeenCalledWith(0, 0, PANE.width, PANE.height);
    expect(viewport.getActors()).toEqual([]);
    await animationFrames();
    expect(draws).toEqual([]);
  });

  it('stay when a second video over theirs is removed, and go when theirs is', async () => {
    await pane.addDisplaySet(SECOND);
    viewport.addImages([{ imageId: 'mask:1' }]);
    viewport.removeDisplaySet(SECOND);
    expect(await draw()).toHaveLength(1);

    await pane.addDisplaySet(SECOND);
    viewport.removeDisplaySet(FIRST);
    expect(viewport.getSourceDisplaySetId()).toBe(SECOND);
    expect(viewport.getActors()).toEqual([]);
    expect(await draw()).toEqual([]);
  });

  it('are up to date when the application hears that the frame is drawn', async () => {
    const seen = [];

    viewport.addImages([{ imageId: 'mask:1' }]);
    await draw();
    draws.length = 0;
    pane.element.addEventListener(Events.IMAGE_RENDERED, () =>
      seen.push(draws.length)
    );
    await viewport.setFrameNumber(7);
    await animationFrames();

    expect(seen[0]).toBe(1);
  });

  it('go with their layer when the viewport closes', async () => {
    viewport.addImages([{ imageId: 'mask:1' }]);
    await draw();
    viewport.destroy();

    expect(pane.element.querySelectorAll('canvas')).toHaveLength(1);
    expect(pane.element.querySelector('canvas')).toBe(pane.canvas);
    expect(viewport.getActors()).toEqual([]);
  });
});
