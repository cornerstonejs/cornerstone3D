import { cache } from '@cornerstonejs/core';
import type { ScopePlace } from '../../../display/types';
import type { Segmentation } from '../../../types/SegmentationStateTypes';

/** Patient coordinates, image and phase of the original data, shared by scope and projection. */
export function segmentationPlace(segmentation: Segmentation): ScopePlace {
  const {
    Labelmap: map,
    Contour: contour,
    Surface: surface,
  } = segmentation.representationData;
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
