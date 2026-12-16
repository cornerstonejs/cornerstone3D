import {
  type Types,
  Enums,
  cache,
  type VolumeViewport3D,
} from '@cornerstonejs/core';
import { createLabelmapRepresentationUID } from '../labelmapRepresentationUID';
import type { LabelmapRenderPlanMountResult } from './types';

function isVolume3DViewport(
  viewport: Types.IViewport
): viewport is VolumeViewport3D {
  return viewport.type === Enums.ViewportType.VOLUME_3D;
}

/**
 * Mounts the labelmap volumes of a segmentation on a next 3D viewport as
 * overlay display sets, as the legacy 3D viewport adds them as volumes: each
 * with the blend mode of the labelmap and the representation UID on its
 * actor entry, so that the labelmap style finds and colours it.
 */
async function addLabelmapToVolume3DViewport(args: {
  blendMode: Enums.BlendModes;
  labelmapLayers: Array<{
    imageIds?: string[];
    labelmapId: string;
    volumeId?: string;
  }>;
  segmentationId: string;
  viewport: VolumeViewport3D;
  visibility: boolean;
}): Promise<LabelmapRenderPlanMountResult> {
  const { blendMode, labelmapLayers, segmentationId, viewport, visibility } =
    args;
  let firstActorEntry: Types.ActorEntry | undefined;

  for (const layer of labelmapLayers) {
    const volume = layer.volumeId ? cache.getVolume(layer.volumeId) : undefined;

    if (!volume) {
      continue;
    }

    const representationUID = createLabelmapRepresentationUID({
      segmentationId,
      referencedId: layer.labelmapId,
    });

    await viewport.addDisplaySet(representationUID, {
      role: 'overlay',
      volumeId: volume.volumeId,
      segmentationOverlay: {
        kind: 'segmentation',
        segmentationId,
        representationUID,
        labelmapId: layer.labelmapId,
      },
      appearance: { blendMode, visible: visibility },
    });

    firstActorEntry ||= viewport
      .getActors()
      .find((actorEntry) => actorEntry.representationUID === representationUID);
  }

  viewport.render();

  if (firstActorEntry) {
    return {
      uid: firstActorEntry.uid,
      actor: firstActorEntry.actor,
    };
  }
}

export { addLabelmapToVolume3DViewport, isVolume3DViewport };
