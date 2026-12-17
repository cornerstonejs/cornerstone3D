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
  Types.SegmentMaskOptions & {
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

/** Interpolate one segment on its committed phase. A stale, empty, canceled
 * or refused result returns false. A preview stays separate until acceptance. */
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
  return segmentation.editSegmentMask(
    { segmentationId, segmentIndex },
    async ({ mask, signal, ...geometry }) => {
      registerInterpolationWorker();
      progress(0);
      try {
        const data = await getWebWorkerManager().executeTask<Uint8Array>(
          'interpolation',
          'interpolateLabelmap',
          { mask, geometry, configuration }
        );
        if (!signal.aborted) return data;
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
