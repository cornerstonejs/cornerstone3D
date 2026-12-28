import { describe, it, expect, afterEach } from '@jest/globals';
import { displaySetRegistry } from '@cornerstonejs/metadata';
import WSIViewport from '../src/RenderingEngine/Viewports/WSI/WSIViewport';
import {
  IMAGE_ID,
  createClient,
  mountNext,
  unmount,
  withMicroscopyViewer,
} from './utils/wsiStandIn';

/**
 * Another slide in the same viewport opens as it does in a new one: whole and
 * straight. Nothing of the view of the slide before is left. That slide leaves
 * as soon as the other one starts to load.
 */

const NEXT_ID = 'wadors:https://server/studies/1/series/2/instances/4';
const SLIDE_ROTATION = 0.4;

let made;

afterEach(() => {
  unmount(made);
  displaySetRegistry.clear();
});

/** A viewport with a slide that was zoomed, moved and turned. */
async function mountTurned() {
  made = await mountNext(WSIViewport, SLIDE_ROTATION);
  register(NEXT_ID);
  made.viewport.setViewFraming({ zoom: 6, pan: [30, 20], rotation: 70 });

  return made.viewport;
}

function register(imageId, webClient = createClient()) {
  displaySetRegistry.add(imageId, {
    imageIds: [imageId],
    options: { miniNavigationOverlay: false, webClient },
  });
}

/** Opens a slide and gives the view of its map. */
const open = (viewport, displaySetId) =>
  withMicroscopyViewer(SLIDE_ROTATION, () =>
    viewport.setDisplaySets({ displaySetId })
  );

/** The view that the viewer opens a slide of the stand-in with. */
function expectOpened(viewport, view) {
  expect(view.getRotation()).toBeCloseTo(SLIDE_ROTATION, 12);
  expect(view.getResolution()).toBe(4);
  expect(view.getCenter()).toEqual([1000, -2000]);
  expect(viewport.getRotation()).toBeCloseTo(0, 9);
}

describe('Another slide in a whole slide viewport', () => {
  it('opens straight, without the rotation of the slide before', async () => {
    const viewport = await mountTurned();

    expectOpened(viewport, await open(viewport, NEXT_ID));
  });

  it('opens straight when the slide before was removed first', async () => {
    const viewport = await mountTurned();

    viewport.removeDisplaySet(IMAGE_ID);
    expect(viewport.getRotation()).toBe(0);
    expectOpened(viewport, await open(viewport, NEXT_ID));
  });

  it('opens straight with addDisplaySet in the emptied viewport', async () => {
    const viewport = await mountTurned();

    viewport.removeDisplaySet(IMAGE_ID);
    expectOpened(
      viewport,
      await withMicroscopyViewer(SLIDE_ROTATION, () =>
        viewport.addDisplaySet(NEXT_ID)
      )
    );
  });

  it('opens straight after a slide that did not load', async () => {
    const viewport = await mountTurned();

    register('broken', {
      getDICOMwebMetadata: () => {
        throw new Error('No description');
      },
    });
    await expect(open(viewport, 'broken')).rejects.toThrow('No description');
    expectOpened(viewport, await open(viewport, NEXT_ID));
  });

  it('opens with a view that is set while it loads', async () => {
    const viewport = await mountTurned();
    const view = await withMicroscopyViewer(SLIDE_ROTATION, async () => {
      const opened = viewport.setDisplaySets({ displaySetId: NEXT_ID });

      viewport.setViewState({ rotation: 90 });
      await opened;
    });

    expect(view.getRotation()).toBeCloseTo(SLIDE_ROTATION + Math.PI / 2, 12);
  });

  it('opens with a view that was set before, also when a slide that is not there is removed', async () => {
    const viewport = await mountTurned();

    viewport.removeDisplaySet(IMAGE_ID);
    viewport.setViewState({ rotation: 90 });
    viewport.removeDisplaySet(IMAGE_ID);

    const view = await open(viewport, NEXT_ID);

    // A view of the slide before is gone, one that was set for this one is not.
    expect(viewport.getRotation()).toBeCloseTo(90, 9);
    expect(view.getResolution()).toBe(4);
  });

  it('leaves the rotation when a second slide goes over the first', async () => {
    const viewport = await mountTurned();
    const view = await withMicroscopyViewer(SLIDE_ROTATION, () =>
      viewport.addDisplaySet(NEXT_ID)
    );

    expect(viewport.getRotation()).toBeCloseTo(70, 9);
    expect(view.getRotation()).toBeCloseTo(
      SLIDE_ROTATION + (70 * Math.PI) / 180,
      12
    );
  });
});

describe('The slide before', () => {
  const slidesOn = (viewport) =>
    viewport.element.querySelectorAll('.DicomMicroscopyViewer').length;

  it('leaves as soon as another slide starts to load', async () => {
    const viewport = await mountTurned();

    expect(slidesOn(viewport)).toBe(1);

    await withMicroscopyViewer(SLIDE_ROTATION, async () => {
      const opened = viewport.setDisplaySets({ displaySetId: NEXT_ID });

      expect(slidesOn(viewport)).toBe(0);
      expect(viewport.getDisplaySets()).toEqual([]);
      expect(viewport.viewportStatus).toBe('noData');
      await opened;
    });
    expect(slidesOn(viewport)).toBe(1);
  });

  it('does not come back when the other slide does not load', async () => {
    const viewport = await mountTurned();

    register('broken', {
      getDICOMwebMetadata: () => {
        throw new Error('No description');
      },
    });
    await expect(open(viewport, 'broken')).rejects.toThrow('No description');
    expect(slidesOn(viewport)).toBe(0);
    expect(viewport.getDisplaySets()).toEqual([]);
    expect(viewport.viewportStatus).toBe('noData');
  });
});
