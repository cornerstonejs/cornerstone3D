/** A group is one-based. Check before changing the camera or the shared
 * voxel manager so a rejected request never reports a different phase. */
export default function validateDimensionGroup(group: number, count: number) {
  if (!Number.isInteger(group) || group < 1 || group > count) {
    throw new RangeError(
      `dimensionGroupNumber must be an integer from 1 to ${count}`
    );
  }
}
