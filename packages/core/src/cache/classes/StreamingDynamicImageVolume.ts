import { Events } from '../../enums';
import eventTarget from '../../eventTarget';
import type {
  DeliveredRegion,
  IDynamicImageVolume,
  ImageVolumeProps,
  IStreamingVolumeProperties,
  IVoxelManager,
  RGB,
} from '../../types';
import type CompositeVoxelManager from '../../utilities/CompositeVoxelManager';
import triggerEvent from '../../utilities/triggerEvent';
import validateDimensionGroup from '../../utilities/validateDimensionGroup';
import { announceViewChange } from '../../utilities/viewChangeBridge';
import BaseStreamingImageVolume from './BaseStreamingImageVolume';

type GroupVoxelManagers = {
  getDimensionGroupVoxelManager?: (
    dimensionGroupNumber: number
  ) => IVoxelManager<number | RGB> | undefined;
};

/** Where an image of a 4D volume lies. */
type ImagePlace = { dimensionGroupNumber: number; sliceIndex: number };

/**
 * Streaming Image Volume Class that extends StreamingImageVolume base class.
 * It implements load method to load the imageIds and insert them into the volume.
 *
 * All dimension groups lie on one grid. Which group and which slice an image
 * belongs to is looked up, because a group can have fewer images than the grid
 * has slices.
 *
 * What has arrived is known for each group, and not only for the one that the
 * volume shows. A pane that shows a group of its own reads the volume through a
 * view of that group (`getDimensionGroupVolume`). `getVoxelQuality` and the
 * members like it answer for the group of the view that they are called on.
 */
