import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import * as cornerstone3D from '../src/index';
import { DefaultVolume3DDataProvider } from '../src/RenderingEngine/Viewports/Volume3D/DefaultVolume3DDataProvider';
import { cleanUp, createLocalVolume } from './utils/cpuPlanarViewport';
import {
  createSurface,
  createVolumeViewport3D,
} from './utils/volumeViewport3DOnStandInEngine';

const { cache, displaySetRegistry, Enums, eventTarget, triggerEvent } =
  cornerstone3D;
const { Events } = Enums;

/**
 * What a 3D viewport shows after its display sets are mounted, replaced and
 * removed, also when two calls race, and the events of it, with the real render
 * paths, volumes and surfaces. The requirements are VOL3D-U-1, 3, 4, 14, 17 and 18
 * of the 3D viewport requirements.
 */

/** The data provider of a 3D viewport, whose loads a test can hold. */
class GatedDataProvider extends DefaultVolume3DDataProvider {
  gates = new Map();
  /** What a test does once a display set has loaded. */
  afterLoad = undefined;
  loads = [];

  hold(displaySetId) {
    let open;
    const gate = new Promise((resolve) => {
      open = resolve;
    });

    this.gates.set(displaySetId, gate);

    return open;
  }

  async load(displaySetId, options) {
    this.loads.push(displaySetId);

    const data = await super.load(displaySetId, options);

    await this.gates.get(displaySetId);
    this.afterLoad?.(displaySetId);

    return data;
  }
}

