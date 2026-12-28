import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import * as cornerstone3D from '../src/index';
import {
  atRest,
  createHeldSeries,
  createPlanarViewport,
  recordEvents,
  setUpHeldSeries,
  settle,
  tearDownHeldSeries,
} from './utils/heldSeries';

const { cache, displaySetRegistry, Enums, eventTarget, metaData } =
  cornerstone3D;
const { ViewportStatus } = Enums;
const { ACQUISITION, AXIAL, SAGITTAL } = Enums.OrientationAxis;

/**
 * What a planar viewport shows after its display sets are mounted, replaced and
 * removed, also when calls race or fail, and the events of it, with the real
 * render paths on the CPU. The requirements are PLANAR-U-1, 5, 6, 20, 22 and 26
 * of the planar viewport requirements.
 */

let ct;
let pt;
let mr;
let viewport;

const shownIds = (shown = viewport) =>
  shown.getDisplaySets().map(({ displaySetId }) => displaySetId);
const rolesOf = (shown = viewport) =>
  shown.getDisplaySets().map(({ options }) => options.role);

/** What a call that fails or is stopped must leave as it was. */
function sceneNow() {
  return {
    displaySets: viewport.getDisplaySets(),
    actorUIDs: viewport.getActors().map(({ uid }) => uid),
    viewState: viewport.getViewState(),
    imageId: viewport.getCurrentImageId(),
    looks: shownIds().map((id) => viewport.getDisplaySetAppearance(id)),
    plan: viewport.getRenderPlan(),
  };
}

/** The overlay of a segmentation, as the tools register one. */
function registerMask(displaySetId, { imageIds }) {
  displaySetRegistry.add(displaySetId, {
    imageIds,
    reference: { kind: 'segmentation', representationUID: displaySetId },
  });
}

beforeEach(() => {
  setUpHeldSeries();
  ct = createHeldSeries('ct');
  pt = createHeldSeries('pt', { slices: 5 });
  mr = createHeldSeries('mr', { slices: 4 });
  viewport = createPlanarViewport();
});

afterEach(tearDownHeldSeries);

describe('The mount of a planar viewport', () => {
  it('shows the first image, tells the image, the plan, the look, the camera and the display sets in that order, and draws once', async () => {
    const events = recordEvents(viewport);

    await viewport.setDisplaySets({ displaySetId: 'ct' });

    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[0]);
    expect(viewport.getNumberOfSlices()).toBe(8);
    expect(ct.loads).toEqual([0]);
    expect(events.order).toEqual([
      'image mount',
      'plan ct',
      'look mount',
      'camera mount',
      'drawn',
      'displaySets',
    ]);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
  });

  it('opens on the image of the mount option, and loads no other image', async () => {
    const events = recordEvents(viewport, ['image']);

    await viewport.setDisplaySets({
      displaySetId: 'ct',
      options: { initialImageIdIndex: 5 },
    });

    expect(viewport.getCurrentImageIdIndex()).toBe(5);
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[5]);
    expect(ct.loads).toEqual([5]);
    expect(events.details.map(({ imageId }) => imageId)).toEqual([
      ct.imageIds[5],
    ]);
  });

  it('opens a reconstruction on the slice of a stored reference, before its first event', async () => {
    await viewport.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: SAGITTAL },
    });
    await viewport.setImageIdIndex(3);

    const reference = viewport.getViewReference();
    const other = createPlanarViewport('other');
    const events = recordEvents(other, ['camera']);

    await other.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: SAGITTAL, initialViewReference: reference },
    });

    expect(other.getSliceIndex()).toBe(3);
    expect(events.order).toEqual(['camera mount']);
    expect(events.details[0].camera.focalPoint[0]).toBeCloseTo(
      reference.cameraFocalPoint[0]
    );
  });

  it('loads the source first when another display set is listed before it', async () => {
    const order = [];
    const { load } = viewport.dataProvider;

    viewport.dataProvider.load = function (displaySetId, ...rest) {
      order.push(displaySetId);

      return load.call(this, displaySetId, ...rest);
    };
    await viewport.setDisplaySets(
      { displaySetId: 'pt', options: { role: 'overlay' } },
      { displaySetId: 'ct', options: { role: 'source' } }
    );

    expect(order).toEqual(['ct', 'pt']);
    expect(shownIds()).toEqual(['pt', 'ct']);
    expect(viewport.getSourceDisplaySetId()).toBe('ct');
    expect(viewport.getRenderPlan().map((layer) => layer.displaySetId)).toEqual(
      ['ct', 'pt']
    );
  });

  it('shows the same data on another viewport with the display sets that it gives, without the look', async () => {
    await viewport.setDisplaySets(
      {
        displaySetId: 'ct',
        options: {
          orientation: AXIAL,
          initialImageIdIndex: 2,
          appearance: { opacity: 0.5 },
        },
      },
      { displaySetId: 'pt', options: { textureMode: '2d' } }
    );

    const displaySets = viewport.getDisplaySets();

    expect(displaySets.map(({ options }) => options)).toEqual([
      {
        role: 'source',
        orientation: AXIAL,
        initialImageIdIndex: 2,
        volumeId: viewport.getVolumeIds()[0],
      },
      {
        role: 'overlay',
        textureMode: '2d',
        volumeId: viewport.getVolumeIds()[1],
      },
    ]);

    const other = createPlanarViewport('other');

    await other.setDisplaySets(...displaySets);
    expect(other.getDisplaySets()).toEqual(displaySets);
    expect(other.getVolumeIds()).toEqual(viewport.getVolumeIds());
  });

  it('refuses a display set that names its first image in the registration, and one that is not registered', async () => {
    displaySetRegistry.add('old', {
      imageIds: ct.imageIds,
      initialImageIdIndex: 3,
    });

    await expect(
      viewport.setDisplaySets({ displaySetId: 'old' })
    ).rejects.toThrow('is a mount option');
    await expect(
      viewport.setDisplaySets({ displaySetId: 'nothing' })
    ).rejects.toThrow('nothing');
    expect(shownIds()).toEqual([]);
    expect(viewport.viewportStatus).toBe(ViewportStatus.NO_DATA);
  });
});

