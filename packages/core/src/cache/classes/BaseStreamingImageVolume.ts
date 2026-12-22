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
  ImageLoadRequests,
  ImageVolumeProps,
  IStreamingVolumeProperties,
  PTScaling,
  ScalingParameters,
} from '../../types';
import { boundsOfFrame } from '../../utilities/voxelGrid';
import cache from '../cache';
import {
  canStreamCTAsInt16,
  ctFrameOverflows,
  decodedCTFitsInt16,
  fitsCTFrame,
  getVolumeTextureDataType,
} from '../volumeDataType';
import { promoteVolumeToFloat, setCTTextureType } from '../compactFrame';
import ProgressiveIterator from '../../utilities/ProgressiveIterator';
import imageRetrieveMetadataProvider from '../../utilities/imageRetrieveMetadataProvider';
import getScalingParameters from '../../utilities/getScalingParameters';
import { getScalingMode } from '../../utilities/getScalingMode';
import { hasFloatScalingParameters } from '../../utilities/hasFloatScalingParameters';
import autoLoad from '../../utilities/autoLoad';
import triggerEvent from '../../utilities/triggerEvent';
import ImageVolume from './ImageVolume';
import ProgressiveRetrieveImages from '../../loaders/ProgressiveRetrieveImages';
import untilImageCached from '../../loaders/untilImageCached';
import { canRenderFloatTextures } from '../../init';
import { loadAndCacheImage } from '../../loaders/imageLoader';
import { coreLog } from '../../utilities/logger';

const log = coreLog.getLogger('cache', 'BaseStreamingImageVolume');
const requestTypeDefault = RequestType.Prefetch;
const TAKE_IN_BATCH_MS = 8;

/**
 * Streaming Image Volume Class that extends ImageVolume base class.
 * It implements load method to load the imageIds and insert them into the volume.
 *
 */
