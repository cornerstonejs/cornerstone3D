import { describe, it, expect, afterEach } from '@jest/globals';
import WSIViewport from '../src/RenderingEngine/Viewports/WSI/WSIViewport';
import { mountNext, unmount } from './utils/wsiStandIn';

/**
 * The map shows no border of a turned slide: it makes a slide at its fit
 * larger, and moves one that is near an edge. With the turn back the slide is
 * as large and at the same place as before.
 */

let made;

afterEach(() => unmount(made));

async function mount(framing) {
  made = await mountNext(WSIViewport, 0, { withinSlide: true });
  made.viewport.setViewFraming(framing);

  return made.viewport;
}

const viewOf = (viewport) => {
  const { zoom, pan, rotation } = viewport.getViewFraming();

  return [zoom, ...pan, rotation].map((value) => Number(value.toFixed(6)));
};

const TURNS = {
  'setViewFraming({ rotation })': (viewport, rotation) =>
    viewport.setViewFraming({ rotation }),
  'setViewState({ rotation })': (viewport, rotation) =>
    viewport.setViewState({ rotation }),
};

describe.each(Object.entries(TURNS))('A turn with %s', (_, turn) => {
  it.each([
    ['at the fit', { zoom: 1, pan: [0, 0] }, true],
    ['in a corner', { zoom: 4, pan: [900, 700] }, false],
  ])('and back leaves a slide %s as it was', async (__, framing, grows) => {
    const viewport = await mount(framing);
    const before = viewOf(viewport);

    for (let rotation = 5; rotation <= 45; rotation += 5) {
      turn(viewport, rotation);
    }
    if (grows) {
      expect(viewport.getViewFraming().zoom).toBeGreaterThan(1.2);
    } else {
      expect(viewOf(viewport).slice(1, 3)).not.toEqual(before.slice(1, 3));
    }

    for (let rotation = 40; rotation >= 0; rotation -= 5) {
      turn(viewport, rotation);
    }
    expect(viewOf(viewport)).toEqual(before);

    turn(viewport, 45);
    viewport.resetViewState({ resetPan: false, resetZoom: false });
    expect(viewOf(viewport)).toEqual(before);
  });

  it('and back leaves a slide at the fit as it was, however long it was turned', async () => {
    const viewport = await mount({ zoom: 1, pan: [0, 0] });
    const before = viewOf(viewport);
    const frame = () => new Promise(requestAnimationFrame);

    turn(viewport, 45);
    // The map draws the turned slide some times.
    await frame();
    await frame();
    expect(viewport.getViewFraming().zoom).toBeGreaterThan(1.2);
    turn(viewport, 0);
    await frame();
    expect(viewOf(viewport)).toEqual(before);
  });

  it('keeps a zoom that was set on the turned slide', async () => {
    const viewport = await mount({ zoom: 1, pan: [0, 0] });

    turn(viewport, 45);
    viewport.setViewFraming({ zoom: 3 });
    turn(viewport, 0);

    expect(viewport.getViewFraming().zoom).toBeCloseTo(3, 6);
  });
});

it('does not go to a place outside the slide that a pan asked for', async () => {
  const viewport = await mount({ zoom: 4, pan: [0, 0] });

  viewport.setPan([1e6, 0]);

  const [zoom, ...pan] = viewOf(viewport);
  const { centerIndex } = viewport.getViewState();

  // Turned, the canvas could show more of the slide at that side.
  viewport.setViewState({ rotation: 90 });
  expect(viewport.getViewState().centerIndex).toEqual(centerIndex);
  viewport.setViewState({ rotation: 0 });
  expect(viewOf(viewport)).toEqual([zoom, ...pan]);
});
