import { expect, test } from 'vitest';
import { getEnabledElement } from '@cornerstonejs/core';
import {
  LivewireContourTool,
  PlanarFreehandROITool,
  SplineROITool,
} from '@cornerstonejs/tools';
import { createPlanarViewport } from './harness';

test('ROI tools recalculate solid and cutout areas, with boundary and voxel statistics on Freehand', async () => {
  const pane = await createPlanarViewport({
    stack: { rows: 10, columns: 13, barStart: 2, barWidth: 2, sliceCount: 1 },
  });
  try {
    const { viewport, element, renderingEngine } = pane;
    const enabled = getEnabledElement(element);
    const id = viewport.getCurrentImageId();
    const target = 'imageId:' + id;
    const rect = (left: number, top: number, right: number, bottom: number) => [
      [left, top, 0],
      [right, top, 0],
      [right, bottom, 0],
      [left, bottom, 0],
    ];
    const cutouts = [
      { polyline: rect(1.5, 1.5, 3.5, 3.5) },
      { polyline: rect(6.5, 4.5, 9.5, 7.5).reverse() },
    ];
    for (const tool of [
      new LivewireContourTool(),
      new SplineROITool(),
      new PlanarFreehandROITool(),
    ]) {
      for (const count of [0, 1, 2]) {
        const item = {
          metadata: { referencedImageId: id, viewPlaneNormal: [0, 0, 1] },
          data: {
            contour: {
              polyline: rect(0.5, 0.5, 11.5, 8.5),
              closed: true,
              holes: cutouts.slice(0, count),
            },
            cachedStats: { [target]: { area: -1 } },
          },
        };
        const freehand = tool instanceof PlanarFreehandROITool;
        const result = freehand
          ? tool['_calculateCachedStats'](
              item,
              viewport,
              renderingEngine,
              enabled
            )
          : tool['_calculateCachedStats'](item as never, element);
        const stats = result[target];
        const area = [88, 84, 75][count];
        expect(stats.area, tool.getToolName()).toBeCloseTo(area, 3);
        if (freehand) {
          expect(stats.perimeter).toBeCloseTo([38, 46, 58][count]);
          // Only the first hole cuts the two bright columns.
          expect(stats.mean).toBeCloseTo(
            10 + ((255 - 10) * (count ? 12 : 16)) / area
          );
          expect(stats.max).toBe(255);
        } else {
          expect(stats.perimeter).toBeUndefined();
          expect(stats.mean).toBeUndefined();
        }
      }
    }
  } finally {
    pane.cleanup();
  }
});
