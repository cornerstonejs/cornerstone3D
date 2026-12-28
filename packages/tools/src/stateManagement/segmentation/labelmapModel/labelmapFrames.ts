import {
  cache,
  displaySetRegistry,
  metaData,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import {
  forEachLabelmapImageReference,
  sameList,
} from './labelmapImageIdMapping';

export const framesByVolume = new WeakMap<Types.IImageVolume, string[][]>();

/** A mask can contain only groups 10 and 20 of a series. Find the source
 * before numbering them. A partial registration must not renumber them 1, 2. */
export function seriesFor(layer: LabelmapLayer, first: string) {
  const volume =
    layer.referencedVolumeId && cache.getVolume(layer.referencedVolumeId);
  let ids = volume?.imageIds;
  for (const id of displaySetRegistry?.findIds?.(first) ?? []) {
    const images = displaySetRegistry.get(id)?.imageIds;
    if (images?.length > (ids?.length ?? 0)) ids = images;
  }
  // Some integrations mount just the volume ID. A cached 3D subset
  // containing the first frame is insufficient to assign 4D groups.
  const uri = utilities.imageIdToURI(first);
  for (const candidate of cache.getVolumes?.() ?? []) {
    if (
      candidate.isDynamicVolume?.() &&
      candidate.imageIds?.length > (ids?.length ?? 0) &&
      candidate.getImageURIIndex?.(uri) != null
    )
      ids = candidate.imageIds;
  }
  return ids;
}

/** Keep holes in the array. The dimension group number is always the
 * series position + 1. map/forEach/flatMap visit only covered groups.
 * Undefined while the source does not tell the numbers. */
function seriesGroups(layer: LabelmapLayer, groups: string[][]) {
  const source = seriesFor(layer, groups[0][0]);
  if (!source) return;
  const indexed: string[][] = [];
  for (const refs of groups) {
    const group = utilities.getImageDimensionGroup(source, refs[0]);
    if (!group || indexed[group - 1]) return;
    indexed[group - 1] = refs;
  }
  // Also keep trailing holes. A group larger than the volume's count
  // would otherwise mean "follow the shared group" to the viewport.
  if (source.length > groups.flat().length) {
    for (const id of source) {
      const n = utilities.getImageDimensionGroup(source, id);
      if (n > indexed.length) indexed.length = n;
    }
  }
  return indexed;
}

const groupsByFrame = new WeakMap<string[][], Map<string, number>>();

/** The number of the group of each image, from 1. */
export function numbersOf(groups: string[][]): ReadonlyMap<string, number> {
  let index = groupsByFrame.get(groups);
  if (!index) {
    index = new Map();
    groups.forEach((refs, i) => {
      for (const id of refs) index.set(id, i + 1);
    });
    groupsByFrame.set(groups, index);
  }
  return index;
}

export function labelmapFrameGroup(layer: LabelmapLayer, reference: string) {
  const groups = reference && labelmapReferenceGroups(layer);
  return groups ? numbersOf(groups).get(reference) : undefined;
}

export type LabelmapSplit = {
  imageIdByReferencedImageId: Map<string, string>;
  unsortedReferencedGroups: string[][];
};

/** The split that a volume was made of. A mask made phase by phase has none. */
export const splitByVolume = new WeakMap<Types.IImageVolume, LabelmapSplit>();

type Answer = {
  imageIds: readonly string[];
  references?: readonly string[];
  /** Undefined for a mask that is not 4D. */
  split?: LabelmapSplit;
  /** The headers or the series are not all known. Tells whether to ask again. */
  mayChange?: () => boolean;
};

const answers = new WeakMap<LabelmapLayer, Answer>();

export const positionOf = (imageId: string) =>
  metaData.get('imagePlaneModule', imageId)?.imagePositionPatient;

/** The complete header. What it does not say, no later call can find. */
const hasHeader = (imageId: string) => !!metaData.get('instance', imageId);

const phasesOf = (imageIds: string[]) =>
  utilities.splitImageIdsBy4DTags(imageIds);

/**
 * Images are not 4D for certain when each has its own position, or when all
 * complete headers name no phases. Otherwise a header can still arrive. Returns
 * a short test for that, because every render and pointer move asks.
 */
function missingHeader(references: string[]): (() => boolean) | undefined {
  const firstAt = new Map<string, string>();
  let pair: [string, string] | undefined;
  for (const id of references) {
    const position = positionOf(id);
    if (!position && !hasHeader(id))
      return () => !!positionOf(id) || hasHeader(id);
    const place = String(position);
    const first = firstAt.get(place);
    if (!first) firstAt.set(place, id);
    else pair ??= [first, id];
  }
  if (!pair || references.every(hasHeader)) return;
  // Nothing can split the series that does not tell these two apart. When they
  // are, the headers of other images can still be on their way.
  const told = () => phasesOf(pair).splittingTag !== null;
  return told() ? () => true : () => told() || pair.every(hasHeader);
}

/** The headers of images split into phases only when every phase has the same
 * slices. A mask can cover other slices in each phase, and the series still
 * tells the phase of each image. */
function groupsBySeries(layer: LabelmapLayer, references: string[]) {
  const places = references.map(positionOf).map(String);
  // One image for each position belongs to every phase.
  if (new Set(places).size === places.length) return;
  const source = seriesFor(layer, references[0]);
  const groups: string[][] = [];
  for (const id of references) {
    const group = source && utilities.getImageDimensionGroup(source, id);
    if (!group) return;
    (groups[group - 1] ??= []).push(id);
  }
  return groups;
}

function findSplit(layer: LabelmapLayer): Omit<Answer, 'imageIds'> {
  const imageIdByReferencedImageId = new Map<string, string>();

  forEachLabelmapImageReference(layer, (referencedImageId, imageId) => {
    imageIdByReferencedImageId.set(referencedImageId, imageId);
  });
  // A mask image without a list of sources names its own once it is cached.
  if (
    !layer.referencedImageIds?.length &&
    !layer.imageIds?.every((id) => cache.getImage(id))
  )
    return { mayChange: () => true };

  const references = [...imageIdByReferencedImageId.keys()];
  const { imageIdGroups } = phasesOf(references);
  const groups =
    imageIdGroups.length > 1
      ? imageIdGroups
      : groupsBySeries(layer, references);

  if (!groups) {
    return { mayChange: missingHeader(references) };
  }

  // The split of a multiframe object names every frame of it. A phase without
  // a mask image keeps its number.
  const covered: string[][] = [];
  groups.forEach((group, i) => {
    const own = group.filter((id) => imageIdByReferencedImageId.has(id));
    if (own.length) covered[i] = own;
  });
  if (covered.flat().length !== references.length) {
    utilities.logger.toolsLog
      .getLogger('dynamicLabelmapVolume')
      .warn(
        `Labelmap ${layer.labelmapId}: the 4D split does not match the labelmap images; using a static volume`
      );
    return {};
  }

  const numbered = seriesGroups(layer, covered.filter(Boolean));
  return {
    split: {
      imageIdByReferencedImageId,
      unsortedReferencedGroups: numbered ?? covered,
    },
    // A mask of phases 10 and 20 is numbered 1 and 2 until its series is known.
    mayChange: numbered ? undefined : () => !!seriesGroups(layer, groups),
  };
}

function answerFor(layer: LabelmapLayer): Answer {
  const known = answers.get(layer);
  if (
    known &&
    sameList(known.imageIds, layer.imageIds) &&
    sameList(known.references, layer.referencedImageIds) &&
    !known.mayChange?.()
  )
    return known;
  const answer = {
    imageIds: [...(layer.imageIds ?? [])],
    references: layer.referencedImageIds && [...layer.referencedImageIds],
    ...findSplit(layer),
  };
  answers.set(layer, answer);
  return answer;
}

/**
 * The mask images of a 4D series by phase. The result is the same object until
 * the images of the layer or the known headers change.
 *
 * @returns undefined for a mask that is not 4D, or not as far as the headers
 * tell. The latter is asked again.
 */
export function splitLabelmapFrames(
  layer: LabelmapLayer
): LabelmapSplit | undefined {
  return answerFor(layer).split;
}

/** Several mask images lie at one position, and the headers that tell whether
 * they are phases have not arrived. No volume can hold them until then. */
export function awaitsPhases(layer: LabelmapLayer): boolean {
  const { split, mayChange } = answerFor(layer);
  if (split || !mayChange) return false;
  const places = layer.imageIds.map(positionOf).filter(Boolean).map(String);
  return new Set(places).size < places.length;
}

/** Resolve custom scopes even before rendering has created the mask volume.
 * Reading a list must never allocate a volume or move a playback cursor. */
export function labelmapReferenceGroups(
  layer: LabelmapLayer
): string[][] | undefined {
  if (!layer) return;
  const volumeId = layer.volumeId ?? layer.geometryVolumeId;
  const volume = volumeId && cache.getVolume(volumeId);
  if (volume && (layer.volumeId || !splitByVolume.has(volume))) {
    const groups = framesByVolume.get(volume);
    if (groups) return groups;
  }
  if (layer.volumeId || !layer.imageIds?.length) return;
  return splitLabelmapFrames(layer)?.unsortedReferencedGroups;
}
