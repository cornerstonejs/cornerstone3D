import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import * as cornerstone3D from '../src/index';
import { coreLog } from '../src/utilities/logger';
import {
  createHeldSeries,
  createPlanarViewport,
  recordEvents,
  setUpHeldSeries,
  settle,
  tearDownHeldSeries,
} from './utils/heldSeries';

const { Enums, imageLoader } = cornerstone3D;
const { BlendModes } = Enums;
const { AXIAL, SAGITTAL } = Enums.OrientationAxis;

/**
 * The layers of a planar viewport: the look of each display set, the place of a
 * layer of another series, and the images that the tools add for the slice on
 * display, with the real render paths on the CPU. The requirements are
 * PLANAR-U-17, 18, 20, 21 and 23 of the planar viewport requirements.
 */

let ct;
let viewport;

const shownIds = () =>
  viewport.getDisplaySets().map(({ displaySetId }) => displaySetId);
const renderingOf = (displaySetId) =>
  viewport.bindings.get(displaySetId).rendering;

beforeEach(() => {
  setUpHeldSeries();
  ct = createHeldSeries('ct', {
    window: (slice) => ({ windowCenter: [100 + slice], windowWidth: [200] }),
  });
  // Images 6 mm apart, from the third image of the CT on.
  createHeldSeries('pt', {
    slices: 3,
    position: (slice) => 6 + 6 * slice,
  });
  viewport = createPlanarViewport();
});

afterEach(() => {
  jest.restoreAllMocks();
  tearDownHeldSeries();
});

describe('The look of a layer', () => {
  beforeEach(async () => {
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'pt' }
    );
    await settle();
  });

  it('is of that layer alone, and does not move the view', () => {
    const viewState = viewport.getViewState();
    const source = viewport.getEffectiveDisplaySetAppearance('ct');
    const events = recordEvents(viewport);

    viewport.setDisplaySetAppearance('pt', {
      opacity: 0.5,
      invert: true,
      voiRange: { lower: 1, upper: 9 },
    });

    expect(viewport.getDisplaySetAppearance('pt')).toEqual({
      opacity: 0.5,
      invert: true,
      voiRange: { lower: 1, upper: 9 },
    });
    expect(viewport.getEffectiveDisplaySetAppearance('ct')).toEqual(source);
    expect(viewport.getViewState()).toEqual(viewState);
    expect(events.order).toEqual(['drawn', 'look edit']);
    expect(events.details[1]).toMatchObject({
      displaySetId: 'pt',
      role: 'overlay',
      changedKeys: expect.arrayContaining(['opacity', 'invert', 'voiRange']),
    });

    events.clear();
    viewport.setDisplaySetAppearance('pt', { opacity: 0.5 });
    expect(events.order).not.toContain('look edit');
  });

  it('is that of the source when no layer is named', () => {
    viewport.setDisplaySetAppearance({ opacity: 0.7 });
    expect(viewport.getDisplaySetAppearance('ct')).toEqual({ opacity: 0.7 });
    expect(viewport.getDisplaySetAppearance('pt')).toEqual({});
  });

  it('goes back to the look of the data at a reset, of all keys or of one', () => {
    viewport.setZoom(2);

    const viewState = viewport.getViewState();
    const byItself = viewport.getEffectiveDisplaySetAppearance('pt');

    viewport.setDisplaySetAppearance('pt', { opacity: 0.5, invert: true });
    viewport.resetDisplaySetAppearance('pt', ['invert']);
    expect(viewport.getDisplaySetAppearance('pt')).toEqual({ opacity: 0.5 });
    viewport.setDisplaySetAppearance('pt', { opacity: undefined });
    expect(viewport.getEffectiveDisplaySetAppearance('pt')).toEqual(byItself);
    viewport.setDisplaySetAppearance('pt', { visible: false });
    viewport.resetDisplaySetAppearance('pt');
    expect(viewport.getEffectiveDisplaySetAppearance('pt')).toEqual(byItself);
    expect(viewport.getViewState()).toEqual(viewState);
  });

  it('has a slab of its own', async () => {
    viewport.setDisplaySetAppearance('pt', {
      slabThickness: 12,
      blendMode: BlendModes.MAXIMUM_INTENSITY_BLEND,
    });
    await settle();
    expect(
      viewport
        .getRenderPlan()
        .map(({ displaySetId, slab }) => [displaySetId, slab])
    ).toEqual([
      ['ct', 0],
      ['pt', 12],
    ]);
    expect(() =>
      viewport.setDisplaySetAppearance('pt', { slabThickness: -1 })
    ).toThrow(RangeError);
    await expect(
      viewport.setDisplaySets({
        displaySetId: 'ct',
        options: { appearance: { slabThickness: Infinity } },
      })
    ).rejects.toThrow(RangeError);
    expect(viewport.getRenderPlan()[1].slab).toBe(12);
  });
});

