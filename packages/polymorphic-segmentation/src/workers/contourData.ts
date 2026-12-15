import type { Types } from '@cornerstonejs/core';
import { transfer } from 'comlink';

type Outline<R> = {
  polyline: R;
  referencedImageId?: string;
  holesPolyline?: R[];
};

type Points = Types.Point3[];
export type Contour = Outline<Points | Float64Array>;

// Structured clone otherwise serializes a JS array for every vertex.
// Snapshot just the geometry and image reference used by the slice filler.
// All rings share one *private* buffer. Never detach annotation coordinates.
export function contourTask<
  T extends {
    annotationUIDsInSegmentMap: Map<number, Outline<Points>[]>;
  },
>(args: T) {
  const { annotationUIDsInSegmentMap: source, ...grid } = args;
  let count = 0;
  for (const contours of source.values()) {
    for (const { polyline, holesPolyline } of contours) {
      if (!polyline) continue;
      count += polyline.length;
      if (holesPolyline?.length) {
        for (const hole of holesPolyline) count += hole.length;
      }
    }
  }
  const coordinates = new Float64Array(3 * count);
  let cursor = 0;
  function pack(ring: Points) {
    const start = cursor;
    for (const p of ring) {
      coordinates[cursor++] = p[0];
      coordinates[cursor++] = p[1];
      coordinates[cursor++] = p[2];
    }
    return coordinates.subarray(start, cursor);
  }

  const packed = new Map<number, Contour[]>();
  for (const [segmentIndex, contours] of source) {
    const group: Contour[] = [];
    for (const { polyline, referencedImageId, holesPolyline } of contours) {
      if (!polyline) continue;
      group.push({
        polyline: pack(polyline),
        referencedImageId,
        holesPolyline: holesPolyline?.length
          ? holesPolyline.map(pack)
          : undefined,
      });
    }
    packed.set(segmentIndex, group);
  }
  return transfer({ ...grid, annotationUIDsInSegmentMap: packed }, [
    coordinates.buffer,
  ]);
}

// Worker callers can also supply regular nested points. Only expand the
// current ring so peak temporary memory is independent of the slice count.
export function readRing(ring: Points | Float64Array): Points {
  if (Array.isArray(ring)) return ring;
  const points = new Array<Types.Point3>(ring.length / 3);
  for (let i = 0; i < ring.length; i += 3) {
    points[i / 3] = [ring[i], ring[i + 1], ring[i + 2]];
  }
  return points;
}
