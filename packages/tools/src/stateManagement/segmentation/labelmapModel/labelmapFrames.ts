import {
  cache,
  displaySetRegistry,
  utilities,
  type Types,
} from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import { forEachLabelmapImageReference } from './labelmapImageIdMapping';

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
 * series position + 1. map/forEach/flatMap visit only covered groups. */
function seriesGroups(layer: LabelmapLayer, groups: string[][]) {
  const source = seriesFor(layer, groups[0][0]);
  if (!source) return groups;
  const indexed: string[][] = [];
  for (const refs of groups) {
    const group = utilities.getImageDimensionGroup(source, refs[0]);
    if (!group || indexed[group - 1]) return groups;
    indexed[group - 1] = refs;
  }
  // Also keep trailing holes. A group larger than the volume's count
  // would otherwise mean "follow the shared group" to the viewport.
  if (source.length > groups.length * groups[0].length) {
    for (const id of source) {
      const n = utilities.getImageDimensionGroup(source, id);
      if (n > indexed.length) indexed.length = n;
    }
  }
  return indexed;
}

const groupsByFrame = new WeakMap<string[][], Map<string, number>>();

export function labelmapFrameGroup(layer: LabelmapLayer, reference: string) {
  if (!reference) return;
  const groups = labelmapReferenceGroups(layer);
  if (!groups) return;
  let index = groupsByFrame.get(groups);
  if (!index) {
    index = new Map();
    groups.forEach((refs, i) => {
      for (const id of refs) index.set(id, i + 1);
    });
    groupsByFrame.set(groups, index);
  }
  return index.get(reference);
}

export function splitLabelmapFrames(layer: LabelmapLayer) {
  const imageIdByReferencedImageId = new Map<string, string>();

  forEachLabelmapImageReference(layer, (referencedImageId, imageId) => {
    imageIdByReferencedImageId.set(referencedImageId, imageId);
  });

  const { imageIdGroups: unsortedReferencedGroups } =
    utilities.splitImageIdsBy4DTags([...imageIdByReferencedImageId.keys()]);

  if (unsortedReferencedGroups.length < 2) {
    return;
  }

  const groupSize = unsortedReferencedGroups[0].length;
  if (
    unsortedReferencedGroups.some(
      (group) =>
        group.length !== groupSize ||
        group.some((id) => !imageIdByReferencedImageId.has(id))
    )
  ) {
    utilities.logger.toolsLog
      .getLogger('dynamicLabelmapVolume')
      .warn(
        `Labelmap ${layer.labelmapId}: the 4D split does not match the labelmap images; using a static volume`
      );
    return;
  }

  return {
    imageIdByReferencedImageId,
    unsortedReferencedGroups: seriesGroups(layer, unsortedReferencedGroups),
  };
}

const groupsByLayer = new WeakMap<
  LabelmapLayer,
  {
    imageIds: string[];
    references?: string[];
    groups?: string[][];
  }
>();

/** Resolve custom scopes even before rendering has created the mask volume.
 * Reading a list must never allocate a volume or move a playback cursor. */
export function labelmapReferenceGroups(
  layer: LabelmapLayer
): string[][] | undefined {
  if (!layer) return;
  const volumeId = layer.volumeId ?? layer.geometryVolumeId;
  const groupsForVolume =
    volumeId && framesByVolume.get(cache.getVolume(volumeId));
  if (groupsForVolume) return groupsForVolume;
  if (layer.volumeId || !layer.imageIds?.length) return;
  const { imageIds, referencedImageIds: references } = layer;
  const cached = groupsByLayer.get(layer);
  if (cached?.imageIds === imageIds && cached.references === references)
    return cached.groups;
  const split = splitLabelmapFrames(layer);
  const groups =
    split?.imageIdByReferencedImageId.size === imageIds.length
      ? split.unsortedReferencedGroups
      : undefined;
  groupsByLayer.set(layer, { imageIds, references, groups });
  return groups;
}
