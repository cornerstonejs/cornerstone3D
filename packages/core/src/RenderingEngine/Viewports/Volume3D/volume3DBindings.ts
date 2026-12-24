import type { ActorEntry, IDynamicImageVolume } from '../../../types';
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

/**
 * The display sets that show a volume, with their volume ids: the source
 * first, then the others in mount order.
 */
export function getVolumeBindingsSourceFirst(
  bindings: Volume3DBindings
): Array<{
  displaySetId: string;
  binding: Volume3DBinding;
  volumeId: string;
}> {
  const entries = Array.from(bindings.entries()).flatMap(
    ([displaySetId, binding]) => {
      const volumeId = getVolumeRendering(binding)?.imageVolume.volumeId;

      return volumeId ? [{ displaySetId, binding, volumeId }] : [];
    }
  );

  return [
    ...entries.filter(({ binding }) => binding.role === 'source'),
    ...entries.filter(({ binding }) => binding.role !== 'source'),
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
 * The binding that shows the volume of this id, the first in mount order when
 * there are more.
 */
export function findVolumeBinding(
  bindings: Volume3DBindings,
  volumeId: string
): Volume3DBinding | undefined {
  return Array.from(bindings.values()).find(
    (binding) => getVolumeRendering(binding)?.imageVolume.volumeId === volumeId
  );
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
  bindings: Volume3DBindings,
  includeSegmentations?: boolean
): string[] {
  const volumeIds = getVolumeBindingsSourceFirst(bindings)
    .filter(
      ({ binding }) => includeSegmentations || !isSegmentationBinding(binding)
    )
    .map(({ volumeId }) => volumeId);

  return Array.from(new Set(volumeIds));
}

/**
 * The dynamic volume on display, of this id when one is given: the source
 * when it is dynamic, else the first overlay that is, as in a planar fusion.
 * The labelmap of a segmentation does not count.
 */
export function findDynamicVolume(
  bindings: Volume3DBindings,
  id?: string
): IDynamicImageVolume | undefined {
  return getVolumeBindingsSourceFirst(bindings)
    .filter(
      ({ binding, volumeId }) =>
        (!id || id === volumeId) && !isSegmentationBinding(binding)
    )
    .map(({ binding }) => getVolumeRendering(binding).imageVolume)
    .find((volume) => volume.isDynamicVolume?.()) as
    | IDynamicImageVolume
    | undefined;
}

/**
 * The options that mount again what a binding shows: its role now, its
 * volume, and the segmentation that it shows over the source.
 */
export function getMountOptions(
  binding: Volume3DBinding
): Volume3DMountOptions {
  const { reference } = binding.data;
  const volumeId = getVolumeRendering(binding)?.imageVolume.volumeId;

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