describe('The removal from a planar viewport', () => {
  beforeEach(async () => {
    await viewport.setDisplaySets(
      { displaySetId: 'ct', options: { initialImageIdIndex: 2 } },
      { displaySetId: 'pt', options: { appearance: { opacity: 0.4 } } }
    );
    viewport.setZoom(2);
    viewport.setPan([5, 5]);
  });

  it('of a layer keeps the slice, the view and the look of the source', () => {
    const viewState = viewport.getViewState();
    const events = recordEvents(viewport);

    viewport.removeDisplaySet('pt');

    expect(shownIds()).toEqual(['ct']);
    expect(viewport.getViewState()).toEqual(viewState);
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[2]);
    expect(viewport.getDisplaySetAppearance('pt')).toBeUndefined();
    expect(viewport.getRenderPlan()).toHaveLength(1);
    expect(events.order).toEqual(['drawn', 'displaySets']);
  });

  it('of the source makes the next layer the source, with its own look', () => {
    viewport.removeDisplaySet('ct');

    expect(viewport.getSourceDisplaySetId()).toBe('pt');
    expect(rolesOf()).toEqual(['source']);
    expect(viewport.getImageIds()).toHaveLength(5);
    expect(viewport.getDisplaySetAppearance()).toEqual({ opacity: 0.4 });
  });

  it('of the last display set leaves an empty viewport that still answers, and draws again', async () => {
    viewport.removeDisplaySet('pt');
    viewport.removeDisplaySet('ct');

    expect(viewport.viewportStatus).toBe(ViewportStatus.NO_DATA);
    expect(viewport.getActors()).toEqual([]);
    expect(viewport.getRenderPlan()).toEqual([]);
    expect(viewport.getImageIds()).toEqual([]);
    expect(viewport.getNumberOfSlices()).toBe(0);
    expect(viewport.getCurrentImageId()).toBeUndefined();
    expect(viewport.getVolumeIds()).toEqual([]);
    expect(viewport.getImageData()).toBeUndefined();
    expect(viewport.getScalarRange()).toBeUndefined();
    expect(viewport.getImageActor()).toBeNull();
    expect(viewport.canRenderOrientation(SAGITTAL)).toBe(false);
    expect(viewport.isInAcquisitionPlane()).toBe(false);

    await viewport.addDisplaySet('mr');
    expect(rolesOf()).toEqual(['source']);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
  });

  it('of every display set, by a mount of none, empties the viewport in the same call', async () => {
    const mount = viewport.setDisplaySets();

    expect(viewport.getDisplaySets()).toEqual([]);
    expect(viewport.viewportStatus).toBe(ViewportStatus.NO_DATA);
    await mount;
  });

  it('of a display set that does not show does nothing', () => {
    const events = recordEvents(viewport);
    const scene = sceneNow();

    viewport.removeDisplaySet('mr');
    expect(sceneNow()).toEqual(scene);
    expect(events.order).toEqual([]);
  });
});

