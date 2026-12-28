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
  let members;

  beforeEach(async () => {
    source = await mountNext(WSIViewport);
    target = await mountNext(WSIViewport);
    members = { source, target };
    getRenderingEngine.mockReturnValue({
      getViewport: (id) => members[id]?.viewport,
    });

    const synchronizer = {
      getTargetViewports: () => Object.keys(members).map(ids),
    };
    let isFiring = false;

    // As `Synchronizer.fireEvent`, which hears nothing while it syncs.
    source.element.addEventListener(Enums.Events.CAMERA_MODIFIED, (event) => {
      if (isFiring) {
        return;
      }

      isFiring = true;
      Object.keys(members)
        .filter((id) => id !== 'source')
        .forEach((id) =>
          cameraSyncCallback(synchronizer, ids('source'), ids(id), event)
        );
      isFiring = false;
    });
  });

  afterEach(() => Object.values(members).forEach(unmount));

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

  function resizeSource() {
    source.element.clientWidth = 300;
    source.element.clientHeight = 200;
    source.viewport.resize();
  }

  it('gives a source that got another size those of the target', () => {
    source.viewport.setViewFraming({ zoom: 3, pan: [12, -8] });
    resizeSource();

    expectInStep(3, [12, -8]);
  });

  it('leaves a source that got another size as it is next to an empty viewport', async () => {
    members.empty = await mountNext(WSIViewport);
    members.empty.viewport.removeDisplaySet(
      members.empty.viewport.getDisplaySets()[0].displaySetId
    );
    source.viewport.setViewFraming({ zoom: 3, pan: [12, -8] });
    resizeSource();

    expectInStep(3, [12, -8]);
  });
});
