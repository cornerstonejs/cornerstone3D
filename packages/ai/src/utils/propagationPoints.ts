import {
  cache,
  utilities,
  type Types,
  type PlanarViewport,
} from '@cornerstonejs/core';
import { segmentation } from '@cornerstonejs/tools';

/** Sample the nearest nonempty slice on either side of the cursor. Only the
 * selected layer can tell us which stored value represents this segment. */
export function propagationPoints(
  viewport: Pick<
    PlanarViewport,
    'getImageIds' | 'getCurrentImageIdIndex' | 'getCurrentMode'
  >,
  mask: ReturnType<typeof segmentation.state.getSegmentation>,
  breadth: number,
  count: number
) {
  const segmentIndex = segmentation.segmentIndex.getActiveSegmentIndex(
    mask.segmentationId
  );
  if (!segmentIndex || count <= 0) return [];
  const label = segmentation.helpers.getLabelValueForSegment(
    mask,
    segmentIndex
  );
  const imageIds = viewport.getImageIds();
  const center = viewport.getCurrentImageIdIndex();
  const group =
    viewport.getCurrentMode?.() === 'stack'
      ? utilities.getImageDimensionGroup(imageIds, imageIds[center])
      : undefined;
  const points: Types.Point3[] = [];
  let seen = 0;
  for (const direction of [-1, 1]) {
    for (let offset = 1; offset <= breadth; offset++) {
      const imageId = imageIds[center + direction * offset];
      if (!imageId) break;
      if (
        group &&
        group !== utilities.getImageDimensionGroup(imageIds, imageId)
      )
        continue;
      const ids = segmentation.state.getLabelmapImageIdsForImageId(
        imageId,
        mask.segmentationId,
        segmentIndex
      );
      const before = seen;
      for (const id of ids ?? []) {
        const image = cache.getImage(id);
        image?.voxelManager?.forEach(({ value, pointIJK }) => {
          if (value !== label) return;
          // Reservoir sampling avoids sorting a point for every foreground pixel.
          const position =
            seen < count ? seen : Math.floor(Math.random() * (seen + 1));
          seen++;
          if (position < count)
            points[position] = utilities.imageToWorldCoords(id, [
              pointIJK[0] + 0.5,
              pointIJK[1] + 0.5,
            ]);
        });
      }
      if (seen > before) break;
    }
  }
  return points;
}
