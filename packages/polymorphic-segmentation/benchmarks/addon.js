import { cache, volumeLoader } from '@cornerstonejs/core';
import { annotation, segmentation } from '@cornerstonejs/tools';
import {
  computeSurfaceData,
  convertContourToSurface,
} from '@cornerstonejs/polymorphic-segmentation';

const frame = { FrameOfReferenceUID: 'polyseg-benchmark' };

// Each scenario has its own browser and cache. Construct inputs before the
// timer. Include the real add-on scan, segment crops, worker and cache writes.
export async function fromVolume(input, time, inspect) {
  const { data, iso, ...grid } = input;
  const volumeId = 'benchmark-volume';
  const segmentationId = 'benchmark-labels';
  volumeLoader.createLocalVolume(volumeId, {
    ...grid,
    metadata: frame,
    scalarData: data,
  });
  segmentation.addSegmentations([
    {
      segmentationId,
      source: frame,
      segments: Object.fromEntries(iso.map((i) => [i, {}])),
      representation: { type: 'Labelmap', data: { volumeId } },
    },
  ]);
  await time(
    'addon.computeSurfaceData',
    () => computeSurfaceData(segmentationId, { segmentIndices: iso }),
    {
      inspect: async ({ geometryIds }) => {
        try {
          if (geometryIds.size !== iso.length)
            throw new Error('Missing cached surface');
          const surfaces = iso.map(
            (i) => cache.getGeometry(geometryIds.get(i))?.data
          );
          if (
            surfaces.some(
              (s, i) =>
                !s ||
                s.segmentIndex !== iso[i] ||
                s.frameOfReferenceUID !== frame.FrameOfReferenceUID
            )
          ) {
            throw new Error(
              'Incorrect segment or frame after converting a labelmap'
            );
          }
          return await inspect(surfaces);
        } finally {
          for (const id of geometryIds.values())
            cache.removeGeometryLoadObject(id);
        }
      },
    }
  );
}

// Store the actual closed contours. Change one ring before requesting a
// surface so annotation lookup, flattening and task scheduling are included.
export function editableContours(original, changed, middle) {
  const segmentationId = 'benchmark-contours';
  segmentation.addSegmentations([
    {
      segmentationId,
      source: frame,
      segments: { 1: {} },
      representation: { type: 'Contour' },
    },
  ]);
  const { counts, points } = original;
  const line = (values, offset, count) =>
    Array.from({ length: count }, (_, j) => {
      const p = 3 * (offset + j);
      return [values[p], values[p + 1], values[p + 2]];
    });
  let offset = 0,
    edited;
  const annotations = Array.from(counts, (count, i) => {
    const polyline = line(points, offset, count);
    if (i === middle) edited = line(changed.points, offset, count);
    offset += count;
    return {
      annotationUID: 'ring-' + i,
      metadata: {
        ...frame,
        toolName: 'PlanarFreehandContourSegmentationTool',
        viewPlaneNormal: [0, 0, 1],
      },
      data: {
        segmentation: { segmentationId, segmentIndex: 1 },
        handles: { points: [] },
        contour: { closed: true, polyline },
      },
    };
  });
  const ids = annotation.state.addAnnotations(annotations);
  if (ids.length !== counts.length)
    throw new Error('Failed to register the contour set');
  const representation =
    segmentation.state.getSegmentation(segmentationId).representationData
      .Contour;
  const ring = annotation.state.getAnnotation(ids[middle]).data.contour;
  const saved = ring.polyline;
  return (move) => {
    ring.polyline = move ? edited : saved;
    return convertContourToSurface(representation, 1);
  };
}
