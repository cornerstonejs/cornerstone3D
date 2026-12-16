import { cache, utilities, type Types } from '@cornerstonejs/core';
import { getAddOns, getPolySeg } from '../../config';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import type { SurfaceSegmentationData } from '../../types/SurfaceTypes';
import { isCurrent, onDetach, segmentationEntry, type Entry } from '../records';
import {
  getDynamicLabelmapDimensionGroup,
  isDynamicLabelmapVolume,
} from './labelmapModel/dynamicLabelmapVolume';
import {
  getLabelmaps,
  getOrCreateDynamicLabelmapVolume,
  getOrCreateLabelmapVolume,
} from './labelmapModel/labelmapLayerStore';

type Surface = SurfaceSegmentationData;
type Conversion = {
  inputs: unknown[];
  pending?: Promise<Surface | undefined>;
  requesterChanged?: boolean;
  data?: Surface;
  geometries?: Map<string, symbol>;
};

// One conversion per segmentation lifetime and source group. The slot itself
// is the revision token. An edit retires it even if no viewport is mounted.
const conversions = new WeakMap<Entry, Map<number | undefined, Conversion>>();

export function generatedSurfaceGroup(id: string, geometryId: string) {
  const slots = conversions.get(segmentationEntry(id));
  if (!slots) return;
  for (const [group, slot] of slots) {
    if (slot.geometries?.has(geometryId)) return group;
  }
}

// Keep the identity of cache entries without retaining evicted pixel or mesh buffers.
const identities = new WeakMap<object, symbol>();
function identity(value: object) {
  if (!value) return;
  let token = identities.get(value);
  if (!token) {
    token = Symbol();
    identities.set(value, token);
  }
  return token;
}

function inputsFor(
  mask: Segmentation,
  viewport: Types.IViewport,
  cachedOnly = false
) {
  const map = mask.representationData.Labelmap;
  const addon = getAddOns()?.polySeg;
  // Automatic conversions request every segment. Only the converter, source
  // layers, label bindings and sampled grid affect the mesh, never the camera,
  // display style, chosen segment or a preview.
  const inputs: unknown[] = [
    identity(addon),
    identity(addon?.computeSurfaceData),
    identity(map),
    map.primaryLabelmapId,
  ];
  let group: number | undefined;
  for (const layer of getLabelmaps(mask)) {
    // Checking a late reply must never bring an evicted source back.
    const id = layer.volumeId ?? layer.geometryVolumeId;
    const volume = cachedOnly
      ? id && cache.getVolume(id)
      : (getOrCreateDynamicLabelmapVolume(mask, layer) ??
        getOrCreateLabelmapVolume(layer));
    if (!volume?.imageData) return;
    const phase = getDynamicLabelmapDimensionGroup(volume, viewport);
    if (!phase && isDynamicLabelmapVolume(volume)) return;
    const number =
      phase?.dimensionGroupNumber ??
      utilities.getViewportDimensionGroup(viewport, volume);
    if (number !== undefined) {
      if (group !== undefined && group !== number) return;
      group = number;
    }
    inputs.push(
      layer.labelmapId,
      identity(volume),
      identity(phase?.voxelManager ?? volume.voxelManager),
      identity(volume.imageData),
      volume.metadata?.FrameOfReferenceUID,
      ...volume.dimensions,
      ...volume.origin,
      ...volume.spacing,
      ...volume.direction
    );
  }
  for (const [index, binding] of Object.entries(map.segmentBindings ?? {})) {
    inputs.push(index, binding.labelmapId, binding.labelValue);
  }
  return { group, inputs };
}

function sameInputs(a: unknown[], b: unknown[]) {
  return a.length === b.length && a.every((value, i) => value === b[i]);
}

function dispose(geometries: Map<string, symbol>, keep?: Surface) {
  const retained = new Set(keep?.geometryIds.values());
  for (const [id, geometry] of geometries) {
    if (
      geometry &&
      !retained.has(id) &&
      identity(cache.getGeometry(id)) === geometry
    )
      cache.removeGeometryLoadObject(id);
  }
}

