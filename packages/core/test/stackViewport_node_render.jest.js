import * as cornerstone3D from '../src/index';
import {
  fakeImageLoader,
  fakeMetaDataProvider,
} from '../../../utils/test/testUtilsImageLoader';

import { createPlanarViewportOnStandInEngine } from './utils/planarViewportOnStandInEngine';

import { describe, it, expect } from '@jest/globals';

const { utilities, Enums, imageLoader, metaData, init } = cornerstone3D;
const { Events } = Enums;

const viewportId = 'VIEWPORT';

function encodeImageIdInfo(info) {
  return `fakeImageLoader:${encodeURIComponent(JSON.stringify(info))}`;
}

const imageInfo = {
  loader: 'fakeImageLoader',
  name: 'imageURI',
  rows: 64,
  columns: 64,
  barStart: 20,
  barWidth: 5,
  xSpacing: 1,
  ySpacing: 1,
  sliceIndex: 0,
};

const imageId = encodeImageIdInfo(imageInfo);

function setSize(element, width, height) {
  Object.defineProperty(element, 'offsetWidth', { value: width });
  Object.defineProperty(element, 'offsetHeight', { value: height });
  Object.defineProperty(element, 'clientWidth', { value: width });
  Object.defineProperty(element, 'clientHeight', { value: height });
  Object.defineProperty(element, 'getBoundingClientRect', {
    value: () => ({ width, height }),
  });
}

function initCore() {
  init({});
  imageLoader.registerImageLoader('fakeImageLoader', fakeImageLoader);

  metaData.addProvider(utilities.calibratedPixelSpacingMetadataProvider.get);
  metaData.addProvider(utilities.genericMetadataProvider.get);
  metaData.addProvider(fakeMetaDataProvider, 10000);

  document.body.innerHTML = `<div id="elementId" style="width:128px; height: 128px">
      <div id="viewport-element" class="viewport-element">
        <canvas id="cornerstone-canvas" class="cornerstone-canvas" width="128" height="128"/>
      </div>
    </div>`;
  const element = document.getElementById('elementId');
  setSize(element, 100, 100);
  const viewportElement = document.getElementById('viewport-element');
  setSize(viewportElement, 100, 100);
  const canvasElement = document.getElementById('cornerstone-canvas');
  setSize(canvasElement, 100, 100);
  return { element, canvasElement };
}