describe('The window of the data', () => {
  it('is that of each acquired image, until the clinician sets one, which stays on every image', async () => {
    await viewport.setDisplaySets({ displaySetId: 'ct' });

    const windowNow = () =>
      viewport.getEffectiveDisplaySetAppearance().voiRange;
    const events = recordEvents(viewport, ['look']);

    expect(windowNow()).toEqual({ lower: 0, upper: 199 });
    await viewport.setImageIdIndex(3);
    await settle();
    expect(windowNow()).toEqual({ lower: 3, upper: 202 });
    expect(events.order).toEqual(['look default']);

    viewport.setDisplaySetAppearance({ voiRange: { lower: 50, upper: 60 } });
    events.clear();
    await viewport.setImageIdIndex(5);
    await settle();
    expect(windowNow()).toEqual({ lower: 50, upper: 60 });
    expect(events.order).toEqual([]);
    viewport.resetDisplaySetAppearance();
    expect(windowNow()).toEqual({ lower: 5, upper: 204 });
  });
});

describe('A layer of another series', () => {
  it('stays on its own volume, and the source on its images', async () => {
    await viewport.setDisplaySets(
      { displaySetId: 'ct' },
      { displaySetId: 'pt' }
    );

    expect(viewport.getCurrentMode()).toBe('stack');
    expect(viewport.getCurrentMode('pt')).toBe('volume');
    expect(viewport.getCurrentMode('other')).toBe('empty');
    viewport.setOrientation(SAGITTAL);
    await settle();
    expect(viewport.getCurrentMode()).toBe('volume');
    viewport.removeDisplaySet('ct');
    expect(viewport.getCurrentMode()).toBe('volume');
  });
});

