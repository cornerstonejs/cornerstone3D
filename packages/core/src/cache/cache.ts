import type {
  IBaseStreamingImageVolume,
  IImage,
  IGeometry,
  IImageLoadObject,
  IVolumeLoadObject,
  IGeometryLoadObject,
  ICachedImage,
  ICachedVolume,
  ICachedGeometry,
  EventTypes,
  IImageVolume,
} from '../types';
import triggerEvent from '../utilities/triggerEvent';
import imageIdToURI from '../utilities/imageIdToURI';
import eventTarget from '../eventTarget';
import Events from '../enums/Events';
import { ImageQualityStatus } from '../enums';
import fnv1aHash from '../utilities/fnv1aHash';
import { coreLog } from '../utilities/logger';

const log = coreLog.getLogger('cache');
const ONE_GB = 1073741824;

/**
 * Stores images, volumes and geometry.
 * There are two sizes - the max cache size, that controls the overall maximum
 * size, and the instance size, which controls how big any single object can
 * be.  Defaults are 3 GB and 2 GB - 8 bytes (just enough to allow allocating it
 * without crashing).
 * The 3 gb is tuned to the chromium garbage collection cycle to allow image volumes
 * to be used/discarded.
 */
class Cache {
  // used to store image data (2d)
  private readonly _imageCache = new Map<string, ICachedImage>();
  // used to store volume data (3d)
  private readonly _volumeCache = new Map<string, ICachedVolume>();
  // used to store the reverse lookup from referencedImageIds to the ids of the
  // cached images derived from them, the newest one last
  private readonly _derivedImageIds = new Map<string, Set<string>>();
  // the images that setImageSharedCacheKey gave to a volume
  private readonly _claimedImageIds = new Map<string, Set<string>>();
  // what else keeps images in the cache, see addImageRetainer
  private readonly _imageRetainers = new Set<() => Iterable<string>>();
  // the volumes that left the cache, or that it dropped before they were made
  private readonly _removedVolumes = new WeakSet<object>();
  // Todo: contour for now, but will be used for surface, etc.
  private readonly _geometryCache = new Map<string, ICachedGeometry>();

  private _imageCacheSize = 0;
  /** Counts the images that reached the cache, so a remembered miss can expire. */
  private _imageGeneration = 0;
  private _maxCacheSize = 3 * ONE_GB;
  private _geometryCacheSize = 0;

  /**
   * Generates a deterministic volume ID from a list of image IDs
   * @param imageIds - Array of image IDs
   * @returns A deterministic volume ID
   */
  public generateVolumeId(imageIds: string[]): string {
    const imageURIs = imageIds.map(imageIdToURI).sort();

    let combinedHash = 0x811c9dc5;
    for (const id of imageURIs) {
      const idHash = fnv1aHash(id);
      for (let i = 0; i < idHash.length; i++) {
        combinedHash ^= idHash.charCodeAt(i);
        combinedHash +=
          (combinedHash << 1) +
          (combinedHash << 4) +
          (combinedHash << 7) +
          (combinedHash << 8) +
          (combinedHash << 24);
      }
    }
    return `volume-${(combinedHash >>> 0).toString(36)}`;
  }

  /**
   * Returns the image ids of a cached volume.
   *
   * @param volumeId - the id of the volume
   * @returns a copy of the image ids of the volume, or an empty array when the
   * volume is not in the cache or has no image ids
   */
  public getImageIdsForVolumeId(volumeId: string): string[] {
    const imageIds = this._volumeCache.get(volumeId)?.volume?.imageIds;

    return imageIds ? [...imageIds] : [];
  }

  /**
   * Set the maximum cache Size
   *
   * Maximum cache size should be set before adding the data.  If set after,
   * and it is smaller than the current size, will cause issues.
   *
   * @param newMaxCacheSize -  new maximum cache size
   *
   */
  public setMaxCacheSize = (newMaxCacheSize: number): void => {
    if (!newMaxCacheSize || typeof newMaxCacheSize !== 'number') {
      const errorMessage = `New max cacheSize ${this._maxCacheSize} should be defined and should be a number.`;
      throw new Error(errorMessage);
    }

    this._maxCacheSize = newMaxCacheSize;
  };

  /**
   * Determines if the cache can accommodate the requested byte size.
   *
   * This method calculates the available space by considering both unallocated space
   * and the potential space that can be freed by evicting images (`isImageEvictable`).
   * It returns true if this available space exceeds the requested byteLength.
   *
   * @param byteLength - The number of bytes to be cached.
   * @returns {boolean} True if the cache can accommodate the requested size, false otherwise.
   */
  public isCacheable = (byteLength: number): boolean =>
    // Skip the scan of every cached image when the free space is enough.
    this.getBytesAvailable() >= byteLength ||
    this._canMakeRoom(byteLength, this._retainedImageIds());

  /** Whether the free space and the images that can go are enough together. */
  private _canMakeRoom(byteLength: number, retained: Set<string>): boolean {
    const bytesAvailable = this.getBytesAvailable();
    let evictableBytes = 0;

    for (const entry of this._imageCache.values()) {
      if (isEvictable(entry, retained)) {
        evictableBytes += entry.sizeInBytes;
      }
    }

    return bytesAvailable + evictableBytes >= byteLength;
  }

  /**
   * Whether the cache may evict an image to make room. It keeps an image that a
   * cached volume contains, a derived image that nobody released
   * (`releaseImages`), and an image that a retainer names (`addImageRetainer`).
   * An explicit `removeImageLoadObject` or `purgeCache` is not an eviction.
   */
  public isImageEvictable(imageId: string): boolean {
    const entry = this._imageCache.get(imageId);

    return !!entry && isEvictable(entry, this._retainedImageIds());
  }

  /**
   * Lets the cache evict derived images again. The cache keeps a derived image
   * because no loader can bring its voxels back, so the code that no longer
   * needs one says so here, or removes it with `removeImageLoadObject`. The
   * image stays cached until its space is needed, and while a cached volume or
   * a retainer holds it.
   *
   * @param imageIds - the ids of the images; an id that is not cached is ignored
   */
  public releaseImages(imageIds: Iterable<string>): void {
    for (const imageId of imageIds) {
      const entry = this._imageCache.get(imageId);

      if (entry) {
        entry.pinned = false;
      }
    }
  }

