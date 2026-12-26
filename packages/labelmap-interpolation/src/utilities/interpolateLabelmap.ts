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
import {
  isOwnWorkerRegistered,
  registerInterpolationWorker,
} from '../registerWorker';
import { cropToSegment, InvalidPartError } from './cropToSegment';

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

/** With these settings the filter works in the same way wherever the segment
 * lies. Any other one can name slices of the whole mask. */
const PLACELESS_SETTINGS = [
  'axis',
  'noHeuristicAlignment',
  'noUseDistanceTransform',
  'pipelinesBaseUrl',
];

const isPlaceless = (configuration: object = {}) =>
  Object.entries(configuration).every(
    ([name, value]) =>
      value === undefined ||
      value === false ||
      PLACELESS_SETTINGS.includes(name)
  );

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
        // The caller can change its settings while the task waits for the worker.
        // The part that is sent fits to the ones of this moment.
        const settings = configuration && { ...configuration };
        const whole = {
          mask,
          geometry: { dimensions, origin, spacing, direction },
        };
        // A worker of the application can count its voxels from the start of the
        // series. Ask now: a listener of the progress, or a getter of the settings,
        // can have registered one.
        const part =
          isOwnWorkerRegistered() && isPlaceless(settings)
            ? cropToSegment(whole)
            : undefined;
        const sent = part ?? whole;
        const result = await getWebWorkerManager().executeTask<Uint8Array>(
          'interpolation',
          'interpolateLabelmap',
          {
            mask: sent.mask,
            geometry: sent.geometry,
            configuration: settings,
          }
        );
        if (signal.aborted || !result) return;
        part?.paste(result);
        const filled = part ? mask : result;
        // The filter saw this segment alone and also fills its neighbors. A value
        // that is no mask stays, so that `modifySegment` refuses the answer.
        const occupied = otherSegments();
        for (let i = 0; i < occupied.length; i++)
          if (occupied[i] && filled[i] === 1) filled[i] = 0;
        return filled;
      } catch (error) {
        // As `modifySegment` does with the whole mask.
        if (error instanceof InvalidPartError) throw error;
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