export default class StreamingDynamicImageVolume
  extends BaseStreamingImageVolume
  implements IDynamicImageVolume
{
  private _dimensionGroupNumber = 1;
  private _splittingTag: string;
  private _imageIdGroups: string[][];
  /** The image of each slice of the grid, for each group. */
  private _sliceImageIdGroups: (string | undefined)[][];
  /** The place of each image, by its index in `imageIds`. */
  private _imagePlaces: ImagePlace[] = [];
  /** The groups whose DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED event was sent. */
  private _loadedDimensionGroups: Set<number> = new Set();
  /** The composite of each group that was read, by its number. */
  private _groupComposites = new Map<
    number,
    CompositeVoxelManager<number | RGB>
  >();

  public numDimensionGroups: number;

  /**
   * @param imageVolumeProperties.imageIdGroups - the images of each group in the
   *   order of the slices of the grid, with a hole for a slice of which the group
   *   has no image
   */
  constructor(
    imageVolumeProperties: ImageVolumeProps & {
      splittingTag: string;
      imageIdGroups: (string | undefined)[][];
    },
    streamingProperties: IStreamingVolumeProperties
  ) {
    super(imageVolumeProperties, streamingProperties);
    const { imageIdGroups, splittingTag } = imageVolumeProperties;
    this._splittingTag = splittingTag;
    this._sliceImageIdGroups = imageIdGroups;
    this._imageIdGroups = imageIdGroups.map((group) =>
      group.includes(undefined) ? group.filter(Boolean) : group
    );
    this.numDimensionGroups = this._imageIdGroups.length;

    imageIdGroups.forEach((group, groupIndex) =>
      group.forEach((imageId, sliceIndex) => {
        const imageIdIndex = this.getImageIdIndex(imageId);

        if (imageIdIndex !== undefined) {
          this._imagePlaces[imageIdIndex] = {
            dimensionGroupNumber: groupIndex + 1,
            sliceIndex,
          };
        }
      })
    );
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
    announceViewChange(this);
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

  /**
   * The image of each slice of the grid in a dimension group: `undefined` for a
   * slice of which the group has no image. For a group with an image of every
   * slice it is `getDimensionGroupImageIds`.
   *
   * @param dimensionGroupNumber - The dimension group number (1-based)
   * @returns the image ids by slice index, or an empty list for a group that the
   * volume does not have
   */
  public getDimensionGroupSliceImageIds(
    dimensionGroupNumber: number
  ): (string | undefined)[] {
    return this._sliceImageIdGroups[dimensionGroupNumber - 1] ?? [];
  }

  /** The dimension group (1-based) of an image, by its index in `imageIds`. */
  public flatImageIdIndexToDimensionGroupNumber(
    flatImageIdIndex: number
  ): number {
    return this._imagePlaces[flatImageIdIndex]?.dimensionGroupNumber;
  }

  /** The slice of the grid of an image, by its index in `imageIds`. */
  public flatImageIdIndexToImageIdIndex(flatImageIdIndex: number): number {
    return this.imageIdIndexToFrameIndex(flatImageIdIndex);
  }

  protected imageIdIndexToFrameIndex(imageIdIndex: number): number {
    return this._imagePlaces[imageIdIndex]?.sliceIndex;
  }

  public get compositeVoxelManager(): CompositeVoxelManager<number | RGB> {
    // `this` can be the view of one group, whose number is its own.
    const { dimensionGroupNumber } = this;
    const voxelManager = this.voxelManager as IVoxelManager<number | RGB> &
      GroupVoxelManagers;
    const primary =
      voxelManager.getDimensionGroupVoxelManager?.(dimensionGroupNumber) ??
      voxelManager;
    let composite = this._groupComposites.get(dimensionGroupNumber);

    if (composite?.primary !== primary) {
      composite = this.createCompositeVoxelManager(primary);
      this._groupComposites.set(dimensionGroupNumber, composite);
    }

    return composite;
  }

  protected resetCompositeVoxelManager(): void {
    this._groupComposites.clear();
  }

  protected deliveredRegions(): DeliveredRegion[] {
    const imageIds = this.getDimensionGroupImageIds(this.dimensionGroupNumber);

    return this.regionsOfImages(
      imageIds.map((imageId) => this.getImageIdIndex(imageId))
    );
  }

  /**
   * An image delivers to its own group only. A composite that nobody read yet
   * takes the delivery from the record of the frames when it is made.
   */
  protected recordImageDelivery(imageIdIndex: number): void {
    const { dimensionGroupNumber, sliceIndex } =
      this._imagePlaces[imageIdIndex] ?? {};

    this._groupComposites.get(dimensionGroupNumber)?.acceptData({
      grid: this.voxelGrid,
      frameIndex: sliceIndex,
      quality: this.cachedFrames[imageIdIndex],
    });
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
   * Whether every image of a dimension group arrived at full quality and is still
   * there. It is false again after an image of the group left the cache, and
   * stays false while one failed.
   *
   * @param dimensionGroupNumber - The dimension group number to check (1-based)
   */
  public isDimensionGroupLoaded(dimensionGroupNumber: number): boolean {
    const imageIds = this.getDimensionGroupImageIds(dimensionGroupNumber);

    return (
      imageIds.length > 0 &&
      imageIds.every((id) => this.isFrameLoaded(this.getImageIdIndex(id))) &&
      imageIds.every((id) => this.holdsImage(id))
    );
  }

  protected onFrameLost(imageIdIndex: number): void {
    this._loadedDimensionGroups.delete(
      this.flatImageIdIndexToDimensionGroupNumber(imageIdIndex)
    );
  }

  /** Tells once that the group of an image is complete. */
  protected checkDimensionGroupCompletion(imageIdIndex: number): void {
    const dimensionGroupNumber =
      this.flatImageIdIndexToDimensionGroupNumber(imageIdIndex);

    if (
      this._loadedDimensionGroups.has(dimensionGroupNumber) ||
      !this.isDimensionGroupLoaded(dimensionGroupNumber)
    ) {
      return;
    }

    this._loadedDimensionGroups.add(dimensionGroupNumber);
    triggerEvent(eventTarget, Events.DYNAMIC_VOLUME_DIMENSION_GROUP_LOADED, {
      volumeId: this.volumeId,
      dimensionGroupNumber,
    });
  }
}
