import * as cornerstone3D from '@cornerstonejs/core';
import {
  createHeldSeries,
  createPlanarViewport,
  rounded,
  setUpHeldSeries,
  settle,
  tearDownHeldSeries,
} from '../../core/test/utils/heldSeries';
import { SynchronizerManager } from '../src/store';
import createImageSliceSynchronizer from '../src/synchronizers/synchronizers/createImageSliceSynchronizer';

const { AXIAL } = cornerstone3D.Enums.OrientationAxis;
const EVEN = [0, 6, 12, 18, 24, 30, 36, 42];
const UNEVEN = [0, 6, 12, 18, 30, 36, 42];

/**
 * Two panes that are linked by their slices, while the first one shows a layer
 * over its source and loses that source. The other pane goes where the first
 * one goes, and to no place that the first one never showed.
 */
describe.each([
  ['an even layer over acquired images', EVEN, undefined],
  ['an uneven layer over acquired images', UNEVEN, undefined],
  ['an even layer over a reconstruction', EVEN, AXIAL],
  ['an uneven layer over a reconstruction', UNEVEN, AXIAL],
])('A pane with %s, and a linked pane', (_name, places, orientation) => {
  const options = { orientation };
  let source;
  let target;
  /** The places of the linked pane in mm, one for each image that it showed. */
  let visited;

  const placeOf = (viewport) =>
    rounded(viewport.getViewReference().cameraFocalPoint)[2];

  beforeEach(async () => {
    setUpHeldSeries();
    createHeldSeries('ct', { slices: 16 });
    createHeldSeries('linked', { slices: 46, position: (slice) => slice });
    createHeldSeries('pt', {
      slices: places.length,
      position: (slice) => places[slice],
    });
    source = createPlanarViewport('source');
    target = createPlanarViewport('target');
    await target.setDisplaySets({ displaySetId: 'linked' });
    await source.setDisplaySets(
      { displaySetId: 'ct', options },
      { displaySetId: 'pt', options }
    );

    const synchronizer = createImageSliceSynchronizer('linked-panes');

    synchronizer.addSource({
      renderingEngineId: source.renderingEngineId,
      viewportId: source.id,
    });
    synchronizer.addTarget({
      renderingEngineId: target.renderingEngineId,
      viewportId: target.id,
    });
    // A reconstruction starts at 21 mm, so the linked pane needs another place
    // first. No slice of the layer lies at 21 mm.
    await goTo(12);
    await goTo(21);
    visited = [];
    target.element.addEventListener(cornerstone3D.Enums.Events.NEW_IMAGE, () =>
      visited.push(placeOf(target))
    );
  });

  afterEach(() => {
    SynchronizerManager.destroy();
    tearDownHeldSeries();
  });

  async function goTo(z) {
    if (orientation) {
      source.setViewState({
        slice: { kind: 'volumePoint', sliceWorldPoint: [16, 16, z] },
      });
    } else {
      await source.setImageIdIndex(z / 3);
    }

    await settle(12);
    expect([placeOf(source), placeOf(target)]).toEqual([z, z]);
  }

  it('the linked pane stays when the same scene is mounted again at its place', async () => {
    await source.setDisplaySets(
      {
        displaySetId: 'ct',
        options: {
          ...options,
          initialViewReference: source.getViewReference(),
        },
      },
      { displaySetId: 'pt', options }
    );
    await settle(12);
    expect(placeOf(source)).toBe(21);
    expect(visited).toEqual([]);
  });

  it('the linked pane stays when the scene is emptied', async () => {
    await source.setDisplaySets();
    await settle(12);
    expect(visited).toEqual([]);
  });

  it('the linked pane stays when the source goes for good, and follows the layer from then on', async () => {
    await goTo(18);
    visited.length = 0;
    source.removeDisplaySet('ct');
    await settle(12);
    expect(placeOf(source)).toBe(18);
    expect(visited).toEqual([]);

    source.scroll(1);
    await settle(12);
    expect(placeOf(source)).not.toBe(18);
    expect(placeOf(target)).toBe(placeOf(source));
  });
});
