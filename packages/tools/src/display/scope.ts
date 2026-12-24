import {
  segmentationPlace,
  sourcePlace,
} from '../stateManagement/segmentation/helpers/segmentationPlace';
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
import { scopeFor, whereFor } from './settings';
import { hasNoDisplaySet } from '../internal/viewportDrawing';
import { reportScopeError, scopeResolver } from './scopeRules';
import type {
  DisplayDecision,
  ScopeKind,
  ScopePlace,
  ScopeResolver,
  SourceRules,
  FindingKind,
} from './types';
import { allowed, refused } from '../stateManagement/records';

type Viewport = Types.IViewport;
type Place = ScopePlace & { syntheticFrame?: boolean };
type Source = Place & { descriptor?: Types.DisplaySetDescriptor };
export type ScopeContext = {
  viewport: Viewport;
  sources: Source[];
  reference: Types.ViewReference;
  group?: number;
  values: Map<string, Map<string, ReturnType<ScopeResolver>>>;
  rules?: Map<SourceRules, [string, unknown][]>;
  places?: Partial<
    Record<
      ScopeKind,
      Map<
        string,
        { place: ScopePlace; collectionId?: string; result: DisplayDecision }
      >
    >
  >;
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
        imagePositionPatient?: Types.Point3;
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

/**
 * The phase of a 4D layer that is drawn from its images: the one that the view
 * state names, else the first one, as core draws it.
 */
function phaseOfImageLayer(
  viewport: Viewport,
  imageIds: string[] | undefined
): number | undefined {
  const phaseOf = (id: string) =>
    utilities.getImageDimensionGroup(imageIds, id);
  const named = (
    viewport.getViewState?.() as { dimensionGroupNumber?: number } | undefined
  )?.dimensionGroupNumber;

  if (!phaseOf(imageIds?.[0])) return;
  return named && imageIds.some((id) => phaseOf(id) === named) ? named : 1;
}

/** Compute pane facts once per list or render pass, never once per contour. */
export function scopeContext(viewport: Viewport): ScopeContext {
  const reference =
    viewport.getViewReference?.() ?? ({} as Types.ViewReference);
  // A geometry-only 3D pane acquires its frame from the first requested
  // surface. The empty pane's local placeholder is not an image frame.
  const frame =
    viewport.type === 'volume3d' && hasNoDisplaySet(viewport)
      ? undefined
      : (viewport.getFrameOfReferenceUID?.() ?? reference.FrameOfReferenceUID);
  const sets = viewport.getDisplaySets?.({ includeSegmentations: false }) ?? [];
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
          (primary
            ? (reference.dimensionGroupNumber ??
              utilities.getImageDimensionGroup(
                set?.imageIds,
                referencedImageId
              ))
            : phaseOfImageLayer(viewport, set?.imageIds)));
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

/**
 * Whether a finding and the image on display are known to be of two phases
 * although their numbers are not. The phases of a stack are numbered once the
 * headers of all its images are there, and two of its images at one position
 * cannot be the same phase.
 */
function isOnOtherPhase(item: Place, source: Source, same?: boolean) {
  const [drawn, shown] = [item.referencedImageId, source.referencedImageId];
  if (
    !same ||
    !drawn ||
    !shown ||
    drawn === shown ||
    utilities.areDimensionGroupsKnown(source.descriptor?.imageIds)
  )
    return false;
  const position = imagePlane(drawn)?.imagePositionPatient;
  return (
    !!position &&
    utilities.isEqual(position, imagePlane(shown)?.imagePositionPatient)
  );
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

function resolvedValue(
  context: ScopeContext,
  key: string,
  place: ScopePlace,
  resolve: ScopeResolver
) {
  let values = context.values.get(key);
  if (!values) context.values.set(key, (values = new Map()));
  const source = publicPlace(place);
  const id = JSON.stringify(source);
  if (!values.has(id)) values.set(id, resolve(source));
  return values.get(id);
}

function matchesKey(
  context: ScopeContext,
  key: string,
  setting: unknown,
  item: Place,
  source: Source,
  same: boolean | undefined,
  collectionId: string | undefined,
  group?: number
) {
  if (key === 'displaySet') return same !== false;
  if (key === 'dimensionGroup') {
    return (
      item.dimensionGroupNumber == null ||
      group == null ||
      item.dimensionGroupNumber === group
    );
  }
  const rule = scopeResolver(key);
  try {
    if (typeof rule === 'function') {
      const value = resolvedValue(context, key, item, rule);
      return (
        value != null && value === resolvedValue(context, key, source, rule)
      );
    }
    return (
      !!rule &&
      'matches' in rule &&
      rule.matches(
        {
          reference: publicPlace(item),
          target: publicPlace(source),
          collectionId,
          sameSource: same,
        },
        setting
      ) === true
    );
  } catch (error) {
    reportScopeError(key, error);
    return false;
  }
}

function excluded(scopeKey: string): DisplayDecision {
  return { allowed: false, reason: 'scope', scopeKey };
}

export function matchRecord(
  context: ScopeContext,
  kind: FindingKind,
  record: unknown
): DisplayDecision {
  const conditions = whereFor(context.viewport);
  if (conditions)
    for (const [key, value] of Object.entries(conditions)) {
      const rule = scopeResolver(key);
      if (!rule || typeof rule === 'function' || 'matches' in rule)
        return excluded(key);
      const test = rule[kind] as (record: unknown, value: unknown) => boolean;
      try {
        if (test && (!record || test(record, value) !== true))
          return excluded(key);
      } catch (error) {
        reportScopeError(key, error);
        return excluded(key);
      }
    }
  return allowed;
}

function matchPlace(
  context: ScopeContext,
  kind: ScopeKind,
  place: ScopePlace,
  {
    collectionId,
    rules = scopeFor(context.viewport, kind),
    maskGroups,
    sharedMask = false,
  }: {
    collectionId?: string;
    rules?: SourceRules;
    maskGroups?: string[][];
    sharedMask?: boolean;
  }
): DisplayDecision {
  const { viewport, sources } = context;
  const ids = sourceIds(place);
  const plane =
    place.FrameOfReferenceUID && ids.size
      ? undefined
      : imagePlane(place.referencedImageId);
  const candidates = ids.size ? ids : [undefined];
  const entries = (context.rules ??= new Map());
  let keys = entries.get(rules);
  if (!keys) {
    keys = Object.entries(rules);
    entries.set(rules, keys);
  }
  let failed: string;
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
      referencedImageId: place.referencedImageId,
      displaySetId,
      volumeId,
      FrameOfReferenceUID: frame,
      dimensionGroupNumber:
        viewport.type === 'video'
          ? undefined
          : (place.dimensionGroupNumber ??
            (sharedMask
              ? undefined
              : utilities.getImageDimensionGroup(
                  set?.imageIds,
                  place.referencedImageId
                ))),
    };
    const single = sources.length === 1;
    const direct = single && sameSource(item, sources[0]);
    const own = single
      ? direct && sources[0]
      : sources.find((source) => sameSource(item, source));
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
      const same = single && !maskGroups ? direct : sameSource(item, source);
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
      if (maskGroups && !item.referencedImageId) {
        failed = 'dimensionGroup';
        continue;
      }
      // Each candidate has to satisfy the *whole* rule. For a phase-specific
      // finding, a static fusion partner cannot stand in for its own series.
      let mismatch: string;
      // A shared mask belongs to every phase.
      const onOtherPhase = !sharedMask && isOnOtherPhase(item, source, same);
      for (const [key, value] of keys) {
        if (
          (onOtherPhase && key === 'dimensionGroup') ||
          !matchesKey(
            context,
            key,
            value,
            item,
            source,
            same,
            collectionId,
            group ?? source.dimensionGroupNumber
          )
        ) {
          mismatch = key;
          break;
        }
      }
      if (!mismatch) return allowed;
      failed ??= mismatch;
    }
  }
  return failed ? excluded(failed) : refused('frameOfReference');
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
  const rules = scopeFor(context.viewport, 'segmentation');
  return matchPlace(context, 'segmentation', place, {
    collectionId: candidate.collectionId,
    rules: { ...rules, displaySet: 'same', dimensionGroup: 'same' },
  }).allowed;
}

