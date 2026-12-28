jest.mock('@cornerstonejs/core', () => ({
  Enums: {
    Events: {
      IMAGE_RENDERED: 'IMAGE_RENDERED',
    },
  },
  eventTarget: {},
  getEnabledElementByViewportId: jest.fn(),
  getRenderingEngines: jest.fn(() => []),
  triggerEvent: jest.fn(),
  utilities: {
    logger: {
      toolsLog: {
        getLogger: jest.fn(() => ({
          debug: jest.fn(),
          info: jest.fn(),
          warn: jest.fn(),
          error: jest.fn(),
          setLevel: jest.fn(),
        })),
      },
    },
  },
}));

jest.mock('./getSegmentation', () => ({
  getSegmentation: jest.fn(),
}));

jest.mock('./getSegmentationRepresentation', () => ({
  getSegmentationRepresentations: jest.fn(),
}));

jest.mock('./SegmentationRepresentationDisplayRegistry', () => ({
  getSegmentationRepresentationDisplay: jest.fn(),
}));

jest.mock('../../store/addTool', () => ({
  addTool: jest.fn(),
}));

jest.mock('../../store/state', () => ({
  state: {
    tools: {},
  },
}));

jest.mock('../../store/ToolGroupManager', () => ({
  getToolGroupForViewport: jest.fn(() => ({
    addTool: jest.fn(),
    hasTool: jest.fn(() => true),
    setToolPassive: jest.fn(),
  })),
}));

jest.mock('./segmentationEventManager', () => ({
  addDefaultSegmentationListener: jest.fn(),
}));

jest.mock('../annotation/AnnotationRenderingEngine', () => ({
  annotationRenderingEngine: {
    afterNextRender: jest.fn(),
  },
}));

jest.mock(
  '../../tools/annotation/PlanarFreehandContourSegmentationTool',
  () => ({
    __esModule: true,
    default: {
      toolName: 'PlanarFreehandContourSegmentationTool',
    },
  })
);

import {
  getEnabledElementByViewportId,
  getRenderingEngines,
  triggerEvent,
} from '@cornerstonejs/core';
import { annotationRenderingEngine } from '../annotation/AnnotationRenderingEngine';
import { Events } from '../../enums';
import { getSegmentation } from './getSegmentation';
import { getSegmentationRepresentations } from './getSegmentationRepresentation';
import { getSegmentationRepresentationDisplay } from './SegmentationRepresentationDisplayRegistry';
import {
  segmentationRenderingEngine,
  triggerSegmentationRenderForModified,
} from './SegmentationRenderingEngine';
import { observe, unobserve } from '../../display/mounted';

const getEnabledElementByViewportIdMock =
  getEnabledElementByViewportId as jest.Mock;
const getSegmentationMock = getSegmentation as jest.Mock;
const getSegmentationRepresentationsMock =
  getSegmentationRepresentations as jest.Mock;
const getSegmentationRepresentationDisplayMock =
  getSegmentationRepresentationDisplay as jest.Mock;

async function flushPromises(times = 2): Promise<void> {
  for (let index = 0; index < times; index++) {
    await Promise.resolve();
  }
}

function flushMacrotask(): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, 0));
}

