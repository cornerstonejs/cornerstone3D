import { Events } from '../../enums';
import eventTarget from '../../eventTarget';
import type {
  IDynamicImageVolume,
  ImageVolumeProps,
  IStreamingVolumeProperties,
} from '../../types';
import triggerEvent from '../../utilities/triggerEvent';
import validateDimensionGroup from '../../utilities/validateDimensionGroup';
import BaseStreamingImageVolume from './BaseStreamingImageVolume';

/**
 * Streaming Image Volume Class that extends StreamingImageVolume base class.
 * It implements load method to load the imageIds and insert them into the volume.
 */
export default class StreamingDynamicImageVolume
  extends BaseStreamingImageVolume
  implements IDynamicImageVolume
{
  private _dimensionGroupNumber = 1;
  private _splittingTag: string;
  private _imageIdGroups: string[][];
  private _loadedDimensionGroups: Set<number> = new Set();

  public numDimensionGroups: number;

  constructor(
    imageVolumeProperties: ImageVolumeProps & {
      splittingTag: string;
      imageIdGroups: string[][];
    },
    streamingProperties: IStreamingVolumeProperties
  ) {
    super(imageVolumeProperties, streamingProperties);
    const { imageIdGroups, splittingTag } = imageVolumeProperties;
    this._splittingTag = splittingTag;
    this._imageIdGroups = imageIdGroups;
    this.numDimensionGroups = this._imageIdGroups.length;
  }

  /** Only the slices of a single dimension group occupy the grid. */
  public get numFrames(): number {
    return this.dimensions[2];
  }

  private _getImageIdsToLoad(): string[] {
    const imageIdGroups = this._imageIdGroups;
    const initialImageIdGroupIndex = this._dimensionGroupNumber - 1;
    const imageIds = [...imageIdGroups[initialImageIdGroupIndex]];

    let leftIndex = initialImageIdGroupIndex - 1;
    let rightIndex = initialImageIdGroupIndex + 1;

    while (leftIndex >= 0 || rightIndex < imageIdGroups.length) {
      if (leftIndex >= 0) {
        imageIds.push(...imageIdGroups[leftIndex--]);
      }

      if (rightIndex < imageIdGroups.length) {
        imageIds.push(...imageIdGroups[rightIndex++]);
      }
    }

    return imageIds;
  }

  private _getImageIdRequests = (imageIds, priority: number) => {
    return this.getImageIdsRequests(imageIds, priority);
  };

  public getImageIdsToLoad(): string[] {
    return this._getImageIdsToLoad();
  }

  /**
   * Returns the active dimension group number (1-based)
   * @returns active dimension group number
   */
  public get dimensionGroupNumber(): number {
    return this._dimensionGroupNumber;
  }

  /**
   * Set the active dimension group number which also updates the active scalar data
   * Dimension group numbers are 1-based.
   *
   * @param dimensionGroupNumber - The dimension group number to set as active (1-based)
   */
  public set dimensionGroupNumber(dimensionGroupNumber: number) {
    if (this._dimensionGroupNumber === dimensionGroupNumber) {
      return;
    }

    validateDimensionGroup(dimensionGroupNumber, this.numDimensionGroups);
    // @ts-expect-error
    this.voxelManager.setDimensionGroupNumber(dimensionGroupNumber);
    this._dimensionGroupNumber = dimensionGroupNumber;

    this.invalidateVolume(true);

    triggerEvent(eventTarget, Events.DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED, {
      volumeId: this.volumeId,
      dimensionGroupNumber: dimensionGroupNumber,
      numDimensionGroups: this.numDimensionGroups,
      imageIdGroupIndex: dimensionGroupNumber - 1,
      numImageIdGroups: this.numDimensionGroups,
      splittingTag: this.splittingTag,
    });
  }

  /**
   * Scroll properly to enable looping
   * @param delta - The amount to scroll
   */
  public scroll(delta: number): void {
    const newDimensionGroupNumber = this._dimensionGroupNumber + delta;

    if (newDimensionGroupNumber < 1) {
      this.dimensionGroupNumber = this.numDimensionGroups;
    } else if (newDimensionGroupNumber > this.numDimensionGroups) {
      this.dimensionGroupNumber = 1;
    } else {
      this.dimensionGroupNumber = newDimensionGroupNumber;
    }
  }

  public getCurrentDimensionGroupImageIds(): string[] {
    return this._imageIdGroups[this._dimensionGroupNumber - 1];
  }

  /**
   * Returns the image ids of a dimension group, which a viewport that shows
   * a dimension group of its own draws.
   *
   * @param dimensionGroupNumber - The dimension group number (1-based)
   * @returns the image ids, or an empty list for a group that the volume does
   * not have
   */
  public getDimensionGroupImageIds(dimensionGroupNumber: number): string[] {
    return this._imageIdGroups[dimensionGroupNumber - 1] ?? [];
  }

  public flatImageIdIndexToDimensionGroupNumber(
    flatImageIdIndex: number
  ): number {
    return Math.floor(flatImageIdIndex / this.numFrames) + 1;
  }

  protected isInCurrentDimensionGroup(flatImageIdIndex: number): boolean {
    return (
      this.flatImageIdIndexToDimensionGroupNumber(flatImageIdIndex) ===
      this._dimensionGroupNumber
    );
  }

  public flatImageIdIndexToImageIdIndex(flatImageIdIndex: number): number {
    return this.imageIdIndexToFrameIndex(flatImageIdIndex);
  }

  /**
   * Returns the splitting tag used to split the imageIds in the volume
   */
  public get splittingTag(): string {
    return this._splittingTag;
  }

  /**
   * It returns the imageLoad requests for the streaming image volume instance.
   * It involves getting all the imageIds of the volume and creating a success callback
   * which would update the texture (when the image has loaded) and the failure callback.
   * Note that this method does not execute the requests but only returns the requests.
   * It can be used for sorting requests outside of the volume loader itself
   * e.g. loading a single slice of CT, followed by a single slice of PET (interleaved), before
   * moving to the next slice.
   *
   * @returns Array of requests including imageId of the request, its imageIdIndex,
   * options (targetBuffer and scaling parameters), and additionalDetails (volumeId)
   */
  public getImageLoadRequests = (priority: number) => {
    const imageIds = this.getImageIdsToLoad();
    return this._getImageIdRequests(imageIds, priority);
  };

  /**
   * Checks if a specific dimension group is fully loaded
   * @param dimensionGroupNumber - The dimension group number to check (1-based)
   * @returns boolean indicating if the dimension group is fully loaded
   */
  public isDimensionGroupLoaded(dimensionGroupNumber: number): boolean {
    return this._loadedDimensionGroups.has(dimensionGroupNumber);
  }

  /**
   * Marks a dimension group as fully loaded
   * @param dimensionGroupNumber - The dimension group number to mark as loaded (1-based)
   */
  private markDimensionGroupAsLoaded(dimensionGroupNumber: number): void {
    this._loadedDimensionGroups.add(dimensionGroupNumber);

    // Trigger new dimension group-based event
    triggerEvent(eventTarget, Events.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED, {
      volumeId: this.volumeId,
      dimensionGroupNumber: dimensionGroupNumber,
    });
  }

  protected onFrameLost(imageIdIndex: number): void {
    this._loadedDimensionGroups.delete(
      this.flatImageIdIndexToDimensionGroupNumber(imageIdIndex)
    );
  }

  protected checkDimensionGroupCompletion(imageIdIndex: number): void {
    const dimensionGroupNumber =
      this.flatImageIdIndexToDimensionGroupNumber(imageIdIndex);
    const imageIdsInDimensionGroup =
      this._imageIdGroups[dimensionGroupNumber - 1];

    const allLoaded = imageIdsInDimensionGroup.every((imageId) => {
      const index = this.getImageIdIndex(imageId);
      return this.isFrameLoaded(index);
    });

    if (allLoaded && !this.isDimensionGroupLoaded(dimensionGroupNumber)) {
      this.markDimensionGroupAsLoaded(dimensionGroupNumber);
    }
  }
}