describe('stackViewport_node_render', function () {
  let viewport, element, renderingEngine;

  beforeEach(() => {
    window.devicePixelRatio = 1;

    const initData = initCore();
    element = initData.element;

    ({ renderingEngine, viewport } = createPlanarViewportOnStandInEngine(
      element,
      viewportId,
      {
        canvas: initData.canvasElement,
        defaultOptions: {
          background: [0.2, 0, 0.2],
        },
      }
    ));
  });

  afterEach(() => {
    renderingEngine.destroy();
    cornerstone3D.displaySetRegistry.remove('stack');
  });

  it('Basic Viewport Creation', () => {
    expect(viewport).not.toBeUndefined();
  });

  it('Should render simple stack', () => {
    let promise = new Promise((resolve) => {
      element.addEventListener(Events.IMAGE_RENDERED, () => {
        const canvas = viewport.getCanvas();
        const image = canvas.toDataURL('image/png');
        // console.error('Rendered image', image);
        expect(image).toBeTruthy();
        resolve(image);
      });
    });
    cornerstone3D.displaySetRegistry.add('stack', {
      imageIds: [imageId],
    });
    viewport.setDisplaySets({
      displaySetId: 'stack',
      options: { renderBackend: 'cpu', initialImageIdIndex: 0 },
    });
    viewport.render();
    return promise;
  });

  describe('VOI on the CPU path', () => {
    const lutA = { firstValueMapped: 0, numBitsPerEntry: 8, lut: [0, 64, 255] };
    const lutB = {
      firstValueMapped: 0,
      numBitsPerEntry: 8,
      lut: [0, 192, 255],
    };

    async function loadFrames(name, setups) {
      const ids = setups.map((_, sliceIndex) =>
        encodeImageIdInfo({ ...imageInfo, name, sliceIndex })
      );
      const images = await Promise.all(
        ids.map((id) => imageLoader.loadAndCacheImage(id))
      );
      images.forEach((image, i) => Object.assign(image, setups[i]));
      return ids;
    }

    const cpuViewport = () =>
      viewport.getBinding('stack').rendering.enabledElement.viewport;
    const mount = (imageIds, appearance) => {
      cornerstone3D.displaySetRegistry.remove('stack');
      cornerstone3D.displaySetRegistry.add('stack', { imageIds });
      return viewport.setDisplaySets({
        displaySetId: 'stack',
        options: { appearance, renderBackend: 'cpu', initialImageIdIndex: 0 },
      });
    };
    const listen = () => {
      const changes = [];
      element.addEventListener(Events.DISPLAY_SET_APPEARANCE_CHANGED, () =>
        changes.push(viewport.getVOILUTState())
      );
      return changes;
    };

    it('uses the VOI LUT Sequence and the function of each frame', async () => {
      const ids = await loadFrames('cpuFrames', [
        { voiLUT: lutA },
        { voiLUT: lutB, voiLUTFunction: 'SIGMOID' },
        { voiLUT: undefined },
      ]);
      await mount(ids);
      expect(cpuViewport().voiLUT).toBe(lutA);

      await viewport.setImageIdIndex(1);
      expect(cpuViewport().voiLUT).toBe(lutB);
      expect(cpuViewport().voi.voiLUTFunction).toBe('SIGMOID');
      expect(viewport.getVOILUTState().VOILUTFunction).toBe('SIGMOID');

      await viewport.setImageIdIndex(2);
      expect(cpuViewport().voiLUT).toBeUndefined();
      expect(viewport.getVOILUTState().VOILUTFunction).toBe('LINEAR');
    });

    it('keeps a VOI LUT Function that the application set across frames', async () => {
      const ids = await loadFrames('cpuAppFunction', [
        { voiLUT: lutA },
        { voiLUT: lutB },
      ]);
      await mount(ids);
      viewport.setDisplaySetAppearance('stack', { voiLUTFunction: 'SIGMOID' });

      await viewport.setImageIdIndex(1);

      expect(viewport.getVOILUTState().VOILUTFunction).toBe('SIGMOID');
      expect(cpuViewport().voi.voiLUTFunction).toBe('SIGMOID');
      expect(cpuViewport().voiLUT).toBeUndefined();
    });

    it('exposes the effective function and sequence on mount and subsequent changes', async () => {
      const changes = listen();
      await mount(
        await loadFrames('cpuEvent', [
          { voiLUT: lutA, voiLUTFunction: 'LINEAR_EXACT' },
        ])
      );
      expect(changes.at(-1)).toEqual({
        VOILUTFunction: 'LINEAR_EXACT',
        voiLUTSequenceApplied: true,
      });
      viewport.setDisplaySetAppearance('stack', { useVOILUTSequence: false });
      expect(changes.at(-1)).toEqual({
        VOILUTFunction: 'LINEAR_EXACT',
        voiLUTSequenceApplied: false,
      });
    });

    it('reports a colormap replacing a sequence once and ignores a repeated choice', async () => {
      await mount(await loadFrames('cpuMapEvent', [{ voiLUT: lutA }]));
      const changes = listen();
      viewport.setDisplaySetAppearance('stack', { colormap: { name: 'hsv' } });
      viewport.setDisplaySetAppearance('stack', { colormap: { name: 'hsv' } });
      expect(changes).toEqual([
        { VOILUTFunction: 'LINEAR', voiLUTSequenceApplied: false },
      ]);
      viewport.resetDisplaySetAppearance('stack');
      expect(changes.at(-1)).toEqual({
        VOILUTFunction: 'LINEAR',
        voiLUTSequenceApplied: true,
      });
      expect(changes).toHaveLength(2);
    });

    it('reports the current VOI on range and invert changes without pinning file defaults', async () => {
      await mount(
        await loadFrames('cpuRangeEvent', [
          { voiLUTFunction: 'SIGMOID' },
          { voiLUTFunction: 'LINEAR_EXACT' },
        ])
      );
      const changes = listen();
      viewport.setDisplaySetAppearance('stack', { invert: true });
      expect(changes.at(-1)?.VOILUTFunction).toBe('SIGMOID');
      viewport.setDisplaySetAppearance('stack', {
        voiRange: { lower: 20, upper: 80 },
      });
      expect(changes).toHaveLength(2);
      expect(
        viewport.getDisplaySetAppearance('stack').voiLUTFunction
      ).toBeUndefined();
      await viewport.setImageIdIndex(1);
      expect(viewport.getVOILUTState().VOILUTFunction).toBe('LINEAR_EXACT');
      expect(
        viewport.getEffectiveDisplaySetAppearance('stack').voiRange
      ).toEqual({ lower: 20, upper: 80 });
    });

    it('a late subscriber can read the same VOI state and switch back to the sequence', async () => {
      await mount(await loadFrames('cpuLate', [{ voiLUT: lutA }]));
      expect(viewport.getVOILUTState()).toEqual({
        VOILUTFunction: 'LINEAR',
        voiLUTSequenceApplied: true,
      });
      const changes = listen();
      viewport.setDisplaySetAppearance('stack', { voiLUTFunction: 'SIGMOID' });
      expect(changes.at(-1)).toEqual({
        VOILUTFunction: 'SIGMOID',
        voiLUTSequenceApplied: false,
      });
      viewport.setDisplaySetAppearance('stack', { useVOILUTSequence: true });
      expect(changes.at(-1)).toEqual({
        VOILUTFunction: 'SIGMOID',
        voiLUTSequenceApplied: true,
      });
    });

    it('drops the VOI LUT Sequence for a colormap, as the GPU path does', async () => {
      const ids = await loadFrames('cpuColormap', [{ voiLUT: lutA }]);
      await mount(ids);
      const { voiRange } = viewport.getEffectiveDisplaySetAppearance('stack');
      const details = listen();

      viewport.setDisplaySetAppearance('stack', { colormap: { name: 'hsv' } });

      // The colormap maps the window of the sequence domain linearly.
      expect(cpuViewport().voiLUT).toBeUndefined();
      expect(
        viewport.getEffectiveDisplaySetAppearance('stack').voiRange
      ).toEqual(voiRange);
      expect(viewport.getVOILUTState().voiLUTSequenceApplied).toBe(false);
      expect(details.at(-1)).toEqual(
        expect.objectContaining({ voiLUTSequenceApplied: false })
      );
    });

    it('drops the VOI LUT Sequence for a colormap name that does not resolve, as the GPU path does', async () => {
      const ids = await loadFrames('cpuColormapUnknown', [{ voiLUT: lutA }]);
      await mount(ids);

      viewport.setDisplaySetAppearance('stack', {
        colormap: { name: 'notAColormap' },
      });

      expect(cpuViewport().colormap).toBeUndefined();
      expect(cpuViewport().voiLUT).toBeUndefined();
    });

    it('restores a saved colormap and drops the sequence when remounting', async () => {
      const ids = await loadFrames('cpuColormapStack', [{ voiLUT: lutA }]);
      const nextIds = await loadFrames('cpuColormapStack2', [{ voiLUT: lutB }]);
      await mount(ids);
      viewport.setDisplaySetAppearance('stack', { colormap: { name: 'hsv' } });

      await mount(nextIds, viewport.getDisplaySetAppearance('stack'));

      expect(cpuViewport().colormap).toBeDefined();
      expect(cpuViewport().voiLUT).toBeUndefined();
    });

    it('removes a colormap on resetDisplaySetAppearance and shows the sequence again, as the GPU path does', async () => {
      const ids = await loadFrames('cpuColormapReset', [{ voiLUT: lutA }]);
      await mount(ids);
      viewport.setDisplaySetAppearance('stack', { colormap: { name: 'hsv' } });

      viewport.resetDisplaySetAppearance();

      expect(
        viewport.getEffectiveDisplaySetAppearance('stack').colormap
      ).toBeUndefined();
      expect(cpuViewport().colormap).toBeUndefined();
      expect(cpuViewport().voiLUT).toBe(lutA);
    });

    it('removes a colormap applied after the load on resetDisplaySetAppearance, as the GPU path does', async () => {
      const ids = await loadFrames('cpuColormapResetPlain', [{}]);
      await mount(ids);
      viewport.setDisplaySetAppearance('stack', { colormap: { name: 'hsv' } });
      expect(cpuViewport().colormap).toBeDefined();

      viewport.resetDisplaySetAppearance();

      expect(
        viewport.getEffectiveDisplaySetAppearance('stack').colormap
      ).toBeUndefined();
      expect(cpuViewport().colormap).toBeUndefined();
    });

    it('restores the default useVOILUTSequence on resetDisplaySetAppearance', async () => {
      const ids = await loadFrames('cpuDefaultSequence', [{ voiLUT: lutA }]);
      await mount(ids);
      viewport.setDisplaySetAppearance('stack', { useVOILUTSequence: false });
      viewport.setDisplaySetAppearance('stack', { useVOILUTSequence: true });
      expect(cpuViewport().voiLUT).toBe(lutA);

      viewport.resetDisplaySetAppearance('stack');

      expect(
        viewport.getEffectiveDisplaySetAppearance('stack').useVOILUTSequence
      ).toBeUndefined();
      expect(cpuViewport().voiLUT).toBe(lutA);
    });

    it('does not throw for useVOILUTSequence while a new stack loads', async () => {
      const ids = await loadFrames('cpuLoading', [{ voiLUT: lutA }]);
      await mount(ids);
      const pending = mount(ids);

      expect(() =>
        viewport.setDisplaySetAppearance('stack', { useVOILUTSequence: false })
      ).not.toThrow();
      await pending;
    });
  });
});
