import { expect, test } from 'vitest';
import { imageLoader, type Types } from '@cornerstonejs/core';
import {
  context,
  segmentation,
  Enums,
  VolumeCroppingControlTool,
} from '@cornerstonejs/tools';
import { setupTools, renderAndWait } from './harness';

for (const renderMode of [
  'vtkCpuSlice',
  'vtkGpuVolumeSlice',
  'canvasCpuSlice',
  'vtkFrame',
  'canvasFrame',
] as const) {
  test(
    renderMode +
      ' splits a mask and image on opposite sides of a 3D box and restores both',
    async () => {
      const h = await setupTools({
        viewport: {
          width: 256,
          height: 256,
          renderMode,
          stack: {
            rows: 32,
            columns: 32,
            sliceCount: 33,
            barStart: 0,
            barWidth: 32,
          },
        },
      });
      const { viewport, element, imageIds } = h;
      try {
        const pane = context.forViewport(viewport);
        viewport.setDisplaySetAppearance({
          voiRange: { lower: 0, upper: 255 },
        });
        await renderAndWait(element, viewport);
        const source = viewport.getCanvas();
        expect(
          source
            .getContext('2d')
            .getImageData(source.width / 2, source.height / 2, 1, 1).data[1]
        ).toBeGreaterThan(180);
        const images =
          imageLoader.createAndCacheDerivedLabelmapImages(imageIds);
        for (const image of images) {
          for (let i = 0; i < 32 * 32; i++) image.voxelManager.setAtIndex(i, 1);
        }
        pane.setDefaultStyle('Labelmap', {
          renderOutline: false,
          fillAlpha: 1,
          fillAlphaInactive: 1,
        });
        const segmentationId = 'crop-mask';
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
        await expect
          .poll(() =>
            viewport.getActors().some((row) => !!row.representationUID)
          )
          .toBe(true);
        const center = viewport.canvasToWorld([128, 128]);
        const planes = [0, 1, 2].flatMap((axis) =>
          [-1, 1].map((sign) => {
            const origin: Types.Point3 = [...center];
            const normal: Types.Point3 = [0, 0, 0];
            origin[axis] += sign * 5;
            normal[axis] = -sign;
            return { origin, normal };
          })
        );
        const tool = new VolumeCroppingControlTool();
        tool.clippingPlanes = planes;
        tool.disjointSegmentation = true;
        const draw = async () => {
          await renderAndWait(element, viewport);
          const canvas = viewport.getCanvas();
          return [0.18, 0.5, 0.82].map((x) => {
            const [r, g, b] = canvas
              .getContext('2d')
              .getImageData(
                Math.floor(canvas.width * x),
                Math.floor(canvas.height / 2),
                1,
                1
              ).data;
            return r > g + 50 && r > b + 50
              ? 'mask'
              : g > 180 && b > 180
                ? 'image'
                : 'blank';
          });
        };
        const all = ['mask', 'mask', 'mask'];
        await expect.poll(draw).toEqual(all);
        tool._updateDisjointSegmentation(viewport, true);
        await expect.poll(draw).toEqual(['mask', 'image', 'mask']);
        const item = segmentation.get(segmentationId);
        item.display.setVisible(false);
        await expect.poll(draw).toEqual(['blank', 'image', 'blank']);
        item.display.setVisible(true);
        for (const plane of planes) plane.origin[2] += 1000;
        tool._updateDisjointSegmentation(viewport, true);
        await expect.poll(draw).toEqual(all);
        for (const plane of planes) plane.origin[2] -= 1000;
        tool._updateDisjointSegmentation(viewport, true);
        await expect.poll(draw).toEqual(['mask', 'image', 'mask']);
        tool._updateDisjointSegmentation(viewport, false);
        expect(await draw()).toEqual(all);
      } finally {
        h.cleanup();
      }
    }
  );
}