  /**
   * Keeps images that no loader can bring back, until `releaseImages`.
   *
   * @internal
   */
  public keepImages(imageIds: Iterable<string>): void {
    for (const imageId of imageIds) {
      const entry = this._imageCache.get(imageId);

      if (entry) {
        entry.pinned = true;
      }
    }
  }

  /**
   * Removes these images from the cache when nothing holds any of them
   * (`isImageEvictable`). Otherwise all of them stay.
   *
   * @returns the id of an image that is held, else undefined
   * @internal
   */
  public removeUnheldImages(imageIds: string[]): string | undefined {
    const cachedIds = imageIds.filter((id) => this._imageCache.has(id));

    if (!cachedIds.length) {
      return;
    }

    const retained = this._retainedImageIds();
    const heldId = cachedIds.find(
      (id) => !isEvictable(this._imageCache.get(id), retained)
    );

    if (heldId === undefined) {
      cachedIds.forEach((id) => this.removeImageLoadObject(id));
    }

    return heldId;
  }

  /**
   * Registers an owner of images outside the cache, such as the segmentations.
   * The cache asks it for its images when it needs room, and evicts none of
   * them, so the owner reports no change of its list.
   *
   * @param getImageIds - gives the ids of the images that the owner needs now
   * @returns a function that ends the registration
   */
  public addImageRetainer(getImageIds: () => Iterable<string>): () => void {
    this._imageRetainers.add(getImageIds);

    return () => {
      this._imageRetainers.delete(getImageIds);
    };
  }

  private _retainedImageIds(): Set<string> {
    const retained = new Set<string>();

    for (const getImageIds of this._imageRetainers) {
      for (const imageId of getImageIds()) {
        retained.add(imageId);
      }
    }

    return retained;
  }

  /** The id of the volume that keeps an image, see `ICachedImage`. */
  private _findSharedCacheKey(
    imageId: string,
    image?: IImage
  ): string | undefined {
    for (const { volumeId, volume } of this._volumeCache.values()) {
      if (volume && containsImage(volume, imageId)) {
        return volumeId;
      }
    }

    for (const [volumeId, imageIds] of this._claimedImageIds) {
      if (imageIds.has(imageId)) {
        return volumeId;
      }
    }

    return image?.sharedCacheKey;
  }

  /**
   * Returns maximum CacheSize allowed
   *
   * @returns maximum allowed cache size
   */
  public getMaxCacheSize = (): number => this._maxCacheSize;

  /**
   * Returns current size of the cache
   *
   * @returns current size of the cache
   */
  public getCacheSize = (): number => this._imageCacheSize;

  /**
   * Returns the unallocated size of the cache
   *
   */
  public getBytesAvailable(): number {
    return this.getMaxCacheSize() - this.getCacheSize();
  }

  /**
   * Deletes the imageId from the image cache
   *
   * @param imageId - imageId
   *
   * @throws Error if the image is part of a shared cache key
   */
  private _decacheImage = (imageId: string, force = false) => {
    const cachedImage = this._imageCache.get(imageId);

    if (!cachedImage) {
      return;
    }

    if (cachedImage.sharedCacheKey && !force) {
      throw new Error(
        'Cannot decache an image with a shared cache key. You need to manually decache the volume first.'
      );
    }

    const { imageLoadObject } = cachedImage;

    this._forgetDerivedImage(imageId, cachedImage.image?.referencedImageId);

    // Cancel any in-progress loading
    if (imageLoadObject?.cancelFn) {
      imageLoadObject.cancelFn();
    }

    if (imageLoadObject?.decache) {
      imageLoadObject.decache();
    }

    this._imageCache.delete(imageId);
  };

  /** Drops one image from the lookup of the images derived from a source. */
  private _forgetDerivedImage(
    imageId: string,
    referencedImageId?: string
  ): void {
    const derived = this._derivedImageIds.get(referencedImageId);

    if (derived?.delete(imageId) && !derived.size) {
      this._derivedImageIds.delete(referencedImageId);
    }
  }

  /**
   * Deletes the volumeId from the volume cache. An image that another cached
   * volume contains goes over to that volume, and the others lose their shared
   * cache key. A removed volume starts no load any more (`isVolumeRemoved`).
   *
   * @param volumeId - volumeId
   *
   */
  private _decacheVolume = (volumeId: string) => {
    const cachedVolume = this._volumeCache.get(volumeId);

    if (!cachedVolume) {
      return;
    }

    const { volumeLoadObject, volume } = cachedVolume;

    if (!volume) {
      // The loader can still be constructing the volume. Retire the entry
      // now so a new request for the same key can start immediately.
      this._volumeCache.delete(volumeId);
      volumeLoadObject.cancelFn?.();
      return;
    }

    // First, so a listener of the cancellation cannot start the load again.
    this._removedVolumes.add(volume);

    if (volume.cancelLoading) {
      volume.cancelLoading();
    }

    if (volume.imageData) {
      volume.imageData.delete();
    }

    if (volumeLoadObject.cancelFn) {
      // Cancel any in-progress loading
      volumeLoadObject.cancelFn();
    }

    // A listener of the cancellation may have put another volume here.
    if (this._volumeCache.get(volumeId) === cachedVolume) {
      this._volumeCache.delete(volumeId);
      this._claimedImageIds.delete(volumeId);
    }

    // The images of the volume, the reduced slices that are not in
    // volume.imageIds included
    for (const [imageId, cachedImage] of this._imageCache) {
      if (cachedImage.sharedCacheKey === volumeId) {
        cachedImage.sharedCacheKey = this._findSharedCacheKey(
          imageId,
          cachedImage.image
        );
      }
    }
  };

  /**
   * Whether a volume left the cache, or was dropped before its loader had made
   * it. Such a volume must not start a load: nothing can cancel that load, and
   * nothing keeps its images. A volume that the cache never held gives false,
   * and so does a volume that was put into the cache again.
   */
  public isVolumeRemoved(volume: IImageVolume): boolean {
    return this._removedVolumes.has(volume);
  }

