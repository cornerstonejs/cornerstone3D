import * as cornerstone3D from '../src/index';
import {
  fakeImageLoader,
  fakeMetaDataProvider,
} from '../../../utils/test/testUtilsImageLoader';
import { describe, it, expect, afterEach, jest } from '@jest/globals';
import { displaySetRegistry } from '@cornerstonejs/metadata';
import { createPlanarViewportOnStandInEngine } from './utils/planarViewportOnStandInEngine';
import { coreLog } from '../src/utilities/logger';

const { setRenderBackend, imageLoader, metaData, init, cache } = cornerstone3D;

/** Image ids of four 16 by 16 axial images, one per millimetre. */
function createImageIds(name) {
  return [0, 1, 2, 3].map(
    (sliceIndex) =>
      `fakeImageLoader:${encodeURIComponent(
        JSON.stringify({
          loader: 'fakeImageLoader',
          name,
          rows: 16,
          columns: 16,
          barStart: 2,
          barWidth: 4,
          xSpacing: 1,
          ySpacing: 1,
          sliceIndex,
        })
      )}`
  );
}

/** The warnings of a spy of the logger that name the removed option `mode`. */
function modeWarnings(warn) {
  return warn.mock.calls
    .map((args) => args.map(String).join(' '))
    .filter((text) => text.includes('passes "mode"'));
}

/**
 * Ticket #98, decision 6: `mode` is no option of a 6.0 mount. A mount that
 * still passes it draws what a mount without it draws, and the page warns
 * once that the option is ignored.
 */
describe('A planar mount that still passes mode', () => {
  const engines = [];

  afterEach(() => {
    engines.splice(0).forEach((engine) => engine.destroy());
    setRenderBackend('auto');
    cache.purgeCache();
    displaySetRegistry.clear();
    metaData.removeAllProviders();
  });

  function createViewport(viewportId) {
    window.devicePixelRatio = 1;
    init({});
    setRenderBackend('cpu');
    imageLoader.registerImageLoader('fakeImageLoader', fakeImageLoader);
    metaData.addProvider(fakeMetaDataProvider, 10000);

    const element = document.createElement('div');

    document.body.appendChild(element);

    const { renderingEngine, viewport } = createPlanarViewportOnStandInEngine(
      element,
      viewportId
    );

    engines.push(renderingEngine);

    return viewport;
  }

  it('draws the plan of a mount without it, and warns once on the page however many mounts pass it', async () => {
    const warn = jest
      .spyOn(coreLog.getLogger('RenderingEngine', 'PlanarViewport'), 'warn')
      .mockImplementation(() => {});

    try {
      displaySetRegistry.add('mode:plain', {
        imageIds: createImageIds('modePlain'),
      });
      displaySetRegistry.add('mode:old', {
        imageIds: createImageIds('modeOld'),
      });

      const plain = createViewport('modePlain');
      const old = createViewport('modeOld');
      const oldAgain = createViewport('modeOldAgain');

      await plain.setDisplaySets({ displaySetId: 'mode:plain' });

      expect(modeWarnings(warn)).toHaveLength(0);

      await old.setDisplaySets({
        displaySetId: 'mode:old',
        options: { mode: 'volume' },
      });

      expect(modeWarnings(warn)).toHaveLength(1);
      expect(modeWarnings(warn)[0]).toContain('6.0 ignores');
      expect(
        old.getRenderPlan().map(({ reslice, slab }) => ({ reslice, slab }))
      ).toEqual(
        plain.getRenderPlan().map(({ reslice, slab }) => ({ reslice, slab }))
      );
      expect(old.getCurrentMode()).toBe(plain.getCurrentMode());

      await oldAgain.addDisplaySet('mode:old', { mode: 'stack' });
      await old.setDisplaySets({
        displaySetId: 'mode:old',
        options: { mode: 'volume' },
      });

      expect(modeWarnings(warn)).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });
});
