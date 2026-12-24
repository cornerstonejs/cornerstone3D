import { metaData, utilities } from '@cornerstonejs/core';
import { vec3 } from 'gl-matrix';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import {
  positionOf,
  splitLabelmapFrames,
  type LabelmapSplit,
} from './labelmapFrames';

export type Groups = {
  /** The mask image of each slice, with a hole where a phase has none. A phase
   * without any images is a hole itself. */
  imageIdGroups: string[][];
  /** The source images in the same places. */
  referencedImageIdGroups: string[][];
  groupIndexByReferencedImageId: Map<string, number>;
  /** One image for each slice of the grid, of any phase. */
  gridImageIds: string[];
};

/** The images of a phase without its holes. The result is always the same
 * object, because a view of the phase is kept for it. */
const listed = new WeakMap<string[], string[]>();
export function listOf(slices: string[] | undefined): string[] {
  if (!slices) return NO_IMAGES;
  let list = listed.get(slices);
  if (!list) {
    list = slices.filter(Boolean);
    if (list.length === slices.length) list = slices;
    listed.set(slices, list);
  }
  return list;
}
export const NO_IMAGES: string[] = [];

/** Whether the phases of a split are no regular grid, once that is known. */
const unevenBySplit = new WeakMap<LabelmapSplit, boolean>();

/** The slices of the phases of a mask. Undefined when they are no regular grid. */
export function groupsOf(split: LabelmapSplit): Groups | undefined {
  if (unevenBySplit.get(split)) return;
  const groups = sortedGroups(
    split.unsortedReferencedGroups,
    split.imageIdByReferencedImageId
  );
  if (
    groups ||
    [...split.imageIdByReferencedImageId.values()].every(positionOf)
  )
    unevenBySplit.set(split, !groups);
  return groups;
}

/** Whether a mask is 4D and makes no volume, because the slices of its phases
 * are no regular grid. */
export function hasUnevenPhases(layer: LabelmapLayer): boolean {
  const split = splitLabelmapFrames(layer);
  if (!split) return false;
  if (!unevenBySplit.has(split)) groupsOf(split);
  return !!unevenBySplit.get(split);
}

type Plane = { place: vec3; normal: vec3 };

function planeOf(imageId: string): Plane | undefined {
  const plane = metaData.get('imagePlaneModule', imageId);
  const axes = plane?.imageOrientationPatient;
  if (!plane?.imagePositionPatient || !axes) return;
  return {
    place: plane.imagePositionPatient,
    normal: vec3.cross(vec3.create(), axes.slice(0, 3), axes.slice(3, 6)),
  };
}

/** Two images lie on the same slice within this distance, in mm. */
const SLICE_TOLERANCE = 1e-2;

/**
 * The slice of every image when the phases do not have the same ones. The grid
 * has each slice that some phase has, and a phase keeps a hole for the others.
 * Undefined when these slices are not a regular grid, or when a phase has two
 * images on one.
 */
function placeOnSlices(groups: string[][]) {
  const slices: { imageId: string; place: vec3 }[] = [];
  const sliceOf = new Map<string, number>();
  for (const imageId of groups.flat()) {
    const plane = planeOf(imageId);
    if (!plane) return;
    let slice = slices.findIndex(
      ({ place }) => vec3.distance(place, plane.place) < SLICE_TOLERANCE
    );
    if (slice < 0) slice = slices.push({ imageId, place: plane.place }) - 1;
    sliceOf.set(imageId, slice);
  }
  const ids = slices.map(({ imageId }) => imageId);
  if (!utilities.isRegularVolumeGrid(ids)) return;
  const gridImageIds = utilities.sortImageIdsAndGetSpacing([
    ...ids,
  ]).sortedImageIds;
  const order = ids.map((id) => gridImageIds.indexOf(id));
  const imageIdGroups = groups.map((group) => {
    const places: string[] = new Array(ids.length);
    for (const imageId of group) places[order[sliceOf.get(imageId)]] = imageId;
    return places;
  });
  const complete = groups.every(
    (group, g) => listOf(imageIdGroups[g]).length === group.length
  );
  return complete ? { imageIdGroups, gridImageIds } : undefined;
}

/** Whether slice k lies at the same place in every phase. */
function sharesSlices(groups: string[][]) {
  const [first] = groups.filter(Boolean);
  const planes = first.map(planeOf);
  return groups.every(
    (group) =>
      group.length === first.length &&
      group.every((id, k) => {
        const plane = group === first ? planes[k] : planeOf(id);
        return (
          !plane ||
          !planes[k] ||
          Math.abs(
            vec3.dot(planes[k].normal, plane.place) -
              vec3.dot(planes[k].normal, planes[k].place)
          ) < SLICE_TOLERANCE
        );
      })
  );
}

/** Sorts the mask images of each phase by position. Undefined when the images
 * of a phase are not a regular grid. A phase without images stays a hole. */
export function sortedGroups(
  unsortedReferencedGroups: string[][],
  imageIdByReferencedImageId: Map<string, string>
): Groups | undefined {
  const referencedImageIdByImageId = new Map<string, string>();
  imageIdByReferencedImageId.forEach((imageId, referencedImageId) =>
    referencedImageIdByImageId.set(imageId, referencedImageId)
  );

  // Validate each phase independently. Checking the flattened image list
  // would mistake repeated slice positions in different phases for gaps.
  const groups = unsortedReferencedGroups.map((references) =>
    references.map((id) => imageIdByReferencedImageId.get(id))
  );
  const sorted = groups.every(utilities.isRegularVolumeGrid)
    ? groups.map(
        (ids) => utilities.sortImageIdsAndGetSpacing([...ids]).sortedImageIds
      )
    : undefined;
  const { imageIdGroups, gridImageIds } =
    sorted && sharesSlices(sorted)
      ? { imageIdGroups: sorted, gridImageIds: sorted.find(Boolean) }
      : (placeOnSlices(groups) ?? {});
  if (!imageIdGroups) return;
  const referencedImageIdGroups = imageIdGroups.map((imageIds) =>
    imageIds.map((imageId) => referencedImageIdByImageId.get(imageId))
  );

  const groupIndexByReferencedImageId = new Map<string, number>();
  referencedImageIdGroups.forEach((referencedImageIds, groupIndex) =>
    referencedImageIds.forEach((referencedImageId) =>
      groupIndexByReferencedImageId.set(referencedImageId, groupIndex)
    )
  );

  return {
    imageIdGroups,
    referencedImageIdGroups,
    groupIndexByReferencedImageId,
    gridImageIds,
  };
}