  /**
   * Deletes all the images and volumes in the cache
   *
   * Relevant events are fired for each decached image (IMAGE_CACHE_IMAGE_REMOVED) and
   * the decached volume (VOLUME_CACHE_VOLUME_REMOVED).
   *
   *
   */
  public purgeCache = (): void => {
    const imageIterator = this._imageCache.keys();

    // need to purge volume cache first to avoid issues with image cache
    // shared cache keys
    this.purgeVolumeCache();

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { value: imageId, done } = imageIterator.next();

      if (done) {
        break;
      }

      this.removeImageLoadObject(imageId, { force: true });
    }
  };

  /**
   * Deletes all the volumes in the cache
   */
  public purgeVolumeCache = (): void => {
    const volumeIterator = this._volumeCache.keys();

    // eslint-disable-next-line no-constant-condition
    while (true) {
      const { value: volumeId, done } = volumeIterator.next();

      if (done) {
        break;
      }

      this.removeVolumeLoadObject(volumeId);
    }
  };

  /**
   * Free space in least recently used order. If a volume supplies its image
   * IDs, evict unrelated frames first. An image that a volume, a retainer or
   * nobody but the cache has stays (`isImageEvictable`).
   *
   * @returns Available bytes, or undefined if eviction could not make room.
   */
  public decacheIfNecessaryUntilBytesAvailable(
    numBytes: number,
    volumeImageIds?: string[]
  ): number | undefined {
    const bytesAvailable = this.getBytesAvailable();

    // If max cache size has not been exceeded, do nothing
    return bytesAvailable >= numBytes
      ? bytesAvailable
      : this._evictUntil(numBytes, this._retainedImageIds(), volumeImageIds);
  }

  private _evictUntil(
    numBytes: number,
    retained: Set<string>,
    volumeImageIds?: string[]
  ): number | undefined {
    // A pending request has no bytes to reclaim. In particular, it may
    // be the request for which we are currently making room. A partial image
    // whose load ended counts no bytes either, but it keeps pixels alive, so
    // it goes in its turn.
    const candidates = Array.from(this._imageCache.values()).filter(
      (entry) =>
        isEvictable(entry, retained) &&
        (entry.sizeInBytes > 0 || (entry.image && !entry.imageLoadObject))
    );
    // Prefer unrelated images, then use the least recently used order
    // within each group. Each candidate can be removed at most once.
    const requested = volumeImageIds?.length
      ? new Set(volumeImageIds)
      : undefined;
    candidates.sort((a, b) => {
      if (requested) {
        const group =
          Number(requested.has(a.imageId)) - Number(requested.has(b.imageId));
        if (group) {
          return group;
        }
      }
      return a.timeStamp - b.timeStamp;
    });

    for (const entry of candidates) {
      // A synchronous removal listener may have replaced or pinned a frame.
      if (
        this._imageCache.get(entry.imageId) !== entry ||
        !isEvictable(entry, retained)
      ) {
        continue;
      }
      this.removeImageLoadObject(entry.imageId);
      const bytesAvailable = this.getBytesAvailable();
      if (bytesAvailable >= numBytes) {
        return bytesAvailable;
      }
    }
  }

  /**
   * Common logic for putting an image into the cache
   *
   * @param imageId - ImageId for the image
   * @param image - The loaded image
   * @param cachedImage - The CachedImage object
   */
  private _putImageCommon(
    imageId: string,
    image: IImage,
    cachedImage: ICachedImage
  ): void {
    if (this._imageCache.get(imageId) !== cachedImage) {
      log.warn(
        'The image was purged from the cache before it completed loading.'
      );
      return;
    }

    if (!image) {
      log.warn('Image is undefined');
      this._dropFailedRequest(imageId, cachedImage);
      return;
    }

    if (image.sizeInBytes === undefined || Number.isNaN(image.sizeInBytes)) {
      throw new Error(
        '_putImageCommon: image.sizeInBytes must not be undefined'
      );
    }
    if (image.sizeInBytes.toFixed === undefined) {
      throw new Error('_putImageCommon: image.sizeInBytes is not a number');
    }

    const isFull = this.getBytesAvailable() < image.sizeInBytes;
    // Collecting these costs time with many large masks, so do it once.
    const retained = isFull ? this._retainedImageIds() : undefined;

    // check if there is enough space in unallocated + image Cache
    if (isFull && !this._canMakeRoom(image.sizeInBytes, retained)) {
      const eventDetails: EventTypes.CacheSizeExceededEventDetail = {
        imageId,
        sizeInBytes: image.sizeInBytes,
      };
      triggerEvent(eventTarget, Events.CACHE_SIZE_EXCEEDED, eventDetails);
      throw new Error(Events.CACHE_SIZE_EXCEEDED);
    }

    // if there is, decache if necessary
    if (isFull) {
      this._evictUntil(image.sizeInBytes, retained);
    }
    // Eviction notifies listeners synchronously. A listener can end the
    // session or replace this entry before the allocation is committed.
    if (this._imageCache.get(imageId) !== cachedImage) {
      return;
    }

    cachedImage.loaded = true;

    cachedImage.image = image;
    this._imageGeneration++;
    cachedImage.sizeInBytes = image.sizeInBytes;
    this.incrementImageCacheSize(cachedImage.sizeInBytes);
    // A volume that contains the image has set the key already.
    cachedImage.sharedCacheKey ??= image.sharedCacheKey;
    const eventDetails: EventTypes.ImageCacheImageAddedEventDetail = {
      image: cachedImage,
    };

    // Add to referencedImageId map if it exists
    if (image.referencedImageId) {
      const derived =
        this._derivedImageIds.get(image.referencedImageId) ?? new Set();

      derived.add(imageId);
      this._derivedImageIds.set(image.referencedImageId, derived);
    }

    triggerEvent(eventTarget, Events.IMAGE_CACHE_IMAGE_ADDED, eventDetails);
  }

  /**
   * Puts a new image load object into the cache
   *
   * First, it creates a CachedImage object and put it inside the imageCache for
   * the imageId. After the imageLoadObject promise resolves to an image,
   * it: 1) adds the image into the correct CachedImage object 2) increments the
   * cache size, 3) triggers IMAGE_CACHE_IMAGE_ADDED  4) Purge the cache if
   * necessary -- if the cache size is greater than the maximum cache size, it
   * iterates over the imageCache and decache them one by one until the cache
   * size becomes less than the maximum allowed cache size
   *
   * fires Events.IMAGE_CACHE_IMAGE_ADDED
   * fires Events.CACHE_SIZE_EXCEEDED if the cache size exceeds the maximum
   *
   * When the request fails, or its image does not fit, a partial image that an
   * earlier stage left stays, and the next request can run.
   *
   * The returned promise rejects only for invalid arguments. Load errors reach
   * callers through imageLoadObject.promise, and caching errors are logged.
   *
   * @param imageId - ImageId for the image
   * @param imageLoadObject - The object that is loading or loaded the image
   */
  public async putImageLoadObject(
    imageId: string,
    imageLoadObject: IImageLoadObject
  ): Promise<void> {
    if (imageId === undefined) {
      log.error('putImageLoadObject: imageId must not be undefined');
      throw new Error('putImageLoadObject: imageId must not be undefined');
    }

    if (imageLoadObject.promise === undefined) {
      log.error(
        'putImageLoadObject: imageLoadObject.promise must not be undefined'
      );
      throw new Error(
        'putImageLoadObject: imageLoadObject.promise must not be undefined'
      );
    }

    const alreadyCached = this._imageCache.get(imageId);
    if (alreadyCached?.imageLoadObject) {
      log.warn(`putImageLoadObject: imageId ${imageId} already in cache`);
      throw new Error('putImageLoadObject: imageId already in cache');
    }

    if (
      imageLoadObject.cancelFn &&
      typeof imageLoadObject.cancelFn !== 'function'
    ) {
      log.error(
        'putImageLoadObject: imageLoadObject.cancel must be a function'
      );
      throw new Error(
        'putImageLoadObject: imageLoadObject.cancel must be a function'
      );
    }

    // Starts with an existing cached image and extend it with information
    // about being loaded.
    const cachedImage: ICachedImage = {
      ...alreadyCached,
      loaded: false,
      imageId,
      sharedCacheKey: this._findSharedCacheKey(imageId),
      imageLoadObject,
      timeStamp: Date.now(),
      sizeInBytes: 0,
    };

    // For some reason we need to put it here after the rework of volumes
    this._imageCache.set(imageId, cachedImage);

    // The failure has its own handler and not a `catch` after this one, which
    // runs later than the handlers of the callers and than IMAGE_LOAD_FAILED. A
    // load that one of them starts must not join the failed request.
    return imageLoadObject.promise.then(
      (image: IImage) => {
        try {
          this._putImageCommon(imageId, image, cachedImage);
        } catch (error) {
          // Callers do not await this promise, so log instead of re-throwing.
          log.warn(`Error in _putImageCommon for image ${imageId}:`, error);
          this._dropFailedRequest(imageId, cachedImage);
        }
      },
      (error) => {
        // Callers already get load errors from imageLoadObject.promise.
        log.debug(`Error caching image ${imageId}:`, error);
        this._dropFailedRequest(imageId, cachedImage);
      }
    );
  }

  /**
   * Drops a request that gave no image, only if the entry for imageId is still
   * cachedImage. A CACHE_SIZE_EXCEEDED listener or a newer load may have
   * replaced it. The partial image of an earlier stage stays in the entry.
   */
  private _dropFailedRequest(imageId: string, cachedImage: ICachedImage): void {
    if (this._imageCache.get(imageId) !== cachedImage) {
      return;
    }

    if (cachedImage.image) {
      cachedImage.imageLoadObject = null;
    } else {
      this._imageCache.delete(imageId);
    }
  }

  /**
   * Puts a new image directly into the cache (synchronous version).
   *
   * The cache keeps a derived image (one with a `referencedImageId`) until
   * `releaseImages` or `removeImageLoadObject`, because no loader can bring its
   * voxels back.
   *
   * @param imageId - ImageId for the image
   * @param image - The loaded image
   */
  public putImageSync(imageId: string, image: IImage): void {
    if (imageId === undefined) {
      throw new Error('putImageSync: imageId must not be undefined');
    }

    if (this._imageCache.has(imageId)) {
      throw new Error('putImageSync: imageId already in cache');
    }

    const cachedImage: ICachedImage = {
      loaded: false,
      imageId,
      sharedCacheKey: this._findSharedCacheKey(imageId),
      pinned: !!image?.referencedImageId,
      imageLoadObject: {
        promise: Promise.resolve(image),
      },
      timeStamp: Date.now(),
      sizeInBytes: 0,
    };

    this._imageCache.set(imageId, cachedImage);

    try {
      this._putImageCommon(imageId, image, cachedImage);
    } catch (error) {
      this._dropFailedRequest(imageId, cachedImage);
      throw error;
    }
  }

  /**
   * Returns the object that is loading a given imageId
   *
   * @param imageId - Image ID
   * @returns IImageLoadObject
   */
  public getImageLoadObject(imageId: string): IImageLoadObject | undefined {
    if (imageId === undefined) {
      throw new Error('getImageLoadObject: imageId must not be undefined');
    }

    const cachedImage = this._imageCache.get(imageId);
    if (!cachedImage) {
      return;
    }

    // Bump time stamp for cached image
    cachedImage.timeStamp = Date.now();

    return cachedImage.imageLoadObject;
  }

  /**
   * It checks the imageCache for the provided imageId, and returns true
   * if the image is loaded, false otherwise. Note, this only checks the imageCache
   * and does not check the volume cache.
   * @param imageId - image Id to check
   * @returns boolean
   */
  public isLoaded(imageId: string): boolean {
    const cachedImage = this._imageCache.get(imageId);

    if (!cachedImage) {
      return false;
    }

    return cachedImage.loaded;
  }

  /**
   * Whether the cache holds the full image of an id, and not a reduced stage or
   * the copy of a neighbouring frame, which a better image can still replace.
   *
   * @internal
   */
  public isImageComplete(imageId: string): boolean {
    const cachedImage = this._imageCache.get(imageId);

    return (
      !!cachedImage?.loaded &&
      this.getImageQuality(imageId) === ImageQualityStatus.FULL_RESOLUTION
    );
  }

  /**
   * Returns the volume that contains the requested imageId. It will check the
   * imageIds inside the volume to find a match.
   *
   * @param imageId - ImageId
   * @returns - Volume object
   */
  public getVolumeContainingImageId(imageId: string):
    | {
        volume: IImageVolume;
        imageIdIndex: number;
      }
    | undefined {
    const volumeIds = Array.from(this._volumeCache.keys());
    const imageIdToUse = imageIdToURI(imageId);

    for (const volumeId of volumeIds) {
      const cachedVolume = this._volumeCache.get(volumeId);

      const volume = cachedVolume?.volume;

      // A volume that holds no image ids, such as one built from a scalar
      // array, cannot contain the image, and the search goes on.
      if (!volume?.imageIds?.length) {
        continue;
      }

      const imageIdIndex = volume.getImageURIIndex(imageIdToUse);

      if (imageIdIndex > -1) {
        return { volume, imageIdIndex };
      }
    }
  }

  /**
   * Returns the cached image from the imageCache for the requested imageId.
   * It first strips the imageId to remove the data loading scheme.
   *
   * @param imageId - Image ID
   * @returns cached image
   */
  public getCachedImageBasedOnImageURI(
    imageId: string
  ): ICachedImage | undefined {
    const exact = this._imageCache.get(imageId);
    if (exact) {
      return exact;
    }
    const imageURIToUse = imageIdToURI(imageId);

    const cachedImageIds = Array.from(this._imageCache.keys());
    const foundImageId = cachedImageIds.find((imageId) => {
      return imageIdToURI(imageId) === imageURIToUse;
    });

    if (!foundImageId) {
      return;
    }

    return this._imageCache.get(foundImageId);
  }

  /**
   * Gives a cached image to the volume that now uses it, so the image stays out
   * of the eviction until that volume leaves the cache. The newest volume takes
   * over the key, as `_putVolumeCommon` does for the frames of a volume, and
   * gives it back to a remaining one when it leaves.
   *
   * @param imageId - the image id of the cached image
   * @param sharedCacheKey - the id of the volume that uses the image
   */
  public setImageSharedCacheKey(imageId: string, sharedCacheKey: string): void {
    const cachedImage = this._imageCache.get(imageId);

    if (cachedImage) {
      const claimed = this._claimedImageIds.get(sharedCacheKey) ?? new Set();

      claimed.add(imageId);
      this._claimedImageIds.set(sharedCacheKey, claimed);
      cachedImage.sharedCacheKey = sharedCacheKey;
    }
  }

  /**
   * Common logic for putting a volume into the cache
   *
   * @param volumeId - VolumeId for the volume
   * @param volume - The loaded volume
   * @param cachedVolume - The CachedVolume object
   */
  private _putVolumeCommon(
    volumeId: string,
    volume: IImageVolume,
    cachedVolume: ICachedVolume
  ): void {
    if (this._volumeCache.get(volumeId) !== cachedVolume) {
      log.warn(
        'The volume was purged from the cache before it completed loading.'
      );
      if (volume && this._volumeCache.get(volumeId)?.volume !== volume) {
        this._removedVolumes.add(volume);
      }
      return;
    }

    cachedVolume.loaded = true;
    cachedVolume.volume = volume;
    this._removedVolumes.delete(volume);

    // If the volume has image IDs, we need to make sure that they are not getting
    // deleted automatically.  Mark the imageIds somehow so that they are discernable from the others.
    volume.imageIds?.forEach((imageId) => {
      const image = this._imageCache.get(imageId);
      if (image) {
        image.sharedCacheKey = volumeId;
      }
    });

    const eventDetails: EventTypes.VolumeCacheVolumeAddedEventDetail = {
      volume: cachedVolume,
    };

    triggerEvent(eventTarget, Events.VOLUME_CACHE_VOLUME_ADDED, eventDetails);
  }

  /**
   * Puts a new volume directly into the cache (synchronous version)
   *
   * @param volumeId - VolumeId for the volume
   * @param volume - The loaded volume
   */
  public putVolumeSync(volumeId: string, volume: IImageVolume): void {
    if (volumeId === undefined) {
      throw new Error('putVolumeSync: volumeId must not be undefined');
    }

    if (this._volumeCache.has(volumeId)) {
      throw new Error('putVolumeSync: volumeId already in cache');
    }

    const cachedVolume: ICachedVolume = {
      loaded: false,
      volumeId,
      volumeLoadObject: {
        promise: Promise.resolve(volume),
      },
      timeStamp: Date.now(),
      sizeInBytes: 0,
    };

    this._volumeCache.set(volumeId, cachedVolume);

    try {
      this._putVolumeCommon(volumeId, volume, cachedVolume);
    } catch (error) {
      this._volumeCache.delete(volumeId);
      throw error;
    }
  }

  /**
   * Puts a new image load object into the cache
   *
   * First, it creates a CachedVolume object and put it inside the volumeCache for
   * the volumeId. After the volumeLoadObject promise resolves to a volume,
   * it: 1) adds the volume into the correct CachedVolume object inside volumeCache
   * 2) increments the cache size, 3) triggers VOLUME_CACHE_VOLUME_ADDED  4) Purge
   * the cache if necessary -- if the cache size is greater than the maximum cache size, it
   * iterates over the imageCache (not volumeCache) and decache them one by one
   * until the cache size becomes less than the maximum allowed cache size
   *
   * fires Events.VOLUME_CACHE_VOLUME_ADDED
   *
   * The returned promise rejects only for invalid arguments. Load errors reach
   * callers through volumeLoadObject.promise.
   *
   * @param volumeId - volumeId of the volume
   * @param volumeLoadObject - The object that is loading or loaded the volume
   */
  public async putVolumeLoadObject(
    volumeId: string,
    volumeLoadObject: IVolumeLoadObject
  ): Promise<void> {
    if (volumeId === undefined) {
      throw new Error('putVolumeLoadObject: volumeId must not be undefined');
    }
    if (volumeLoadObject.promise === undefined) {
      throw new Error(
        'putVolumeLoadObject: volumeLoadObject.promise must not be undefined'
      );
    }
    if (this._volumeCache.has(volumeId)) {
      throw new Error(
        `putVolumeLoadObject: volumeId:${volumeId} already in cache`
      );
    }
    if (
      volumeLoadObject.cancelFn &&
      typeof volumeLoadObject.cancelFn !== 'function'
    ) {
      throw new Error(
        'putVolumeLoadObject: volumeLoadObject.cancel must be a function'
      );
    }

    const cachedVolume: ICachedVolume = {
      loaded: false,
      volumeId,
      volumeLoadObject,
      timeStamp: Date.now(),
      sizeInBytes: 0,
    };

    this._volumeCache.set(volumeId, cachedVolume);

    // As in putImageLoadObject, a load that starts after the failure must not
    // join the failed request.
    return volumeLoadObject.promise.then(
      (volume: IImageVolume) => {
        try {
          this._putVolumeCommon(volumeId, volume, cachedVolume);
        } catch (error) {
          log.error(`Error in _putVolumeCommon for volume ${volumeId}:`, error);
          if (this._volumeCache.get(volumeId) === cachedVolume) {
            this._volumeCache.delete(volumeId);
          }
        }
      },
      () => {
        // Callers already get load errors from volumeLoadObject.promise.
        if (this._volumeCache.get(volumeId) === cachedVolume) {
          this._volumeCache.delete(volumeId);
        }
      }
    );
  }

  /**
   * Returns the object that is loading a given volumeId
   *
   * @param volumeId - Volume ID
   * @returns IVolumeLoadObject
   */
  public getVolumeLoadObject = (
    volumeId: string
  ): IVolumeLoadObject | undefined => {
    if (volumeId === undefined) {
      throw new Error('getVolumeLoadObject: volumeId must not be undefined');
    }

    const cachedVolume = this._volumeCache.get(volumeId);

    if (!cachedVolume) {
      return;
    }

    // Bump time stamp for cached volume (not used for anything for now)
    cachedVolume.timeStamp = Date.now();

    return cachedVolume.volumeLoadObject;
  };

  /**
   * Common logic for putting a geometry into the cache
   *
   * @param geometryId - GeometryId for the geometry
   * @param geometry - The loaded geometry
   * @param cachedGeometry - The CachedGeometry object
   */
  private _putGeometryCommon(
    geometryId: string,
    geometry: IGeometry,
    cachedGeometry: ICachedGeometry
  ): void {
    if (this._geometryCache.get(geometryId) !== cachedGeometry) {
      log.warn(
        'The geometry was purged from the cache before it completed loading.'
      );
      return;
    }

    if (!geometry) {
      log.warn('Geometry is undefined');
      return;
    }

    if (
      geometry.sizeInBytes === undefined ||
      Number.isNaN(geometry.sizeInBytes)
    ) {
      throw new Error(
        '_putGeometryCommon: geometry.sizeInBytes must not be undefined'
      );
    }
    if (geometry.sizeInBytes.toFixed === undefined) {
      throw new Error(
        '_putGeometryCommon: geometry.sizeInBytes is not a number'
      );
    }

    // check if there is enough space in unallocated + geometry Cache
    if (!this.isCacheable(geometry.sizeInBytes)) {
      throw new Error(Events.CACHE_SIZE_EXCEEDED);
    }

    // if there is, decache if necessary
    this.decacheIfNecessaryUntilBytesAvailable(geometry.sizeInBytes);
    if (this._geometryCache.get(geometryId) !== cachedGeometry) {
      return;
    }

    cachedGeometry.loaded = true;
    cachedGeometry.geometry = geometry;
    cachedGeometry.sizeInBytes = geometry.sizeInBytes;
    this.incrementGeometryCacheSize(cachedGeometry.sizeInBytes);

    const eventDetails = {
      geometry: cachedGeometry,
    };

    triggerEvent(
      eventTarget,
      Events.GEOMETRY_CACHE_GEOMETRY_ADDED,
      eventDetails
    );
  }

  /**
   * Puts a new geometry directly into the cache (synchronous version)
   *
   * @param geometryId - GeometryId for the geometry
   * @param geometry - The loaded geometry
   */
  public putGeometrySync(geometryId: string, geometry: IGeometry): void {
    if (geometryId === undefined) {
      throw new Error('putGeometrySync: geometryId must not be undefined');
    }

    if (this._geometryCache.has(geometryId)) {
      throw new Error('putGeometrySync: geometryId already in cache');
    }

    const cachedGeometry: ICachedGeometry = {
      loaded: false,
      geometryId,
      geometryLoadObject: {
        promise: Promise.resolve(geometry),
      },
      timeStamp: Date.now(),
      sizeInBytes: 0,
    };

    this._geometryCache.set(geometryId, cachedGeometry);

    try {
      this._putGeometryCommon(geometryId, geometry, cachedGeometry);
    } catch (error) {
      this._geometryCache.delete(geometryId);
      throw error;
    }
  }

  public putGeometryLoadObject = (
    geometryId: string,
    geometryLoadObject: IGeometryLoadObject
  ): Promise<void> => {
    if (geometryId === undefined) {
      throw new Error(
        'putGeometryLoadObject: geometryId must not be undefined'
      );
    }

    if (geometryLoadObject.promise === undefined) {
      throw new Error(
        'putGeometryLoadObject: geometryLoadObject.promise must not be undefined'
      );
    }

    if (this._geometryCache.has(geometryId)) {
      throw new Error(
        'putGeometryLoadObject: geometryId already present in geometryCache'
      );
    }

    if (
      geometryLoadObject.cancelFn &&
      typeof geometryLoadObject.cancelFn !== 'function'
    ) {
      throw new Error(
        'putGeometryLoadObject: geometryLoadObject.cancel must be a function'
      );
    }

    const cachedGeometry: ICachedGeometry = {
      loaded: false,
      geometryId,
      geometryLoadObject,
      timeStamp: Date.now(),
      sizeInBytes: 0,
    };

    this._geometryCache.set(geometryId, cachedGeometry);

    return geometryLoadObject.promise
      .then((geometry: IGeometry) => {
        try {
          this._putGeometryCommon(geometryId, geometry, cachedGeometry);
        } catch (error) {
          log.debug(
            `Error in _putGeometryCommon for geometry ${geometryId}:`,
            error
          );
          throw error;
        }
      })
      .catch((error) => {
        log.debug(`Error caching geometry ${geometryId}:`, error);
        if (this._geometryCache.get(geometryId) === cachedGeometry) {
          this._geometryCache.delete(geometryId);
        }
        throw error;
      });
  };

  /**
   * Returns the geometry associated with the geometryId
   *
   * @param geometryId - Geometry ID
   * @returns Geometry
   */
  public getGeometry = (geometryId: string): IGeometry | undefined => {
    if (geometryId === undefined) {
      throw new Error('getGeometry: geometryId must not be undefined');
    }

    const cachedGeometry = this._geometryCache.get(geometryId);

    if (!cachedGeometry) {
      return;
    }

    // Bump time stamp for cached geometry
    cachedGeometry.timeStamp = Date.now();

    return cachedGeometry.geometry;
  };

  /**
   * Removes the geometry loader associated with a given Id from the cache
   *
   * It increases the cache size after removing the geometry.
   *
   * fires Events.GEOMETRY_CACHE_GEOMETRY_REMOVED
   *
   * @param geometryId - Geometry ID
   */
  public removeGeometryLoadObject = (geometryId: string): void => {
    if (geometryId === undefined) {
      throw new Error(
        'removeGeometryLoadObject: geometryId must not be undefined'
      );
    }

    const cachedGeometry = this._geometryCache.get(geometryId);

    if (!cachedGeometry) {
      throw new Error(
        'removeGeometryLoadObject: geometryId was not present in geometryCache'
      );
    }

    this.decrementGeometryCacheSize(cachedGeometry.sizeInBytes);

    const eventDetails = {
      geometry: cachedGeometry,
      geometryId,
    };

    triggerEvent(
      eventTarget,
      Events.GEOMETRY_CACHE_GEOMETRY_REMOVED,
      eventDetails
    );
    this._decacheGeometry(geometryId);
  };

  /**
   * Deletes the geometryId from the geometry cache
   *
   * @param geometryId - geometryId
   */
  private _decacheGeometry = (geometryId: string) => {
    const cachedGeometry = this._geometryCache.get(geometryId);

    if (!cachedGeometry) {
      return;
    }

    const { geometryLoadObject } = cachedGeometry;

    // Cancel any in-progress loading
    if (geometryLoadObject.cancelFn) {
      geometryLoadObject.cancelFn();
    }

    if (geometryLoadObject.decache) {
      geometryLoadObject.decache();
    }

    this._geometryCache.delete(geometryId);
  };

  /**
   * Increases the geometry cache size with the provided increment
   *
   * @param increment - bytes length
   */
  public incrementGeometryCacheSize = (increment: number) => {
    this._geometryCacheSize += increment;
  };

  /**
   * Decreases the geometry cache size with the provided decrement
   *
   * @param decrement - bytes length
   */
  public decrementGeometryCacheSize = (decrement: number) => {
    this._geometryCacheSize -= decrement;
  };

  /**
   * Finds the newest cached image that was derived from an image
   *
   * @param referencedImageId - the id of the image that it was derived from
   */
  public getImageByReferencedImageId = (
    referencedImageId: string
  ): IImage | undefined => {
    const newest = Array.from(
      this._derivedImageIds.get(referencedImageId) ?? []
    ).pop();

    return newest ? this._imageCache.get(newest)?.image : undefined;
  };

  /**
   * Returns the image associated with the imageId
   *
   * @param imageId - image ID
   * @param minQuality - the minimum image quality to fetch
   * @returns Image
   */
  public getImage = (
    imageId: string,
    minQuality = ImageQualityStatus.FAR_REPLICATE
  ): IImage | undefined => {
    if (imageId === undefined) {
      throw new Error('getImage: imageId must not be undefined');
    }

    const cachedImage = this._imageCache.get(imageId);

    if (!cachedImage) {
      return;
    }
    // Bump time stamp for cached volume (not used for anything for now)
    cachedImage.timeStamp = Date.now();

    if (cachedImage.image?.imageQualityStatus < minQuality) {
      return;
    }

    return cachedImage.image;
  };

  /**
   * Sets a partial image of a frame, allowing another load to occur. It
   * never replaces an image by one of a worse quality
   * (`ImageQualityStatus`, an image without one being of full resolution):
   * a copy of another frame (a replicate) is worse than any data of the
   * frame itself, so a replicate replaces only an image of a lower quality,
   * while data of the frame itself also replaces an image of its own quality
   * (a decode again). An image that is kept keeps its entry as it was.
   * Without a partial image, the current image stays and only the load state
   * changes.
   * This will not cancel any in flight requests, but will remove any partial
   * loaded requests.
   *
   * @param imageId - image ID
   * @param partialImage - partial image to use
   * @param removeImageLoadObject - drops the load object of an entry that is
   *   not loaded, so that a new request can run
   * @returns whether the partial image is now the image of the entry
   */
  public setPartialImage(
    imageId: string,
    partialImage?: IImage,
    removeImageLoadObject = false
  ): boolean {
    if (partialImage && !this.takesPartialImage(imageId, partialImage)) {
      return false;
    }

    if (partialImage) {
      this._imageGeneration++;
    }

    const cachedImage = this._imageCache.get(imageId);
    if (!cachedImage) {
      if (partialImage) {
        this._imageCache.set(imageId, {
          image: partialImage,
          imageId,
          sharedCacheKey: this._findSharedCacheKey(imageId, partialImage),
          loaded: false,
          timeStamp: Date.now(),
          sizeInBytes: 0,
        });
      }
      return !!partialImage;
    }
    if (cachedImage.loaded) {
      cachedImage.loaded = false;
      cachedImage.imageLoadObject = null;
      this.incrementImageCacheSize(-cachedImage.sizeInBytes);
      cachedImage.sizeInBytes = 0;
      cachedImage.image = partialImage || cachedImage.image;
    } else {
      if (removeImageLoadObject) {
        cachedImage.imageLoadObject = null;
      }
      cachedImage.image = partialImage || cachedImage.image;
    }

    return !!partialImage;
  }

  /**
   * Whether a partial image may replace the image of an entry: there is no
   * image, the partial image is better, or it is data of the frame itself
   * (not a replicate) of the same quality.
   */
  private takesPartialImage(imageId: string, partialImage: IImage): boolean {
    const current = this.getImageQuality(imageId);

    if (current === undefined) {
      return true;
    }

    const quality =
      partialImage.imageQualityStatus ?? ImageQualityStatus.FULL_RESOLUTION;

    if (quality === current) {
      return quality >= ImageQualityStatus.SUBRESOLUTION;
    }

    return quality > current;
  }

  /**
   * A number that changes whenever an image reaches the cache. A reader that
   * remembers a missing image compares it to know the miss may be stale.
   */
  public getImageGeneration(): number {
    return this._imageGeneration;
  }

  /** Gets the current image quality for the given image id */
  public getImageQuality(imageId: string) {
    const image = this._imageCache.get(imageId)?.image;
    return image
      ? image.imageQualityStatus || ImageQualityStatus.FULL_RESOLUTION
      : undefined;
  }

  /**
   * Returns the volume associated with the volumeId
   *
   * @param volumeId - Volume ID
   * @param allowPartialMatch - If true, the volumeId can be a partial match
   * @returns Volume
   */
  public getVolume = (
    volumeId: string,
    allowPartialMatch = false
  ): IImageVolume | IBaseStreamingImageVolume | undefined => {
    if (volumeId === undefined) {
      throw new Error('getVolume: volumeId must not be undefined');
    }

    const cachedVolume = this._volumeCache.get(volumeId);

    if (!cachedVolume) {
      return allowPartialMatch
        ? [...this._volumeCache.values()].find(
            (cv) => cv.volume && cv.volumeId.includes(volumeId)
          )?.volume
        : undefined;
    }

    cachedVolume.timeStamp = Date.now();

    return cachedVolume.volume;
  };

  /**
   * Retrieves an array of image volumes from the cache. A volume that its
   * loader still makes is not in it.
   * @returns An array of image volumes.
   */
  public getVolumes = (): IImageVolume[] => {
    return Array.from(
      this._volumeCache.values(),
      (cachedVolume) => cachedVolume.volume
    ).filter(Boolean);
  };

  /**
   * Filters the cached volumes by the specified reference volume ID.
   * @param volumeId - The ID of the reference volume.
   * @returns An array of image volumes that have the specified reference volume ID.
   */
  public filterVolumesByReferenceId = (volumeId: string): IImageVolume[] => {
    const cachedVolumes = this.getVolumes();

    return cachedVolumes.filter((volume) => {
      return volume.referencedVolumeId === volumeId;
    });
  };

  /**
   * Removes the image loader associated with a given Id from the cache
   *
   * It increases the cache size after removing the image.
   *
   * fires Events.IMAGE_CACHE_IMAGE_REMOVED
   *
   * @param imageId - Image ID
   */
  public removeImageLoadObject = (
    imageId: string,
    { force = false }: { force?: boolean } = {}
  ): void => {
    if (imageId === undefined) {
      throw new Error('removeImageLoadObject: imageId must not be undefined');
    }

    const cachedImage = this._imageCache.get(imageId);

    if (!cachedImage) {
      throw new Error(
        'removeImageLoadObject: imageId was not present in imageCache'
      );
    }

    this._decacheImage(imageId, force);

    this.incrementImageCacheSize(-cachedImage.sizeInBytes);

    const eventDetails = {
      image: cachedImage,
      imageId,
    };

    triggerEvent(eventTarget, Events.IMAGE_CACHE_IMAGE_REMOVED, eventDetails);
  };

  /**
   * Removes the volume loader associated with a given Id from the cache
   *
   * It increases the cache size after removing the image.
   *
   * fires Events.VOLUME_CACHE_VOLUME_REMOVED
   *
   * @param imageId - ImageId
   */
  public removeVolumeLoadObject = (volumeId: string): void => {
    if (volumeId === undefined) {
      throw new Error('removeVolumeLoadObject: volumeId must not be undefined');
    }

    const cachedVolume = this._volumeCache.get(volumeId);

    if (!cachedVolume) {
      throw new Error(
        'removeVolumeLoadObject: volumeId was not present in volumeCache'
      );
    }

    const eventDetails = {
      volume: cachedVolume,
      volumeId,
    };

    triggerEvent(eventTarget, Events.VOLUME_CACHE_VOLUME_REMOVED, eventDetails);
    this._decacheVolume(volumeId);
  };

  /**
   * Increases the image cache size with the provided increment
   *
   * @param increment - bytes length
   */
  public incrementImageCacheSize = (increment: number) => {
    this._imageCacheSize += increment;
  };

  /**
   * Decreases the image cache size with the provided decrement
   *
   * @param decrement - bytes length
   */
  public decrementImageCacheSize = (decrement: number) => {
    this._imageCacheSize -= decrement;
  };

  public getGeometryLoadObject = (
    geometryId: string
  ): IGeometryLoadObject | undefined => {
    if (geometryId === undefined) {
      throw new Error(
        'getGeometryLoadObject: geometryId must not be undefined'
      );
    }

    const cachedGeometry = this._geometryCache.get(geometryId);

    if (!cachedGeometry) {
      return;
    }

    cachedGeometry.timeStamp = Date.now();

    return cachedGeometry.geometryLoadObject;
  };
}