/** Lets the pending promise jobs and timers of a few turns run. */
async function settle() {
  for (let turn = 0; turn < 5; turn++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

let made;
let viewport;
let dataProvider;
let events;

const shownIds = () =>
  viewport.getDisplaySets().map(({ displaySetId }) => displaySetId);

/** The actors that the vtk.js renderer draws. */
const drawnActors = () => [
  ...viewport.getRenderer().getVolumes(),
  ...viewport.getRenderer().getActors(),
];

/** Expects the renderer to draw the actors of the viewport and no other. */
function expectToDrawItsOwnActorsOnly() {
  const own = viewport.getActors().map(({ actor }) => actor);

  expect(drawnActors()).toHaveLength(own.length);
  expect(drawnActors().every((actor) => own.includes(actor))).toBe(true);
}

/** What a failed call must leave as it was. */
function sceneNow() {
  return {
    ids: shownIds(),
    actorUIDs: viewport.getActors().map(({ uid }) => uid),
    camera: viewport.getViewState(),
    appearances: shownIds().map((id) => viewport.getDisplaySetAppearance(id)),
  };
}

beforeEach(() => {
  dataProvider = new GatedDataProvider();
  made = createVolumeViewport3D('3d', {
    defaultOptions: { orientation: Enums.OrientationAxis.CORONAL },
    dataProvider,
  });
  ({ viewport } = made);
  createLocalVolume('ct', { dimensions: [10, 20, 30], spacing: [1, 1, 2] });
  createLocalVolume('mr', { dimensions: [40, 20, 10] });
  createLocalVolume('pt', { dimensions: [8, 8, 8], spacing: [4, 4, 4] });
  events = [];

  for (const type of [
    Events.DISPLAY_SET_APPEARANCE_CHANGED,
    Events.CAMERA_MODIFIED,
    Events.CAMERA_RESET,
    Events.DISPLAY_SETS_CHANGED,
  ]) {
    viewport.element.addEventListener(type, ({ detail }) =>
      events.push(
        [type.replace('CORNERSTONE_', ''), detail.cause, detail.displaySetId]
          .filter(Boolean)
          .join(' ')
      )
    );
  }
});

afterEach(() => {
  made.destroy();
  cleanUp();
});

describe('The mount of a 3D viewport', () => {
  it('opens on the whole volume, centred, from the side of the options, and tells the look, the camera and the display sets in that order', async () => {
    await viewport.setDisplaySets({ displaySetId: 'ct' });

    const { viewPlaneNormal, viewUp, focalPoint, parallelScale } =
      viewport.getViewState();

    expect(viewPlaneNormal.map((value) => value + 0)).toEqual([0, -1, 0]);
    expect(viewUp).toEqual([0, 0, 1]);
    // The volume is 10 by 60 mm in this view, on a square pane.
    expect(parallelScale).toBeCloseTo(30);
    expect(focalPoint[1]).toBeCloseTo(10);
    expect(viewport.getZoom()).toBeCloseTo(1);
    expect(viewport.getPan()[0]).toBeCloseTo(0);
    expect(viewport.getPan()[1]).toBeCloseTo(0);
    expect(events).toEqual([
      'DISPLAY_SET_APPEARANCE_CHANGED mount ct',
      'CAMERA_MODIFIED mount',
      'DISPLAY_SETS_CHANGED',
    ]);
    expectToDrawItsOwnActorsOnly();
  });

  it('opens a surface that shows alone on the fit of a reset', async () => {
    await createSurface('liver', [
      [0, 0, 0],
      [40, 0, 0],
      [0, 20, 60],
    ]);
    await viewport.setDisplaySets({ displaySetId: 'liver' });

    const opened = viewport.getViewState();

    expect(opened.focalPoint).toEqual([20, 10, 30]);
    expect(opened.parallelScale).toBeCloseTo(30);
    expect(opened.viewPlaneNormal.map((value) => value + 0)).toEqual([
      0, -1, 0,
    ]);
    viewport.resetViewState();
    expect(viewport.getViewState().focalPoint).toEqual(opened.focalPoint);
    expect(viewport.getViewState().parallelScale).toBeCloseTo(
      opened.parallelScale
    );
  });

  it('fits other data from the side of the options, after a turn and a zoom', async () => {
    await viewport.setDisplaySets({ displaySetId: 'ct' });
    viewport.setViewState({ viewPlaneNormal: [1, 0, 0] });
    viewport.setZoom(3);
    await viewport.setDisplaySets({ displaySetId: 'mr' });

    expect(
      viewport.getViewState().viewPlaneNormal.map((value) => value + 0)
    ).toEqual([0, -1, 0]);
    expect(viewport.getZoom()).toBeCloseTo(1);
    // The other volume is 40 by 10 mm in this view.
    expect(viewport.getViewState().parallelScale).toBeCloseTo(20);
    expect(shownIds()).toEqual(['mr']);
    expectToDrawItsOwnActorsOnly();
  });

  it('keeps the camera and fires no camera event for a layer over what shows', async () => {
    await createSurface('liver', [
      [0, 0, 0],
      [5, 0, 0],
      [0, 5, 5],
    ]);
    await viewport.setDisplaySets({ displaySetId: 'ct' });
    viewport.setZoom(2);

    const camera = viewport.getViewState();

    events.length = 0;
    await viewport.addDisplaySet('liver');

    expect(viewport.getViewState()).toEqual({
      ...camera,
      clippingRange: expect.anything(),
    });
    expect(events).toEqual([
      'DISPLAY_SET_APPEARANCE_CHANGED mount liver',
      'DISPLAY_SETS_CHANGED',
    ]);
    expect(
      viewport.getDisplaySets().map(({ options }) => options.role)
    ).toEqual(['source', 'overlay']);
  });

  it('shows the same layers of the same volumes on another viewport with the display sets that it gives', async () => {
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'pt', options: { volumeId: 'mr' } }
    );

    const displaySets = viewport.getDisplaySets();

    expect(displaySets).toEqual([
      { displaySetId: 'ct', options: { role: 'source', volumeId: 'ct' } },
      { displaySetId: 'pt', options: { role: 'overlay', volumeId: 'mr' } },
    ]);

    const copy = createVolumeViewport3D('copy');

    await copy.viewport.setDisplaySets(...displaySets);

    expect(copy.viewport.getDisplaySets()).toEqual(displaySets);
    expect(copy.viewport.getVolumeIds()).toEqual(['ct', 'mr']);
    copy.destroy();
  });

  it('draws again when images of its volume arrive, and not for another volume or once the volume is gone', async () => {
    const arrive = (volumeId) => {
      made.renderingEngine.renders = 0;
      triggerEvent(eventTarget, Events.IMAGE_VOLUME_MODIFIED, { volumeId });

      return made.renderingEngine.renders;
    };

    await viewport.setDisplaySets({ displaySetId: 'ct' });
    expect(arrive('ct')).toBeGreaterThan(0);
    expect(arrive('mr')).toBe(0);
    viewport.removeDisplaySet('ct');
    expect(arrive('ct')).toBe(0);
  });

  it('refuses a segmentation in place of the source, and keeps the source', async () => {
    const segmentationOverlay = {
      kind: 'segmentation',
      representationUID: 'seg-surface',
    };

    await viewport.setDisplaySets({ displaySetId: 'ct' });

    await expect(
      viewport.setDisplaySets({
        displaySetId: 'liver',
        options: { segmentationOverlay },
      })
    ).rejects.toThrow('cannot replace the source');
    await expect(
      viewport.addDisplaySet('ct', { role: 'overlay', segmentationOverlay })
    ).rejects.toThrow('cannot replace the source');
    expect(viewport.getDisplaySets()).toEqual([
      { displaySetId: 'ct', options: { role: 'source', volumeId: 'ct' } },
    ]);
  });
});

