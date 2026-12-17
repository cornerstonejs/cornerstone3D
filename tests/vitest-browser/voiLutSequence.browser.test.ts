import { expect, test } from 'vitest';
import {
  displaySetRegistry,
  Enums,
  getRenderBackend,
  imageLoader,
  setRenderBackend,
} from '@cornerstonejs/core';
import { createPlanarViewport, renderAndWait } from './harness';

test.each(['cpu', 'gpu'] as const)(
  '%s applies the selected frame LUT, matches its state, and resets to image defaults',
  async (backend) => {
    const { viewport, element, cleanup, displaySetId, imageIds } =
      await createPlanarViewport({
        stack: { sliceCount: 3, barWidth: 0 },
        width: 256,
        height: 256,
        skipDisplaySets: true,
      });
    const previous = getRenderBackend();
    try {
      setRenderBackend(backend);
      for (const [index, id] of imageIds.entries()) {
        const frame = await imageLoader.loadAndCacheImage(id);
        const pixels = frame.getPixelData();
        for (let i = 0; i < pixels.length; i++) pixels[i] = (i % 64) * 4;
        frame.windowCenter = 128;
        frame.windowWidth = 256;
        frame.voiLUTFunction = Enums.VOILUTFunctionType.LINEAR;
        frame.voiLUT =
          index === 2
            ? undefined
            : {
                id: 'test-curve-' + index,
                firstValueMapped: 0,
                numBitsPerEntry: 8,
                lut: Array.from({ length: 256 }, (_, i) =>
                  index === 0 ? 255 - i : Math.min(255, 2 * i)
                ),
              };
      }
      displaySetRegistry.add(displaySetId, { imageIds });
      await viewport.setDisplaySets({
        displaySetId,
        options: { initialImageIdIndex: 0 },
      });
      const check = async (applied: boolean, left: number, right: number) => {
        await renderAndWait(element, viewport);
        expect(viewport.getVOILUTState().voiLUTSequenceApplied).toBe(applied);
        const canvas = viewport.getCanvas();
        const pixel = (x: number) =>
          canvas
            .getContext('2d')
            .getImageData(
              Math.floor(canvas.width * x),
              Math.floor(canvas.height / 2),
              1,
              1
            ).data[0];
        expect(Math.abs(pixel(0.2) - left)).toBeLessThan(6);
        expect(Math.abs(pixel(0.8) - right)).toBeLessThan(6);
      };
      expect(viewport.getRenderPlan()[0].backend).toBe(backend);
      await check(true, 206, 52);
      viewport.setDisplaySetAppearance(displaySetId, {
        useVOILUTSequence: false,
      });
      await check(false, 49, 202);
      viewport.resetDisplaySetAppearance(displaySetId);
      await check(true, 206, 52);
      await viewport.setImageIdIndex(1);
      await check(true, 98, 255);
      await viewport.setImageIdIndex(2);
      await check(false, 49, 202);
      await viewport.setImageIdIndex(0);
      await check(true, 206, 52);
      if (backend === 'gpu') {
        setRenderBackend('cpu');
        await expect
          .poll(() => viewport.getRenderPlan()[0]?.backend)
          .toBe('cpu');
        await check(true, 206, 52);
      }
    } finally {
      cleanup();
      setRenderBackend(previous);
    }
  }
);
