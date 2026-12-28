import { expect, test } from 'vitest';
import { imageLoader } from '@cornerstonejs/core';
import { context, Enums, segmentation } from '@cornerstonejs/tools';
import { setupTools, renderAndWait } from './harness';

// Reproduce the *effect* seen in the phone captures, without pretending
// that a desktop browser can tell us which part of a driver caused it.
for (const fault of ['diagonal', 'rounding'] as const) {
  test(
    'WebGL keeps the marker with ' + fault + ' in the overlay pass',
    async () => {
      const gl = WebGL2RenderingContext.prototype;
      const compile = gl.shaderSource;
      let sawPass = false;
      gl.shaderSource = function (shader, source) {
        if (
          fault === 'diagonal' &&
          source.includes('uniform') &&
          source.includes('translucentRGBATexture')
        ) {
          // Galaxy S24. In the upper triangle, the sampled row was
          // height - x - 1. An interpolated UV would become (s, min(t,s)).
          sawPass = true;
          source = source.replaceAll(
            ', tcoord)',
            ', vec2(tcoord.x, min(tcoord.y,tcoord.x)))'
          );
        }
        if (fault === 'rounding' && source.includes('int actualThickness')) {
          // 1/255 rounded to binary16, then promoted to highp.
          sawPass = true;
          source = source.replace(
            'textureValue * 255.0',
            '(textureValue * 0.99998474) * 255.0'
          );
        }
        return compile.call(this, shader, source);
      };
      let ctx;
      try {
        ctx = await setupTools({
          viewport: {
            width: 256,
            height: 256,
            renderMode: 'vtkFrame',
            stack: { rows: 32, columns: 32, sliceCount: 3, barWidth: 1 },
          },
        });
        const { viewport, element, imageIds } = ctx;
        const pane = context.forViewport(viewport);
        const images =
          imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
        for (const image of images) {
          image.voxelManager.setAtIndex(3 * 32 + 3, 1);
          image.voxelManager.setAtIndex(28 * 32 + 3, 1);
        }
        const segmentationId = 'corners';
        segmentation.addSegmentations([
          {
            segmentationId,
            segments: { 1: { color: [255, 0, 0] } },
            representation: {
              type: Enums.SegmentationRepresentations.Labelmap,
              data: {
                imageIds: images.map((i) => i.imageId),
                referencedImageIds: imageIds,
              },
            },
          },
        ]);
        pane.configure({ activeSegmentationId: segmentationId });
        const outline = fault === 'rounding';
        pane.setDefaultStyle('Labelmap', {
          renderOutline: outline,
          outlineWidth: 1,
          outlineOpacity: 1,
          smoothEdges: outline,
          renderFill: true,
          fillAlpha: outline ? 0 : 1,
        });
        await expect
          .poll(() => viewport.getActors().some((a) => a.representationUID))
          .toBe(true);
        await renderAndWait(element, viewport);
        const canvas = viewport.getCanvas();
        const { width, height } = canvas;
        const data = canvas
          .getContext('2d')
          .getImageData(0, 0, width, height).data;
        let top = 0,
          middle = 0,
          bottom = 0;
        for (let i = 0; i < data.length; i += 4) {
          if (data[i] < data[i + 1] + 32) continue;
          const y = i / 4 / (width * height);
          if (y < 0.25) top++;
          else if (y > 0.75) bottom++;
          else middle++;
        }
        // Native drivers without float color attachments use direct blending.
        if (fault === 'rounding') expect(sawPass).toBe(true);
        expect(middle).toBe(0);
        expect(top).toBeGreaterThan(8);
        expect(bottom).toBeGreaterThan(8);
      } finally {
        gl.shaderSource = compile;
        ctx?.cleanup();
      }
    }
  );
}
