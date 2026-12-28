import { cache, utilities, type Types } from '@cornerstonejs/core';
import { getAddOns, getPolySeg } from '../../config';
import {
  mountOf,
  mountedViews,
  mountedSurfaces,
  showsSurfacesAsDisplaySets,
} from '../../display/mounted';
import { SegmentationRepresentations } from '../../enums';
import { describe } from '../../display/evaluation';
import { scopeContext } from '../../display/scope';
import type { Segmentation } from '../../types/SegmentationStateTypes';
import type { SurfaceSegmentationData } from '../../types/SurfaceTypes';
import { isCurrent, onDetach, segmentationEntry, type Entry } from '../records';
import { shownContours } from './contourSource';
import { invalidateGeneratedLabelmaps } from './generatedLabelmaps';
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
  mounting: AbortController;
  data?: Surface;
  geometries?: Map<string, symbol>;
};

// One conversion per segmentation lifetime and source group. The slot itself
// is the revision token. An edit retires it even if no viewport is mounted.
const conversions = new WeakMap<Entry, Map<number | undefined, Conversion>>();

export function generatedSurfaceMount(id: string, geometryId: string) {
  const entry = segmentationEntry(id);
  const slots = conversions.get(entry);
  if (!slots) return;
  for (const [group, slot] of slots) {
    if (slot.geometries?.has(geometryId)) {
      return {
        group,
        signal: slot.mounting.signal,
        matchesPhase: (viewport: Types.IViewport) =>
          group === undefined ||
          inputsFor(entry.data() as Segmentation, viewport, true)?.group ===
            group,
      };
    }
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
    mask.sourceRepresentation,
  ];
  // Contour edits retire the slot through SEGMENTATION_DATA_MODIFIED.
  // A cached rasterization is never evidence about the source boundaries.
  // Contours of a 4D series give one surface for each phase.
  if (mask.sourceRepresentation === 'Contour') {
    const { phase, contours } = shownContours(
      segmentationEntry(mask.segmentationId),
      viewport
    );
    inputs.push(identity(mask.representationData.Contour), contours);
    return { inputs, group: phase };
  }
  inputs.push(map.primaryLabelmapId);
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
    // The converter falls back to (primary layer, segment index) when
    // there is no binding. Making that default explicit changes no voxels.
    if (
      binding.labelmapId === map.primaryLabelmapId &&
      binding.labelValue === Number(index)
    )
      continue;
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

/** Retires what was converted from the source: its surfaces, and its labelmap. */
export function invalidateGeneratedSurfaces(owner: Entry, group?: number) {
  invalidateGeneratedLabelmaps(owner);
  const slots = conversions.get(owner);
  if (!slots) return;
  const representations = (owner.data() as Segmentation).representationData;
  for (const [number, slot] of slots) {
    if (group !== undefined && number !== undefined && number !== group)
      continue;
    slots.delete(number);
    // Retire queued adds before the 3D provider can read evicted geometry.
    slot.mounting.abort();
    if (!slot.data) continue;
    if (representations.Surface === slot.data) delete representations.Surface;
    dispose(slot.geometries, representations.Surface);
  }
  if (!slots.size) conversions.delete(owner);
}

onDetach((entry) => invalidateGeneratedSurfaces(entry));

// Keep two recent phases for back-and-forth cine. A comparison pane may
// hold another phase indefinitely, and a 3D actor keeps its old mesh until
// the replacement mounts. Neither should be evicted by a different pane.
const idlePhaseLimit = 2;

function touchPhase(owner: Entry, group: number) {
  const slots = conversions.get(owner);
  // Maintain recency on both cache hits and asynchronous completions.
  const current = slots.get(group);
  slots.delete(group);
  slots.set(group, current);
  if (slots.size <= idlePhaseLimit) return;
  const mask = owner.data() as Segmentation;
  const showing = new Set<number>();
  for (const viewport of mountedViews()) {
    if (
      viewport.isDestroyed ||
      !mountOf(viewport)?.current.some(
        (item) =>
          item.segmentationId === mask.segmentationId &&
          item.type === SegmentationRepresentations.Surface
      )
    )
      continue;
    showing.add(inputsFor(mask, viewport, true)?.group);
    if (showsSurfacesAsDisplaySets(viewport)) {
      for (const mesh of mountedSurfaces(viewport, mask.segmentationId))
        showing.add(mesh.group);
    }
  }
  const idle: number[] = [];
  for (const [group, slot] of slots) {
    if (group === undefined || !slot.data || showing.has(group)) continue;
    idle.push(group);
  }
  for (let i = 0; i < idle.length - idlePhaseLimit; i++)
    invalidateGeneratedSurfaces(owner, idle[i]);
}

/** Independently supplied surfaces always belong to the application. */
export function usesGeneratedSurface(mask: Segmentation) {
  const { Surface, Labelmap, Contour } = mask.representationData;
  if (
    !(Contour && mask.sourceRepresentation === 'Contour') &&
    !(Labelmap && mask.sourceRepresentation === 'Labelmap')
  )
    return false;
  return (
    !Surface ||
    conversions.get(segmentationEntry(mask.segmentationId))?.get(undefined)
      ?.data === Surface
  );
}

export async function generatedSurfaceFor(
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
  const mount = mountOf(viewport);
  const rendering = mount?.current.some(
    (item) =>
      item.segmentationId === id &&
      item.type === SegmentationRepresentations.Surface
  );
  // Two panes can share the work, then change groups independently. Check
  // the requesting pane as well as the pane that started the conversion.
  const matches = () => {
    if (
      viewport.isDestroyed ||
      mount !== mountOf(viewport) ||
      !isCurrent(owner)
    )
      return false;
    const live = owner.data() as Segmentation;
    if (!usesGeneratedSurface(live)) return false;
    const now = inputsFor(live, viewport, true);
    return !!now && now.group === group && sameInputs(inputs, now.inputs);
  };
  // A converter may never settle. Each display request stops waiting as
  // soon as its pane or revision retires. Only the initiating pane owns
  // the converter's input, so a departing peer must not abort shared work.
  async function waitFor(slot: Conversion, initiator: boolean) {
    const signal = slot.mounting.signal;
    let release: () => void;
    const retired = new Promise<undefined>((resolve) => {
      release = () => resolve(undefined);
    });
    const leave = () => {
      if (
        initiator &&
        slot.pending &&
        conversions.get(owner)?.get(group) === slot
      ) {
        slot.requesterChanged = true;
        invalidateGeneratedSurfaces(owner, group);
      }
      release();
    };
    const check = () => {
      if (!matches()) return leave();
      if (rendering) {
        const row = describe(scopeContext(viewport), owner);
        if (
          !row.visible ||
          row.representation !== SegmentationRepresentations.Surface
        )
          leave();
      }
    };
    signal.addEventListener('abort', release);
    mount?.cleanup.add(leave);
    mount?.pending?.add(check);
    try {
      if (signal.aborted) release();
      return await Promise.race([slot.pending, retired]);
    } finally {
      signal.removeEventListener('abort', release);
      mount?.cleanup.delete(leave);
      mount?.pending?.delete(check);
    }
  }

  const previous = conversions.get(owner)?.get(group);
  if (previous && sameInputs(previous.inputs, inputs)) {
    if (previous.pending) {
      const data = await waitFor(previous, false);
      if (!matches()) return;
      if (previous.requesterChanged) {
        return generatedSurfaceFor(owner.data() as Segmentation, viewport);
      }
      return conversions.get(owner)?.get(group) === previous ? data : undefined;
    }
    if (
      previous.data &&
      [...previous.geometries].every(
        ([key, geometry]) =>
          geometry && identity(cache.getGeometry(key)) === geometry
      )
    ) {
      if (group !== undefined) touchPhase(owner, group);
      return previous.data;
    }
  }
  if (previous) invalidateGeneratedSurfaces(owner, group);
  const slots =
    conversions.get(owner) ?? new Map<number | undefined, Conversion>();
  conversions.set(owner, slots);
  const slot: Conversion = { inputs, mounting: new AbortController() };
  slots.set(group, slot);
  const current = () => slots.get(group) === slot && matches();

  async function convert() {
    try {
      const { sourceRepresentation, source } = owner.data() as Segmentation;
      const data = await converter.computeSurfaceData(id, {
        viewport,
        isCurrent: current,
        ...(sourceRepresentation === 'Contour' && {
          dimensionGroupNumber: group ?? source?.dimensionGroupNumber,
        }),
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
      } else {
        touchPhase(owner, group);
      }
      return data;
    } finally {
      slot.pending = undefined;
      if (!slot.data && slots.get(group) === slot) slots.delete(group);
    }
  }
  slot.pending = convert();
  return waitFor(slot, true);
}
