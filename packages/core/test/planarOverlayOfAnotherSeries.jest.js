import { describe, it, expect, afterEach, jest } from '@jest/globals';
import vtkCamera from '@kitware/vtk.js/Rendering/Core/Camera';
import * as cornerstone3D from '../src/index';
import PlanarViewport from '../src/RenderingEngine/Viewports/Planar/PlanarViewport';
import renderingEngineCache from '../src/RenderingEngine/renderingEngineCache';
import { displaySetRegistry } from '@cornerstonejs/metadata';
import {
  fakeImageLoader,
  fakeMetaDataProvider,
} from '../../../utils/test/testUtilsImageLoader';
import { encodeImageIdInfo } from '../../../utils/test/testUtils';
import { PlanarSliceSampler } from '../src/RenderingEngine/Viewports/Planar/planarCpuSlice';

const { init, cache, imageLoader, metaData, setRenderBackend } = cornerstone3D;

/**
 * Audit row 7 (Vikunja #94): a layer of another series over a source drawn
 * from its images. Series A, the source, has six axial images 3 mm apart,
 * listed out of the order of their positions; series B, the overlay, has
 * eight images 3 mm apart that start 6 mm lower, listed in reversed order,
 * so the B image at the index of an A image lies 3 to 21 mm away from it.
 * Each B image holds the value 100 + its position, so the value drawn says
 * which plane of B the pane shows. Before the change the overlay copied the
 * path of its source and drew the B image at the index of the A image.
 */
const A_POSITIONS = [9, 0, 15, 3, 12, 6];
const B_POSITIONS = [15, 12, 9, 6, 3, 0, -3, -6];
const FRAME = 'overlay-of-another-series-frame';
const flush = async () => {
  for (let i = 0; i < 30; i++) {
    await Promise.resolve();
  }
};

function createImageIds(name, positions) {
  return positions.map((z) =>
    encodeImageIdInfo({
      loader: 'fakeImageLoader',
      name,
      rows: 8,
      columns: 8,
      barStart: 0,
      barWidth: 2,
      xSpacing: 1,
      ySpacing: 1,
      ipp: [0, 0, z],
    })
  );
}

function frameProvider(type, imageId) {
  if (type !== 'imagePlaneModule') {
    return;
  }

  const plane = fakeMetaDataProvider(type, imageId);

  return plane && { ...plane, frameOfReferenceUID: FRAME };
}

function createViewport(renderBackend) {
  window.devicePixelRatio = 1;
  init({});
  setRenderBackend(renderBackend);

  const actors = [];
  const camera = vtkCamera.newInstance();
  const renderer = {
    getActiveCamera: () => camera,
    addActor: (actor) => actors.push(actor),
    removeActor: (actor) => actors.splice(actors.indexOf(actor), 1),
    getActors: () => actors,
    resetCameraClippingRange: () => undefined,
    computeVisiblePropBounds: () => [1, -1, 1, -1, 1, -1],
    getViewProps: () => actors,
  };
  let viewport;
  const engine = {
    id: 'overlay-of-another-series-engine',
    getRenderer: () => renderer,
    getViewports: () => (viewport ? [viewport] : []),
    renderViewport: () => undefined,
  };
  const element = document.createElement('div');

  Object.defineProperty(element, 'clientWidth', { value: 64 });
  Object.defineProperty(element, 'clientHeight', { value: 64 });
  Object.defineProperty(element, 'getBoundingClientRect', {
    value: () => ({ width: 64, height: 64 }),
  });
  document.body.appendChild(element);
  renderingEngineCache.set(engine);
  viewport = new PlanarViewport({
    id: 'overlay-of-another-series',
    element,
    renderingEngineId: engine.id,
    canvas: document.createElement('canvas'),
    sWidth: 64,
    sHeight: 64,
    defaultOptions: {},
  });

  return viewport;
}

/** Loads the images of a series and gives each the value 100 + its position. */
async function loadSeries(imageIds, positions) {
  const images = await Promise.all(
    imageIds.map((imageId) => imageLoader.loadAndCacheImage(imageId))
  );

  images.forEach((image, index) =>
    image.voxelManager.getScalarData().fill(100 + positions[index])
  );
}

/**
 * The position along the normal (z) and the value of the last slice that the
 * CPU sampler cut out of the volume of a series, on either backend.
 */
