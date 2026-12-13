import { cache, getWebWorkerManager, type Types } from '@cornerstonejs/core';
import { defaultSegmentColor } from '../../display/colors';
import { WorkerTypes } from '../../enums';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import type { LabelmapLayer } from '../../types/LabelmapTypes';
import {
  getOrCreateLabelmapVolume,
  getSegmentOrder,
} from '../../stateManagement/segmentation/labelmapModel';
import {
  getDynamicLabelmapDimensionGroup,
  isDynamicLabelmapVolume,
} from '../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { forEachLabelmapImageReference } from '../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { registerComputeWorker } from '../registerComputeWorker';
import { getLabelmapReferenceVolume } from '../segmentation/getReferenceVolumeForSegmentation';
import { workerLabelmaps } from '../segmentation/workerLabelmaps';
import {
  displayedFrames,
  triggerWorkerProgress,
} from '../segmentation/utilsForWorker';

type LayerContours = {
  segment: { segmentIndex: number };
  sliceContours: {
    sliceIndex: number;
    contours: { type: string; contourPoints: number[] }[];
    polyData: { points: Types.Point3[]; lines: { a: number; b: number }[] };
  }[];
};

/** A volume may have sorted the planes or grouped them by time.
 * Use each plane's own reference in the order sampled by the worker. */
function referencesForVolume(
  volume: Types.IImageVolume,
  layer: LabelmapLayer,
  segmentation: Segmentation,
  viewport?: Types.IViewport
) {
  const refs = new Map<string, string>();
  forEachLabelmapImageReference(layer, (ref, id) => {
    if (id !== ref) refs.set(id, ref);
  });
  const ordered = volume.imageIds.map(
    (id, i) =>
      refs.get(id) ??
      cache.getImage(id)?.referencedImageId ??
      volume.referencedImageIds?.[i]
  );
  const reference =
    viewport && getLabelmapReferenceVolume(viewport, segmentation, layer);
  return reference?.isDynamicVolume?.()
    ? displayedFrames(viewport, reference as Types.IDynamicImageVolume, ordered)
    : ordered;
}

/** Trace each segment on its own committed layer in the requested viewport.
 * An empty segment contributes no contours and never renumbers another ROI. */
type ContourOptions = {
  segmentation: Segmentation;
  viewport?: Types.IViewport;
  segmentIndices?: number[];
};

export async function generateContourSetsFromLabelmap(options: ContourOptions) {
  const layers = await generateContourLayers(options);
  return layers.map((layer) => layer.set);
}

/** @internal Keep the exact source chosen before dispatching the worker.
 * A viewport can change phase while contouring is in progress. */
export async function generateContourLayers({
  segmentation,
  viewport,
  segmentIndices = getSegmentOrder(segmentation),
}: ContourOptions) {
  const requested = segmentIndices.filter(
    (index) => index > 0 && segmentation.segments[index]
  );
  if (!requested.length) return [];
  const layers = workerLabelmaps(
    segmentation,
    requested,
    'individual',
    viewport
  );
  registerComputeWorker();
  triggerWorkerProgress(WorkerTypes.GENERATE_CONTOUR_SETS, 0);
  try {
    const results = await Promise.all(
      layers.map(async (selection) => {
        const { source, indices } = selection;
        const volume = getOrCreateLabelmapVolume(source);
        if (!volume)
          throw new Error('Missing labelmap volume for ' + source.labelmapId);
        const phase = getDynamicLabelmapDimensionGroup(volume, viewport);
        if (!phase && isDynamicLabelmapVolume(volume)) return [];
        const pixels = phase?.voxelManager ?? volume.voxelManager;
        const refs =
          phase?.referencedImageIds ??
          referencesForVolume(volume, source, segmentation, viewport);
        const { dimensions, origin, spacing, direction } = volume;
        const scalarData = selection.volume(
          pixels.getCompleteScalarDataArray(),
          volume.imageData
        );
        const contours = await getWebWorkerManager().executeTask<
          LayerContours[]
        >('compute', 'generateContourSetsFromLabelmapVolume', {
          segmentation: { scalarData, dimensions, origin, spacing, direction },
          indices,
        });
        const { FrameOfReferenceUID } = volume.metadata;
        return contours
          .filter((set) => set.sliceContours.length)
          .map(({ segment: { segmentIndex }, sliceContours }) => {
            const segment = segmentation.segments[segmentIndex];
            const set = {
              segmentIndex,
              label: segment.label,
              color: segment.color ?? defaultSegmentColor(segmentIndex),
              metadata: {
                FrameOfReferenceUID,
                referencedImageId: refs[sliceContours[0].sliceIndex],
              },
              sliceContours: sliceContours.map((slice) => ({
                ...slice,
                FrameNumber: slice.sliceIndex + 1,
                FrameOfReferenceUID,
                referencedImageId: refs[slice.sliceIndex],
              })),
            };
            return { set, volume, pixels };
          });
      })
    );
    const byIndex = new Map(
      results.flat().map((layer) => [layer.set.segmentIndex, layer])
    );
    return requested.map((index) => byIndex.get(index)).filter(Boolean);
  } finally {
    triggerWorkerProgress(WorkerTypes.GENERATE_CONTOUR_SETS, 100);
  }
}