/** Whether nothing holds an image, see `Cache.isImageEvictable`. */
function isEvictable(entry: ICachedImage, retained: Set<string>): boolean {
  return !entry.sharedCacheKey && !entry.pinned && !retained.has(entry.imageId);
}

/** Whether a volume reads its voxels from the cached image of an id. */
function containsImage(volume: IImageVolume, imageId: string): boolean {
  return volume.getImageIdIndex
    ? volume.getImageIdIndex(imageId) >= 0
    : !!volume.imageIds?.includes(imageId);
}

/**
 * This module deals with Caching of images and volumes
 * The cache has two main components: a volatile portion for images and a
 * non-volatile portion for volumes. Individual 2D images are volatile and
 * will be replaced by new images hitting the cache. When you allocate volumes,
 * these are non-volatile and reserve a block of memory from the cache.
 * Volumes must be released manually.
 * We will have a shared block of memory allocated for the entire cache, e.g. 1GB
 * which will be shared for images and volumes.
 *
 * **When a new image is added:**
 * We check if there is enough unallocated + volatile space for the single image
 *
 * if so
 * - We allocate the image in image cache, and if necessary oldest images
 * are decached to match the maximumCacheSize criteria
 * - If a volume contains that imageId, copy it over using TypedArray's set method.
 * If no volumes contain the imageId, the image is fetched by image loaders
 *
 * If not (cache is mostly/completely full with volumes)
 * - throw that the cache does not have enough working space to allocate the image
 *
 *
 * **When a new volume is added:**
 * Check if there is enough unallocated + volatile space to allocate the volume:
 *
 * If so:
 * - Decache oldest images which won't be included in this volume until
 * we have enough free space for the volume
 * - If not enough space from previous space, decache images that will be included
 * in the volume until we have enough free space (These will need to be re-fetched,
 * but we must do this not to straddle over the given memory limit, even for a
 * short time, as this may crash the app)
 * - At this point, if any of the frames (indexed by imageId) are present in the volatile
 * image cache, copy these over to the volume now
 *
 * If not (cache is mostly/completely full with volumes),
 * - throw that the cache does not have enough working space to allocate the volume.
 *
 */
const cache = new Cache();
export default cache;
export { Cache, cache }; // for documentation
