import * as metaData from '../../metaData';
import {
  Events,
  ImageQualityStatus,
  MetadataModules,
  RequestType,
} from '../../enums';
import eventTarget from '../../eventTarget';
import imageLoadPoolManager from '../../requestPool/imageLoadPoolManager';
import type {
  DeliveredRegion,
  IImage,
  IImagesLoader,
  ImageLoadListener,
  ImageLoadRequests,
  ImageVolumeProps,
  IStreamingVolumeProperties,
  ScalingParameters,
} from '../../types';
import { boundsOfFrame } from '../../utilities/voxelGrid';
import cache from '../cache';
import {
  canStreamCTAsInt16,
  decodedCTFitsInt16,
  fitsCTFrame,
  getVolumeTextureDataType,
  widenDataTypeForFrame,
} from '../volumeDataType';
import { promoteVolume, setVolumeTextureType } from '../compactFrame';
import ProgressiveIterator from '../../utilities/ProgressiveIterator';
import imageRetrieveMetadataProvider from '../../utilities/imageRetrieveMetadataProvider';
import getScalingParameters from '../../utilities/getScalingParameters';
import { getScalingMode } from '../../utilities/getScalingMode';
import {
  getAppliedSuvFactors,
  getSuvFactors,
  toPTScaling,
} from '../../internal/suvScaling';
import { hasFloatScalingParameters } from '../../utilities/hasFloatScalingParameters';
import autoLoad from '../../utilities/autoLoad';
import triggerEvent from '../../utilities/triggerEvent';
import ImageVolume from './ImageVolume';
import ProgressiveRetrieveImages from '../../loaders/ProgressiveRetrieveImages';
import untilImageCached from '../../loaders/untilImageCached';
import { canRenderFloatTextures } from '../../init';
import { loadAndCacheImage } from '../../loaders/imageLoader';
import { finalRetrieveOptions } from '../../loaders/retrieveQuality';
import { coreLog } from '../../utilities/logger';

const log = coreLog.getLogger('cache', 'BaseStreamingImageVolume');
const requestTypeDefault = RequestType.Prefetch;
const TAKE_IN_BATCH_MS = 8;
const IMAGE_REMOVED = 'The image left the cache';

/**
 * One load of a volume, from its first request to its end or its cancel. The
 * object is the identity of the load: a result that arrives after another load
 * took its place, or after a cancel, belongs to no load and changes nothing.
 */
type VolumeLoad = {
  abort: AbortController;
  /** How many requests run now for a frame, by its index. */
  requested: Map<number, number>;
};

/**
 * Streaming Image Volume Class that extends ImageVolume base class.
 * It implements load method to load the imageIds and insert them into the volume.
 *
 * `cachedFrames` and `failedFrames` are the one record of the load state of each
 * frame, by its index in `imageIds`. A frame is loaded at full resolution only.
 * It failed when its load ended without that image. Any other frame is still to
 * come. The numbers of the load events and `loadStatus.loaded` follow from it.
 */