export function matchAnnotation(context: ScopeContext, annotation: Annotation) {
  if (annotation.data?.isCanvasAnnotation) return allowed;
  // One pane often displays thousands of annotations anchored to just
  // a handful of source images. Reuse the source decision for this pass
  // only. Record filters, the eye and the spatial test remain per drawing.
  const kind = annotation.data?.segmentation ? 'segmentation' : 'annotation';
  const place: ScopePlace = annotation.metadata ?? {};
  const { collectionId } = annotation;
  const references = (context.places ??= {});
  const sources = (references[kind] ??= new Map());
  const key =
    place.referencedImageId ?? place.volumeId ?? place.displaySetId ?? '';
  const cached = sources.get(key);
  if (
    cached &&
    cached.collectionId === collectionId &&
    cached.place.displaySetId === place.displaySetId &&
    cached.place.referencedImageId === place.referencedImageId &&
    cached.place.volumeId === place.volumeId &&
    cached.place.FrameOfReferenceUID === place.FrameOfReferenceUID &&
    cached.place.dimensionGroupNumber === place.dimensionGroupNumber
  )
    return cached.result;
  const result = matchPlace(context, kind, place, { collectionId });
  sources.set(key, { place, collectionId, result });
  return result;
}

export { segmentationPlace };

/** The origin of the data, rather than its current rendering, determines
 * whether the segmentation belongs to this pane. Static masks have no phase. */
export function matchSegmentation(
  context: ScopeContext,
  segmentation: Segmentation
) {
  const place = sourcePlace(segmentation);
  const map = segmentation.representationData.Labelmap;
  const mask = segmentation.sourceRepresentation
    ? segmentation.sourceRepresentation === 'Labelmap'
    : !!map;
  const groups = mask
    ? labelmapReferenceGroups(map?.labelmaps?.[map.primaryLabelmapId])
    : undefined;
  return matchPlace(context, 'segmentation', place, {
    collectionId: segmentation.collectionId,
    maskGroups: groups,
    sharedMask: mask,
  });
}
