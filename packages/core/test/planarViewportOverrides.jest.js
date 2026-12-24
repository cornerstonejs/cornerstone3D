/**
 * An application can extend `PlanarViewport`. A published member that its class
 * overrides, or a protected field that it replaces, gives the answer of the
 * whole viewport: the parts that hold its state ask the same member.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import * as cornerstone3D from '../src/index';
import PlanarViewport from '../src/RenderingEngine/Viewports/Planar/PlanarViewport';
import { coreLog } from '../src/utilities/logger';
import {
  createHeldSeries,
  createPlanarViewport,
  setUpHeldSeries,
  settle,
  tearDownHeldSeries,
} from './utils/heldSeries';

const { displaySetRegistry, Enums, eventTarget, setRenderBackend } =
  cornerstone3D;
const { ACQUISITION, CORONAL, SAGITTAL } = Enums.OrientationAxis;
const { RENDER_PATH_ERROR } = Enums.Events;

let ct;

/** Mounts display sets, by name, in a viewport of a class. */
async function mount(ViewportClass, ...names) {
  const viewport = createPlanarViewport('planar', { ViewportClass });

  await viewport.setDisplaySets(
    ...names.map((displaySetId) => ({ displaySetId }))
  );
  await settle();

  return viewport;
}

const layersOf = (viewport) =>
  viewport.getRenderPlan().map(({ displaySetId }) => displaySetId);

const mountedOf = (viewport) =>
  viewport.getDisplaySets().map(({ displaySetId }) => displaySetId);

