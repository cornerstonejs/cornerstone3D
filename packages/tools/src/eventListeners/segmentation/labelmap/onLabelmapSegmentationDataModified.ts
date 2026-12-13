import type { Types } from '@cornerstonejs/core';

import type { SegmentationDataModifiedEventType } from '../../../types/EventTypes';
import { SegmentationRepresentations } from '../../../enums';
import { performVolumeLabelmapUpdate } from './performVolumeLabelmapUpdate';
import { performStackLabelmapUpdate } from './performStackLabelmapUpdate';
import { getSegmentation } from '../../../stateManagement/segmentation/getSegmentation';
import { getViewportsWithSegmentation } from '../../../stateManagement/segmentation/getViewportIdsWithSegmentation';
import { getSegmentationRepresentations } from '../../../stateManagement/segmentation/getSegmentationRepresentation';
import getViewportLabelmapRenderMode from '../../../stateManagement/segmentation/helpers/getViewportLabelmapRenderMode';
import { triggerSegmentationRender } from '../../../stateManagement/segmentation/SegmentationRenderingEngine';
import {
  canRenderVolumeViewportLabelmapAsImage,
  shouldUseSliceRendering,
} from '../../../stateManagement/segmentation/helpers/labelmapImageMapperSupport';

/**
 * Segmentations that an edit changed while no volume viewport showed them. The
 * edit then never reached their labelmap volume, so the volume and its
 * reduced textures are stale, and the next mount must refresh them in full.
 */
const segmentationsWithStaleVolume = new Set<string>();

/** A callback function that is called when the segmentation data is modified which
 *  often is as a result of tool interactions e.g., scissors, eraser, etc.
 */
const onLabelmapSegmentationDataModified = function (
  evt: SegmentationDataModifiedEventType
): void {
  const { segmentationId, modifiedSlicesToUse, voxelsUnchanged } = evt.detail;

  const { representationData } = getSegmentation(segmentationId);

  const viewports = getViewportsWithSegmentation(segmentationId);
  const volumeViewports: Types.IViewport[] = [];
  const stackViewports: Types.IViewport[] = [];
  const imageMapperViewports: Types.IViewport[] = [];

  viewports.forEach((viewport) => {
    const labelmapRepresentation = getSegmentationRepresentations(viewport, {
      segmentationId,
      type: SegmentationRepresentations.Labelmap,
    })[0] as { config?: { useSliceRendering?: boolean } } | undefined;
    const useSliceRendering = shouldUseSliceRendering(
      getSegmentation(segmentationId),
      labelmapRepresentation?.config,
      viewport
    );
    const renderMode = getViewportLabelmapRenderMode(viewport, {
      useSliceRendering,
    });

    if (renderMode === 'volume') {
      volumeViewports.push(viewport);
      return;
    }

    if (renderMode === 'image') {
      if (
        useSliceRendering &&
        canRenderVolumeViewportLabelmapAsImage(
          viewport,
          getSegmentation(segmentationId)
        )
      ) {
        imageMapperViewports.push(viewport);
      } else {
        stackViewports.push(viewport);
      }
    }
  });

  const hasVolumeViewport = volumeViewports.length > 0;
  const hasStackViewport = stackViewports.length > 0;

  const hasBothStackAndVolume = hasVolumeViewport && hasStackViewport;

  if (!hasVolumeViewport && !voxelsUnchanged) {
    segmentationsWithStaleVolume.add(segmentationId);
  }

  if (hasVolumeViewport) {
    // A stale volume missed edits on unknown slices, so it refreshes in full.
    const volumeIsStale = segmentationsWithStaleVolume.delete(segmentationId);

    // For combined stack and volume scenarios in the rendering engine, updating only affected
    // slices is not ideal. Stack indices (e.g., 0 for just one image) don't
    // correspond to image indices in the volume. In this case, we update all slices.
    // However, for volume-only scenarios, we update only affected slices.
    performVolumeLabelmapUpdate({
      modifiedSlicesToUse:
        hasBothStackAndVolume || volumeIsStale ? [] : modifiedSlicesToUse,
      representationData,
      type: SegmentationRepresentations.Labelmap,
      voxelsUnchanged: Boolean(voxelsUnchanged) && !volumeIsStale,
    });
  }

  if (hasStackViewport) {
    performStackLabelmapUpdate({
      viewports: stackViewports,
      segmentationId,
    });
  }

  imageMapperViewports.forEach((viewport) => {
    triggerSegmentationRender(viewport);
  });
};

export default onLabelmapSegmentationDataModified;
