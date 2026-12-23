import {
  getWebWorkerManager,
  eventTarget,
  Enums,
  triggerEvent,
  utilities,
} from '@cornerstonejs/core';
import {
  segmentation,
  Enums as ToolEnums,
  type Types,
} from '@cornerstonejs/tools';
import { registerInterpolationWorker } from '../registerWorker';

type InterpolationOptions = Types.SegmentTarget &
  Types.ModifySegmentOptions & {
    configuration?: {
      axis?: number;
      noHeuristicAlignment?: boolean;
      noUseDistanceTransform?: boolean;
      useCustomSlicePositions?: boolean;
      /** Optional location of the ITK pipeline assets for offline viewers. */
      pipelinesBaseUrl?: string;
    };
  };

function progress(value: number) {
  triggerEvent(eventTarget, Enums.Events.WEB_WORKER_PROGRESS, {
    progress: value,
    type: ToolEnums.WorkerTypes.INTERPOLATE_LABELMAP,
  });
}

/**
 * Interpolate one segment on its committed phase. The result only fills empty
 * voxels: a segment that lies between the drawn slices keeps its shape, as the
 * filter keeps every other label of its input. A stale, empty, canceled or
 * refused result returns false, and so do images that are no regular grid. A
 * preview stays separate until acceptance.
 */
export default function interpolateLabelmap({
  segmentationId,
  segmentIndex,
  configuration,
  ...options
}: InterpolationOptions): Promise<boolean> {
  if (configuration && 'preview' in configuration) {
    throw new Error(
      'Move preview beside segmentIndex and supply a viewport to preview interpolation'
    );
  }
  const target = segmentation.get(segmentationId)?.segment(segmentIndex);
  if (!target) return Promise.resolve(false);
  return segmentation.modifySegment(
    target,
    'add',
    async (
      { mask, signal, dimensions, origin, spacing, direction },
      otherSegments
    ) => {
      if (!spacing) {
        utilities.logger.labelmapInterpolationLog.warn(
          'Interpolation needs images that are one regular grid'
        );
        return;
      }
      registerInterpolationWorker();
      progress(0);
      try {
        const filled = await getWebWorkerManager().executeTask<Uint8Array>(
          'interpolation',
          'interpolateLabelmap',
          {
            mask,
            geometry: { dimensions, origin, spacing, direction },
            configuration,
          }
        );
        if (signal.aborted || !filled) return;
        // The filter saw this segment alone and also fills its neighbors.
        const occupied = otherSegments();
        for (let i = 0; i < occupied.length; i++)
          if (occupied[i]) filled[i] = 0;
        return filled;
      } catch (error) {
        utilities.logger.labelmapInterpolationLog.warn(
          'Could not interpolate the segment',
          error
        );
      } finally {
        progress(100);
      }
    },
    options
  );
}
