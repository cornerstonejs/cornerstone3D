import { Events } from '../src/enums';
import {
  triggerPlanarNewImage,
  triggerPlanarNewImageOfMount,
} from '../src/RenderingEngine/Viewports/Planar/planarImageEvents';

/** A stack rendering that shows an image, and the NEW_IMAGE that it fires. */
function createRendering({ isSource = true, ...state } = {}) {
  const element = document.createElement('div');
  const ctx = {
    viewportId: 'viewport',
    renderingEngineId: 'engine',
    viewport: { element },
  };
  const rendering = { currentImageIdIndex: 0, loadRequestId: 0, ...state };
  const events = [];
  const shown = () => ({
    displaySetId: 'stack',
    rendering,
    image: { imageId: `image:${rendering.currentImageIdIndex}` },
    numberOfSlices: 9,
  });

  element.addEventListener(Events.NEW_IMAGE, ({ detail }) =>
    events.push(`${detail.cause} ${detail.imageId}`)
  );

  return {
    rendering,
    events,
    showImage: (isBetterStage) =>
      triggerPlanarNewImage(ctx, { ...shown(), isBetterStage }),
    applyViewState: () =>
      triggerPlanarNewImageOfMount(ctx, { ...shown(), isSource }),
  };
}

describe('The first NEW_IMAGE of a stack', () => {
  it('waits for the first view state, which comes with the binding, also when a better stage arrives before it', () => {
    const { events, showImage, applyViewState } = createRendering();

    showImage(true);
    expect(events).toEqual([]);

    applyViewState();
    applyViewState();
    expect(events).toEqual(['mount image:0']);

    showImage(true);
    expect(events).toEqual(['mount image:0', 'betterStage image:0']);
  });

  it('is of the image that the mount asked for, and of the image on display when that one fails', () => {
    ['loads', 'fails'].forEach((how) => {
      const { rendering, events, showImage, applyViewState } = createRendering({
        lastRequestedImageIdIndex: 5,
        loadRequestId: 1,
      });

      applyViewState();
      expect(events).toEqual([]);

      if (how === 'loads') {
        rendering.currentImageIdIndex = 5;
        showImage();
      } else {
        rendering.failedImageIdIndex = 5;
        applyViewState();
      }

      expect(events).toEqual([`mount image:${how === 'loads' ? 5 : 0}`]);
    });
  });

  it('is a navigation when the view moved again before the image of the mount came', () => {
    const { rendering, events, showImage, applyViewState } = createRendering({
      lastRequestedImageIdIndex: 5,
      loadRequestId: 1,
    });

    applyViewState();
    Object.assign(rendering, {
      lastRequestedImageIdIndex: 6,
      loadRequestId: 2,
      currentImageIdIndex: 6,
    });
    showImage();

    expect(events).toEqual(['navigation image:6']);
  });

  it('does not come for a layer over the source', () => {
    const { events, applyViewState } = createRendering({ isSource: false });

    applyViewState();
    applyViewState();
    expect(events).toEqual([]);
  });
});
