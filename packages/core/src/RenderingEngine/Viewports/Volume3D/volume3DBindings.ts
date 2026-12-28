import type { ActorEntry } from '../../../types';
import { isSegmentationOverlayData } from '../renderingFidelity';
import type {
  LoadedData,
  ViewportDataBinding,
} from '../ViewportArchitectureTypes';
import type {
  Volume3DDisplaySetAppearance,
  Volume3DMountOptions,
  Volume3DPayload,
  Volume3DRendering,
  Volume3DVolumePayload,
  Volume3DVolumeRendering,
} from './VolumeViewport3DTypes';

/** One display set that a 3D viewport shows: its data, its role and its actors. */
export type Volume3DBinding = ViewportDataBinding<Volume3DDisplaySetAppearance>;

/** The display sets that a 3D viewport shows, by their ids, in mount order. */
export type Volume3DBindings = ReadonlyMap<string, Volume3DBinding>;

/** A display set that shows a volume: its mounted binding, and the volume. */
export interface ShownVolume {
  displaySetId: string;
  binding: Volume3DBinding;
  volumeId: string;
}

/**
 * The display sets that show a volume, in mount order.
 *
 * @param bindings - The display sets that the viewport shows.
 * @param getBinding - The `getBinding` of the viewport, which a class of the
 *   application can override: its answer says which volume shows.
 */
export function readShownVolumes(
  bindings: Volume3DBindings,
  getBinding: (displaySetId: string) => Volume3DBinding | undefined
): ShownVolume[] {
  return Array.from(bindings.entries()).flatMap(([displaySetId, binding]) => {
    const volumeId = getVolumeRendering(getBinding(displaySetId))?.imageVolume
      .volumeId;

    return volumeId ? [{ displaySetId, binding, volumeId }] : [];
  });
}

/** The volumes with the source first, then the others in mount order. */
export function sourceFirst(volumes: ShownVolume[]): ShownVolume[] {
  return [
    ...volumes.filter(({ binding }) => binding.role === 'source'),
    ...volumes.filter(({ binding }) => binding.role !== 'source'),
  ];
}

/** The volume rendering of a binding, when it shows a volume. */
export function getVolumeRendering(
  binding: Volume3DBinding | undefined
): Volume3DVolumeRendering | undefined {
  const rendering = binding?.rendering as Volume3DRendering | undefined;

  return rendering?.renderMode === 'vtkVolume3d' ? rendering : undefined;
}

/** The volume that was loaded for a binding, undefined when it shows none. */
export function getVolumePayload(
  binding: Volume3DBinding | undefined
): LoadedData<Volume3DVolumePayload> | undefined {
  const data = binding?.data;

  return data && isVolume3DData(data) && data.renderMode === 'vtkVolume3d'
    ? data
    : undefined;
}

/**
 * Whether a binding shows a segmentation over the source, whose look and
 * whose place in the lists the segmentation owns.
 */
export function isSegmentationBinding(binding: Volume3DBinding): boolean {
  return isSegmentationOverlayData(binding.data, {
    renderMode: binding.rendering.renderMode,
    role: binding.role,
  });
}

/**
 * The ids of the volumes on display, each once, the source first. The
 * labelmap of a segmentation is left out unless `includeSegmentations` is
 * true.
 */
export function getShownVolumeIds(
  volumes: ShownVolume[],
  includeSegmentations?: boolean
): string[] {
  const volumeIds = sourceFirst(volumes)
    .filter(
      ({ binding }) => includeSegmentations || !isSegmentationBinding(binding)
    )
    .map(({ volumeId }) => volumeId);

  return Array.from(new Set(volumeIds));
}

/**
 * The options that mount again what a binding shows: its role now, its
 * volume, when it shows one, and the segmentation that it shows over the
 * source.
 */
export function getMountOptions(
  binding: Volume3DBinding,
  volumeId?: string
): Volume3DMountOptions {
  const { reference } = binding.data;

  return {
    role: binding.role,
    ...(volumeId && { volumeId }),
    ...(binding.role === 'overlay' &&
      reference?.kind === 'segmentation' && {
        segmentationOverlay: { ...reference },
      }),
  };
}

/**
 * The actor entries of a binding: one for a volume, with its volume id as the
 * `referencedId`, and those of the actors of a geometry.
 */
export function getActorEntries(binding: Volume3DBinding): ActorEntry[] {
  const { data, rendering } = binding;

  if (!isVolume3DData(data)) {
    return [];
  }

  if (!isVolume3DRendering(rendering)) {
    throw new Error(
      '[VolumeViewport3D] Binding render mode is not a supported 3D rendering'
    );
  }

  if (rendering.renderMode === 'vtkGeometry3d') {
    return rendering.actors;
  }

  if (data.renderMode !== 'vtkVolume3d') {
    return [];
  }

  const { reference, volumeId } = data;

  return [
    {
      actor: rendering.actor,
      referencedId: volumeId,
      uid: rendering.actorEntryUID,
      ...(reference?.kind === 'segmentation' &&
        reference.representationUID && {
          representationUID: reference.representationUID,
        }),
    },
  ];
}

/**
 * The frame of reference of what a binding shows. Undefined for data that is
 * neither a volume nor a geometry, which counts in the frame of the viewport.
 */
export function getBindingFrameOfReferenceUID(
  binding: Volume3DBinding | undefined
): string | undefined {
  return binding && isVolume3DData(binding.data)
    ? binding.getFrameOfReferenceUID()
    : undefined;
}

function isVolume3DData(data: LoadedData): data is LoadedData<Volume3DPayload> {
  if (typeof data !== 'object' || data === null) {
    return false;
  }

  const payload = data as Record<string, unknown>;

  return (
    (payload.type === 'image' && payload.renderMode === 'vtkVolume3d') ||
    (payload.type === 'geometry' && payload.renderMode === 'vtkGeometry3d')
  );
}

function isVolume3DRendering(rendering: {
  renderMode: string;
}): rendering is Volume3DRendering {
  return (
    rendering.renderMode === 'vtkVolume3d' ||
    rendering.renderMode === 'vtkGeometry3d'
  );
}
