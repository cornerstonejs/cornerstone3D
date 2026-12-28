import { cache, type PlanarViewport, type Types } from '@cornerstonejs/core';
import type { Annotation } from '../../types/AnnotationTypes';
import type { ContourSegmentationAnnotation } from '../../types/ContourSegmentationAnnotation';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import { contourPhaseReader } from '../../utilities/contourSegmentation/contourPhases';
import {
  imageGrid,
  regionContours,
} from '../../utilities/contourSegmentation/regionContours';
import { annotationEntry, getEntry, type Entry } from '../records';

type Regions = { revisions: string; byGrid: Map<string, Set<string>> };

const regionsOf = new WeakMap<Entry, Regions>();

/**
 * Whether a contour of a segment encloses a region, as the conversions to a
 * labelmap and to a surface decide it (`regionContours`). An open contour does
 * so only if it is a piece of a segment that Cornerstone 5.x wrote at the
 * border of an image. The answer holds until a contour of the segment changes.
 */
export function enclosesRegion(
  annotation: ContourSegmentationAnnotation,
  viewport?: Types.IViewport
): boolean {
  const { contour, segmentation } = annotation.data;
  if (contour.closed !== false) return true;
  // The open line of a cut is no contour of the segment.
  if (!annotationEntry(annotation.annotationUID)) return false;
  const segment = getEntry(segmentation);
  if (!segment) return false;

  const revisions = `${segment.revision}|${segment.parent.revision}`;
  let known = regionsOf.get(segment);
  if (known?.revisions !== revisions) {
    known = { revisions, byGrid: new Map() };
    regionsOf.set(segment, known);
  }
  // A contour that names no image can only come from what the viewport shows.
  const shown = annotation.metadata.referencedImageId
    ? undefined
    : shownGrid(segment.parent, viewport);
  const key = shown?.id ?? '';
  if (!known.byGrid.has(key)) known.byGrid.set(key, read(segment, shown?.grid));
  return known.byGrid.get(key).has(annotation.annotationUID);
}

function read(segment: Entry, grid?: ReturnType<typeof imageGrid>) {
  const { representationData } = segment.parent.data() as Segmentation;
  const uids = representationData.Contour?.annotationUIDsMap?.get(
    segment.target.segmentIndex
  );
  const phaseOf = contourPhaseReader();
  const contours = [...(uids ?? [])].flatMap((annotationUID) => {
    const item = annotationEntry(annotationUID)?.data() as Annotation;
    const contour = item?.data.contour;
    return contour && contour.closed === false
      ? {
          annotationUID,
          polyline: contour.polyline,
          isClosed: false,
          referencedImageId: item.metadata.referencedImageId,
          dimensionGroupNumber: phaseOf(item.metadata),
        }
      : [];
  });
  return new Set(
    regionContours(contours, grid ? [grid] : []).map((c) => c.annotationUID)
  );
}

/** The voxels that a viewport draws, or the first image that an RTSTRUCT names.
 * 5.x wrote contours on the images of the mask only. */
function shownGrid(owner: Entry, viewport?: Types.IViewport) {
  const { getVolumeId, getCurrentImageId } = (viewport ??
    {}) as Partial<PlanarViewport>;
  const volumeId = getVolumeId?.call(viewport);
  const volume = volumeId && cache.getVolume(volumeId);
  if (volume) return { id: volumeId, grid: volume };
  const { Contour } = (owner.data() as Segmentation).representationData;
  const id =
    getCurrentImageId?.call(viewport) ?? Contour?.referencedImageIds?.[0];
  return id && { id, grid: imageGrid(id) };
}
