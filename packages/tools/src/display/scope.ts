import {
  cache,
  displaySetRegistry,
  metaData,
  utilities,
} from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { Annotation } from '../types/AnnotationTypes';
import type { Segmentation } from '../types/SegmentationStateTypes';
import { labelmapReferenceGroups } from '../stateManagement/segmentation/labelmapModel/labelmapFrames';
import { scopeFor, scopeResolver } from './settings';
import type {
  DisplayDecision,
  ScopeKind,
  ScopePlace,
  ScopeResolver,
} from './types';
import { allowed, refused } from './targets';

type Viewport = Types.IViewport;
type Place = ScopePlace & { syntheticFrame?: boolean };
type Source = Place & { descriptor?: Types.DisplaySetDescriptor };
export type ScopeContext = {
  viewport: Viewport;
  sources: Source[];
  reference: Types.ViewReference;
  group?: number;
  values: Map<string, ReturnType<ScopeResolver>[]>;
};

function descriptor(id: string) {
  return id && displaySetRegistry?.get?.(id);
}

function volumeFor(volumeId: string) {
  return volumeId ? cache.getVolume(volumeId) : undefined;
}

function isSegmentation(set: Types.DisplaySetDescriptor) {
  return (set?.reference as { kind?: string })?.kind === 'segmentation';
}

function imagePlane(imageId: string) {
  return imageId
    ? (metaData.get('imagePlaneModule', imageId) as {
        frameOfReferenceUID?: string;
      })
    : undefined;
}

function sourceIds(place: ScopePlace) {
  const ids = new Set<string>();
  for (const id of [place.referencedImageId, place.volumeId]) {
    if (id) {
      for (const name of displaySetRegistry?.findIds?.(id) ?? []) {
        if (!isSegmentation(descriptor(name))) ids.add(name);
      }
    }
  }
  // A saved ID may be from the previous session. Prefer the source images.
  const named = descriptor(place.displaySetId);
  if (named && !isSegmentation(named)) ids.add(place.displaySetId);
  return ids;
}

/** Compute pane facts once per list or render pass, never once per contour. */
export function scopeContext(viewport: Viewport): ScopeContext {
  const reference =
    viewport.getViewReference?.() ?? ({} as Types.ViewReference);
  // A geometry-only 3D pane acquires its frame from the first requested
  // surface. The empty pane's local placeholder is not an image frame.
  const frame =
    viewport.type === 'volume3d' && viewport.getCurrentMode?.() === 'empty'
      ? undefined
      : (viewport.getFrameOfReferenceUID?.() ?? reference.FrameOfReferenceUID);
  const sets = viewport.getDisplaySets?.() ?? [];
  const sources: Source[] = [];
  const localFrame =
    viewport.type === 'ecg' ||
    (viewport.type === 'wholeSlide' &&
      !viewport.getResolvedView?.()?.getFrameOfReferenceUID());
  for (const { displaySetId, options } of sets) {
    const set = descriptor(displaySetId);
    if (isSegmentation(set)) continue;
    const primary =
      reference.displaySetId === displaySetId ||
      (!reference.displaySetId && !sources.length);
    const volumeId =
      (options as { volumeId?: string })?.volumeId ??
      ((primary && reference.volumeId) || set?.volumeId);
    const volume = volumeFor(volumeId);
    const referencedImageId =
      ((primary && reference.referencedImageId) || set?.imageId) ??
      set?.imageIds?.[0];
    const plane = imagePlane(referencedImageId);
    const dimensionGroupNumber =
      viewport.type === 'video'
        ? undefined
        : ((volume?.isDynamicVolume?.()
            ? utilities.getViewportDimensionGroup(viewport, volume)
            : undefined) ??
          (primary ? reference.dimensionGroupNumber : undefined) ??
          utilities.getImageDimensionGroup(set?.imageIds, referencedImageId));
    sources.push({
      displaySetId,
      descriptor: set,
      volumeId,
      referencedImageId,
      dimensionGroupNumber,
      FrameOfReferenceUID:
        volume?.metadata?.FrameOfReferenceUID ??
        plane?.frameOfReferenceUID ??
        frame,
      syntheticFrame:
        localFrame ||
        ((!!plane || viewport.type === 'video') &&
          !plane?.frameOfReferenceUID &&
          !volume?.metadata?.FrameOfReferenceUID),
    });
  }
  if (!sources.length && (!sets.length || viewport.type === 'volume3d')) {
    sources.push({
      displaySetId: reference.displaySetId,
      referencedImageId: reference.referencedImageId,
      volumeId: reference.volumeId,
      dimensionGroupNumber:
        viewport.type === 'video' ? undefined : reference.dimensionGroupNumber,
      FrameOfReferenceUID: frame,
      syntheticFrame: localFrame,
    });
  }
  const group =
    viewport.type === 'video'
      ? undefined
      : (reference.dimensionGroupNumber ??
        (viewport.getViewState?.() as { dimensionGroupNumber?: number })
          ?.dimensionGroupNumber);
  return { viewport, sources, reference, group, values: new Map() };
}