export function invalidateGeneratedSurfaces(owner: Entry, group?: number) {
  const slots = conversions.get(owner);
  if (!slots) return;
  const representations = (owner.data() as Segmentation).representationData;
  for (const [number, slot] of slots) {
    if (group !== undefined && number !== undefined && number !== group)
      continue;
    slots.delete(number);
    if (!slot.data) continue;
    if (representations.Surface === slot.data) delete representations.Surface;
    dispose(slot.geometries, representations.Surface);
  }
  if (!slots.size) conversions.delete(owner);
}

onDetach((entry) => invalidateGeneratedSurfaces(entry));

/** Independently supplied surfaces always belong to the application. */
export function usesGeneratedSurface(mask: Segmentation) {
  const { Surface, Labelmap } = mask.representationData;
  if (!Labelmap || mask.sourceRepresentation !== 'Labelmap') return false;
  return (
    !Surface ||
    conversions.get(segmentationEntry(mask.segmentationId))?.get(undefined)
      ?.data === Surface
  );
}

export async function surfaceForLabelmap(
  mask: Segmentation,
  viewport: Types.IViewport
): Promise<Surface | undefined> {
  const id = mask.segmentationId;
  const owner = segmentationEntry(id);
  const converter = getPolySeg();
  if (
    !owner ||
    !converter ||
    viewport.isDestroyed ||
    !usesGeneratedSurface(mask)
  )
    return;
  const source = inputsFor(mask, viewport);
  if (!source) return;
  const { group, inputs } = source;
  // Two panes can share the work, then change groups independently. Check
  // the requesting pane as well as the pane that started the conversion.
  const matches = () => {
    if (viewport.isDestroyed || !isCurrent(owner)) return false;
    const live = owner.data() as Segmentation;
    if (!usesGeneratedSurface(live)) return false;
    const now = inputsFor(live, viewport, true);
    return !!now && now.group === group && sameInputs(inputs, now.inputs);
  };
  const previous = conversions.get(owner)?.get(group);
  if (previous && sameInputs(previous.inputs, inputs)) {
    if (previous.pending) {
      const data = await previous.pending;
      if (!matches()) return;
      if (previous.requesterChanged) {
        return surfaceForLabelmap(owner.data() as Segmentation, viewport);
      }
      return conversions.get(owner)?.get(group) === previous ? data : undefined;
    }
    if (
      previous.data &&
      [...previous.geometries].every(
        ([key, geometry]) =>
          geometry && identity(cache.getGeometry(key)) === geometry
      )
    )
      return previous.data;
  }
  if (previous) invalidateGeneratedSurfaces(owner, group);
  const slots =
    conversions.get(owner) ?? new Map<number | undefined, Conversion>();
  conversions.set(owner, slots);
  const slot: Conversion = { inputs };
  slots.set(group, slot);
  const current = () => slots.get(group) === slot && matches();

  async function convert() {
    try {
      const data = await converter.computeSurfaceData(id, {
        viewport,
        isCurrent: current,
      });
      const geometries = new Map(
        Array.from(
          data?.geometryIds.values() ?? [],
          (key) => [key, identity(cache.getGeometry(key))] as const
        )
      );
      const valid = current();
      if (!valid || [...geometries.values()].some((token) => !token)) {
        const live = segmentationEntry(id)?.data() as Segmentation;
        dispose(geometries, live?.representationData.Surface);
        // A peer may still need this group if the first pane closed or
        // switched groups. Never retry a retired revision or a failed job.
        slot.requesterChanged =
          !valid && slots.get(group) === slot && isCurrent(owner);
        return;
      }
      if (!data) return;
      slot.data = data;
      slot.geometries = geometries;
      // A phase-specific mesh must never masquerade as the shared surface.
      if (group === undefined) {
        (owner.data() as Segmentation).representationData.Surface = data;
      }
      return data;
    } finally {
      slot.pending = undefined;
      if (!slot.data && slots.get(group) === slot) slots.delete(group);
    }
  }
  slot.pending = convert();
  return slot.pending;
}
