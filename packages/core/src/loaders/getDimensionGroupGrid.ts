import { vec3 } from 'gl-matrix';
import * as metaData from '../metaData';
import { MetadataModules } from '../enums';
import type { ImageVolumeProps, Point3 } from '../types';
import { generateVolumePropsFromImageIds } from '../utilities/generateVolumePropsFromImageIds';
import sortImageIdsAndGetSpacing from '../utilities/sortImageIdsAndGetSpacing';

type DimensionGroupGrid = {
  volumeProps: ImageVolumeProps;
  /**
   * The images of each group in the order of the slices of the grid, with a hole
   * for a slice of which the group has no image.
   */
  imageIdGroups: (string | undefined)[][];
};

/**
 * The one grid that the dimension groups of a 4D series share, and the slice of
 * each image on it.
 *
 * Groups of one size have the same slices, and the middle group gives the grid.
 * Otherwise the longest group does, so that no image is without a slice. When
 * the series numbers its slices (`sliceNumbers` of `splitImageIdsBy4DTags`), the
 * grid spans every number, and an image lies on the slice of its number. When it
 * does not, nothing tells which slices a short group misses, and its images take
 * the first ones.
 */
export function getDimensionGroupGrid(
  volumeId: string,
  groups: string[][],
  sliceNumbers?: number[][]
): DimensionGroupGrid {
  const reference = groups.reduce(
    (longest, group) => (group.length > longest.length ? group : longest),
    groups[Math.floor(groups.length / 2)]
  );
  // Sorting can reverse a group in place, so note the numbers first.
  const sliceOf = new Map(
    sliceNumbers?.flatMap((numbers, g) =>
      numbers.map((number, i): [string, number] => [groups[g][i], number])
    )
  );
  const volumeProps = generateVolumePropsFromImageIds(reference, volumeId);

  if (!sliceNumbers) {
    return {
      volumeProps,
      imageIdGroups: groups.map(
        (group) => sortImageIdsAndGetSpacing(group).sortedImageIds
      ),
    };
  }

  const { direction, imageIds, origin } = volumeProps;
  const ends = [imageIds[0], imageIds[imageIds.length - 1]];
  const [first, last] = ends.map((imageId) => sliceOf.get(imageId));
  const numbers = [...sliceOf.values()];
  const [lowest, highest] = [Math.min(...numbers), Math.max(...numbers)];
  // The numbers can run against the scan axis, along which the grid is sorted.
  const indexOf = (number: number) =>
    last < first ? highest - number : number - lowest;
  const slicesBetweenEnds = indexOf(last) - indexOf(first);
  let spacing = volumeProps.spacing[2];

  if (slicesBetweenEnds !== imageIds.length - 1) {
    // The longest group misses a slice too, so its images are not one step apart.
    const [start, end] = ends.map(
      (imageId) =>
        metaData.get(MetadataModules.IMAGE_PLANE, imageId).imagePositionPatient
    );
    spacing = vec3.distance(start, end) / slicesBetweenEnds || spacing;
  }

  return {
    volumeProps: {
      ...volumeProps,
      dimensions: [
        volumeProps.dimensions[0],
        volumeProps.dimensions[1],
        highest - lowest + 1,
      ],
      spacing: [volumeProps.spacing[0], volumeProps.spacing[1], spacing],
      origin: origin.map(
        (value, axis) => value - direction[6 + axis] * spacing * indexOf(first)
      ) as Point3,
    },
    imageIdGroups: groups.map((group) => {
      const slices = new Array<string | undefined>(highest - lowest + 1);

      group.forEach((imageId) => {
        slices[indexOf(sliceOf.get(imageId))] = imageId;
      });

      return slices;
    }),
  };
}