function sameSource(item: ScopePlace, source: Source) {
  if (item.volumeId && source.volumeId === item.volumeId) return true;
  if (item.displaySetId && source.displaySetId === item.displaySetId)
    return true;
  if (item.referencedImageId) {
    if (source.referencedImageId === item.referencedImageId) return true;
    // Volume-only registrations have no frames in the display set index.
    const volume = volumeFor(source.volumeId);
    if (
      volume?.getImageURIIndex?.(
        utilities.imageIdToURI(item.referencedImageId)
      ) != null
    )
      return true;
  }
  if (item.displaySetId && source.displaySetId) return false;
  if (item.volumeId && source.volumeId) return false;
  if (item.referencedImageId && source.descriptor) return false;
  // A point without a source has no display set restriction. It does still
  // need a matching frame, even where the renderer supplies a local ID.
  return undefined;
}

function publicPlace(place: ScopePlace): ScopePlace {
  const {
    displaySetId,
    dimensionGroupNumber,
    referencedImageId,
    volumeId,
    FrameOfReferenceUID,
  } = place;
  return {
    displaySetId,
    dimensionGroupNumber,
    referencedImageId,
    volumeId,
    FrameOfReferenceUID,
  };
}

function matchesKey(
  context: ScopeContext,
  key: string,
  item: Place,
  source: Source,
  same: boolean,
  group?: number
) {
  if (key === 'displaySet') return same;
  if (key === 'dimensionGroup') {
    return (
      item.dimensionGroupNumber == null ||
      group == null ||
      item.dimensionGroupNumber === group
    );
  }
  const resolve = scopeResolver(key);
  if (!resolve) return false;
  const value = resolve(publicPlace(item));
  if (value === undefined) return true;
  let values = context.values.get(key);
  if (!values) {
    values = context.sources.map((s) => resolve(publicPlace(s)));
    context.values.set(key, values);
  }
  // A static fusion partner cannot stand in for the other series. Only
  // a pane where no source provides the key leaves the item unrestricted.
  return (
    values.every((v) => v === undefined) ||
    value === values[context.sources.indexOf(source)]
  );
}

export function matchPlace(
  context: ScopeContext,
  kind: ScopeKind,
  place: ScopePlace,
  keys = scopeFor(context.viewport, kind),
  maskGroups?: string[][]
): DisplayDecision {
  const { viewport, sources } = context;
  const ids = sourceIds(place);
  const plane =
    place.FrameOfReferenceUID && ids.size
      ? undefined
      : imagePlane(place.referencedImageId);
  const candidates = ids.size ? ids : [undefined];
  let frameMatches = false;
  for (const displaySetId of candidates) {
    const set = descriptor(displaySetId);
    const volumeId = place.volumeId ?? set?.volumeId;
    const volume = volumeFor(volumeId);
    // A display set ID can be reused on a later load. Its new contents
    // must not change a finding's recorded frame of reference.
    const frame =
      place.FrameOfReferenceUID ??
      volume?.metadata?.FrameOfReferenceUID ??
      plane?.frameOfReferenceUID;
    const item = {
      ...publicPlace(place),
      displaySetId,
      volumeId,
      FrameOfReferenceUID: frame,
      dimensionGroupNumber:
        viewport.type === 'video'
          ? undefined
          : (place.dimensionGroupNumber ??
            (kind === 'labelmap'
              ? undefined
              : utilities.getImageDimensionGroup(
                  set?.imageIds,
                  place.referencedImageId
                ))),
    };
    const own = sources.find((source) => sameSource(item, source));
    // The ungrouped CT in a fusion cannot make every PET group match.
    const group =
      own?.dimensionGroupNumber ??
      (volume?.isDynamicVolume?.()
        ? utilities.getViewportDimensionGroup(viewport, volume)
        : context.group);
    // A shared mask remains ungrouped even if it was created from a cine.
    // A per-phase mask exposes only the frame group this viewport would draw.
    if (maskGroups && item.dimensionGroupNumber == null) {
      const phase = group ?? maskGroups.findIndex(Boolean) + 1;
      item.dimensionGroupNumber = phase;
      item.referencedImageId = maskGroups[phase - 1]?.[0];
    }
    for (const source of sources) {
      const same = sameSource(item, source);
      const synthetic =
        source.syntheticFrame ||
        (plane &&
          !plane.frameOfReferenceUID &&
          !volume?.metadata?.FrameOfReferenceUID);
      if (synthetic && same === false) continue;
      if (
        !(synthetic && same) &&
        frame &&
        source.FrameOfReferenceUID &&
        frame !== source.FrameOfReferenceUID
      )
        continue;
      frameMatches = true;
      if (maskGroups && !item.referencedImageId) continue;
      if (
        keys.every((key) =>
          matchesKey(context, key, item, source, same !== false, group)
        )
      )
        return allowed;
    }
  }
  return refused(frameMatches ? 'scope' : 'frameOfReference');
}

