import { afterEach, describe, expect, it } from '@jest/globals';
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
 * A stored view state of a whole slide viewport comes back as it was, at any
 * zoom level of the map. The view state has the resolution of the map and its
 * level, and the resolution is the scale: a level below 0 stands for no
 * resolution of a map with a list of them, and the coarsest level is 0.
 */

const SLIDE_ROTATION = 0.4;
/** The resolution of level 0 of the map of the stand-in. */
const COARSEST = 32;
const mounted = [];

afterEach(() => {
  mounted.splice(0).forEach(unmount);
});

async function mount() {
  const made = await mountNext(WSIViewport, SLIDE_ROTATION);

  mounted.push(made);

  return made;
}

/**
 * Makes a level stand for no resolution above the coarsest one, as an
 * OpenLayers view with a list of resolutions does.
 */
function limitLevels(view) {
  const { getResolutionForZoom, setResolution } = view;

  view.getResolutionForZoom = (zoom) => getResolutionForZoom(Math.max(zoom, 0));
  view.setZoom = (zoom) => setResolution(view.getResolutionForZoom(zoom));
}

/** The centre, the resolution and the rotation of the map now. */
function poseOf(view) {
  return [...view.getCenter(), view.getResolution(), view.getRotation()];
}

function expectPose(view, pose) {
  poseOf(view).forEach((value, index) =>
    expect(value).toBeCloseTo(pose[index], 9)
  );
}

const LEVELS = [
  ['below level 0', 100],
  ['at level 0', COARSEST],
  ['between two levels', 7],
];
const COPIES = [
  ['as it is', (viewState) => viewState],
  ['through JSON', (viewState) => JSON.parse(JSON.stringify(viewState))],
];
const MAPS = [
  ['a map with one factor for each level', () => {}],
  ['a map with a list of resolutions', limitLevels],
];

describe.each(MAPS)('A stored view state on %s', (_map, prepare) => {
  describe.each(LEVELS)('%s', (_level, resolution) => {
    it.each(COPIES)('comes back, %s', async (_copy, copy) => {
      const { viewport, view } = await mount();

      prepare(view);
      view.setResolution(resolution);
      view.setCenter([7000, -9000]);
      view.setRotation(SLIDE_ROTATION + 0.2);

      const pose = poseOf(view);
      const stored = copy(viewport.getViewState());

      viewport.setViewState(copy(stored));
      expectPose(view, pose);

      viewport.setViewFraming({ zoom: 3, pan: [40, 20], rotation: 90 });
      expect(view.getResolution()).not.toBeCloseTo(resolution, 1);
      viewport.setViewState(stored);
      expectPose(view, pose);
    });

    it('keeps its scale when the view is turned, turned back and given its own zoom', async () => {
      const { viewport, view } = await mount();

      prepare(view);
      view.setResolution(resolution);

      viewport.setViewState({ rotation: 30 });
      expect(view.getResolution()).toBeCloseTo(resolution, 9);
      viewport.setViewState({ rotation: 0 });
      expect(view.getResolution()).toBeCloseTo(resolution, 9);
      viewport.setZoom(viewport.getZoom());
      expect(view.getResolution()).toBeCloseTo(resolution, 9);
      expect(viewport.getZoom()).toBeCloseTo(
        Math.log2(COARSEST / resolution),
        9
      );
    });
  });
});

describe('A view state of a whole slide viewport', () => {
  it('that is set before the slide is mounted shows from the mount', async () => {
    const source = await mount();

    source.view.setResolution(100);
    source.view.setCenter([7000, -9000]);

    const pose = poseOf(source.view);
    const element = document.createElement('div');

    document.body.appendChild(element);

    const viewport = new WSIViewport({
      id: 'wsiStored',
      element,
      renderingEngineId: 'renderingEngine',
    });

    mounted.push({ viewport, element });
    viewport.setViewState(source.viewport.getViewState());
    displaySetRegistry.add(IMAGE_ID, {
      imageIds: [IMAGE_ID],
      options: { miniNavigationOverlay: false, webClient: createClient() },
    });

    const view = await withMicroscopyViewer(SLIDE_ROTATION, () =>
      viewport.setDisplaySets({ displaySetId: IMAGE_ID })
    );

    expectPose(view, pose);
  });

  it('that is read, given another zoom and written back takes the zoom', async () => {
    const { viewport, view } = await mount();
    const viewState = viewport.getViewState();

    viewport.setViewState({ ...viewState, zoom: viewState.zoom + 1 });
    expect(view.getResolution()).toBeCloseTo(viewState.resolution / 2, 9);

    viewport.setViewState({ zoom: viewState.zoom });
    expect(view.getResolution()).toBeCloseTo(viewState.resolution, 9);

    viewport.setViewState({ resolution: 11 });
    expect(view.getResolution()).toBeCloseTo(11, 9);
  });
});
