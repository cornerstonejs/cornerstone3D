import type { Types } from '@cornerstonejs/core';

import type { SegmentationDataModifiedEventType } from '../../../types/EventTypes';
import { SegmentationRepresentations } from '../../../enums';
import { performVolumeLabelmapUpdate } from './performVolumeLabelmapUpdate';
import { performStackLabelmapUpdate } from './performStackLabelmapUpdate';
import type { DraftRegion } from '../../../display/draft';
import { invalidateDraftCut } from '../../../stateManagement/segmentation/helpers/labelmapCutRevision';
import { getSegmentation } from '../../../stateManagement/segmentation/getSegmentation';
import { getViewportsWithSegmentation } from '../../../stateManagement/segmentation/getViewportIdsWithSegmentation';
import getViewportLabelmapRenderMode from '../../../stateManagement/segmentation/helpers/getViewportLabelmapRenderMode';
import {
  triggerSegmentationRender,
  triggerSegmentationRenderForModified,
} from '../../../stateManagement/segmentation/SegmentationRenderingEngine';
import { canRenderVolumeViewportLabelmapAsImage } from '../../../stateManagement/segmentation/helpers/labelmapImageMapperSupport';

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
  for (const viewport of refreshLabelmapViewports(evt.detail))
    triggerSegmentationRender(viewport);
};

/**
 * Draws the marks of a stroke in progress on the next frame, in every pane that
 * shows the segmentation. They lie over the stored voxels, so this sends no
 * data event. A projection waits until the pointer rests, as after an edit.
 */
export function repaintLabelmap(
  segmentationId: string,
  changedLayers?: ReadonlySet<string>,
  region?: DraftRegion
): void {
  const segmentation = getSegmentation(segmentationId);
  if (!segmentation?.representationData.Labelmap) return;
  const cuts = refreshLabelmapViewports({
    segmentationId,
    voxelsUnchanged: true,
  });
  const { labelmaps } = segmentation.representationData.Labelmap;
  const layers = changedLayers
    ? Array.from(changedLayers, (id) => labelmaps?.[id])
    : Object.values(labelmaps ?? {});
  // A layer may have moved or been removed since the pointer event.
  if (!layers.length || layers.some((layer) => !layer)) {
    triggerSegmentationRenderForModified(segmentationId);
    return;
  }
  const drafts = new Map<Types.IViewport, 'draw' | 'skip'>();
  for (const viewport of cuts) {
    let action: ReturnType<typeof invalidateDraftCut> = 'skip';
    for (const layer of layers) {
      const next = invalidateDraftCut(viewport, layer, region);
      if (next !== 'skip') action = next;
      if (next === 'mount') break;
    }
    // Missing actors take the ordinary render path.
    if (action !== 'mount') drafts.set(viewport, action);
  }
  triggerSegmentationRenderForModified(segmentationId, drafts);
}

function refreshLabelmapViewports({
  segmentationId,
  modifiedSlicesToUse,
  voxelsUnchanged,
}: Pick<SegmentationDataModifiedEventType['detail'], 'segmentationId'> &
  Partial<SegmentationDataModifiedEventType['detail']>): Types.IViewport[] {
  const segmentation = getSegmentation(segmentationId);
  const { representationData } = segmentation;

  const viewports = getViewportsWithSegmentation(segmentationId);
  const volumeViewports: Types.IViewport[] = [];
  const stackViewports: Types.IViewport[] = [];
  const imageMapperViewports: Types.IViewport[] = [];

  viewports.forEach((viewport) => {
    if (canRenderVolumeViewportLabelmapAsImage(viewport, segmentation)) {
      imageMapperViewports.push(viewport);
      return;
    }

    const renderMode = getViewportLabelmapRenderMode(viewport);
    if (renderMode === 'volume') {
      volumeViewports.push(viewport);
    } else if (renderMode === 'image') {
      stackViewports.push(viewport);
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

  return imageMapperViewports;
}

export default onLabelmapSegmentationDataModified;