/** A display scope may deliberately show another phase or series.
 * A contour operation never merges those sources, even when both are visible.
 * Eyes do not alter the geometry of a segment. */
export function atContourSource(
  context: ScopeContext,
  candidate: Annotation,
  origin?: Annotation
) {
  const place = candidate.metadata;
  if (!place) return false;
  if (origin) {
    const previous = origin.metadata;
    for (const key of [
      'FrameOfReferenceUID',
      'displaySetId',
      'dimensionGroupNumber',
    ] as const) {
      if (
        place[key] != null &&
        previous[key] != null &&
        place[key] !== previous[key]
      )
        return false;
    }
    if (
      !place.displaySetId &&
      !previous.displaySetId &&
      place.volumeId &&
      previous.volumeId &&
      place.volumeId !== previous.volumeId
    )
      return false;
  }
  const keys = scopeFor(context.viewport, 'contour');
  return matchPlace(
    context,
    'contour',
    place,
    keys.includes('displaySet') && keys.includes('dimensionGroup')
      ? keys
      : ['displaySet', 'dimensionGroup', ...keys]
  ).allowed;
}

export function matchAnnotation(context: ScopeContext, annotation: Annotation) {
  if (annotation.data?.isCanvasAnnotation) return allowed;
  return matchPlace(
    context,
    annotation.data?.segmentation ? 'contour' : 'measurement',
    annotation.metadata ?? {}
  );
}

export function segmentationPlace(segmentation: Segmentation): ScopePlace {
  const {
    Labelmap: map,
    Contour: contour,
    Surface: surface,
  } = segmentation.representationData;
  const layer =
    map?.labelmaps?.[map.primaryLabelmapId] ??
    Object.values(map?.labelmaps ?? {})[0];
  const volume = volumeFor(layer?.volumeId ?? map?.volumeId);
  const imageId = layer?.imageIds?.[0] ?? map?.imageIds?.[0];
  const referencedImageId =
    layer?.referencedImageIds?.[0] ??
    map?.referencedImageIds?.[0] ??
    volume?.referencedImageIds?.[0] ??
    (imageId && cache.getImage(imageId)?.referencedImageId);
  const geometryId =
    contour?.geometryIds?.[0] ?? surface?.geometryIds?.values().next().value;
  const geometry = geometryId && cache.getGeometry(geometryId)?.data;
  return {
    volumeId:
      layer?.referencedVolumeId ??
      map?.referencedVolumeId ??
      volume?.referencedVolumeId,
    referencedImageId,
    FrameOfReferenceUID:
      volume?.metadata?.FrameOfReferenceUID ??
      (geometry as { frameOfReferenceUID?: string })?.frameOfReferenceUID,
    ...segmentation.source,
  };
}

export function matchSegmentation(
  context: ScopeContext,
  segmentation: Segmentation,
  contour = false
) {
  const place = segmentationPlace(segmentation);
  // A contour collection can receive its first contour at a new phase.
  // Each individual contour is checked separately with its own reference.
  if (
    segmentation.sourceRepresentation
      ? segmentation.sourceRepresentation !== 'Labelmap'
      : contour || !segmentation.representationData.Labelmap
  ) {
    const frame = place.FrameOfReferenceUID;
    return !frame ||
      context.sources.some(
        (s) => !s.FrameOfReferenceUID || s.FrameOfReferenceUID === frame
      )
      ? allowed
      : refused('frameOfReference');
  }
  const keys = scopeFor(context.viewport, 'labelmap');
  const map = segmentation.representationData.Labelmap;
  const groups = labelmapReferenceGroups(
    map?.labelmaps?.[map.primaryLabelmapId]
  );
  return matchPlace(context, 'labelmap', place, keys, groups);
}