describe('The removal from a 3D viewport', () => {
  it('takes the actor out of the scene, makes the next display set the source, and keeps the camera', async () => {
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'pt', options: { appearance: { opacity: 0.3 } } }
    );
    viewport.setZoom(2);

    const camera = viewport.getViewState();

    events.length = 0;
    viewport.removeDisplaySet('ct');

    expect(events).toEqual(['DISPLAY_SETS_CHANGED']);
    expect(shownIds()).toEqual(['pt']);
    expect(viewport.getDisplaySets()[0].options.role).toBe('source');
    expect(viewport.getVolumeId()).toBe('pt');
    expect(viewport.getViewState().parallelScale).toBe(camera.parallelScale);
    expect(viewport.getViewState().focalPoint).toEqual(camera.focalPoint);
    expect(viewport.getDisplaySetAppearance('pt')).toEqual({ opacity: 0.3 });
    expect(viewport.getDisplaySetAppearance('ct')).toBeUndefined();
    expectToDrawItsOwnActorsOnly();
  });

  it('of the last display set leaves an empty scene, which the next one opens anew', async () => {
    await viewport.setDisplaySets({ displaySetId: 'ct' });
    viewport.setViewState({ viewPlaneNormal: [1, 0, 0] });
    viewport.removeDisplaySet('ct');

    expect(drawnActors()).toEqual([]);
    expect(viewport.getActors()).toEqual([]);
    expect(viewport.getVolumeIds()).toEqual([]);
    expect(viewport.getZoom()).toBe(1);
    expect(viewport.getPan()).toEqual([0, 0]);

    events.length = 0;
    await viewport.addDisplaySet('mr');

    expect(events).toContain('CAMERA_MODIFIED mount');
    expect(viewport.getDisplaySets()[0].options.role).toBe('source');
    expect(
      viewport.getViewState().viewPlaneNormal.map((value) => value + 0)
    ).toEqual([0, -1, 0]);
  });
});

