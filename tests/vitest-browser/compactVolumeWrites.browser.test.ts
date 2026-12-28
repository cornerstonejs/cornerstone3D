import { expect, test } from 'vitest';
import {
  cache,
  displaySetRegistry,
  Enums,
  ImageVolume,
  imageLoader,
} from '@cornerstonejs/core';
import { createPlanarViewport, renderAndWait } from './harness';

test.each([
  { texture: '3d', compact: true },
  { texture: '3d', compact: false },
  { texture: '2d', compact: true },
  { texture: '2d', compact: true, canvas: true },
] as const)(
  'renders Float32 edits after mounting $texture (compact texture $compact, case %#)',
  async (config) => {
    const { texture, compact } = config;
    const ctx = await createPlanarViewport({
      width: 128,
      height: 128,
      skipDisplaySets: true,
    });
    const { viewport, element, displaySetId } = ctx;
    try {
      const volumeId = 'ct:' + displaySetId;
      const width = 32;
      const size = width * width;
      const imageIds = Array.from({ length: 5 }, (_, k) => {
        const id = volumeId + ':' + k;
        imageLoader.createAndCacheLocalImage(id, {
          dimensions: [width, width],
          spacing: [1, 1],
          origin: [0, 0, k],
          frameOfReferenceUID: 'ct-frame',
          scalarData: new Int16Array(size),
        });
        return id;
      });
      const volume = new ImageVolume({
        volumeId,
        imageIds,
        dimensions: [width, width, 5],
        direction: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        origin: [0, 0, 0],
        spacing: [1, 1, 1],
        numberOfComponents: 1,
        dataType: 'Float32Array',
        metadata: {
          Modality: 'CT',
          FrameOfReferenceUID: 'ct-frame',
          Columns: width,
          Rows: width,
          BitsAllocated: 16,
          BitsStored: 16,
          HighBit: 15,
          SamplesPerPixel: 1,
          PixelRepresentation: 1,
          PixelSpacing: [1, 1],
          PhotometricInterpretation: 'MONOCHROME2',
          ImageOrientationPatient: [1, 0, 0, 0, 1, 0],
          VOILUTFunction: 'LINEAR',
          voiLut: [{ windowWidth: 2, windowCenter: 1 }],
        },
      });
      if (compact) volume.imageData.set({ dataType: 'Int16Array' }, true);
      cache.putVolumeSync(volumeId, volume);
      displaySetRegistry.add(displaySetId, { volumeId, imageIds });
      await viewport.setDisplaySets({
        displaySetId,
        options: {
          orientation: Enums.OrientationAxis.AXIAL,
          initialImageIdIndex: 2,
          textureMode: texture,
          ...('canvas' in config
            ? { renderBackend: Enums.RenderBackends.CPU }
            : {}),
        },
      });
      const frame = async () => {
        await renderAndWait(element, viewport);
        const canvas = viewport.getCanvas();
        return canvas
          .getContext('2d')
          .getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[0];
      };
      viewport.setDisplaySetAppearance({ voiRange: { lower: 0, upper: 2 } });
      expect(await frame()).toBeLessThan(10);
      expect(viewport.getRenderPlan()[0].reslice === 'texture3d').toBe(
        texture === '3d'
      );
      for (let i = 2 * size; i < 3 * size; i++)
        volume.voxelManager.setAtIndex(i, 0.75);
      volume.modified();
      const pixel = await frame();
      expect(pixel).toBeGreaterThan(75);
      expect(pixel).toBeLessThan(115);
      const values = new Float32Array(5 * size);
      values.fill(50000, 2 * size, 3 * size);
      volume.voxelManager.setCompleteScalarDataArray(values);
      volume.modified();
      viewport.setDisplaySetAppearance({
        voiRange: { lower: 0, upper: 60000 },
      });
      expect(await frame()).toBeGreaterThan(195);
      expect(cache.getImage(imageIds[1]).getPixelData()).toBeInstanceOf(
        Int16Array
      );
    } finally {
      ctx.cleanup();
    }
  }
);
