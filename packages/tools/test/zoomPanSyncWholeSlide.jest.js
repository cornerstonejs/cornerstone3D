jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');

  return { ...actual, getRenderingEngine: jest.fn() };
});

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { getRenderingEngine } from '@cornerstonejs/core';
import WSIViewport from '../../core/src/RenderingEngine/Viewports/WSI/WSIViewport';
import { mountNext, unmount } from '../../core/test/utils/wsiStandIn';
import zoomPanSyncCallback from '../src/synchronizers/callbacks/zoomPanSyncCallback';

/**
 * A whole slide viewport has `getPan` and `setPan` as the other types. The
 * zoom and pan synchronizer still goes through the projection service for it,
 * and calls the members only for a viewport that the service does not know.
 */

const MEMBERS = ['getPan', 'setPan', 'getZoom', 'setZoom'];
const SOURCE = { renderingEngineId: 'engine', viewportId: 'source' };
const TARGET = { renderingEngineId: 'engine', viewportId: 'target' };

/** Runs the synchronizer from one viewport to another. */
function synchronize(source, target, options) {
  getRenderingEngine.mockReturnValue({
    getViewport: (id) => (id === 'source' ? source : target),
  });
  zoomPanSyncCallback(
    { getOptions: () => options, getTargetViewports: () => [] },
    SOURCE,
    TARGET
  );
}

function expectClose(actual, expected) {
  expect(actual.length).toBe(expected.length);
  actual.forEach((value, index) =>
    expect(value).toBeCloseTo(expected[index], 3)
  );
}

describe('zoomPanSyncCallback with whole slide viewports', () => {
  let slide;
  let other;

  beforeEach(async () => {
    slide = await mountNext(WSIViewport, 0.4);
    other = await mountNext(WSIViewport);
  });

  afterEach(() => {
    [slide, other].forEach(unmount);
  });

  it('gives a slide the zoom and the pan of another one through the projection service, not through their members', () => {
    slide.viewport.setViewFraming({ zoom: 3, pan: [12, -8] });

    const members = [slide, other].flatMap(({ viewport }) =>
      MEMBERS.map((member) => jest.spyOn(viewport, member))
    );

    synchronize(slide.viewport, other.viewport);

    const { zoom, pan } = other.viewport.getViewFraming();

    expect(zoom).toBeCloseTo(3, 6);
    expectClose(pan, [12, -8]);
    members.forEach((member) => expect(member).not.toHaveBeenCalled());
  });

  it('gives a slide the pan of a viewport that the projection service does not know, in canvas pixels, unless syncPan is false', () => {
    const { viewport } = slide;
    const custom = {
      type: 'myOrg:custom',
      getZoom: () => 4,
      setZoom() {},
      getPan: () => [30, 20],
      setPan() {},
    };

    synchronize(custom, viewport);

    expectClose(viewport.getPan(), [30, 20]);
    expect(viewport.getZoom()).toBeCloseTo(4, 6);

    viewport.setPan([1, 2]);
    synchronize(custom, viewport, { syncPan: false });

    expectClose(viewport.getPan(), [1, 2]);
  });
});