export class BaseStreamingImageVolume
  extends ImageVolume
  implements IImagesLoader
{
  private framesLoaded = 0;
  private framesProcessed = 0;
  private framesUpdated = 0;
  protected cachedFrames = [];
  /** The listener of `listenForCachedImages`, while this volume loads. */
  private markOnImageCached: ((event) => void) | null = null;
  /** The images of this load that the full cache refused, and does not hold. */
  private refusedImageIds = new Set<string>();
  /** Increments for each load, so the batches of an older load stop. */
  private takeInGeneration = 0;
  private progressiveLoad?: AbortController;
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
    if (
      this.metadata.Modality === 'CT' &&
      this.voxelManager.numberOfComponents === 1 &&
      ctFrameOverflows(image, this.dataType)
    ) {
      promoteVolumeToFloat(this.voxelManager);
      this.dataType = 'Float32Array';
      setCTTextureType(this, 'Float32Array');
      return;
    }
    if (
      this.dataType === 'Float32Array' &&
      getVolumeTextureDataType(this) === 'Int16Array' &&
      image &&
      !fitsCTFrame(image, getScalingParameters(imageId))
    ) {
      setCTTextureType(this, 'Float32Array');
    }
  }

  /**
   * Whether an image belongs to the dimension group that the grid shows. A
   * volume of one group holds every image in that group.
   */
  protected isInCurrentDimensionGroup(_imageIdIndex: number): boolean {
    return true;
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

  /**
   * It cancels loading the images of the volume. It sets the loading status to false
   * and filters any imageLoad request in the requestPoolManager that has the same
   * volumeId, then fires `IMAGE_VOLUME_LOADING_CANCELLED`.
   */
  public cancelLoading = (): void => {
    const { loadStatus } = this;

    if (!loadStatus || !loadStatus.loading) {
      return;
    }

    // Set to not loading.
    loadStatus.loading = false;
    loadStatus.cancelled = true;
    this.progressiveLoad?.abort();
    this.stopListeningForCachedImages();

    // Remove all the callback listeners
    this.clearLoadCallbacks();

    // Create a filter function which only keeps requests
    // which do not match this volume's Id
    const filterFunction = ({ additionalDetails }) => {
      return additionalDetails.volumeId !== this.volumeId;
    };

    // Instruct the request pool manager to filter queued
    // requests to ensure requests we no longer need are
    // no longer sent.
    imageLoadPoolManager.filterRequests(filterFunction);

    // A progressive load removed the prefetch of other loaders; they can
    // queue it again.
    triggerEvent(eventTarget, Events.IMAGE_VOLUME_LOADING_CANCELLED, {
      volumeId: this.volumeId,
    });
  };

  /**
   * Clear the load callbacks
   */
  public clearLoadCallbacks(): void {
    this.loadStatus.callbacks = [];
  }

  /**
   * Ends the load when the last frame is processed: the IMAGE_VOLUME_MODIFIED
   * that waits, the load callbacks and IMAGE_VOLUME_LOADING_COMPLETED. The
   * volume asks no rendering engine to render while it loads: each render
   * path that shows it follows these events and renders when its own picture
   * changes.
   */
  protected callLoadStatusCallback(evt) {
    const { framesProcessed, totalNumFrames } = evt;
    const { volumeId, loadStatus, metadata } = this;
    const { FrameOfReferenceUID } = metadata;

    if (framesProcessed === totalNumFrames) {
      // Check final quality, edits, evictions and every dimension group.
      // A live texture uses the same policy as one mounted after loading.
      if (
        this.framesLoaded === totalNumFrames &&
        this.dataType === 'Float32Array' &&
        metadata.Modality === 'CT' &&
        metadata.BitsAllocated === 16 &&
        this.imageData
      ) {
        setCTTextureType(
          this,
          decodedCTFitsInt16(this.imageIds) ? 'Int16Array' : 'Float32Array'
        );
      }
      this.flushVolumeModified();
      loadStatus.callbacks.forEach((callback) => callback(evt));

      const eventDetail = {
        FrameOfReferenceUID,
        volumeId: volumeId,
      };

      this.stopListeningForCachedImages();

      triggerEvent(
        eventTarget,
        Events.IMAGE_VOLUME_LOADING_COMPLETED,
        eventDetail
      );
    }
  }

  protected updateTextureAndTriggerEvents(
    imageIdIndex,
    imageId,
    imageQualityStatus = ImageQualityStatus.FULL_RESOLUTION
  ) {
    const frameIndex = this.imageIdIndexToFrameIndex(imageIdIndex);
    const { cachedFrames, numFrames, totalNumFrames } = this;
    // `cachedFrames` holds one entry for each image id, and not for each frame:
    // the frames of the dimension groups of a dynamic volume share one index.
    const currentStatus = cachedFrames[imageIdIndex];
    if (currentStatus > imageQualityStatus) {
      // This is common for initial versus decimated images.
      return;
    }

    if (cachedFrames[imageIdIndex] === ImageQualityStatus.FULL_RESOLUTION) {
      // Sometimes the frame can be delivered multiple times, so just return
      // here if that happens
      return;
    }
    const complete = imageQualityStatus === ImageQualityStatus.FULL_RESOLUTION;
    cachedFrames[imageIdIndex] = imageQualityStatus;
    this.framesUpdated++;
    if (complete) {
      this.framesLoaded++;
      this.framesProcessed++;
    }

    // Record the delivery before any event: a listener of the last frame's
    // LOADING_COMPLETED reads the record, and no later event clears its read.
    this.markFrameTexturesDirty(frameIndex);

    // The grid of a dynamic volume holds one dimension group, so the image of
    // another group delivers nothing to it.
    if (this.isInCurrentDimensionGroup(imageIdIndex)) {
      this.recordFrameDelivery(frameIndex, imageQualityStatus);
    }

    this.queueVolumeModified();

    if (complete && this.framesProcessed === this.totalNumFrames) {
      this.loadStatus.loaded = true;
      this.loadStatus.loading = false;
    }

    this.callLoadStatusCallback({
      success: true,
      imageIdIndex,
      imageId,
      framesLoaded: this.framesLoaded,
      framesProcessed: this.framesProcessed,
      framesUpdated: this.framesUpdated,
      numFrames,
      totalNumFrames,
      complete,
      imageQualityStatus,
    });

    if (this.loadStatus.loaded) {
      this.loadStatus.callbacks = [];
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

      this.refusedImageIds.delete(imageId);
      this.checkFrameStorage(imageId, event.detail.image.image);
      const frameIndex = this.imageIdIndexToFrameIndex(imageIdIndex);
      const quality = this.cachedFrames[imageIdIndex];

      this.markFrameTexturesDirty(frameIndex);

      if (
        quality !== undefined &&
        this.isInCurrentDimensionGroup(imageIdIndex)
      ) {
        this.recordFrameDelivery(frameIndex, quality);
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
  }

  /** The cache refuses an image before the loader delivers it to the volume. */
  private noteRefusedImage = (event): void => {
    const { imageId } = event.detail;

    if (this.getImageIdIndex(imageId) !== undefined) {
      this.refusedImageIds.add(imageId);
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
    this.refusedImageIds.clear();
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

    // This volume reads its voxels from the cache, so an image that does not fit
    // into the cache did not arrive. A better stage may still follow a reduced
    // one, and the loader reports a frame that gets no final image.
    if (this.refusedImageIds.delete(imageId)) {
      if (
        (imageQualityStatus ?? ImageQualityStatus.FULL_RESOLUTION) ===
        ImageQualityStatus.FULL_RESOLUTION
      ) {
        this.errorCallback(
          imageId,
          true,
          new Error(Events.CACHE_SIZE_EXCEEDED)
        );
      }
      return;
    }

    // Progressive loaders may deliver before the cache event.
    this.checkFrameStorage(imageId, image);
    this.updateTextureAndTriggerEvents(
      imageIdIndex,
      imageId,
      imageQualityStatus
    );

    // Check if this completes a dimension group (for dynamic volumes)
    if (this.isDynamicVolume()) {
      this.checkDimensionGroupCompletion(imageIdIndex);
    }
  }

  public errorCallback(imageId, permanent, error) {
    if (!permanent) {
      return;
    }
    const { totalNumFrames, numFrames } = this;
    const imageIdIndex = this.getImageIdIndex(imageId);
    this.framesProcessed++;

    if (this.framesProcessed === totalNumFrames) {
      this.loadStatus.loaded = true;
      this.loadStatus.loading = false;
    }

    this.callLoadStatusCallback({
      success: false,
      imageId,
      imageIdIndex,
      error,
      framesLoaded: this.framesLoaded,
      framesProcessed: this.framesProcessed,
      framesUpdated: this.framesUpdated,
      numFrames,
      totalNumFrames,
    });

    if (this.loadStatus.loaded) {
      this.loadStatus.callbacks = [];
    }

    const eventDetail = {
      error,
      imageIdIndex,
      imageId,
    };

    triggerEvent(eventTarget, Events.IMAGE_LOAD_ERROR, eventDetail);
  }

  /**
   * It triggers a prefetch for images in the volume. A volume that loads
   * already, by an earlier call or by the requests that an application took
   * from `getImageLoadRequests` and queued, starts no second load: the
   * callback is called when that load ends. A volume that left the cache starts
   * no load (`cache.isVolumeRemoved`), and does not call the callback.
   * @param callback - A callback function to be called when the volume is fully loaded
   * @param priority - The priority for loading the volume images, lower number is higher priority
   * @returns
   */
  public load(callback: (...args: unknown[]) => void): void {
    const { imageIds, loadStatus, numFrames } = this;

    if (loadStatus.loading === true) {
      if (callback) {
        loadStatus.callbacks.push(callback);
      }

      return;
    }

    const { transferSyntaxUID } =
      metaData.get(MetadataModules.TRANSFER_SYNTAX, imageIds[0]) || {};
    const imageRetrieveConfiguration = metaData.get(
      imageRetrieveMetadataProvider.IMAGE_RETRIEVE_CONFIGURATION,
      this.volumeId,
      transferSyntaxUID,
      'volume'
    );

    this.imagesLoader = this.isDynamicVolume()
      ? this
      : imageRetrieveConfiguration
        ? (
            imageRetrieveConfiguration.create ||
            ProgressiveRetrieveImages.createProgressive
          )(imageRetrieveConfiguration)
        : this;

    const { loaded } = this.loadStatus;
    const totalNumFrames = imageIds.length;

    if (loaded) {
      if (callback) {
        callback({
          success: true,
          framesLoaded: totalNumFrames,
          framesProcessed: totalNumFrames,
          numFrames,
          totalNumFrames,
        });
      }
      return;
    }

    if (cache.isVolumeRemoved(this)) {
      log.warn(`volume ${this.volumeId} left the cache, so it does not load`);
      return;
    }

    // A loaded volume receives no more images, so only a load listens. The
    // listener otherwise keeps the volume alive after the cache removes it.
    loadStatus.cancelled = false;
    this.listenForCachedImages();

    if (callback) {
      this.loadStatus.callbacks.push(callback);
    }

    this._prefetchImageIds();

    if (this.isLoadingProgressively()) {
      this.removeOtherPrefetchRequests();
    }

    this.takeInCachedImages();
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
   * budget of `rendering.reducedTextureFill`. A cancelled or a restarted load
   * stops the batches.
   */
  protected takeInCachedImages(): void {
    if (this.isDynamicVolume()) {
      return;
    }

    const generation = ++this.takeInGeneration;
    const { imageIds } = this;
    let imageIdIndex = 0;

    const deliverBatch = () => {
      if (
        generation !== this.takeInGeneration ||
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

        if (image && !this.cachedFrames[imageIdIndex]) {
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
    this.progressiveLoad?.abort();
    this.stopListeningForCachedImages();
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
    const regions: DeliveredRegion[] = [];

    // `cachedFrames` holds one entry for each image id. A dynamic volume holds
    // the images of every dimension group, and the grid shows one group.
    for (
      let imageIdIndex = 0;
      imageIdIndex < this.cachedFrames.length;
      imageIdIndex++
    ) {
      const quality = this.cachedFrames[imageIdIndex];

      if (quality && this.isInCurrentDimensionGroup(imageIdIndex)) {
        regions.push({
          bounds: boundsOfFrame(
            this.voxelGrid,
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
        // An empty PT scaling object would tell tools to use SUV units even
        // when the decoder applied only rescale slope and intercept.
        if (getScalingMode(scalingParameters) === 'PT_SUV') {
          this._addScalingToVolume(scalingParameters);
        }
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
      transferPixelData: true,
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
    const { cachedFrames } = this;

    // An application can keep a request of `getImageLoadRequests` until after
    // the volume left the cache.
    if (
      cachedFrames[imageIdIndex] === ImageQualityStatus.FULL_RESOLUTION ||
      cache.isVolumeRemoved(this)
    ) {
      // The request framework handles non-promise returns, so just return here
      return;
    }

    // `successCallback` marks the frame with the quality of the delivery, and
    // `listenForCachedImages` marks it again when the image reaches the cache.
    const loaded = loadAndCacheImage(imageId, options);
    const uncompressedIterator = ProgressiveIterator.as(loaded);

    return uncompressedIterator.forEach(
      async (image, done) => {
        if (done) {
          // This volume reads its voxels from the cache.
          await untilImageCached(loaded);
        }
        this.successCallback(imageId, image);
      },
      (error, done) => this.errorCallback(imageId, done, error)
    );
  }

  /**
   * The requests of the images of the volume. The volume counts as loading
   * from then on: the requests are its load, whoever queues them, so a later
   * `load` (the one of a mount) joins them and starts no second load. A volume
   * that left the cache gives none.
   */
  protected getImageIdsRequests(imageIds: string[], priorityDefault: number) {
    if (cache.isVolumeRemoved(this)) {
      return [];
    }

    this.loadStatus.loading = true;
    this.totalNumFrames = this.imageIds.length;

    // 4D datasets load one dimension group at a time and the frameIndex is
    // the position of the imageId in the current dimension group while the
    // imageIdIndex is its absolute position in the array that contains
    // all other imageIds. In a 4D dataset the frameIndex can also be
    // calculated as `imageIdIndex % numFrames` where numFrames is the
    // number of frames per dimension group. The frameIndex and imageIdIndex
    // will be the same when working with 3D datasets.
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
        ...(retrieveOptions.default ||
          Object.values(retrieveOptions)?.[0] ||
          {}),
      };

      return {
        callLoadImage: this.callLoadImage.bind(this),
        imageId,
        imageIdIndex,
        options,
        priority,
        requestType,
        additionalDetails: {
          volumeId: this.volumeId,
        },
      };
    });

    return requests;
  }

  /**
   * It returns the imageLoad requests for the streaming image volume instance.
   * It involves getting all the imageIds of the volume and creating a success callback
   * which would update the texture (when the image has loaded) and the failure callback.
   * Note that this method does not executes the requests but only returns the requests.
   * It can be used for sorting requests outside of the volume loader itself
   * e.g. loading a single slice of CT, followed by a single slice of PET (interleaved), before
   * moving to the next slice.
   *
   * @returns Array of requests including imageId of the request, its imageIdIndex,
   * options (targetBuffer and scaling parameters), and additionalDetails (volumeId)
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
    this.loadStatus.loading = true;

    const requests = this.getImageLoadRequests(5);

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
    return Promise.resolve(true);
  }

  private _prefetchImageIds() {
    // Note: here is the correct location to set the loading flag
    // since getImageIdsRequest is just grabbing and building requests
    // and not actually executing them
    this.loadStatus.loading = true;

    const imageIds = [...this.getImageIdsToLoad()];

    this.totalNumFrames = this.imageIds.length;

    // A restarted volume can use the same ids while an earlier decode is
    // still in flight. Each progressive retrieval owns its own cancellation.
    this.progressiveLoad =
      this.imagesLoader === this ? undefined : new AbortController();
    return this.imagesLoader
      .loadImages(imageIds, this, this.progressiveLoad?.signal)
      .catch((e) => {
        log.debug('progressive loading failed to complete', e);
      });
  }

  private _addScalingToVolume(suvFactor: ScalingParameters) {
    // Todo: handle case where suvFactors are not the same for all frames
    if (this.scaling) {
      return;
    }

    const { suvbw, suvlbm, suvbsa } = suvFactor;

    const petScaling = <PTScaling>{};

    if (suvlbm) {
      petScaling.suvbwToSuvlbm = suvlbm / suvbw;
    }

    if (suvbsa) {
      petScaling.suvbwToSuvbsa = suvbsa / suvbw;
    }

    if (suvbw) {
      petScaling.suvbw = suvbw;
    }

    this.scaling = { PT: petScaling };
  }

  protected checkDimensionGroupCompletion(imageIdIndex: number): void {}
}

export default BaseStreamingImageVolume;