describe('SegmentationRenderingEngine', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('waits for async display reconciliation before rendering the viewport', async () => {
    let resolveDisplayRender: () => void;
    const displayRenderPromise = new Promise<void>((resolve) => {
      resolveDisplayRender = resolve;
    });
    const viewport = {
      id: 'viewport-id',
      element: document.createElement('div'),
      render: jest.fn(),
    };

    getEnabledElementByViewportIdMock.mockReturnValue({
      viewport,
    });
    getSegmentationRepresentationsMock.mockReturnValue([
      {
        segmentationId: 'segmentation-id',
        type: 'Labelmap',
      },
    ]);
    getSegmentationMock.mockReturnValue({
      representationData: {
        Labelmap: {},
      },
    });
    getSegmentationRepresentationDisplayMock.mockReturnValue({
      render: jest.fn(() => displayRenderPromise),
    });

    segmentationRenderingEngine._triggerRender('viewport-id');

    await flushPromises();

    expect(viewport.render).not.toHaveBeenCalled();

    resolveDisplayRender();
    await flushPromises();
    await flushMacrotask();

    expect(viewport.render).toHaveBeenCalledTimes(1);
  });

  it('fires SEGMENTATION_RENDERED for a contour after the annotation render that draws it, once', async () => {
    const element = document.createElement('div');
    const imageRendered = () =>
      element.dispatchEvent(
        new CustomEvent('IMAGE_RENDERED', {
          detail: { element, viewportId: 'order' },
        })
      );
    const viewport = {
      id: 'order',
      renderingEngineId: 'engine',
      element,
      render: jest.fn(imageRendered),
    };
    getEnabledElementByViewportIdMock.mockReturnValue({ viewport });
    getSegmentationRepresentationsMock.mockReturnValue([
      { segmentationId: 'outline', type: 'Contour' },
      { segmentationId: 'mask', type: 'Labelmap' },
    ]);
    getSegmentationMock.mockReturnValue({
      representationData: { Contour: {}, Labelmap: {} },
    });
    getSegmentationRepresentationDisplayMock.mockReturnValue({
      render: jest.fn(),
    });
    const afterNextRender =
      annotationRenderingEngine.afterNextRender as jest.Mock;
    const fired = () =>
      (triggerEvent as jest.Mock).mock.calls
        .filter(([, name]) => name === Events.SEGMENTATION_RENDERED)
        .map(([, , detail]) => [detail.segmentationId, detail.type]);

    segmentationRenderingEngine._triggerRender('order');
    await flushPromises();
    await flushMacrotask();

    // The labelmap is on screen with the image; the contours are drawn by the
    // annotation render that the image render requests.
    expect(viewport.render).toHaveBeenCalledTimes(1);
    expect(fired()).toEqual([['mask', 'Labelmap']]);
    expect(afterNextRender).toHaveBeenCalledTimes(1);
    const [[target, contoursDrawn]] = afterNextRender.mock.calls;
    expect(target).toBe(element);
    contoursDrawn();
    expect(fired()).toEqual([
      ['mask', 'Labelmap'],
      ['outline', 'Contour'],
    ]);

    // A later image render of the same segmentation render fires nothing.
    imageRendered();
    expect(fired()).toHaveLength(2);
    expect(afterNextRender).toHaveBeenCalledTimes(1);
  });

  it('recovers the next frame after a synchronous display failure', async () => {
    const viewport = {
      id: 'recovery',
      element: document.createElement('div'),
      render: jest.fn(),
    };
    const render = jest
      .fn()
      .mockImplementationOnce(() => {
        throw Error('failed transfer');
      })
      .mockResolvedValue(undefined);
    getEnabledElementByViewportIdMock.mockReturnValue({ viewport });
    getSegmentationRepresentationsMock.mockReturnValue([
      { segmentationId: 'mask', type: 'Labelmap' },
    ]);
    getSegmentationMock.mockReturnValue({
      representationData: { Labelmap: {} },
    });
    getSegmentationRepresentationDisplayMock.mockReturnValue({ render });
    segmentationRenderingEngine._triggerRender('recovery');
    await flushMacrotask();
    expect(viewport.render).not.toHaveBeenCalled();
    segmentationRenderingEngine._triggerRender('recovery');
    await flushMacrotask();
    expect(viewport.render).toHaveBeenCalledTimes(1);
  });

  describe('with several segmentations in one viewport', () => {
    type Item = { segmentationId: string; type: string };
    const slow: Item = { segmentationId: 'slow', type: 'Surface' };
    const mask: Item = { segmentationId: 'mask', type: 'Labelmap' };
    let viewport, mount, renders, removed, finish, frames, rafSpy;
    const rendered = (item: Item) =>
      renders.filter((id) => id === item.segmentationId).length;
    const announced = () =>
      (triggerEvent as jest.Mock).mock.calls
        .filter(([, name]) => name === Events.SEGMENTATION_RENDERED)
        .map(([, , { segmentationId }]) => segmentationId);
    const request = async () => {
      segmentationRenderingEngine._triggerRender(viewport);
      await flushMacrotask();
      await flushMacrotask();
    };
    const nextFrame = async () => {
      frames.splice(0).forEach((callback) => callback());
      await flushMacrotask();
    };

    beforeEach(() => {
      frames = [];
      rafSpy = jest
        .spyOn(window, 'requestAnimationFrame')
        .mockImplementation((callback) => frames.push(callback));
      renders = [];
      removed = [];
      const element = document.createElement('div');
      viewport = {
        id: 'several',
        element,
        render: jest.fn(() =>
          element.dispatchEvent(
            new CustomEvent('IMAGE_RENDERED', {
              detail: { element, viewportId: 'several' },
            })
          )
        ),
      };
      mount = {
        current: [slow, mask],
        cleanup: new Set(),
        reconcile: jest.fn(),
        dispose: jest.fn(),
      };
      observe(viewport, mount);
      getSegmentationRepresentationsMock.mockImplementation(
        () => mount.current
      );
      getSegmentationMock.mockReturnValue({ representationData: {} });
      const waiting = [];
      finish = async (result?: string) => {
        waiting.shift()(result);
        await flushMacrotask();
      };
      getSegmentationRepresentationDisplayMock.mockImplementation((type) => ({
        render: jest.fn((_, { segmentationId }) => {
          renders.push(segmentationId);
          return type === slow.type
            ? new Promise((resolve) => waiting.push(resolve))
            : Promise.resolve();
        }),
        removeRepresentation: (_, id) => removed.push([type, id]),
      }));
    });
    afterEach(async () => {
      unobserve(viewport);
      await nextFrame();
      rafSpy.mockRestore();
    });

    it('draws and updates the others while one takes long', async () => {
      await request();
      expect(announced()).toEqual(['mask']);
      expect(viewport.render).toHaveBeenCalledTimes(1);
      // A scroll, a new color, a hidden mask: each asks for a render.
      await request();
      await request();
      expect(mount.reconcile).toHaveBeenCalledTimes(3);
      expect(rendered(mask)).toBe(3);
      expect(rendered(slow)).toBe(1);
      expect(announced()).toEqual(['mask', 'mask', 'mask']);

      await finish();
      expect(announced().at(-1)).toBe('slow');
      // It was asked for meanwhile, once for all requests.
      await nextFrame();
      expect(rendered(slow)).toBe(2);
      await finish();
      await nextFrame();
      expect(rendered(slow)).toBe(2);
    });

    it('draws everything in one render when nothing takes long', async () => {
      mount.current = [mask, { segmentationId: 'other', type: 'Labelmap' }];
      await request();
      expect(viewport.render).toHaveBeenCalledTimes(1);
      expect(announced()).toEqual(['mask', 'other']);
    });

    function drawDraft(id = 'mask') {
      (getRenderingEngines as jest.Mock).mockReturnValueOnce([
        { getViewports: () => [viewport] },
      ]);
      triggerSegmentationRenderForModified(id, new Map([[viewport, 'draw']]));
    }

    it('draws live cuts once without mounting every layer again', async () => {
      mount.current = [mask, { segmentationId: 'other', type: 'Labelmap' }];
      await request();
      for (let i = 0; i < 40; i++) drawDraft();
      await nextFrame();
      expect(viewport.render).toHaveBeenCalledTimes(2);
      expect(renders).toEqual(['mask', 'other']);
      expect(announced()).toEqual(['mask', 'other', 'mask']);

      // Two simultaneous drafts share a frame, each with its own event.
      drawDraft();
      drawDraft('other');
      await nextFrame();
      expect(viewport.render).toHaveBeenCalledTimes(3);
      expect(announced().slice(-2)).toEqual(['mask', 'other']);
    });

    it.each([true, false])(
      'keeps a pending full update when a draft arrives (draft first %s)',
      async (draftFirst) => {
        mount.current = [mask, { segmentationId: 'other', type: 'Labelmap' }];
        await request();
        if (draftFirst) drawDraft();
        segmentationRenderingEngine.renderSegmentationsForViewport(viewport);
        if (!draftFirst) drawDraft();
        await nextFrame();
        expect(viewport.render).toHaveBeenCalledTimes(2);
        expect(renders).toEqual(['mask', 'other', 'mask', 'other']);
        expect(announced()).toEqual(renders);
      }
    );

    it('locks one representation, not the segmentation', async () => {
      mount.current = [slow];
      await request();
      mount.current = [{ segmentationId: 'slow', type: 'Labelmap' }];
      await request();
      expect(announced()).toEqual(['slow']);
    });

    it('takes away what was hidden during its mount', async () => {
      await request();
      mount.current = [mask];
      await finish();
      expect(removed).toEqual([['Surface', 'slow']]);
      expect(announced()).toEqual(['mask']);
    });

    it('announces nothing while a conversion runs, but renders', async () => {
      mount.current = [slow];
      await request();
      await finish('pending');
      expect(viewport.render).toHaveBeenCalledTimes(1);
      expect(announced()).toEqual([]);
    });

    it('lets a failure and a viewport that is gone end quietly', async () => {
      getSegmentationRepresentationDisplayMock.mockReturnValueOnce({
        render: () => Promise.reject(new Error('worker died')),
      });
      await request();
      expect(announced()).toEqual(['mask']);
      await request();
      expect(rendered(slow)).toBe(1);
      viewport.isDestroyed = true;
      viewport.render.mockClear();
      await finish();
      expect(viewport.render).not.toHaveBeenCalled();
      expect(removed).toEqual([]);
    });
  });

  describe('frame scheduling', () => {
    let frames: FrameRequestCallback[];
    let rafSpy: jest.SpyInstance;
    let triggerRenderSpy: jest.SpyInstance;
    const runNextFrame = () => frames.shift()(0);

    beforeEach(() => {
      frames = [];
      rafSpy = jest
        .spyOn(window, 'requestAnimationFrame')
        .mockImplementation((callback) => {
          frames.push(callback);
          return frames.length;
        });
      triggerRenderSpy = jest
        .spyOn(segmentationRenderingEngine, '_triggerRender')
        .mockImplementation(() => undefined);
    });

    afterEach(() => {
      // The engine is a shared singleton: run the frames that a test left
      // scheduled, so that the next test starts with no frame scheduled.
      while (frames.length) {
        runNextFrame();
      }
      rafSpy.mockRestore();
      triggerRenderSpy.mockRestore();
    });

    it('coalesces surface edits and heavy slabs without delaying another mask in the same view', () => {
      jest.useFakeTimers({ doNotFake: ['requestAnimationFrame'] });
      let slabThickness = 0;
      const viewport = {
        id: 'layers',
        getSourceDisplaySetId: () => 'source',
        getDisplaySetAppearance: () => ({ slabThickness }),
      } as never;
      const views = jest
        .spyOn(segmentationRenderingEngine, '_getViewportsForSegmentation')
        .mockReturnValue([viewport]);
      observe(viewport, {
        current: [
          { segmentationId: 'mesh', type: 'Surface' },
          { segmentationId: 'other', type: 'Labelmap' },
        ] as never,
        cleanup: new Set(),
        reconcile: jest.fn(),
        dispose: jest.fn(),
      });
      try {
        triggerSegmentationRenderForModified('mesh');
        jest.advanceTimersByTime(150);
        triggerSegmentationRenderForModified('mesh');
        jest.advanceTimersByTime(150);
        expect(frames).toHaveLength(0);
        triggerSegmentationRenderForModified('other');
        expect(frames).toHaveLength(1);
        runNextFrame();
        jest.advanceTimersByTime(90);
        expect(frames).toHaveLength(1);
        runNextFrame();
        slabThickness = 30;
        triggerSegmentationRenderForModified('other');
        expect(frames).toHaveLength(0);
        jest.advanceTimersByTime(240);
        expect(frames).toHaveLength(1);
      } finally {
        views.mockRestore();
        unobserve(viewport);
        jest.useRealTimers();
      }
    });

    it('renders each viewport once for many requests before a frame', () => {
      for (let index = 0; index < 1000; index++) {
        segmentationRenderingEngine.renderSegmentationsForViewport(
          index % 2 ? 'viewport-a' : 'viewport-b'
        );
      }

      expect(frames).toHaveLength(1);
      runNextFrame();

      expect(triggerRenderSpy.mock.calls).toEqual([
        ['viewport-b'],
        ['viewport-a'],
      ]);
      expect(frames).toHaveLength(0);
    });

    it('renders the other viewports of a frame when one viewport throws', () => {
      triggerRenderSpy.mockImplementationOnce(() => {
        throw new Error('render failed');
      });

      segmentationRenderingEngine.renderSegmentationsForViewport('viewport-a');
      segmentationRenderingEngine.renderSegmentationsForViewport('viewport-b');
      runNextFrame();

      expect(triggerRenderSpy.mock.calls).toEqual([
        ['viewport-a'],
        ['viewport-b'],
      ]);
      expect(frames).toHaveLength(0);
    });

    it('renders a request made during a frame in the next frame', () => {
      triggerRenderSpy.mockImplementationOnce(() => {
        segmentationRenderingEngine.renderSegmentationsForViewport(
          'viewport-a'
        );
      });

      segmentationRenderingEngine.renderSegmentationsForViewport('viewport-a');
      runNextFrame();

      expect(triggerRenderSpy).toHaveBeenCalledTimes(1);
      expect(frames).toHaveLength(1);

      runNextFrame();

      expect(triggerRenderSpy).toHaveBeenCalledTimes(2);
      expect(frames).toHaveLength(0);
    });
  });
});
