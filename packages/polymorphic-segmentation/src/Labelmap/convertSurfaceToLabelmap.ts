import {
  cache,
  Enums,
  getWebWorkerManager,
  triggerEvent,
  eventTarget,
  type Types,
} from '@cornerstonejs/core';
import {
  Enums as ToolEnums,
  type Types as ToolTypes,
} from '@cornerstonejs/tools';
import { runPolySegTask } from '../utilities/runPolySegTask';
import type { Destination } from './referenceGrid';

export async function convertSurfaceToLabelmap(
  data: ToolTypes.SurfaceSegmentationData,
  segmentIndices: number[],
  destination: Destination
) {
  function report(progress: number, id?: number, error?: string) {
    triggerEvent(eventTarget, Enums.Events.WEB_WORKER_PROGRESS, {
      progress,
      type: ToolEnums.WorkerTypes.POLYSEG_SURFACE_TO_LABELMAP,
      ...(error && { id, error }),
    });
  }
  const segmentsInfo = new Map<
    number,
    Pick<Types.SurfaceData, 'points' | 'polys'>
  >();
  for (const [index, geometryId] of data.geometryIds) {
    if (!segmentIndices.includes(index)) continue;
    const surface = cache.getGeometry(geometryId)?.data as Types.ISurface;
    if (!surface?.points || !surface.polys) {
      report(100, index, 'Missing surface geometry ' + geometryId);
      continue;
    }
    segmentsInfo.set(index, { points: surface.points, polys: surface.polys });
  }
  if (!segmentsInfo.size)
    throw new Error('No surface geometry available to convert');
  return runPolySegTask(async () => {
    report(0);
    try {
      const output = await getWebWorkerManager().executeTask(
        'polySeg',
        'convertSurfacesToVolumeLabelmap',
        { ...destination, segmentsInfo },
        { callbacks: [report] }
      );
      report(100);
      return output;
    } catch (error) {
      report(100, undefined, String(error));
      throw error;
    }
  });
}
