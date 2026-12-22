import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  imageLoader,
  init,
  metaData,
  RenderingEngine,
  type PlanarViewport,
} from '@cornerstonejs/core';
import { greyAt, registerHeldImageStack, type HeldImageStack } from './harness';

// The element of a pane outlives its viewport. A planar viewport hides the
// canvas that it does not draw on and lays its layers over each other, and
// the next viewport of the element must find none of that.

const { ViewportType } = Enums;
const ECG = 'ecg:record';

let stack: HeldImageStack;
let engine: RenderingEngine;
let element: HTMLDivElement;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function ecgProvider(type: string, imageId: string) {
  if (type !== 'ecgModule' || imageId !== ECG) {
    return;
  }

  const numberOfWaveformSamples = 1000;

  return {
    numberOfWaveformChannels: 2,
    numberOfWaveformSamples,
    samplingFrequency: 500,
    waveformBitsAllocated: 16,
    waveformSampleInterpretation: 'SS',
    multiplexGroupLabel: 'ECG',
    channelDefinitionSequence: ['I', 'II'].map((CodeMeaning) => ({
      channelSourceSequence: { codeMeaning: CodeMeaning },
    })),
    waveformData: {
      retrieveBulkData: () =>
        Promise.resolve(
          ['I', 'II'].map(() =>
            Int16Array.from({ length: numberOfWaveformSamples }, (_, index) =>
              Math.round(800 * Math.sin(index / 20))
            )
          )
        ),
    },
  };
}

beforeEach(() => {
  init();
  stack = registerHeldImageStack({ name: 'ct', value: () => 200 });
  metaData.addProvider(ecgProvider, 20000);
  displaySetRegistry.add('ct', { imageIds: stack.imageIds });
  displaySetRegistry.add('ecg', { imageId: ECG });
  engine = new RenderingEngine('engine');
  element = document.createElement('div');
  element.style.width = element.style.height = '256px';
  document.body.appendChild(element);
});

afterEach(() => {
  engine.destroy();
  cache.purgeCache();
  stack.unregister();
  metaData.removeProvider(ecgProvider);
  displaySetRegistry.clear();
  imageLoader.unregisterAllImageLoaders();
  element.remove();
});

function enable(type: Enums.ViewportType, viewportId = 'pane') {
  engine.enableElement({ viewportId, type, element });

  return engine.getViewport(viewportId);
}

/** The inline styles of the element and of what the engine put into it. */
function inlineStyles() {
  const layers = element.querySelector<HTMLElement>('.viewport-element');
  const canvas = layers.querySelector<HTMLCanvasElement>('canvas');

  return {
    isolation: element.style.isolation,
    display: canvas.style.display,
    position: layers.style.position,
    zIndex: layers.style.zIndex,
    pointerEvents: layers.style.pointerEvents,
    drawnCanvases: element.querySelectorAll('canvas.cornerstone-canvas').length,
    canvases: element.querySelectorAll('canvas').length,
  };
}

const CLEAN = {
  isolation: '',
  display: '',
  position: 'relative',
  zIndex: '',
  pointerEvents: '',
  drawnCanvases: 1,
  canvases: 1,
};

describe.each(['gpu', 'cpu'] as const)(
  'A pane that showed images on the %s',
  (renderBackend) => {
    async function showImages() {
      const viewport = enable(ViewportType.PLANAR) as PlanarViewport;

      await viewport.setDisplaySets({
        displaySetId: 'ct',
        options: { renderBackend },
      });
      await wait(150);
      expect(greyAt(viewport)).toBeGreaterThan(190);

      return viewport;
    }

    test('leaves no layer on its element', async () => {
      await showImages();
      engine.disableElement('pane');
      expect(inlineStyles()).toEqual(CLEAN);

      // Again, and through the destruction of the engine.
      await showImages();
      engine.destroy();
      expect(inlineStyles()).toEqual(CLEAN);
      engine = new RenderingEngine('engine');
    });

    test('gives back the styles that the host had set', async () => {
      element.style.isolation = 'auto';
      await showImages();
      engine.disableElement('pane');
      expect(element.style.isolation).toBe('auto');
    });

    test('shows the ECG that is opened in it next', async () => {
      await showImages();
      engine.disableElement('pane');

      const viewport = enable(ViewportType.ECG);

      await viewport.setDisplaySets({ displaySetId: 'ecg' });
      await wait(150);

      const canvas = element.querySelector('canvas');
      const { data } = canvas
        .getContext('2d')
        .getImageData(0, 0, canvas.width, canvas.height);
      let drawn = 0;

      for (let index = 0; index < data.length; index += 4) {
        drawn += data[index] > 0 ? 1 : 0;
      }

      expect([canvas.clientWidth, canvas.clientHeight]).toEqual([256, 256]);
      expect(canvas.width).toBeGreaterThan(200);
      expect(drawn).toBeGreaterThan(500);
    });

    test('lies under what the next viewport adds to the element, as the map of a slide', async () => {
      await showImages();
      engine.disableElement('pane');

      const map = document.createElement('div');

      map.style.cssText = 'position:absolute;inset:0';
      element.appendChild(map);

      const { left, top } = element.getBoundingClientRect();

      expect(document.elementFromPoint(left + 128, top + 128)).toBe(map);
    });

    test('keeps the layers of the next viewport when a mount of the one before ends late', async () => {
      const closed = await showImages();
      const { display } = (
        closed as unknown as {
          renderContext: {
            display: { activateRenderMode(renderMode: string): void };
          };
        }
      ).renderContext;

      engine.disableElement('pane');
      enable(ViewportType.ECG);
      // A volume mount waits for its actor before it shows its canvas.
      display.activateRenderMode('vtkGpuVolumeSlice');
      display.activateRenderMode('canvasCpuSlice');

      expect(inlineStyles()).toEqual(CLEAN);
    });
  }
);
