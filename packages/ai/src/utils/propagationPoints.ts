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
    'getViewReference' | 'getCurrentImageIdIndex' | 'getNumberOfSlices'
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
  // Camera order can be reversed, and a phase can contain only a subset
  // of the registered images. Ask the viewport for each actual destination.
  const center = viewport.getCurrentImageIdIndex();
  const group = viewport.getViewReference().dimensionGroupNumber;
  const length = viewport.getNumberOfSlices();
  const points: Types.Point3[] = [];
  let seen = 0;
  for (const direction of [-1, 1]) {
    for (let offset = 1; offset <= breadth; offset++) {
      const sliceIndex = center + direction * offset;
      if (sliceIndex < 0 || sliceIndex >= length) break;
      const next = viewport.getViewReference({ sliceIndex });
      const imageId = next?.referencedImageId;
      if (!imageId || group !== next.dimensionGroupNumber) continue;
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
