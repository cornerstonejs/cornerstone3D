import {
  cache,
  getEnabledElementByViewportId,
  type Types,
} from '@cornerstonejs/core';
import type { PlanarViewport } from '@cornerstonejs/core';
import type {
  RepresentationsData,
  Segmentation,
} from '../../../types/SegmentationStateTypes';
import type {
  LabelmapSegmentationDataStack,
  LabelmapSegmentationDataVolume,
} from '../../../types/LabelmapTypes';
import getViewportLabelmapRenderMode from '../helpers/getViewportLabelmapRenderMode';
import { ensureLabelmapState } from './normalizeLabelmapSegmentationData';
import { getLabelmapForSegment } from './labelmapSegmentBindings';
import { getReferencedImageIdToCurrentImageIdMap } from './labelmapPrimaryLayerFields';
import { getShownLabelmapImageIds } from './shownLabelmap';

type GetSegmentation = (segmentationId: string) => Segmentation | undefined;

/**
 * The labelmap image of the layer of the active segment among the labelmap
 * images that a viewport shows (`getShownLabelmap`); undefined when that layer
 * has none there.
 */
function getActiveLayerImageId(
  segmentation: Segmentation | undefined,
  activeSegmentIndex: number | undefined,
  labelmapImageIds: string[]
): string | undefined {
  const map = segmentation?.representationData?.Labelmap;
  const layer =
    segmentation &&
    activeSegmentIndex &&
    (getLabelmapForSegment(segmentation, activeSegmentIndex) ??
      map?.labelmaps?.[map.primaryLabelmapId]);
  // Another layer may cover this image even when the selected one does not.
  if (!layer?.imageIds?.length) return labelmapImageIds[0];
  return labelmapImageIds.find((imageId) => layer.imageIds.includes(imageId));
}

/** Tells an application the labelmap images of an image and of a viewport. */
class LabelmapImageReferenceResolver {
  constructor(private readonly getSegmentation: GetSegmentation) {}

  getLabelmapImageIds(representationData: RepresentationsData) {
    const labelmapData = representationData.Labelmap;
    let labelmapImageIds;

    if (!labelmapData) {
      return;
    }

    if (labelmapData?.labelmaps) {
      const imageIds = Object.values(labelmapData.labelmaps).flatMap(
        (layer) => {
          if (layer.imageIds?.length) {
            return layer.imageIds;
          }

          if (layer.volumeId) {
            return (cache.getVolume(layer.volumeId) as Types.IImageVolume)
              ?.imageIds;
          }

          return [];
        }
      );

      return Array.from(new Set(imageIds.filter(Boolean)));
    }

    if ((labelmapData as LabelmapSegmentationDataStack).imageIds) {
      labelmapImageIds = (labelmapData as LabelmapSegmentationDataStack)
        .imageIds;
    } else if ((labelmapData as LabelmapSegmentationDataVolume).volumeId) {
      const volumeId = (labelmapData as LabelmapSegmentationDataVolume)
        .volumeId;

      const volume = cache.getVolume(volumeId) as Types.IImageVolume;
      labelmapImageIds = volume.imageIds;
    }

    return labelmapImageIds;
  }

  getLabelmapImageIdsForImageId(imageId: string, segmentationId: string) {
    const segmentation = this.getSegmentation(segmentationId);
    if (!segmentation?.representationData?.Labelmap) {
      return;
    }

    ensureLabelmapState(segmentation);
    return getReferencedImageIdToCurrentImageIdMap(segmentation).get(imageId);
  }

  /**
   * The labelmap images that a viewport shows (`getShownLabelmap`). Undefined
   * for a viewport that draws from a volume, or that has no image on display.
   */
  getCurrentLabelmapImageIdsForViewport(
    viewportId: string | Types.IViewport,
    segmentationId: string
  ): string[] | undefined {
    const viewport = getViewport(viewportId);

    if (
      !viewport ||
      getViewportLabelmapRenderMode(viewport) !== 'image' ||
      typeof (viewport as PlanarViewport).getCurrentImageId !== 'function'
    ) {
      return;
    }

    const segmentation = this.getSegmentation(segmentationId);

    if (!segmentation) {
      return;
    }

    ensureLabelmapState(segmentation);

    return getShownLabelmapImageIds(segmentation, viewport);
  }

  getCurrentLabelmapImageIdForViewport(
    viewportId: string | Types.IViewport,
    segmentationId: string
  ): string | undefined {
    const imageIds = this.getCurrentLabelmapImageIdsForViewport(
      viewportId,
      segmentationId
    );

    if (!imageIds?.length) {
      return;
    }

    const segmentation = this.getSegmentation(segmentationId);

    return getActiveLayerImageId(
      segmentation,
      segmentation?.activeSegmentIndex,
      imageIds
    );
  }

  getStackSegmentationImageIdsForViewport(
    viewportId: string | Types.IViewport,
    segmentationId: string
  ): string[] {
    const segmentation = this.getSegmentation(segmentationId);

    if (!segmentation) {
      return [];
    }

    const imageIds =
      (
        getViewport(viewportId) as PlanarViewport | undefined
      )?.getImageIds?.() ?? [];
    const imageIdMap = getReferencedImageIdToCurrentImageIdMap(segmentation);

    return imageIds.flatMap((imageId) => imageIdMap.get(imageId) ?? []);
  }
}

const getViewport = (viewportId: string | Types.IViewport) =>
  typeof viewportId === 'string'
    ? getEnabledElementByViewportId(viewportId)?.viewport
    : viewportId;

export default LabelmapImageReferenceResolver;