export class BaseStreamingImageVolume
  extends ImageVolume
  implements IImagesLoader
{
  private framesLoaded = 0;
  /** The frames of a PET whose values are not in SUV, by index in `imageIds`. */
  private readonly framesNotInSuv = new Set<number>();
  /** The `scaling` that the loading gave this volume. */
  private loadedScaling?: ImageVolume['scaling'];
  private framesUpdated = 0;
  /** The quality that arrived for each frame. */
  protected cachedFrames: ImageQualityStatus[] = [];
  /**
   * The frames that failed, each with the size of the image that the full cache
   * refused, or 0 for any other failure.
   */
  private readonly failedFrames = new Map<number, number>();
  /** The listener of `listenForCachedImages`, while this volume loads. */
  private markOnImageCached: ((event) => void) | null = null;
  /**
   * The images of this load that the cache does not hold although it was given
   * them: the size of one that it refused, or 0 for one that was removed. An
   * image leaves the list when it reaches the cache.
   */
  private readonly missingImages = new Map<string, number>();
  private currentLoad?: VolumeLoad;
  /** Counts the cancels, which end the requests handed out before them. */
  private cancelCount = 0;
  /** True while an IMAGE_VOLUME_MODIFIED waits for its microtask. */
  private volumeModifiedPending = false;

  loadStatus: {
    loaded: boolean;
    loading: boolean;
    cancelled: boolean;
    callbacks: Array<(...args: unknown[]) => void>;
  };
  imagesLoader: IImagesLoader = this;

  constructor(
    imageVolumeProperties: ImageVolumeProps,
    streamingProperties: IStreamingVolumeProperties
  ) {
    super(imageVolumeProperties);
    this.loadStatus = streamingProperties.loadStatus;
    this.totalNumFrames = this.imageIds.length;
    if (
      this.dataType === 'Float32Array' &&
      this.metadata.Modality === 'CT' &&
      this.metadata.BitsAllocated === 16 &&
      this.voxelManager.numberOfComponents === 1 &&
      canStreamCTAsInt16(this.imageIds)
    ) {
      // No mapper is bound yet. A device without float filtering can now
      // use its integer texture from the very first frame.
      this.imageData.set({ dataType: 'Int16Array' }, true);
    }
  }

  private checkFrameStorage(imageId: string, image: IImage) {
    if (this.voxelManager.numberOfComponents === 1) {
      const dataType = widenDataTypeForFrame(this.dataType, image);

      if (dataType !== this.dataType) {
        promoteVolume(this, dataType);
        return;
      }
    }
    if (
      this.dataType === 'Float32Array' &&
      getVolumeTextureDataType(this) === 'Int16Array' &&
      image &&
      !fitsCTFrame(image, getScalingParameters(imageId))
    ) {
      setVolumeTextureType(this, 'Float32Array');
    }
  }

  /**
   * Adds what arrived of an image, by its record in `cachedFrames`, to the
   * composite that the readers of its slice ask.
   */
  protected recordImageDelivery(imageIdIndex: number): void {
    this.recordFrameDelivery(
      this.imageIdIndexToFrameIndex(imageIdIndex),
      this.cachedFrames[imageIdIndex]
    );
  }

  protected invalidateVolume(immediate: boolean): void {
    const { numFrames } = this;

    // Every frame now holds other data, such as the next dimension group of a
    // dynamic volume. The record of the deliveries and every derived
    // representation describe the old data, so the composite starts again from
    // the deliveries of the data that the grid now shows. Each texture refills.
    this.resetCompositeVoxelManager();

    for (let i = 0; i < numFrames; i++) {
      this.voxelManager?.invalidateSlice?.(i);
    }

    this.markAllTexturesDirty();

    this.modified();

    if (immediate) {
      autoLoad(this.volumeId);
    }
  }

  /** The frames that failed or loaded. */
  private get framesProcessed(): number {
    return this.framesLoaded + this.failedFrames.size;
  }

  /** Whether the full image of a frame arrived. */
  protected isFrameLoaded(imageIdIndex: number): boolean {
    return (
      this.cachedFrames[imageIdIndex] === ImageQualityStatus.FULL_RESOLUTION
    );
  }

  /** Whether the load is done with a frame, with its full image or without. */
  private isFrameSettled(imageIdIndex: number): boolean {
    return (
      this.isFrameLoaded(imageIdIndex) || this.failedFrames.has(imageIdIndex)
    );
  }

  /**
   * It cancels loading the images of the volume. It sets the loading status to false
   * and filters any imageLoad request in the requestPoolManager that has the same
   * volumeId, then fires `IMAGE_VOLUME_LOADING_CANCELLED`. The images that are
   * still on their way can reach the cache, and change nothing in the volume. A
   * request that `getImageLoadRequests` gave before the cancel starts no load.
   */
  public cancelLoading = (): void => {
    const { loadStatus } = this;

    if (!loadStatus) {
      return;
    }

    this.cancelCount++;
    const hadQueuedRequests = this.removeQueuedRequests();

    if (!loadStatus.loading && !hadQueuedRequests) {
      return;
    }

    // Set to not loading.
    loadStatus.loading = false;
    loadStatus.cancelled = true;
    this.currentLoad?.abort.abort();
    this.currentLoad = undefined;
    this.failedFrames.clear();
    this.stopListeningForCachedImages();

    // Remove all the callback listeners
    this.clearLoadCallbacks();

    // A progressive load removed the prefetch of other loaders; they can
    // queue it again.
    triggerEvent(eventTarget, Events.IMAGE_VOLUME_LOADING_CANCELLED, {
      volumeId: this.volumeId,
    });
  };

  /**
   * Removes the requests that wait in the pool for this volume, and leaves those
   * of a newer volume with the same id.
   *
   * @returns whether there were any
   */
  private removeQueuedRequests(): boolean {
    const cachedVolume = cache.getVolume(this.volumeId);
    let removed = false;

    if (cachedVolume && cachedVolume !== (this as unknown)) {
      return removed;
    }

    imageLoadPoolManager.filterRequests(({ additionalDetails }) => {
      const keep = additionalDetails?.volumeId !== this.volumeId;
      removed ||= !keep;
      return keep;
    });

    return removed;
  }

  /**
   * The frames whose request waits in the pool, by the details that
   * `getImageLoadRequests` gives each request.
   */
  private queuedFrames(): Set<number> {
    const frames = new Set<number>();

    for (const requestsByPriority of Object.values(
      imageLoadPoolManager.getRequestPool()
    )) {
      for (const requests of Object.values(requestsByPriority)) {
        for (const { additionalDetails } of requests) {
          const imageIdIndex = additionalDetails?.imageIdIndex;

          if (
            additionalDetails?.volumeId === this.volumeId &&
            typeof imageIdIndex === 'number'
          ) {
            frames.add(imageIdIndex);
          }
        }
      }
    }

    return frames;
  }

  /**
   * Clear the load callbacks
   */
  public clearLoadCallbacks(): void {
    this.loadStatus.callbacks = [];
  }

  /**
   * Ends the load when no frame is still to come: the IMAGE_VOLUME_MODIFIED
   * that waits, the load callbacks and IMAGE_VOLUME_LOADING_COMPLETED. The
   * volume is loaded only when every frame is. With a failed one, the load ends
   * with `loaded: false` and `success: false`, and `load` asks for it again. The
   * volume asks no rendering engine to render while it loads: each render
   * path that shows it follows these events and renders when its own picture
   * changes.
   *
   * @param evt - what is known of the frame that was settled last
   */
  protected callLoadStatusCallback(evt) {
    const { volumeId, loadStatus, metadata, totalNumFrames } = this;
    const { FrameOfReferenceUID } = metadata;

    if (this.framesProcessed === totalNumFrames) {
      // Check final quality, edits, evictions and every dimension group.
      // A live texture uses the same policy as one mounted after loading.
      if (
        this.framesLoaded === totalNumFrames &&
        this.dataType === 'Float32Array' &&
        metadata.Modality === 'CT' &&
        metadata.BitsAllocated === 16 &&
        this.imageData
      ) {
        setVolumeTextureType(
          this,
          decodedCTFitsInt16(this.imageIds) ? 'Int16Array' : 'Float32Array'
        );
      }
      if (this.failedFrames.size && this.imagesLoader === this) {
        // An application can have queued a failed frame once more.
        this.queuedFrames().forEach((index) => this.failedFrames.delete(index));
      }
    }

    if (this.framesProcessed === totalNumFrames) {
      loadStatus.loaded = this.framesLoaded === totalNumFrames;
      loadStatus.loading = false;
      this.flushVolumeModified();
      this.stopListeningForCachedImages();

      // A callback can load the volume again, with a callback of its own.
      const { callbacks } = loadStatus;
      const result = { ...evt, ...this.loadResult() };
      this.clearLoadCallbacks();
      callbacks.forEach((callback) => callback(result));

      const eventDetail = {
        FrameOfReferenceUID,
        volumeId: volumeId,
      };

      triggerEvent(
        eventTarget,
        Events.IMAGE_VOLUME_LOADING_COMPLETED,
        eventDetail
      );
    }
  }

  /** What a load callback learns of the state of the volume. */
  private loadResult() {
    const { framesLoaded, framesProcessed, framesUpdated } = this;
    const { numFrames, totalNumFrames } = this;

    return {
      success: this.loadStatus.loaded,
      framesLoaded,
      framesProcessed,
      framesUpdated,
      numFrames,
      totalNumFrames,
    };
  }

  protected updateTextureAndTriggerEvents(
    imageIdIndex,
    imageId,
    imageQualityStatus = ImageQualityStatus.FULL_RESOLUTION
  ) {
    const { cachedFrames } = this;
    // `cachedFrames` holds one entry for each image id, and not for each slice:
    // the dimension groups of a dynamic volume share the slices of the grid.
    const currentStatus = cachedFrames[imageIdIndex];
    if (currentStatus > imageQualityStatus) {
      // This is common for initial versus decimated images.
      return;
    }

    if (this.isFrameLoaded(imageIdIndex)) {
      // Sometimes the frame can be delivered multiple times, so just return
      // here if that happens
      return;
    }
    const complete = imageQualityStatus === ImageQualityStatus.FULL_RESOLUTION;
    cachedFrames[imageIdIndex] = imageQualityStatus;
    this.framesUpdated++;
    if (complete) {
      this.framesLoaded++;
      this.failedFrames.delete(imageIdIndex);
    }

    // Record the delivery before any event: a listener of the last frame's
    // LOADING_COMPLETED reads the record, and no later event clears its read.
    this.markFrameTexturesDirty(this.imageIdIndexToFrameIndex(imageIdIndex));
    this.recordImageDelivery(imageIdIndex);
    this.queueVolumeModified();

    if (complete) {
      this.callLoadStatusCallback({
        imageIdIndex,
        imageId,
        complete,
        imageQualityStatus,
      });
    }
  }

  /**
   * Fires IMAGE_VOLUME_MODIFIED once for the deliveries of one task: an image
   * and the copies of it that a progressive load puts into the frames near
   * it, or a batch of the images that the cache already held. The event
   * fires in a microtask, before any render, so a listener still sees each
   * change before it is drawn, once instead of once for each frame.
   */
  private queueVolumeModified(): void {
    if (this.volumeModifiedPending) {
      return;
    }

    this.volumeModifiedPending = true;
    queueMicrotask(() => this.flushVolumeModified());
  }

  /**
   * Fires the IMAGE_VOLUME_MODIFIED that waits, if any, with the state of the
   * load now. The end of a load calls it before LOADING_COMPLETED, so the
   * last change comes before the end, as each delivery did.
   */
  protected flushVolumeModified(): void {
    if (!this.volumeModifiedPending) {
      return;
    }

    this.volumeModifiedPending = false;
    triggerEvent(eventTarget, Events.IMAGE_VOLUME_MODIFIED, {
      FrameOfReferenceUID: this.metadata.FrameOfReferenceUID,
      volumeId: this.volumeId,
      numberOfFrames: this.numFrames,
      framesProcessed: this.framesProcessed,
    });
  }

  /**
   * Marks a frame when the image of that frame reaches the cache.
   *
   * This volume reads the voxels of a frame from the image of the cache, and
   * the image reaches the cache after the loader delivers it. A mark that runs
   * before the image arrives reads nothing, and nothing marks the frame again,
   * so the frame keeps whatever it held: it stays empty, or it keeps the
   * replicate of a neighbour that a progressive loader put there first. A
   * sagittal or a coronal view then shows a black line, or a block of one
   * frame repeated.
   *
   * `cache.setPartialImage`, which is how a replicate reaches the cache, sends
   * no event, so this member hears the arrival of real images only. The
   * delivery path marks the frame for a replicate.
   *
   * The cache adds an image before the loader calls `successCallback`, so a
   * first image arrives here with no quality yet, and `successCallback`
   * records it. A known quality belongs to a delivery whose reduction ran
   * before its image arrived, so the record runs again.
   */
  protected listenForCachedImages(): void {
    if (this.markOnImageCached) {
      return;
    }

    this.markOnImageCached = (event) => {
      const { imageId } = event.detail?.image ?? {};
      const imageIdIndex = imageId ? this.getImageIdIndex(imageId) : -1;

      if (imageIdIndex == null || imageIdIndex < 0) {
        return;
      }

      this.missingImages.delete(imageId);
      this.checkFrameStorage(imageId, event.detail.image.image);
      this.checkFrameScaling(imageIdIndex, event.detail.image.image);
      this.markFrameTexturesDirty(this.imageIdIndexToFrameIndex(imageIdIndex));

      if (this.cachedFrames[imageIdIndex] !== undefined) {
        this.recordImageDelivery(imageIdIndex);
      }
    };

    eventTarget.addEventListener(
      Events.IMAGE_CACHE_IMAGE_ADDED,
      this.markOnImageCached
    );
    eventTarget.addEventListener(
      Events.CACHE_SIZE_EXCEEDED,
      this.noteRefusedImage
    );
    eventTarget.addEventListener(
      Events.IMAGE_CACHE_IMAGE_REMOVED,
      this.noteRemovedImage
    );
  }

  /** The cache refuses an image before the loader delivers it to the volume. */
  private noteRefusedImage = (event): void => {
    const { imageId, sizeInBytes } = event.detail;

    if (this.getImageIdIndex(imageId) !== undefined) {
      this.missingImages.set(imageId, sizeInBytes);
    }
  };

  /**
   * An image left the cache during the load. A volume whose voxel manager holds
   * the voxels itself needs no image.
   */
  private noteRemovedImage = (event): void => {
    const { imageId } = event.detail;
    const imageIdIndex = this.getImageIdIndex(imageId);

    if (imageIdIndex === undefined || !this.voxelManager.invalidateSlice) {
      return;
    }

    const wasLoaded = this.isFrameLoaded(imageIdIndex);

    this.missingImages.set(imageId, 0);
    this.forgetFrames([imageIdIndex]);

    if (wasLoaded) {
      this.failMissingFrame(imageId);
    }
  };

  /** Stops the volume listening for the images that reach the cache. */
  protected stopListeningForCachedImages(): void {
    if (!this.markOnImageCached) {
      return;
    }

    eventTarget.removeEventListener(
      Events.IMAGE_CACHE_IMAGE_ADDED,
      this.markOnImageCached
    );
    eventTarget.removeEventListener(
      Events.CACHE_SIZE_EXCEEDED,
      this.noteRefusedImage
    );
    eventTarget.removeEventListener(
      Events.IMAGE_CACHE_IMAGE_REMOVED,
      this.noteRemovedImage
    );
    this.missingImages.clear();
    this.markOnImageCached = null;
  }

  public successCallback(imageId: string, image) {
    const imageIdIndex = this.getImageIdIndex(imageId);
    const { imageQualityStatus } = image;

    // check if the load was cancelled while we were waiting for the image
    // if so we don't want to do anything
    if (this.loadStatus.cancelled) {
      log.warn(
        'volume load cancelled, returning for imageIdIndex: ',
        imageIdIndex
      );
      return;
    }

    // This volume reads its voxels from the cache, so an image that the cache
    // does not hold did not arrive. A better stage may still follow a reduced
    // one, and the loader reports a frame that gets no final image. The copy of
    // a nearby frame is no answer to the request of this one.
    const quality = imageQualityStatus ?? ImageQualityStatus.FULL_RESOLUTION;
    const isFull = quality === ImageQualityStatus.FULL_RESOLUTION;

    if (
      quality >= ImageQualityStatus.SUBRESOLUTION &&
      (this.missingImages.has(imageId) ||
        (isFull && this.isFullImageMissing(imageId)))
    ) {
      // `callLoadImage` decides on the frame when its last request is over.
      const isDecidedLater =
        this.imagesLoader === this &&
        this.currentLoad?.requested.has(imageIdIndex);

      if (isFull && this.loadStatus.loading && !isDecidedLater) {
        this.failMissingFrame(imageId);
      }
      return;
    }

    // Progressive loaders may deliver before the cache event.
    this.checkFrameStorage(imageId, image);
    this.checkFrameScaling(imageIdIndex, image);
    this.updateTextureAndTriggerEvents(
      imageIdIndex,
      imageId,
      imageQualityStatus
    );

    this.checkDimensionGroupCompletion(imageIdIndex);
  }

  public errorCallback(imageId, permanent, error) {
    // As for an image, a failure after the cancel says nothing about this volume.
    if (!permanent || this.loadStatus.cancelled) {
      return;
    }

    this.failFrame(imageId, error);
  }

  /**
   * Whether the cache holds the image of a frame at this quality. A volume whose
   * voxel manager holds the voxels itself needs no image.
   */
  protected holdsImage(
    imageId: string,
    quality = ImageQualityStatus.FULL_RESOLUTION
  ): boolean {
    return (
      !this.voxelManager.invalidateSlice || !!cache.getImage(imageId, quality)
    );
  }

  /**
   * Whether a load delivered the full image of a frame, and the cache does not
   * have it: the image was removed or replaced on its way. A loader can deliver
   * an image a moment before the cache stores it, while the load lasts.
   */
  private isFullImageMissing(imageId: string): boolean {
    const isOnItsWay =
      this.loadStatus.loading &&
      !cache.isLoaded(imageId) &&
      !!cache.getImageLoadObject(imageId);

    return !!this.currentLoad && !this.holdsImage(imageId) && !isOnItsWay;
  }

  /** Fails a frame whose image the cache refused, or does not hold any more. */
  private failMissingFrame(imageId: string): void {
    const refusedBytes = this.missingImages.get(imageId);

    this.failFrame(
      imageId,
      new Error(refusedBytes ? Events.CACHE_SIZE_EXCEEDED : IMAGE_REMOVED),
      refusedBytes
    );
  }

  /**
   * Counts a frame that ends the load without its full image. A frame that
   * several requests ask for fails once, and never after it loaded.
   */
  private failFrame(imageId: string, error: unknown, refusedBytes = 0): void {
    const imageIdIndex = this.getImageIdIndex(imageId);

    if (this.isFrameSettled(imageIdIndex)) {
      log.warn(`a settled frame of ${this.volumeId} failed again`, error);
      return;
    }

    this.failedFrames.set(imageIdIndex, refusedBytes);
    this.callLoadStatusCallback({ imageId, imageIdIndex, error });

    const eventDetail = {
      error,
      imageIdIndex,
      imageId,
    };

    triggerEvent(eventTarget, Events.IMAGE_LOAD_ERROR, eventDetail);
  }

  /**
   * Loads the images that the volume does not have yet. A volume that loads
   * already starts no second load, and the callback is called when that load
   * ends. The load can be one of an application, which took the requests of
   * `getImageLoadRequests` and queued them in the image load pool: the volume
   * then asks only for the frames that no request covers.
   *
   * A load that ended with failed frames is not final: a later call asks for them
   * again. The images that the full cache refused wait until it has room, so
   * until then the callback is called at once.
   *
   * A volume that left the cache starts no load (`cache.isVolumeRemoved`), and
   * does not call the callback.
   *
   * @param callback - Called when the load ends. `success` tells whether every
   *   frame is loaded.
   */
  public load(callback?: (...args: unknown[]) => void): void {
    const { loadStatus } = this;
    const isRemoved = cache.isVolumeRemoved(this);

    if (loadStatus.loading) {
      if (callback) {
        loadStatus.callbacks.push(callback);
      }
      if (this.imagesLoader === this) {
        this.queueMissingRequests();
      }

      return;
    }

    if (!isRemoved) {
      this.forgetLostFrames();
    }

    if (loadStatus.loaded) {
      const { numFrames, totalNumFrames } = this;

      callback?.({
        success: true,
        framesLoaded: totalNumFrames,
        framesProcessed: totalNumFrames,
        numFrames,
        totalNumFrames,
      });
      return;
    }

    if (isRemoved) {
      log.warn(`volume ${this.volumeId} left the cache, so it does not load`);
      return;
    }

    if (!this.canLoadMissingFrames()) {
      callback?.(this.loadResult());
      return;
    }

    if (callback) {
      loadStatus.callbacks.push(callback);
    }

    this.failedFrames.clear();
    this.startLoad(this.queuedFrames().size ? this : this.createImagesLoader());
    this._prefetchImageIds();

    if (this.isLoadingProgressively()) {
      this.removeOtherPrefetchRequests();
    }

    this.takeInCachedImages();
  }

  /** The loader of the retrieve configuration of this volume, or the volume. */
  private createImagesLoader(): IImagesLoader {
    if (this.isDynamicVolume()) {
      return this;
    }

    const { transferSyntaxUID } =
      metaData.get(MetadataModules.TRANSFER_SYNTAX, this.imageIds[0]) || {};
    const configuration = metaData.get(
      imageRetrieveMetadataProvider.IMAGE_RETRIEVE_CONFIGURATION,
      this.volumeId,
      transferSyntaxUID,
      'volume'
    );

    return configuration
      ? (configuration.create || ProgressiveRetrieveImages.createProgressive)(
          configuration
        )
      : this;
  }

  /** Starts a load, whose requests follow. */
  private startLoad(imagesLoader: IImagesLoader): void {
    const { loadStatus } = this;

    loadStatus.loaded = false;
    loadStatus.loading = true;
    loadStatus.cancelled = false;
    this.imagesLoader = imagesLoader;
    this.totalNumFrames = this.imageIds.length;
    this.currentLoad = { abort: new AbortController(), requested: new Map() };
    // A loaded volume receives no more images, so only a load listens. The
    // listener otherwise keeps the volume alive after the cache removes it.
    this.listenForCachedImages();
  }

  /**
   * Whether a request can bring a frame that is not loaded. A frame that the
   * full cache refused would be fetched only to be refused again.
   */
  private canLoadMissingFrames(): boolean {
    if (this.framesProcessed < this.imageIds.length) {
      return true;
    }

    let smallest = Infinity;

    for (const [imageIdIndex, refusedBytes] of this.failedFrames) {
      if (!refusedBytes || this.holdsImage(this.imageIds[imageIdIndex])) {
        return true;
      }
      smallest = Math.min(smallest, refusedBytes);
    }

    return cache.isCacheable(smallest);
  }

  /**
   * Brings the record of the frames in line with the images that the cache holds
   * now. An image can have left it while the volume did not load, and a
   * cancelled load can have recorded a step of an image that never reached it.
   */
  private forgetLostFrames(): void {
    const lost = this.imageIds.flatMap((imageId, index) => {
      const quality = this.cachedFrames[index];

      return quality && !this.holdsImage(imageId, quality) ? [index] : [];
    });

    if (lost.length) {
      this.forgetFrames(lost);
    }
  }

  /** Records what the cache holds of these frames, after an image left it. */
  private forgetFrames(imageIdIndices: number[]): void {
    imageIdIndices.forEach((imageIdIndex) => {
      if (this.isFrameLoaded(imageIdIndex)) {
        this.framesLoaded--;
        this.loadStatus.loaded = false;
        this.onFrameLost(imageIdIndex);
      }
      this.cachedFrames[imageIdIndex] = cache.getImageQuality(
        this.imageIds[imageIdIndex]
      );
      this.markFrameTexturesDirty(this.imageIdIndexToFrameIndex(imageIdIndex));
    });
    // A lower record never replaces a higher one, so the composite starts again
    // from the frames that are left.
    this.resetCompositeVoxelManager();
    this.queueVolumeModified();
  }

  /**
   * Delivers the images of this volume that the cache already holds, such as
   * the images that a stack viewport loaded before a switch to MPR.
   *
   * Without this, the volume learns of such an image only when its own stage
   * requests it, and a nearby fill skips the frame because the cache already
   * holds a better image, so the frame stays empty until a late stage.
   *
   * The deliveries run in batches of at most 8 ms, and a later task runs the
   * next batch, so a volume whose images are all cached does not stall. A
   * delivery only marks texture slices, and each render fills them under the
   * budget of `rendering.reducedTextureFill`. The end, the cancel or the restart
   * of the load stops the batches.
   */
  protected takeInCachedImages(): void {
    if (this.isDynamicVolume()) {
      return;
    }

    const { currentLoad, imageIds } = this;
    let imageIdIndex = 0;

    const deliverBatch = () => {
      if (
        currentLoad !== this.currentLoad ||
        this.loadStatus.cancelled ||
        !this.loadStatus.loading
      ) {
        return;
      }

      const start = performance.now();

      while (imageIdIndex < imageIds.length) {
        const imageId = imageIds[imageIdIndex];
        const image = cache.isLoaded(imageId)
          ? cache.getImage(imageId)
          : undefined;

        if (image && !this.isFrameLoaded(imageIdIndex)) {
          this.successCallback(imageId, image);
        }

        imageIdIndex++;

        if (performance.now() - start >= TAKE_IN_BATCH_MS) {
          break;
        }
      }

      if (imageIdIndex < imageIds.length) {
        setTimeout(deliverBatch, 0);
      }
    };

    deliverBatch();
  }

  /**
   * Whether this volume loads now through a retrieve configuration, such as
   * the interleaved stages. Such a load orders its own requests, so a stack
   * prefetch of the same images competes with it and must stay out.
   */
  public isLoadingProgressively(): boolean {
    return !!this.loadStatus.loading && this.imagesLoader !== this;
  }

  /**
   * Removes the queued prefetch requests of another loader for the images of
   * this volume. A stack prefetch queued before a switch to a volume layout
   * otherwise loads the whole series from the top down, and it takes more
   * request slots than the stages of this volume.
   */
  protected removeOtherPrefetchRequests(): void {
    const imageIds = new Set(this.imageIds);

    imageLoadPoolManager.filterRequests(
      ({ type, additionalDetails }) =>
        type !== RequestType.Prefetch ||
        additionalDetails?.volumeId === this.volumeId ||
        !imageIds.has(additionalDetails?.imageId as string)
    );
  }

  destroy(): void {
    this.cancelLoading();
    super.destroy();
  }

  public getImageQuality(imageIdIndex: number): ImageQualityStatus | undefined {
    return this.cachedFrames[imageIdIndex] || undefined;
  }

  /**
   * The frames of this volume that the loader has already delivered.
   *
   * `cachedFrames` is the record of the quality of each frame, so this member
   * states each loaded frame as one region of one k slice. A volume that has
   * loaded nothing states an empty list, which tells a derivation that no
   * source voxel holds a value yet.
   */
  protected deliveredRegions(): DeliveredRegion[] {
    return this.regionsOfImages(this.cachedFrames.keys());
  }

  /** The regions of those of these images that arrived. */
  protected regionsOfImages(imageIdIndices: Iterable<number>) {
    const { voxelGrid } = this;
    const regions: DeliveredRegion[] = [];

    for (const imageIdIndex of imageIdIndices) {
      const quality = this.cachedFrames[imageIdIndex];

      if (quality) {
        regions.push({
          bounds: boundsOfFrame(
            voxelGrid,
            this.imageIdIndexToFrameIndex(imageIdIndex)
          ),
          quality,
        });
      }
    }

    return regions;
  }

  /**
   * The options that the image loader gets for one image of this volume.
   *
   * The target buffer states the type and no size, so the cached image keeps
   * the size that the decoder produced. A sub-resolution decode (HTJ2K, a JLS
   * thumbnail) gives fewer voxels than one slice, and a size would make the
   * loader replicate them up to full size and lose the saving. The voxel
   * manager of this volume scales the image on read.
   */
  public getLoaderImageOptions(imageId: string) {
    const { transferSyntaxUID: transferSyntaxUID } =
      metaData.get(MetadataModules.TRANSFER_SYNTAX, imageId) || {};

    const imageIdIndex = this.getImageIdIndex(imageId);

    const modalityLutModule =
      metaData.get(MetadataModules.MODALITY_LUT, imageId) || {};

    const generalSeriesModule =
      metaData.get(MetadataModules.GENERAL_SERIES, imageId) || {};

    const scalingParameters: ScalingParameters = {
      rescaleSlope: modalityLutModule.rescaleSlope,
      rescaleIntercept: modalityLutModule.rescaleIntercept,
      modality: generalSeriesModule.modality,
    };
    const modality = scalingParameters.modality;

    if (modality === 'PT' || modality === 'RTDOSE') {
      const scalingFactor = metaData.get(MetadataModules.SCALING, imageId);

      if (scalingFactor) {
        Object.assign(scalingParameters, scalingFactor);
      }
    }

    const floatAfterScale = hasFloatScalingParameters(scalingParameters);
    const allowFloatRendering = canRenderFloatTextures();
    /**
     * So this is has limitation right now, but we need to somehow indicate
     * whether the volume has been scaled with the scaling parameters or not.
     * However, each slice can have different scaling parameters but it is rare
     * that rescale slope and intercept be unknown for one slice and known for
     * another. So we can just check the first slice and assume that the rest
     * of the slices have the same scaling parameters. Basically it is important
     * that these two are numbers and that means the volume has been scaled (
     * we do that automatically in the loader). For the suvbw, we need to
     * somehow indicate whether the PT image has been corrected with suvbw or
     * not, which we store it in the this.scaling.PT.suvbw.
     */
    this.isPreScaled = true;

    if (
      scalingParameters &&
      scalingParameters.rescaleSlope !== undefined &&
      scalingParameters.rescaleIntercept !== undefined
    ) {
      const { rescaleSlope, rescaleIntercept } = scalingParameters;
      this.isPreScaled =
        typeof rescaleSlope === 'number' &&
        typeof rescaleIntercept === 'number';
    }

    // in case where the hardware/os does not support float rendering but the
    // requested scaling params are not integers, we need to disable pre-scaling
    if (!allowFloatRendering && floatAfterScale) {
      this.isPreScaled = false;
    }

    if (modality === 'PT') {
      // An image that was in the cache before keeps the values that it has.
      const isRequestedInSuv =
        this.isPreScaled && getScalingMode(scalingParameters) === 'PT_SUV';
      this.noteSuvFactors(
        imageIdIndex,
        cache.getImage(imageId)
          ? getAppliedSuvFactors(imageId)
          : isRequestedInSuv && scalingParameters
      );
    }

    // No size, so a sub-resolution decode keeps its own size in the cache; the
    // voxel manager scales it on read.
    const targetBuffer = {
      type: this.dataType,
    };

    return {
      // WADO Image Loader
      targetBuffer,
      allowFloatRendering,
      preScale: {
        enabled: this.isPreScaled,
        // we need to pass in the scalingParameters here, since the streaming
        // volume loader doesn't go through the createImage phase in the loader,
        // and therefore doesn't have the scalingParameters
        scalingParameters,
      },
      // Only a loader knows whether it keeps the bytes of a frame. The loader
      // that made them for one decode lets them go to its worker.
      transferPixelData: false,
      requestType: requestTypeDefault,
      transferSyntaxUID,
      // The loader is used to load the image into the cache
      // loader: imageLoader.loadAndCacheImage,
      additionalDetails: {
        imageId,
        imageIdIndex,
        volumeId: this.volumeId,
      },
      retrieveOptions: undefined,
    };
  }

  // Use loadImage because we are skipping the Cornerstone Image cache
  // when we load directly into the Volume cache
  callLoadImage(imageId, imageIdIndex, options) {
    // An application can keep a request of `getImageLoadRequests` until after
    // the volume left the cache.
    const { loadStatus } = this;
    const isLoading = loadStatus.loading && !!this.currentLoad;

    if (
      loadStatus.loaded ||
      cache.isVolumeRemoved(this) ||
      (this.isFrameLoaded(imageIdIndex) &&
        (isLoading || this.holdsImage(imageId)))
    ) {
      // The request framework handles non-promise returns, so just return here
      return;
    }

    if (!isLoading) {
      this.forgetLostFrames();
      this.startLoad(this);
    }

    const { currentLoad } = this;
    const { abort, requested } = currentLoad;
    const isCurrent = () => currentLoad === this.currentLoad;

    // The loader of a staged load reports each frame that it gives up. A request
    // that an application adds to that load can bring a frame, and fails none.
    const isInCharge = this.imagesLoader === this;

    if (isInCharge) {
      // A failed frame gets another try, so it is to come again.
      this.failedFrames.delete(imageIdIndex);
    }
    requested.set(imageIdIndex, (requested.get(imageIdIndex) ?? 0) + 1);

    // `successCallback` marks the frame with the quality of the delivery, and
    // `listenForCachedImages` marks it again when the image reaches the cache.
    const loaded = loadAndCacheImage(imageId, options, abort.signal);
    const uncompressedIterator = ProgressiveIterator.as(loaded);
    let failure: unknown = new Error('The image is not final');

    return uncompressedIterator
      .forEach(
        async (image, done) => {
          if (done) {
            // This volume reads its voxels from the cache.
            await untilImageCached(loaded);
          }
          if (!isCurrent()) {
            return;
          }
          this.successCallback(imageId, image);
        },
        (error) => {
          failure = error;
        }
      )
      .finally(() => {
        const running = requested.get(imageIdIndex) - 1;

        if (running) {
          // Another request of the frame can still bring its image.
          requested.set(imageIdIndex, running);
          return;
        }

        requested.delete(imageIdIndex);
        if (!isCurrent() || !isInCharge || this.isFrameSettled(imageIdIndex)) {
          return;
        }
        if (this.missingImages.has(imageId)) {
          this.failMissingFrame(imageId);
        } else {
          this.errorCallback(imageId, true, failure);
        }
      });
  }

  /**
   * The requests of the images of the volume. Asking for them changes nothing:
   * the load starts with the first request that runs, or with a `load` that
   * finds them in the image load pool. A volume that left the cache gives none.
   */
  protected getImageIdsRequests(imageIds: string[], priorityDefault: number) {
    if (cache.isVolumeRemoved(this)) {
      return [];
    }

    const { cancelCount } = this;
    const callLoadImage = (imageId, imageIdIndex, options) =>
      this.loadStatus.loading || cancelCount === this.cancelCount
        ? this.callLoadImage(imageId, imageIdIndex, options)
        : undefined;

    // 4D datasets load one dimension group at a time. The frameIndex is the
    // slice of the grid on which an image lies in its dimension group, while the
    // imageIdIndex is its absolute position in the array that contains all
    // other imageIds (`imageIdIndexToFrameIndex`). Both are the same for 3D
    // datasets.
    const requests = imageIds.map((imageId) => {
      const imageIdIndex = this.getImageIdIndex(imageId);

      const requestType = requestTypeDefault;
      const priority = priorityDefault;
      const options = this.getLoaderImageOptions(imageId);

      const { retrieveOptions = {} } =
        metaData.get(
          imageRetrieveMetadataProvider.IMAGE_RETRIEVE_CONFIGURATION,
          imageId,
          'volume'
        ) || {};
      options.retrieveOptions = {
        ...options.retrieveOptions,
        ...finalRetrieveOptions(retrieveOptions),
      };

      return {
        callLoadImage,
        imageId,
        imageIdIndex,
        options,
        priority,
        requestType,
        additionalDetails: {
          volumeId: this.volumeId,
          imageIdIndex,
        },
      };
    });

    return requests;
  }

  /**
   * It returns the imageLoad requests for the streaming image volume instance.
   * It involves getting all the imageIds of the volume and creating a success callback
   * which would update the texture (when the image has loaded) and the failure callback.
   * Note that this method does not executes the requests but only returns the requests,
   * and leaves the load status alone. An application that orders them itself adds them
   * to the image load pool with their `additionalDetails` before it mounts the volume, so
   * that the mount joins them (`load`).
   * It can be used for sorting requests outside of the volume loader itself
   * e.g. loading a single slice of CT, followed by a single slice of PET (interleaved), before
   * moving to the next slice.
   *
   * @returns Array of requests including imageId of the request, its imageIdIndex,
   * options (targetBuffer and scaling parameters), and additionalDetails (volumeId and
   * imageIdIndex)
   */
  public getImageLoadRequests(priority?: number): ImageLoadRequests[] {
    throw new Error('Abstract method');
  }

  public getImageIdsToLoad(): string[] {
    throw new Error('Abstract method');
  }

  /**
   * Retrieves images using the older getImageLoadRequests method
   * to setup all the requests.  Ensures compatibility with the custom image
   * loaders.
   */
  public loadImages() {
    const { loadStatus } = this;

    if (!loadStatus.loading) {
      if (loadStatus.loaded || cache.isVolumeRemoved(this)) {
        return Promise.resolve(true);
      }
      this.startLoad(this);
    }

    this.queueMissingRequests();
    return Promise.resolve(true);
  }

  /** Queues a request for each frame that is to come and has none. */
  private queueMissingRequests(): void {
    const queued = this.queuedFrames();
    const isMissing = (imageIdIndex: number) =>
      !this.isFrameSettled(imageIdIndex) &&
      !this.currentLoad?.requested.has(imageIdIndex) &&
      !queued.has(imageIdIndex);

    if (!this.imageIds.some((_, imageIdIndex) => isMissing(imageIdIndex))) {
      return;
    }

    const requests = this.getImageLoadRequests(5).filter(
      (request) => !request || isMissing(request.imageIdIndex)
    );

    // The pool consumes requests FIFO. Dynamic requests already start with
    // the displayed group, then alternate its neighbours by distance.
    if (!this.isDynamicVolume()) {
      requests.reverse();
    }
    requests.forEach((request) => {
      if (!request) {
        // there is a cached image for the imageId and no requests will fire
        return;
      }

      const {
        callLoadImage,
        imageId,
        imageIdIndex,
        options,
        priority,
        requestType,
        additionalDetails,
      } = request;

      imageLoadPoolManager.addRequest(
        callLoadImage.bind(this, imageId, imageIdIndex, options),
        requestType,
        additionalDetails,
        priority
      );
    });
  }

  private _prefetchImageIds() {
    const imageIds = [...this.getImageIdsToLoad()];
    const { currentLoad } = this;

    return this.imagesLoader
      .loadImages(
        imageIds,
        this.listenerOf(currentLoad),
        currentLoad.abort.signal
      )
      .catch((e) => {
        log.debug('progressive loading failed to complete', e);
      });
  }

  /**
   * The listener for the loader of one load. A restarted volume uses the same
   * ids while an earlier decode is still in flight, and a loader need not follow
   * the signal, so what it delivers for an older load ends here.
   */
  private listenerOf(load: VolumeLoad): ImageLoadListener {
    return {
      volumeId: this.volumeId,
      successCallback: (imageId, image) => {
        if (load === this.currentLoad) {
          this.successCallback(imageId, image);
        }
      },
      errorCallback: (imageId, permanent, error) => {
        if (load === this.currentLoad) {
          this.errorCallback(imageId, permanent, error);
        }
      },
      getLoaderImageOptions: (imageId) => this.getLoaderImageOptions(imageId),
    };
  }

  /**
   * Keeps `scaling` true for the whole volume. It says that every value is in
   * SUV, so one frame that is not takes it back.
   *
   * @param factors - the factors to SUV of a frame, none when it is not in SUV
   */
  private noteSuvFactors(
    imageIdIndex: number,
    factors: Partial<ScalingParameters> | undefined | false
  ): void {
    if (factors) {
      this.framesNotInSuv.delete(imageIdIndex);
    } else {
      this.framesNotInSuv.add(imageIdIndex);
    }

    // An application can set a scaling of its own.
    if (this.scaling && this.scaling !== this.loadedScaling) {
      return;
    }

    if (this.framesNotInSuv.size) {
      this.scaling = this.loadedScaling = undefined;
    } else {
      this.scaling = this.loadedScaling ??= {
        PT: toPTScaling(factors as ScalingParameters),
      };
    }
  }

  /**
   * What a loader delivers counts, not what was asked for: another consumer can
   * have started to load a PET image before its factor was known.
   */
  private checkFrameScaling(imageIdIndex: number, image: IImage): void {
    const { scaled, scalingParameters } = image?.preScale ?? {};

    if (scaled && scalingParameters?.modality === 'PT') {
      this.noteSuvFactors(imageIdIndex, getSuvFactors(image));
    }
  }

  /** Called after each delivery. A 4D volume tells when a group is complete. */
  protected checkDimensionGroupCompletion(imageIdIndex: number): void {}

  /** Called when a loaded frame turns out to have left the cache. */
  protected onFrameLost(imageIdIndex: number): void {}
}

export default BaseStreamingImageVolume;
