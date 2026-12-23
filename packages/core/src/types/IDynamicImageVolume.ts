import type IImageVolume from './IImageVolume';

/**
 * Interface for Dynamic Image Volume that supports dimension group-based operations
 */
interface IDynamicImageVolume extends IImageVolume {
  /**
   * Returns the active dimension group number (1-based)
   */
  get dimensionGroupNumber(): number;

  /**
   * Set the active dimension group number which also updates the active scalar data
   * Dimension group numbers are 1-based
   */
  set dimensionGroupNumber(dimensionGroupNumber: number);

  /**
   * Number of dimension groups in the volume
   */
  get numDimensionGroups(): number;

  /**
   * Scroll through dimension groups, handling wrapping at start/end
   * @param delta - The number of dimension groups to scroll by (positive or negative)
   */
  scroll(delta: number): void;

  /**
   * The image ids of a dimension group (1-based), which a viewport that shows
   * a dimension group of its own draws
   */
  getDimensionGroupImageIds(dimensionGroupNumber: number): string[];

  /**
   * The image of each slice of the grid in a dimension group (1-based), with
   * `undefined` for a slice of which the group has no image. Without this member
   * every group has an image of each slice, in the order of
   * `getDimensionGroupImageIds`.
   */
  getDimensionGroupSliceImageIds?(
    dimensionGroupNumber: number
  ): (string | undefined)[];

  /**
   * Whether every image of a dimension group (1-based) has arrived. A volume
   * without this member holds all its voxels from the start.
   */
  isDimensionGroupLoaded?(dimensionGroupNumber: number): boolean;
}

export type { IDynamicImageVolume as default };
