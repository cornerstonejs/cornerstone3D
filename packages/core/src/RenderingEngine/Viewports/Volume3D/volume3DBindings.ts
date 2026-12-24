import type { ActorEntry } from '../../../types';
import type {
  LoadedData,
  ViewportDataBinding,
} from '../ViewportArchitectureTypes';
import type {
  Volume3DDisplaySetAppearance,
  Volume3DPayload,
  Volume3DRendering,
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

export function getVolume3DPayload(
  binding: Volume3DBinding
): LoadedData<Volume3DPayload> | undefined {
  if (!isVolume3DData(binding.data)) {
    return;
  }

  return binding.data;
}

export function getVolume3DRendering(
  binding: Volume3DBinding
): Volume3DRendering {
  if (!isVolume3DRendering(binding.rendering)) {
    throw new Error(
      '[VolumeViewport3D] Binding render mode is not a supported 3D rendering'
    );
  }

  return binding.rendering;
}

export function getActorEntriesForRendering(
  rendering: Volume3DRendering,
  data: LoadedData<Volume3DPayload>
): ActorEntry[] {
  if (
    rendering.renderMode === 'vtkVolume3d' &&
    data.renderMode === 'vtkVolume3d'
  ) {
    const { reference } = data;

    return [
      {
        actor: rendering.actor,
        referencedId: data.volumeId,
        uid: rendering.actorEntryUID,
        ...(reference?.kind === 'segmentation' && reference.representationUID
          ? { representationUID: reference.representationUID }
          : {}),
      },
    ];
  }

  if (rendering.renderMode === 'vtkGeometry3d') {
    return rendering.actors;
  }

  return [];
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