describe('Two calls of a 3D viewport that race', () => {
  it('end with the display sets of the newer call, whichever loads first', async () => {
    const openOlder = dataProvider.hold('ct');
    const older = viewport.setDisplaySets({ displaySetId: 'ct' });

    await viewport.setDisplaySets({ displaySetId: 'mr' });
    events.length = 0;
    openOlder();
    await older;

    expect(shownIds()).toEqual(['mr']);
    expect(events).toEqual([]);
    expectToDrawItsOwnActorsOnly();
  });

  it('keep the scene on display until the newer one has loaded', async () => {
    await viewport.setDisplaySets({ displaySetId: 'ct' });
    viewport.setZoom(2);

    const scene = sceneNow();
    const open = dataProvider.hold('mr');
    const pending = viewport.setDisplaySets(
      { displaySetId: 'pt' },
      { displaySetId: 'mr' }
    );

    await settle();
    expect(sceneNow()).toEqual(scene);
    open();
    await pending;
    expect(shownIds()).toEqual(['pt', 'mr']);
    expectToDrawItsOwnActorsOnly();
  });

  it('mount one after the other when the newer one starts while the older one mounts', async () => {
    const changes = [];
    let newer;

    viewport.element.addEventListener(Events.DISPLAY_SETS_CHANGED, () =>
      changes.push(shownIds())
    );
    viewport.element.addEventListener(
      Events.DISPLAY_SET_APPEARANCE_CHANGED,
      () => {
        newer ??= viewport.setDisplaySets({ displaySetId: 'mr' });
      }
    );
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'pt' }
    );
    await newer;

    expect(changes).toEqual([['ct', 'pt'], ['mr']]);
    expectToDrawItsOwnActorsOnly();
  });

  it('leave the older scene complete when the newer one fails while the older one mounts', async () => {
    let newer;

    viewport.element.addEventListener(
      Events.DISPLAY_SET_APPEARANCE_CHANGED,
      () => {
        newer ??= viewport
          .setDisplaySets({ displaySetId: 'nothing' })
          .catch((error) => error);
      }
    );
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'pt' }
    );

    expect(await newer).toBeInstanceOf(Error);
    expect(shownIds()).toEqual(['ct', 'pt']);
    expectToDrawItsOwnActorsOnly();
  });

  it('end an add that still loads when all display sets are replaced, or when it is removed', async () => {
    await viewport.setDisplaySets({ displaySetId: 'ct' });

    const openReplaced = dataProvider.hold('pt');
    const replaced = viewport.addDisplaySet('pt');

    await settle();
    await viewport.setDisplaySets({ displaySetId: 'mr' });
    openReplaced();
    await replaced;
    expect(shownIds()).toEqual(['mr']);

    const openRemoved = dataProvider.hold('pt');
    const removed = viewport.addDisplaySet('pt');

    await settle();
    viewport.removeDisplaySet('pt');
    openRemoved();
    await removed;
    await settle();

    expect(shownIds()).toEqual(['mr']);
    expectToDrawItsOwnActorsOnly();
  });
});

describe('A mount of a 3D viewport that fails', () => {
  beforeEach(async () => {
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'pt', options: { appearance: { opacity: 0.3 } } }
    );
    viewport.setZoom(2);
    events.length = 0;
  });

  it('keeps the scene when the data of a display set is not there', async () => {
    const scene = sceneNow();

    await expect(
      viewport.setDisplaySets(
        { displaySetId: 'mr' },
        { displaySetId: 'nothing' }
      )
    ).rejects.toThrow();
    await expect(viewport.addDisplaySet('nothing')).rejects.toThrow();

    expect(sceneNow()).toEqual(scene);
    expect(events).toEqual([]);
    expectToDrawItsOwnActorsOnly();
  });

  it('keeps the scene when a volume leaves the cache while the next one loads', async () => {
    const scene = sceneNow();

    dataProvider.afterLoad = (displaySetId) => {
      if (displaySetId === 'pt') {
        cache.removeVolumeLoadObject('mr');
      }
    };

    await expect(
      viewport.setDisplaySets({ displaySetId: 'mr' }, { displaySetId: 'pt' })
    ).rejects.toThrow('left the cache');
    expect(sceneNow()).toEqual(scene);
    expect(events).toEqual([]);
  });

  it('keeps the look that the display set had when it is mounted again and fails', async () => {
    const { resolve } = viewport.renderPathResolver;

    viewport.renderPathResolver.resolve = () => ({
      createRenderPath: () => ({
        addData: () => Promise.reject(new Error('the render path failed')),
      }),
    });
    await expect(
      viewport.addDisplaySet('pt', { appearance: { opacity: 0.9 } })
    ).rejects.toThrow('the render path failed');
    viewport.renderPathResolver.resolve = resolve;

    expect(viewport.getDisplaySetAppearance('pt')).toEqual({ opacity: 0.3 });
    expect(shownIds()).toEqual(['ct', 'pt']);
  });
});

