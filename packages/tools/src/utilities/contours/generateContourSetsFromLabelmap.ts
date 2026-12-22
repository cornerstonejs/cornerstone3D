import {
  cache,
  getWebWorkerManager,
  utilities,
  type Types,
} from '@cornerstonejs/core';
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
import {
  labelmapFrameGroup,
  labelmapReferenceGroups,
} from '../../stateManagement/segmentation/labelmapModel/labelmapFrames';
import {
  forEachLabelmapImageReference,
  getReferencedImageIdForImageIndex,
} from '../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { registerComputeWorker } from '../registerComputeWorker';
import { volumePlanes } from './volumePlanes';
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
  return displayedReferences(ordered, layer, segmentation, viewport);
}

function displayedReferences(
  ordered: string[],
  layer: LabelmapLayer,
  segmentation: Segmentation,
  viewport?: Types.IViewport
) {
  const reference =
    viewport && getLabelmapReferenceVolume(viewport, segmentation, layer);
  return reference?.isDynamicVolume?.()
    ? displayedFrames(viewport, reference as Types.IDynamicImageVolume, ordered)
    : ordered;
}

type ContourOptions = {
  segmentation: Segmentation;
  viewport?: Types.IViewport;
  segmentIndices?: number[];
};

type Selection = ReturnType<typeof workerLabelmaps>[number];

function volumeSource(
  selection: Selection,
  volume: Types.IImageVolume,
  segmentation: Segmentation,
  viewport?: Types.IViewport
) {
  const phase = getDynamicLabelmapDimensionGroup(volume, viewport);
  if (!phase && isDynamicLabelmapVolume(volume)) return;
  const pixels = phase?.voxelManager ?? volume.voxelManager;
  const refs =
    phase?.referencedImageIds ??
    referencesForVolume(volume, selection.source, segmentation, viewport);
  const { dimensions, origin, spacing, direction } = volume;
  const scalarData = selection.volume(
    pixels.getCompleteScalarDataArray(),
    volume.imageData
  );
  return {
    refs,
    FrameOfReferenceUID: volume.metadata.FrameOfReferenceUID,
    pixels,
    planes: volumePlanes({
      scalarData: scalarData as Types.PixelDataTypedArray,
      dimensions,
      origin,
      spacing,
      direction,
    }),
  };
}

/** Uneven gaps have no single index-to-world matrix. Keep each committed
 * mask paired with its own plane and reference, in stored order. */
function planeSource(
  selection: Selection,
  segmentation: Segmentation,
  viewport?: Types.IViewport
) {
  const { source } = selection;
  const groups = labelmapReferenceGroups(source);
  let selected: Set<string> | undefined;
  if (groups) {
    const current = (
      viewport as Types.IViewport & { getCurrentImageId?(): string }
    )?.getCurrentImageId?.();
    const group =
      labelmapFrameGroup(source, current) ??
      utilities.getViewportDimensionGroup(viewport) ??
      groups.findIndex(Boolean) + 1;
    if (!groups[group - 1]) return;
    selected = new Set(groups[group - 1]);
  }

  const refs: string[] = [];
  let FrameOfReferenceUID: string;
  const planes = source.imageIds.flatMap((id, index) => {
    const ref = getReferencedImageIdForImageIndex(source, index);
    if (selected && !selected.has(ref)) return [];
    const image = cache.getImage(id);
    if (!image)
      throw new Error('Missing labelmap image for contour export: ' + id);
    const {
      imagePlaneModule: plane,
      dimensions,
      origin,
      direction,
      spacing,
    } = utilities.getImageDataMetadata(image);
    if (!refs.length) FrameOfReferenceUID = plane.frameOfReferenceUID;
    if (
      plane.usingDefaultValues ||
      plane.frameOfReferenceUID !== FrameOfReferenceUID ||
      plane.imagePositionPatient?.length !== 3 ||
      !origin.every(Number.isFinite) ||
      !direction.every(Number.isFinite) ||
      !Math.hypot(...direction.slice(6)) ||
      !spacing.every((n) => Number.isFinite(n) && n > 0)
    ) {
      throw new Error('Invalid labelmap plane for contour export: ' + id);
    }
    const stored = image.getPixelData();
    if (stored?.length !== dimensions[0] * dimensions[1])
      throw new Error('Incomplete labelmap image for contour export: ' + id);
    const scalarData = selection.slice(stored, id);
    refs.push(ref === id ? undefined : ref);
    return [{ scalarData, dimensions, origin, spacing, direction }];
  });
  return {
    refs: groups
      ? refs
      : displayedReferences(refs, source, segmentation, viewport),
    FrameOfReferenceUID,
    planes,
  };
}

/** Trace each segment on its own committed layer in the requested viewport.
 * An empty segment contributes no contours and never renumbers another ROI. */
export async function generateContourSetsFromLabelmap(options: ContourOptions) {
  const layers = await traceLayers(options, true);
  return layers.map((layer) => layer.set);
}

/** @internal Keep the exact source chosen before dispatching the worker.
 * A viewport can change phase while contouring is in progress. Only
 * export can use individual planes. Bidirectional measurements need a grid. */
export function generateContourLayers(options: ContourOptions) {
  return traceLayers(options, false);
}

async function traceLayers(
  {
    segmentation,
    viewport,
    segmentIndices = getSegmentOrder(segmentation),
  }: ContourOptions,
  allowPlanes: boolean
) {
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
        if (!volume && !(allowPlanes && source.imageIds?.length))
          throw new Error('Missing labelmap volume for ' + source.labelmapId);
        const data = volume
          ? volumeSource(selection, volume, segmentation, viewport)
          : planeSource(selection, segmentation, viewport);
        if (!data) return [];
        const { refs, FrameOfReferenceUID, planes } = data;
        const pixels = 'pixels' in data ? data.pixels : undefined;
        const contours = await getWebWorkerManager().executeTask<
          LayerContours[]
        >('compute', 'generateContourSetsFromLabelmapImages', {
          planes,
          indices,
        });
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