function recordSamples(imageIds) {
  const samples = [];
  const sample = PlanarSliceSampler.prototype.sample;

  jest
    .spyOn(PlanarSliceSampler.prototype, 'sample')
    .mockImplementation(function (volume, ...args) {
      const slice = sample.call(this, volume, ...args);

      if (
        slice &&
        volume.imageIds.some((imageId) => imageIds.includes(imageId))
      ) {
        samples.push({ z: slice.origin[2], value: slice.pixelData[0] });
      }

      return slice;
    });

  return () => samples[samples.length - 1];
}

/** The position along the normal (z) of the image that the source shows. */
function shownSourceAt(viewport) {
  return viewport.getImageData().origin[2];
}

describe.each(['gpu', 'cpu'])(
  'a layer of another series over a source drawn from its images, on the %s backend',
  (renderBackend) => {
    let viewport;

    afterEach(() => {
      viewport?.destroy();
      viewport = undefined;
      renderingEngineCache.delete('overlay-of-another-series-engine');
      setRenderBackend('auto');
      cache.purgeCache();
      displaySetRegistry.clear();
      metaData.removeAllProviders();
      jest.restoreAllMocks();
    });

    async function mountFusion(bPositions = B_POSITIONS) {
      imageLoader.registerImageLoader('fakeImageLoader', fakeImageLoader);
      metaData.addProvider(fakeMetaDataProvider, 10000);
      metaData.addProvider(frameProvider, 20000);
      viewport = createViewport(renderBackend);

      const aIds = createImageIds('seriesA', A_POSITIONS);
      const bIds = createImageIds('seriesB', bPositions);
      const lastSample = recordSamples(bIds);

      await loadSeries(aIds, A_POSITIONS);
      await loadSeries(bIds, bPositions);
      displaySetRegistry.add('seriesA', { imageIds: aIds });
      displaySetRegistry.add('seriesB', { imageIds: bIds });
      await viewport.setDisplaySets(
        { displaySetId: 'seriesA' },
        { displaySetId: 'seriesB', options: { role: 'overlay' } }
      );
      await flush();
      viewport.resize();
      viewport.render();

      return lastSample;
    }

    it('draws on every image of the source the plane of the overlay at the position of that image, not the image at its index', async () => {
      const lastSample = await mountFusion();

      for (const [index, z] of A_POSITIONS.entries()) {
        await viewport.setImageIdIndex(index);
        await flush();
        viewport.render();

        expect(shownSourceAt(viewport)).toBeCloseTo(z, 6);
        expect(lastSample()).toEqual({
          z: expect.closeTo(z, 6),
          value: 100 + z,
        });
      }
    });

    it('shows of an overlay with missing slices the image on the plane of the source, and nothing where it has none', async () => {
      // 1 mm from the images of the source, with nothing near z = 6 and 9.
      const bPositions = [16, 13, 4, 1, -2];

      await mountFusion(bPositions);
      expect(viewport.getCurrentMode('seriesB')).toBe('stack');

      for (const [index, z] of A_POSITIONS.entries()) {
        await viewport.setImageIdIndex(index);
        await flush();
        viewport.render();

        const { rendering } = viewport.bindings.get('seriesB');
        const image = rendering.currentImage ?? rendering.enabledElement.image;
        const expected = bPositions.find((b) => Math.abs(b - z) <= 1.5);

        expect(rendering.excludeFromFidelity).toBe(expected === undefined);

        if (expected !== undefined) {
          expect(image.voxelManager.getScalarData()[0]).toBe(100 + expected);
        }

        if (renderBackend === 'gpu') {
          const { actor, imageData } = rendering;

          expect(actor.getVisibility()).toBe(expected !== undefined);

          if (expected !== undefined) {
            // On the plane of the source, and a hair in front of it.
            const depth = imageData.getOrigin()[2] + actor.getPosition()[2] - z;

            expect(Math.abs(depth)).toBeCloseTo(1e-4, 5);
          }
        }
      }
    });

    it('keeps the source on its images and cuts the overlay out of its own volume on the CPU, with no 3D texture', async () => {
      await mountFusion();

      const [source, overlay] = viewport.getRenderPlan();

      expect(viewport.getCurrentMode()).toBe('stack');
      expect(viewport.getCurrentMode('seriesB')).toBe('volume');
      expect(source).toMatchObject({
        displaySetId: 'seriesA',
        role: 'source',
        reslice: 'none',
        slab: 0,
        backend: renderBackend,
      });
      expect(overlay).toMatchObject({
        displaySetId: 'seriesB',
        role: 'overlay',
        slab: 0,
        backend: renderBackend,
      });
      expect(overlay.reslice).not.toBe('texture3d');
    });
  }
);
