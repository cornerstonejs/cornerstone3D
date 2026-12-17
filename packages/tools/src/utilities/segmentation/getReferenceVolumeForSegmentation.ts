import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';
import { resolveLabelmapForSegment } from '../../stateManagement/segmentation/labelmapModel';
import { getOrCreateRegularImageVolume } from '../../internal/imageVolume';
import { cache, type Types } from '@cornerstonejs/core';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import type { LabelmapLayer } from '../../types/LabelmapTypes';
import { scopeContext } from '../../display/scope';
import { getReferencedImageIdForImageIndex } from '../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';

/** A shared 3D mask may have been drawn on the first group of a 4D
 * source. Keep that geometry but sample the source shown in this pane.
 * In fusion, the first actor with matching dimensions can be another modality. */
export function getLabelmapReferenceVolume(
  viewport: Types.IViewport | undefined,
  segmentation: Segmentation,
  layer: LabelmapLayer
): Types.IImageVolume | undefined {
  const volumeId =
    layer.referencedVolumeId ??
    segmentation.source?.volumeId ??
    (layer.volumeId && cache.getVolume(layer.volumeId)?.referencedVolumeId);
  const volume = volumeId && cache.getVolume(volumeId);
  if (volume) return volume;
  if (!viewport) return;
  const { displaySetId } = segmentation.source ?? {};
  const imageId =
    segmentation.source?.referencedImageId ??
    getReferencedImageIdForImageIndex(layer, 0);
  const { sources } = scopeContext(viewport);
  const source =
    (displaySetId &&
      sources.find((item) => item.displaySetId === displaySetId)) ||
    (imageId &&
      sources.find(
        (item) =>
          item.volumeId &&
          cache.getVolume(item.volumeId)?.getImageIdIndex(imageId) != null
      ));
  return source?.volumeId ? cache.getVolume(source.volumeId) : undefined;
}

/** Find the source volume of a labelmap. A viewport disambiguates
 * volumes loaded from the same images, e.g. a derived 3D volume and
 * the 4D acquisition displayed in the pane. */
export function getReferenceVolumeForSegmentation(
  segmentationId: string,
  {
    viewport,
    segmentIndex,
  }: { viewport?: Types.IViewport; segmentIndex?: number } = {}
): Types.IImageVolume | undefined {
  const segmentation = getSegmentation(segmentationId);
  const data = segmentation?.representationData.Labelmap;
  if (!data) return;
  const layer = resolveLabelmapForSegment(segmentation, segmentIndex);
  const existing =
    layer && getLabelmapReferenceVolume(viewport, segmentation, layer);
  if (existing) return existing;
  const volumeId = layer?.volumeId ?? data.volumeId;
  const volume = volumeId && cache.getVolume(volumeId);
  const imageIds = layer?.imageIds ?? data.imageIds ?? volume?.imageIds;
  const refs =
    layer?.referencedImageIds ??
    data.referencedImageIds ??
    volume?.referencedImageIds ??
    imageIds?.map((id) => cache.getImage(id)?.referencedImageId);
  if (!refs?.length || !refs.every(Boolean)) return;
  return (
    cache.getVolumeContainingImageId(refs[0])?.volume ??
    getOrCreateRegularImageVolume(refs)
  );
}
