import {
  type Types,
  Enums,
  cache,
  type PlanarViewport,
} from '@cornerstonejs/core';
import { createLabelmapRepresentationUID } from '../labelmapRepresentationUID';
import type { LabelmapRenderPlanMountResult } from './types';
import { getViewportDrawing } from '../../../../internal/viewportDrawing';

type PlanarVolumeViewport = PlanarViewport;

function isPlanarVolumeViewport(
  viewport: Types.IViewport
): viewport is PlanarViewport {
  return viewport.type === Enums.ViewportType.PLANAR;
}

async function addLabelmapToPlanarVolumeViewport(args: {
  blendMode: Enums.BlendModes;
  slabThickness: number;
  labelmapLayers: Array<{
    imageIds?: string[];
    labelmapId: string;
    volumeId?: string;
  }>;
  segmentationId: string;
  viewport: PlanarVolumeViewport;
  visibility: boolean;
}): Promise<LabelmapRenderPlanMountResult> {
  const { blendMode, labelmapLayers, segmentationId, viewport, visibility } =
    args;
  if (getViewportDrawing(viewport) !== 'volume') {
    return;
  }

  const requestedOrientation = viewport.getViewState().orientation;
  // A slab-projected source (e.g. MIP) shows structures from the whole slab, so
  // the labelmap must project across the same slab or its labels will only
  // reflect the current slice and misalign with what the user sees.
  const { slabThickness } = args;
  const currentImageIdIndex = Math.max(
    0,
    viewport.getCurrentImageIdIndex?.() ?? 0
  );
  let firstActorEntry: Types.ActorEntry | undefined;

  for (const layer of labelmapLayers) {
    if (!layer.volumeId) {
      continue;
    }

    const volume = cache.getVolume(layer.volumeId);

    if (!volume) {
      throw new Error(
        `imageVolume with id: ${layer.volumeId} does not exist, you need to create/allocate the volume first`
      );
    }

    const representationUID = createLabelmapRepresentationUID({
      segmentationId,
      referencedId: layer.labelmapId,
    });
    await viewport.addDisplaySet(representationUID, {
      volumeId: layer.volumeId,
      segmentationOverlay: {
        kind: 'segmentation',
        segmentationId,
        representationUID,
        labelmapId: layer.labelmapId,
      },
      orientation: requestedOrientation,
      role: 'overlay',
      initialImageIdIndex: Math.min(
        currentImageIdIndex,
        Math.max(volume.imageIds.length - 1, 0)
      ),
      appearance: {
        blendMode,
        visible: visibility,
        ...(slabThickness > 0 ? { slabThickness } : {}),
      },
    });

    firstActorEntry ||= viewport
      .getActors?.()
      .find((actorEntry) => actorEntry.representationUID === representationUID);
  }

  viewport.render?.();

  if (firstActorEntry) {
    return {
      uid: firstActorEntry.uid,
      actor: firstActorEntry.actor,
    };
  }
}

export {
  addLabelmapToPlanarVolumeViewport,
  isPlanarVolumeViewport,
  type PlanarVolumeViewport,
};