describe('Two calls of a planar viewport that race', () => {
  it('end with the display sets of the newer call, whichever loads first', async () => {
    ct.hold(0);

    const older = viewport.setDisplaySets({ displaySetId: 'ct' });

    await viewport.setDisplaySets({ displaySetId: 'mr' });
    await atRest();

    const events = recordEvents(viewport);

    ct.release(0);
    await older;
    await settle();

    expect(shownIds()).toEqual(['mr']);
    expect(viewport.getCurrentImageId()).toBe(mr.imageIds[0]);
    expect(events.order).toEqual([]);
  });

  it('keep the scene on display until the newer one has loaded, and then draw it once', async () => {
    await viewport.setDisplaySets({
      displaySetId: 'ct',
      options: { initialImageIdIndex: 3 },
    });
    viewport.setZoom(2);

    const scene = sceneNow();

    mr.hold(0);

    const pending = viewport.setDisplaySets(
      { displaySetId: 'mr' },
      { displaySetId: 'pt' }
    );

    await settle();
    expect(sceneNow()).toEqual(scene);

    const events = recordEvents(viewport, ['drawn', 'displaySets']);

    mr.release(0);
    await pending;
    expect(shownIds()).toEqual(['mr', 'pt']);
    expect(events.order).toEqual(['drawn', 'displaySets']);
  });

  it('mount one after the other when the newer one starts while the older one mounts', async () => {
    const shown = [];
    let newer;

    viewport.element.addEventListener(Enums.Events.DISPLAY_SETS_CHANGED, () =>
      shown.push(shownIds())
    );
    viewport.element.addEventListener(Enums.Events.NEW_IMAGE, () => {
      newer ??= viewport.setDisplaySets({ displaySetId: 'mr' });
    });
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'pt' }
    );
    await newer;

    expect(shown).toEqual([['ct', 'pt'], ['mr']]);
  });

  it('leave the older scene complete when the newer one fails while the older one mounts', async () => {
    let newer;

    viewport.element.addEventListener(Enums.Events.NEW_IMAGE, () => {
      newer ??= viewport
        .setDisplaySets({ displaySetId: 'nothing' })
        .catch((error) => error);
    });
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'pt' }
    );

    expect(await newer).toBeInstanceOf(Error);
    await settle();
    expect(shownIds()).toEqual(['ct', 'pt']);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
  });

  it('do not reject for the data of a call that a newer one stopped', async () => {
    ct.hold(0);

    const older = viewport.setDisplaySets({ displaySetId: 'ct' });

    await viewport.setDisplaySets({ displaySetId: 'mr' });
    ct.fail(0);
    await expect(older).resolves.toBeUndefined();
    expect(shownIds()).toEqual(['mr']);
  });

  it('end an add that still loads when all display sets are replaced, or when it is removed', async () => {
    const { load } = viewport.dataProvider;
    let open;

    // The volume of a layer mounts before its images are there, so the test
    // holds the answer of the data provider.
    viewport.dataProvider.load = async function (displaySetId, ...rest) {
      const data = await load.call(this, displaySetId, ...rest);

      if (displaySetId === 'pt') {
        await new Promise((resolve) => {
          open = resolve;
        });
      }

      return data;
    };
    await viewport.setDisplaySets({ displaySetId: 'ct' });

    const replaced = viewport.addDisplaySet('pt');

    await settle();
    await viewport.setDisplaySets({ displaySetId: 'mr' });
    open();
    await replaced;
    await settle();
    expect(shownIds()).toEqual(['mr']);

    const removed = viewport.addDisplaySet('pt');

    await settle();
    viewport.removeDisplaySet('pt');
    open();
    await removed;
    await settle();
    expect(shownIds()).toEqual(['mr']);
  });
});