describe('What a 3D viewport answers about its display sets', () => {
  it('names the source first, and the segmentations only when they are asked for', async () => {
    displaySetRegistry.add('mask', {
      imageIds: cache.getVolume('mr').imageIds,
      volumeId: 'mr',
      reference: { kind: 'segmentation', representationUID: 'mask-3d' },
    });
    await viewport.addDisplaySet('pt', { role: 'overlay' });
    await viewport.addDisplaySet('mask', { role: 'overlay' });
    await viewport.addDisplaySet('ct', { role: 'source' });

    expect(viewport.getVolumeIds()).toEqual(['ct', 'pt']);
    expect(viewport.getVolumeIds({ includeSegmentations: true })).toEqual([
      'ct',
      'pt',
      'mr',
    ]);
    expect(viewport.getVolumeId()).toBe('ct');
    expect(viewport.getVolumeId({ volumeId: 'pt' })).toBe('pt');
    expect(viewport.getVolumeId({ volumeId: 'other' })).toBeUndefined();
    expect(viewport.getDisplaySetIdForVolumeId('mr')).toBe('mask');
    expect(viewport.getDisplaySetIdForVolumeId('other')).toBeUndefined();
    expect(viewport.hasVolumeId('pt')).toBe(true);
    expect(viewport.hasVolumeId('p')).toBe(false);
    expect(viewport.hasVolumeURI('p')).toBe(true);
    expect(viewport.hasVolumeURI('other')).toBe(false);
  });

  it('gives the images, the image data and the range of the volume that is asked for, else of the source', async () => {
    const voxels = cache.getVolume('pt').voxelManager;

    voxels.setAtIJK(1, 1, 1, 7);
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'pt' }
    );

    expect(viewport.getImageIds()).toEqual(cache.getVolume('ct').imageIds);
    expect(viewport.getImageIds('pt')).toEqual(cache.getVolume('pt').imageIds);
    expect(viewport.getImageIds('other')).toEqual([]);
    expect(viewport.getImageData().dimensions).toEqual([10, 20, 30]);
    expect(viewport.getImageData('pt').spacing).toEqual([4, 4, 4]);
    expect(viewport.getImageData('other')).toBeUndefined();
    expect(viewport.getScalarRange()).toEqual(
      cache.getVolume('ct').voxelManager.getRange()
    );
    expect(viewport.getScalarRange('pt')).toEqual(voxels.getRange());
    expect(viewport.getScalarRange('other')).toBeUndefined();
  });

  it('gives the actors of its display sets, and not a prop of the application', async () => {
    await createSurface('liver', [
      [0, 0, 0],
      [5, 0, 0],
      [0, 5, 5],
    ]);
    displaySetRegistry.add('liver-surface', {
      geometryId: 'liver',
      reference: { kind: 'segmentation', representationUID: 'liver-3d' },
    });
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'liver-surface' }
    );
    viewport.getRenderer().addActor(vtkActor.newInstance());

    const [volume, surface] = viewport.getActors();

    expect(viewport.getActors()).toHaveLength(2);
    expect(volume.referencedId).toBe('ct');
    expect(surface.referencedId).toBe('liver');
    expect(surface.representationUID).toBe('liver-3d');
    expect(viewport.getDefaultActor().uid).toBe(volume.uid);
    viewport.removeDisplaySet('ct');
    expect(viewport.getDefaultActor().uid).toBe(surface.uid);
    // A surface shows no volume.
    expect(viewport.getVolumeId()).toBeUndefined();
    expect(viewport.getScalarRange()).toBeUndefined();
    expect(viewport.getFrameOfReferenceUID()).toBe('cpuPlanarFrame');
  });
});

describe('The end of a 3D viewport', () => {
  it('empties the scene, and stops the call that still loads', async () => {
    await viewport.setDisplaySets({ displaySetId: 'ct' });

    const open = dataProvider.hold('mr');
    const pending = viewport.setDisplaySets({ displaySetId: 'mr' });

    await settle();
    events.length = 0;
    viewport.destroy();
    open();
    await pending;

    expect(drawnActors()).toEqual([]);
    expect(events).toEqual([]);
    expect(viewport.isDestroyed).toBe(true);
    expect(viewport.element.hasAttribute('data-viewport-uid')).toBe(false);
  });

  it('makes each later call do nothing or say that the viewport is gone', async () => {
    await viewport.setDisplaySets({ displaySetId: 'ct' });
    viewport.destroy();
    made.renderingEngine.renders = 0;
    events.length = 0;

    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

    viewport.setViewState({ parallelScale: 5 });
    viewport.resetViewState();
    viewport.setDisplaySetAppearance('ct', { opacity: 0.5 });
    viewport.resize();
    viewport.render();
    viewport.destroy();
    await expect(
      viewport.setDisplaySets({ displaySetId: 'mr' })
    ).rejects.toThrow('destroyed');
    warn.mockRestore();

    expect(events).toEqual([]);
    expect(made.renderingEngine.renders).toBe(0);
    expect(drawnActors()).toEqual([]);
  });
});
