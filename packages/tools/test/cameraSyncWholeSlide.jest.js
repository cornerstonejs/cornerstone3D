jest.mock('@cornerstonejs/core', () => {
  const actual = jest.requireActual('@cornerstonejs/core');

  return { ...actual, getRenderingEngine: jest.fn() };
});

import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { Enums, getRenderingEngine } from '@cornerstonejs/core';
import WSIViewport from '../../core/src/RenderingEngine/Viewports/WSI/WSIViewport';
import { mountNext, unmount } from '../../core/test/utils/wsiStandIn';
import cameraSyncCallback from '../src/synchronizers/callbacks/cameraSyncCallback';

/**
 * The camera position synchronizer between whole slide viewports. It hears of
 * each move of a slide, of another size of its element too.
 */

const ids = (viewportId) => ({ renderingEngineId: 'engine', viewportId });

describe('cameraSyncCallback with whole slide viewports', () => {
  let source;
  let target;

  beforeEach(async () => {
    source = await mountNext(WSIViewport);
    target = await mountNext(WSIViewport);
    getRenderingEngine.mockReturnValue({
      getViewport: (id) => (id === 'source' ? source : target).viewport,
    });

    let isFiring = false;

    // As `Synchronizer.fireEvent`, which hears nothing while it syncs.
    source.element.addEventListener(Enums.Events.CAMERA_MODIFIED, (event) => {
      if (isFiring) {
        return;
      }

      isFiring = true;
      cameraSyncCallback(
        { getTargetViewports: () => [] },
        ids('source'),
        ids('target'),
        event
      );
      isFiring = false;
    });
  });

  afterEach(() => [source, target].forEach(unmount));

  function expectInStep(zoom, pan) {
    [source, target].forEach(({ viewport }) => {
      const framing = viewport.getViewFraming();

      expect(framing.zoom).toBeCloseTo(zoom, 6);
      expect(framing.pan[0]).toBeCloseTo(pan[0], 3);
      expect(framing.pan[1]).toBeCloseTo(pan[1], 3);
    });
  }

  it('gives the target the zoom and the pan of a source that moves', () => {
    source.viewport.setViewFraming({ zoom: 3, pan: [12, -8] });

    expectInStep(3, [12, -8]);
  });

  it('gives a source that got another size those of the target', () => {
    source.viewport.setViewFraming({ zoom: 3, pan: [12, -8] });
    source.element.clientWidth = 300;
    source.element.clientHeight = 200;
    source.viewport.resize();

    expectInStep(3, [12, -8]);
  });
});