describe('An image that a tool adds over the slice on display', () => {
  let masks;
  let events;

  const addMask = (slice, options = {}) =>
    viewport.addImages([
      {
        imageId: masks.imageIds[slice],
        displaySetId: 'mask',
        reference: { kind: 'segmentation', representationUID: 'mask' },
        ...options,
      },
    ]);
  const maskOnDisplay = () =>
    renderingOf('mask').currentImage?.imageId ??
    viewport.bindings.get('mask').data.image.imageId;

  beforeEach(async () => {
    masks = createHeldSeries('mask-images');
    await Promise.all(
      masks.imageIds.map((imageId) => imageLoader.loadAndCacheImage(imageId))
    );
    await viewport.setDisplaySets({ displaySetId: 'ct' });
    events = recordEvents(viewport);
  });

  it('is a display set of its own, told once, whose image a later one replaces in one draw', async () => {
    await addMask(0);
    expect(shownIds()).toEqual(['ct', 'mask']);
    expect(viewport.getDisplaySets()[1].options.role).toBe('overlay');
    expect(events.order.filter((name) => name === 'displaySets')).toHaveLength(
      1
    );
    expect(maskOnDisplay()).toBe(masks.imageIds[0]);

    events.clear();
    await addMask(1);
    expect(shownIds()).toEqual(['ct', 'mask']);
    expect(maskOnDisplay()).toBe(masks.imageIds[1]);
    expect(events.order).toEqual(['drawn']);

    // A draw that is asked for meanwhile waits, so no frame shows the image
    // before over the new view.
    events.clear();

    const replaced = addMask(2);

    viewport.setZoom(2);
    expect(events.order).toEqual(['camera view']);
    await replaced;
    expect(maskOnDisplay()).toBe(masks.imageIds[2]);
    expect(events.order).toEqual(['camera view', 'drawn']);
  });

  it('keeps the look that the layer had when its image is replaced', async () => {
    await addMask(0);
    viewport.setDisplaySetAppearance('mask', { opacity: 0.3 });
    await addMask(1);
    expect(viewport.getDisplaySetAppearance('mask')).toEqual({ opacity: 0.3 });
  });

  it('ends on the newest image when several are given at once', async () => {
    await addMask(0);
    await Promise.all([addMask(1), addMask(2), addMask(3)]);
    expect(maskOnDisplay()).toBe(masks.imageIds[3]);
  });

  it('is left out when the source shows another image by then', async () => {
    await addMask(0, { sourceImageId: ct.imageIds[4] });
    expect(shownIds()).toEqual(['ct']);
    await viewport.setImageIdIndex(4);
    await settle();
    await addMask(4, { sourceImageId: ct.imageIds[4] });
    expect(shownIds()).toEqual(['ct', 'mask']);
  });

  it('gets its id from the display set, else from the segmentation, else from the image', async () => {
    const reference = { kind: 'segmentation', representationUID: 'labels' };

    await viewport.addImages([
      { imageId: masks.imageIds[0], displaySetId: 'named', reference },
      { imageId: masks.imageIds[1], reference },
      { imageId: masks.imageIds[2] },
      { imageId: 'heldSeries:none:0' },
    ]);
    expect(shownIds()).toEqual(['ct', 'named', 'labels', masks.imageIds[2]]);
    // The id of an image that shows already gets a prefix.
    await viewport.addImages([{ imageId: masks.imageIds[2] }]);
    expect(shownIds()).toContain(`overlay:${masks.imageIds[2]}`);
  });

  it('does not take the place of the source', async () => {
    await expect(addMask(0, { displaySetId: 'ct' })).rejects.toThrow(
      'cannot replace the source'
    );
    expect(shownIds()).toEqual(['ct']);
    expect(viewport.getCurrentImageId()).toBe(ct.imageIds[0]);
    // The draws go on after the failure.
    events.clear();
    viewport.setZoom(2);
    expect(events.order).toContain('drawn');
  });

  it('is made of image data that the tool gives, with the range of its values', async () => {
    const values = Uint8Array.from({ length: 32 * 32 }, (_, i) => i % 4);
    const { imageIds, loads } = createHeldSeries('made-images');

    // The CPU draw needs the voxel manager of a cached image, which this layer
    // does not have, and reports that. The GPU draws the image data itself.
    jest
      .spyOn(coreLog.getLogger('RenderingEngine', 'PlanarViewport'), 'error')
      .mockImplementation(() => {});

    await viewport.addImages([
      {
        imageId: imageIds[0],
        displaySetId: 'made',
        imageData: {
          getDimensions: () => [32, 32, 1],
          getSpacing: () => [1, 1, 1],
          getPointData: () => ({
            getScalars: () => ({ getData: () => values }),
          }),
        },
      },
    ]);
    expect(shownIds()).toEqual(['ct', 'made']);
    expect(viewport.getScalarRange('made')).toEqual([0, 3]);
    expect(loads).toEqual([]);
  });

  it('does not show over a reconstruction that is drawn without the GPU', async () => {
    await viewport.setDisplaySets({
      displaySetId: 'ct',
      options: { orientation: AXIAL },
    });
    await addMask(0);
    expect(shownIds()).toEqual(['ct']);
  });

  it('comes along in the display sets that the viewport gives, for another viewport', async () => {
    await addMask(0);

    const other = createPlanarViewport('other');

    await other.setDisplaySets(...viewport.getDisplaySets());
    expect(
      other.getDisplaySets().map(({ displaySetId }) => displaySetId)
    ).toEqual(['ct', 'mask']);
  });
});

describe('The actors and the widgets of a planar viewport', () => {
  it('are those of its display sets, the source first, and none of the application', async () => {
    await viewport.setDisplaySets(
      { displaySetId: 'pt', options: { role: 'overlay' } },
      { displaySetId: 'ct', options: { role: 'source' } }
    );

    const widget = { getEnabled: () => true };

    viewport.addWidget('marker', widget);
    expect(viewport.getWidgets()).toEqual([widget]);
    expect(
      viewport.getActors().map(({ displaySetId }) => displaySetId)
    ).toEqual(['ct', 'pt']);
    expect(viewport.getDefaultActor().displaySetId).toBe('ct');
    // The CPU has no vtk.js image actor, but the image data of the image.
    expect(viewport.getImageActor()).toBeNull();
    expect(viewport.getDefaultImageData().getDimensions()).toEqual([32, 32, 1]);
    expect(viewport.getRenderPasses()).toBeNull();
  });
});
