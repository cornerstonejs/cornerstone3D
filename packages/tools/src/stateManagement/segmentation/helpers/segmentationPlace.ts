import { cache } from '@cornerstonejs/core';
import type { ScopePlace } from '../../../display/types';
import type { Segmentation } from '../../../types/SegmentationStateTypes';

/** Patient coordinates, image and phase of the data, from the labelmap if there
 * is one. */
export function segmentationPlace(segmentation: Segmentation): ScopePlace {
  return placeOf(segmentation, segmentation.representationData.Labelmap);
}

/** The same for the original data. A labelmap that was made from contours holds
 * the phases that were shown so far. It does not tell where the contours belong. */
export function sourcePlace(segmentation: Segmentation): ScopePlace {
  const { sourceRepresentation, representationData } = segmentation;
  return placeOf(
    segmentation,
    !sourceRepresentation || sourceRepresentation === 'Labelmap'
      ? representationData.Labelmap
      : undefined
  );
}

function placeOf(
  segmentation: Segmentation,
  map: Segmentation['representationData']['Labelmap']
): ScopePlace {
  const { Contour: contour, Surface: surface } =
    segmentation.representationData;
  const layer =
    map?.labelmaps?.[map.primaryLabelmapId] ??
    Object.values(map?.labelmaps ?? {})[0];
  const volumeId = layer?.volumeId ?? map?.volumeId;
  const volume = volumeId ? cache.getVolume(volumeId) : undefined;
  const imageId = layer?.imageIds?.[0] ?? map?.imageIds?.[0];
  const referencedImageId =
    layer?.referencedImageIds?.[0] ??
    map?.referencedImageIds?.[0] ??
    volume?.referencedImageIds?.[0] ??
    (imageId && cache.getImage(imageId)?.referencedImageId);
  const geometryId =
    contour?.geometryIds?.[0] ?? surface?.geometryIds?.values().next().value;
  const geometry = geometryId && cache.getGeometry(geometryId)?.data;
  return {
    volumeId:
      layer?.referencedVolumeId ??
      map?.referencedVolumeId ??
      volume?.referencedVolumeId,
    referencedImageId,
    FrameOfReferenceUID:
      volume?.metadata?.FrameOfReferenceUID ??
      contour?.FrameOfReferenceUID ??
      (geometry as { frameOfReferenceUID?: string })?.frameOfReferenceUID,
    ...segmentation.source,
  };
}