describe('A mount of a planar viewport that fails', () => {
  let scene;
  let events;

  beforeEach(async () => {
    await viewport.setDisplaySets(
      { displaySetId: 'ct', options: { initialImageIdIndex: 3 } },
      { displaySetId: 'pt', options: { appearance: { opacity: 0.4 } } }
    );
    viewport.setZoom(2);
    scene = sceneNow();
    events = recordEvents(viewport, ['image', 'look', 'camera', 'displaySets']);
  });

  it('keeps the scene when a display set or its first image is not there', async () => {
    mr.fail(0);

    await expect(
      viewport.setDisplaySets(
        { displaySetId: 'ct' },
        { displaySetId: 'nothing' }
      )
    ).rejects.toThrow();
    await expect(
      viewport.setDisplaySets({ displaySetId: 'mr' })
    ).rejects.toThrow('no image mr 0');
    await expect(viewport.addDisplaySet('nothing')).rejects.toThrow();
    await settle();

    expect(sceneNow()).toEqual(scene);
    expect(events.order).toEqual([]);
    expect(viewport.viewportStatus).toBe(ViewportStatus.RENDERED);
  });

  it('keeps the scene when a volume leaves the cache while the next one loads', async () => {
    const { load } = viewport.dataProvider;

    viewport.dataProvider.load = async function (displaySetId, ...rest) {
      const data = await load.call(this, displaySetId, ...rest);

      if (displaySetId === 'pt') {
        cache.removeVolumeLoadObject(
          cornerstone3D.utilities.getDefaultVolumeId(mr.imageIds)
        );
      }

      return data;
    };

    await expect(
      viewport.setDisplaySets(
        { displaySetId: 'mr', options: { orientation: SAGITTAL } },
        { displaySetId: 'pt' }
      )
    ).rejects.toThrow('left the cache');
    expect(sceneNow()).toEqual(scene);
    expect(events.order).toEqual([]);
  });

  it('keeps the options and the look of a layer whose new mount does not bind', async () => {
    const { resolve } = viewport.renderPathResolver;

    viewport.renderPathResolver.resolve = () => ({
      createRenderPath: () => ({
        addData: () => Promise.reject(new Error('the render path failed')),
      }),
    });
    await expect(
      viewport.addDisplaySet('pt', {
        appearance: { opacity: 0.9 },
        textureMode: '2d',
      })
    ).rejects.toThrow('the render path failed');
    viewport.renderPathResolver.resolve = resolve;

    expect(sceneNow()).toEqual(scene);
  });
});

describe('The masks of a planar viewport', () => {
  beforeEach(async () => {
    registerMask('mask', createHeldSeries('mask-images'));
    await viewport.setDisplaySets({ displaySetId: 'ct' });
    await viewport.addDisplaySet('mask', { role: 'overlay' });
  });

  it('stay when the same source is mounted again on the same path', async () => {
    await viewport.setDisplaySets({ displaySetId: 'ct' });

    expect([...shownIds()].sort()).toEqual(['ct', 'mask']);
    expect(viewport.getSourceDisplaySetId()).toBe('ct');
  });

  it('go with a source of other data, and with the same source in another plane', async () => {
    await viewport.setDisplaySets({ displaySetId: 'mr' });
    expect(shownIds()).toEqual(['mr']);

    await viewport.setDisplaySets({ displaySetId: 'ct' });
    await viewport.addDisplaySet('mask', { role: 'overlay' });
    await viewport.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: SAGITTAL },
    });
    expect(shownIds()).toEqual(['ct']);
  });

  it('are drawn over every image, also over one that was added after them', async () => {
    await viewport.addDisplaySet('pt');

    const drawn = [];

    for (const [displaySetId, binding] of viewport.bindings) {
      const { render } = binding;

      binding.render = () => {
        drawn.push(displaySetId);
        render();
      };
    }

    viewport.render();
    expect(drawn).toEqual(['ct', 'pt', 'mask']);
  });

  it('are left out of the display sets and the volumes that are asked for without them, and fire no event of the look', async () => {
    const events = recordEvents(viewport, ['look']);

    viewport.setDisplaySetAppearance('mask', { opacity: 0.5 });
    expect(events.order).toEqual([]);
    expect(
      viewport
        .getDisplaySets({ includeSegmentations: false })
        .map(({ displaySetId }) => displaySetId)
    ).toEqual(['ct']);
    expect(viewport.getVolumeIds()).toEqual([]);
    expect(viewport.getVolumeIds({ includeSegmentations: true })).toHaveLength(
      1
    );
  });
});