describe('A class that extends PlanarViewport', () => {
  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    setUpHeldSeries();
    ct = createHeldSeries('ct', { slices: 8 });
    createHeldSeries('pt', { slices: 5, position: (slice) => 4 * slice });
  });

  afterEach(() => {
    tearDownHeldSeries();
    jest.restoreAllMocks();
  });

  it('names another binding as the current one: the images, the view and the render plan are of that one', async () => {
    class AboutTheOverlay extends PlanarViewport {
      getCurrentBinding() {
        return this.getBinding('pt') ?? super.getCurrentBinding();
      }
    }
    const viewport = await mount(AboutTheOverlay, 'ct', 'pt');

    viewport.setViewState({ slice: { kind: 'stackIndex', imageIdIndex: 2 } });
    await settle();

    // Image 2 is at 6 mm in the source, and at 8 mm in the overlay.
    expect(viewport.getImageIds()).toHaveLength(5);
    expect(viewport.getNumberOfSlices()).toBe(5);
    expect(viewport.getResolvedView().toICamera().focalPoint[2]).toBe(8);
    expect(layersOf(viewport)).toEqual(['pt', 'ct']);
  });

  it('answers what the current binding draws: the view follows', async () => {
    class NothingDrawn extends PlanarViewport {
      getCurrentPlanarRendering() {
        return this.waits ? undefined : super.getCurrentPlanarRendering();
      }
    }
    const viewport = await mount(NothingDrawn, 'ct');

    expect(viewport.getResolvedView()).toBeDefined();

    viewport.waits = true;
    viewport.setViewState({});

    expect(viewport.getResolvedView()).toBeUndefined();
  });

  it('keeps the bindings in a map of its own: a new scene replaces the last one', async () => {
    class OwnBindings extends PlanarViewport {
      bindings = new Map();
    }
    const viewport = await mount(OwnBindings, 'ct');

    expect(layersOf(viewport)).toEqual(['ct']);

    await viewport.setDisplaySets({ displaySetId: 'pt' });

    expect(mountedOf(viewport)).toEqual(['pt']);
    expect(layersOf(viewport)).toEqual(['pt']);
  });

  it('hides a binding: its volume does not count', async () => {
    class HidesOne extends PlanarViewport {
      getBinding(displaySetId) {
        return displaySetId === this.hidden
          ? undefined
          : super.getBinding(displaySetId);
      }
    }
    const viewport = await mount(HidesOne, 'ct', 'pt');
    const [volumeId] = viewport.getVolumeIds();

    expect(viewport.hasVolumeId(volumeId)).toBe(true);

    viewport.hidden = 'pt';

    expect(viewport.hasVolumeId(volumeId)).toBe(false);
  });

  it.each([
    ['overlay', ['ct', 'pt', 'mask']],
    ['source', ['ct', 'mask', 'pt']],
  ])(
    'gives a mask the role %s: the layers are drawn in the order %j',
    async (role, order) => {
      class OwnRoles extends PlanarViewport {
        getDisplaySetRole(displaySetId) {
          return displaySetId === 'mask'
            ? role
            : super.getDisplaySetRole(displaySetId);
        }
      }

      createHeldSeries('mask', { slices: 8 });
      displaySetRegistry.add('mask', {
        imageIds: ct.imageIds.map((id) => id.replace('ct', 'mask')),
        reference: {
          kind: 'segmentation',
          representationUID: 'mask-on-planar',
          segmentationId: 'mask',
        },
      });

      const viewport = await mount(OwnRoles, 'ct', 'mask', 'pt');
      const drawn = [];

      for (const [displaySetId, binding] of viewport.bindings) {
        jest.spyOn(binding, 'render').mockImplementation(() => {
          drawn.push(displaySetId);
        });
      }

      viewport.render();

      expect(drawn).toEqual(order);
    }
  );

  it('replaces the render context: the content of its renderer counts', async () => {
    const prop = { getVisibility: () => true };
    const warn = jest
      .spyOn(coreLog.getLogger('RenderingEngine', 'PlanarViewport'), 'warn')
      .mockImplementation(() => {});

    class OwnRenderer extends PlanarViewport {
      constructor(args) {
        super(args);

        const { vtk } = this.renderContext;
        const renderer = { ...vtk.renderer, getViewProps: () => [prop] };

        this.renderContext = {
          ...this.renderContext,
          vtk: { ...vtk, renderer },
        };
      }
    }

    const viewport = await mount(OwnRenderer, 'ct');

    viewport.render();

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('1 other prop(s)')
    );
  });

  it.each([
    ['a change of the render backend', () => setRenderBackend('gpu')],
    ['a turn to the volume', (viewport) => viewport.setOrientation(SAGITTAL)],
  ])(
    'throws while %s mounts the images again: one RENDER_PATH_ERROR, and the pane works on',
    async (_, change) => {
      class NoDefaults extends PlanarViewport {
        getDefaultDisplaySetAppearance(displaySetId) {
          if (this.breaks) {
            throw new Error('no defaults');
          }

          return super.getDefaultDisplaySetAppearance(displaySetId);
        }
      }
      const viewport = await mount(NoDefaults, 'ct');
      const shown = viewport.getResolvedView().toICamera();
      const errors = [];
      const onError = ({ detail }) => errors.push(detail.error.message);

      eventTarget.addEventListener(RENDER_PATH_ERROR, onError);

      try {
        viewport.breaks = true;
        change(viewport);
        await settle();
        viewport.breaks = false;

        expect(errors).toEqual(['no defaults']);
        expect(viewport.getViewState().orientation).toBe(ACQUISITION);
        expect(viewport.getResolvedView().toICamera()).toEqual(shown);
        expect(viewport.deferRenderWhileHeld()).toBe(false);

        setRenderBackend('cpu');
        viewport.setOrientation(CORONAL);
        await settle();

        expect(viewport.getRenderPlan()[0].reslice).toBe('gather');
        expect(errors).toHaveLength(1);
      } finally {
        eventTarget.removeEventListener(RENDER_PATH_ERROR, onError);
      }
    }
  );

  it('starts its calls of setDisplaySets itself: the last call still wins', async () => {
    class OwnCalls extends PlanarViewport {
      startSetDisplaySets() {}
      getSetDisplaySetsSignal() {
        return new AbortController().signal;
      }
    }
    const viewport = createPlanarViewport('planar', {
      ViewportClass: OwnCalls,
    });

    ct.hold(0);

    const first = viewport.setDisplaySets({ displaySetId: 'ct' });

    await viewport.setDisplaySets({ displaySetId: 'pt' });
    ct.release(0);
    await first;

    expect(mountedOf(viewport)).toEqual(['pt']);
  });
});