describe('The end of a planar viewport', () => {
  const countOfListeners = () =>
    Object.values(eventTarget.listeners).flat().length;

  it('stops the call that still loads, and leaves no listener', async () => {
    const before = countOfListeners();
    const other = createPlanarViewport('other');

    await other.setDisplaySets({ displaySetId: 'ct' }, { displaySetId: 'pt' });
    expect(countOfListeners()).toBeGreaterThan(before);
    mr.hold(0);

    const pending = other.setDisplaySets({ displaySetId: 'mr' });
    const events = recordEvents(other);

    await settle();
    other.destroy();
    mr.release(0);
    await expect(pending).resolves.toBeUndefined();
    await settle();

    expect(events.order).toEqual([]);
    expect(other.isDestroyed).toBe(true);
    expect(countOfListeners()).toBe(before);
  });

  it('gives the element back as it was', () => {
    const element = document.createElement('div');

    document.body.appendChild(element);
    element.style.isolation = 'auto';

    const other = createPlanarViewport('other');
    const canvases = other.element.querySelectorAll('canvas').length;

    expect(canvases).toBe(1);
    expect(other.element.style.isolation).toBe('isolate');
    other.destroy();
    expect(other.element.querySelectorAll('canvas')).toHaveLength(0);
    expect(other.element.style.isolation).toBe('');
    expect(other.element.hasAttribute('data-viewport-uid')).toBe(false);
    expect(other.canvas.classList.contains('cornerstone-canvas')).toBe(true);
  });

  it('makes each later call do nothing or say that the viewport is gone', async () => {
    await viewport.setDisplaySets({ displaySetId: 'ct' });

    const events = recordEvents(viewport);

    viewport.destroy();
    viewport.setViewState({ rotation: 90 });
    viewport.setZoom(2);
    viewport.setPan([4, 4]);
    viewport.setDisplaySetAppearance('ct', { opacity: 0.5 });
    viewport.resize();
    viewport.render();
    viewport.destroy();
    expect(await viewport.ensureVolume()).toBe(false);
    await viewport.addDisplaySet('mr');
    await viewport.setDisplaySets({ displaySetId: 'mr' });
    await settle();

    expect(events.order).toEqual([]);
    expect(viewport.getDisplaySets()).toEqual([]);
  });
});

describe('What a planar viewport answers about its data', () => {
  it('knows its images by id and by URI, and the range of the image or the volume that shows', async () => {
    await viewport.setDisplaySets(
      { displaySetId: 'ct', options: { initialImageIdIndex: 2 } },
      { displaySetId: 'pt' }
    );
    await settle();

    expect(viewport.hasImageId(ct.imageIds[7])).toBe(true);
    expect(viewport.hasImageId(pt.imageIds[0])).toBe(false);
    expect(viewport.hasImageURI('ct:7')).toBe(true);
    expect(viewport.hasImageURI('pt:0')).toBe(false);
    expect(viewport.getScalarRange()).toEqual([20, 502]);
    expect(viewport.getScalarRange('pt')).toEqual([0, 504]);
    expect(viewport.isInAcquisitionPlane()).toBe(true);
    expect(
      metaData.get('imagePlaneModule', viewport.getCurrentImageId())
        .imagePositionPatient
    ).toEqual([0, 0, 6]);
  });

  it('says in which plane a reconstruction is', async () => {
    await viewport.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: SAGITTAL },
    });
    expect(viewport.isInAcquisitionPlane()).toBe(false);
    viewport.setOrientation(ACQUISITION);
    expect(viewport.isInAcquisitionPlane()).toBe(true);
  });
});
