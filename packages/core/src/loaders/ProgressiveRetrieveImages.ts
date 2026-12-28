import type {
  IRetrieveConfiguration,
  IImagesLoader,
  IImage,
  RetrieveStage,
  EventTypes,
  ImageLoadListener,
  RetrieveOptions,
} from '../types';
import singleRetrieveStages from './configuration/singleRetrieve';
import sequentialRetrieveStages from './configuration/sequentialRetrieve';
import interleavedRetrieveStages from './configuration/interleavedRetrieve';
import coarseInterleavedRetrieveStages, {
  replicateDistanceOf,
} from './configuration/coarseInterleavedRetrieve';
import { loadAndCacheImage } from './imageLoader';
import triggerEvent from '../utilities/triggerEvent';
import ProgressiveIterator from '../utilities/ProgressiveIterator';
import decimate from '../utilities/decimate';
import imageLoadPoolManager from '../requestPool/imageLoadPoolManager';
import { ImageQualityStatus, RequestType, Events } from '../enums';
import cache from '../cache/cache';
import eventTarget from '../eventTarget';
import { fillNearbyFrames } from './fillNearbyFrames';
import untilImageCached from './untilImageCached';
import { coreLog } from '../utilities/logger';
import { getLossyDownsampling } from '../init';

const log = coreLog.getLogger('loaders', 'ProgressiveRetrieveImages');

export {
  sequentialRetrieveStages,
  interleavedRetrieveStages,
  coarseInterleavedRetrieveStages,
  singleRetrieveStages,
};

interface StageStatus {
  stageId: string;
  // startTime is the overall start of loading a given image id
  startTime?: number;
  // stageStartTime is the time to start loading this stage item
  stageStartTime?: number;
  totalImageCount: number;
  imageLoadFailedCount: number;
  imageLoadPendingCount: number;
}

/**
 * A nearby request is a request that can be fulfilled by copying another image
 */
export interface NearbyRequest {
  // The item id to fill
  itemId: string;
  index?: number;
  linearId?: string;
  // The new status of the filled image (will only fill if the existing status
  // is less than this one)
  imageQualityStatus: ImageQualityStatus;
}

export interface ProgressiveRequest {
  imageId: string;
  index?: number;
  stage: RetrieveStage;
  next?: ProgressiveRequest;
  /**
   * Nearby requests are a set of requests for filling nearby images which
   * could be filled by using this image as a copied image to generate the
   * nearby data as a low-resolution alternative image.
   */
  nearbyRequests?: NearbyRequest[];
}

/**
 * Lets a better request of an image run once the reduced one has ended. The
 * reduced image stays, as an image that is not final. A request that another
 * consumer started since goes on.
 *
 * @param load - the promise of the reduced request
 */
function endReducedRequest(imageId: string, load: Promise<IImage>) {
  const ended = cache.isLoaded(imageId)
    ? cache.getImageQuality(imageId) < ImageQualityStatus.FULL_RESOLUTION
    : cache.getImageLoadObject(imageId)?.promise === load;

  if (ended) {
    cache.setPartialImage(imageId, undefined, true);
  }
}

/**
 * A progressive loader is given some number of images to load,
 * and calls a success or failure callback some number of times in some
 * ordering, possibly calling back multiple times.
 * This allows the progressive loader to be configured for different setups
 * and to return render results for various images.
 *
 * When used by the a stack viewport, the progressive loader can return multiple
 * representations to the viewport, replacing earlier/more lossy versions with better ones.
 *
 * When used by a streaming loader, the progressive loader can change the ordering
 * of the rendering to retrieve high priority images first, and the lower priority
 * images later to provide a complete final rendering.
 *
 * Requests are held in a queue, such that subsequent requests for a given
 * image can be cancelled or ensured to be not initiated until the higher
 * priority image sets have been completed.
 *
 * This loader is also used for the base streamimg image volume, configured with
 * a minimal interleaved load order, combined with filling nearby volume slices
 * on load, resulting in much faster initial apparent display.
 *
 * The loader will load images from existing cached images, cached volumes, and
 * from other nearby images or one or more calls to back end services.
 *
 * @param imageIds - the set of images to load.  For a volume, these should be
 *                   ordered from top to bottom.
 * @param listener - has success and failure callbacks to listen for image deliver events, and may
 *                   have a getTargetOptions to get information on the retrieve
 * @param retrieveOptions - is a set of retrieve options to use
 */
export class ProgressiveRetrieveImages
  implements IImagesLoader, IRetrieveConfiguration
{
  public static createProgressive = createProgressive;

  public static interleavedRetrieveStages = {
    stages: interleavedRetrieveStages,
  };

  /** Interleaved, with coarse stages that fill the whole volume first. */
  public static coarseInterleavedRetrieveStages = {
    stages: coarseInterleavedRetrieveStages,
  };

  /** The distance of a replicate from its source, from its quality. */
  public static replicateDistanceOf = replicateDistanceOf;

  public static singleRetrieveStages = {
    stages: singleRetrieveStages,
  };

  public static sequentialRetrieveStages = {
    stages: sequentialRetrieveStages,
  };

  stages: RetrieveStage[];
  retrieveOptions: Record<string, RetrieveOptions>;

  constructor(imageRetrieveConfiguration: IRetrieveConfiguration) {
    this.stages = imageRetrieveConfiguration.stages || singleRetrieveStages;
    this.retrieveOptions = imageRetrieveConfiguration.retrieveOptions || {};
  }

  public loadImages(
    imageIds: string[],
    listener: ImageLoadListener,
    signal?: AbortSignal
  ) {
    const instance = new ProgressiveRetrieveImagesInstance(
      this,
      imageIds,
      listener,
      signal
    );
    return instance.loadImages();
  }
}

class ProgressiveRetrieveImagesInstance {
  imageIds: string[];
  listener: ImageLoadListener;
  stages: RetrieveStage[];
  retrieveOptions: Record<string, RetrieveOptions>;
  outstandingRequests = 0;

  stageStatusMap = new Map<string, StageStatus>();
  displayedIterator = new ProgressiveIterator<void | IImage>('displayed');
  /** The delivered images that a later stage of this load replaces. */
  private readonly pendingImages = new Map<string, IImage>();

  constructor(
    configuration: IRetrieveConfiguration,
    imageIds,
    listener,
    private readonly signal?: AbortSignal
  ) {
    this.stages = configuration.stages;
    this.retrieveOptions = configuration.retrieveOptions;
    this.imageIds = imageIds;
    this.listener = listener;
  }

  public async loadImages() {
    if (this.signal?.aborted) {
      return null;
    }
    // Cancellation can remove queued requests before they run, so there may
    // be no final delivery to settle the retrieval promise.
    const finish = () => {
      // No later stage replaces these images any more.
      for (const image of this.pendingImages.values()) {
        image.imageQualityPending = false;
      }
      this.displayedIterator.resolve();
    };
    this.signal?.addEventListener('abort', finish);
    try {
      const interleaved = this.createStageRequests();
      this.outstandingRequests = interleaved.length;
      for (const request of interleaved) {
        this.addRequest(request);
      }
      if (this.outstandingRequests === 0) {
        return null;
      }
      return await this.displayedIterator.getDonePromise();
    } finally {
      this.signal?.removeEventListener('abort', finish);
    }
  }

  protected sendRequest(request, options) {
    const { signal } = this;
    if (signal?.aborted) {
      return Promise.resolve();
    }
    const { imageId, next } = request;
    const errorCallback = (reason, done) => {
      if (signal?.aborted) {
        return;
      }
      reported = true;
      this.listener.errorCallback(imageId, complete || !next, reason);
      if (done) {
        this.updateStageStatus(request.stage, reason);
      }
    };
    const loadedPromise: Promise<IImage> = (
      options.loader || loadAndCacheImage
    )(imageId, options, signal);
    const uncompressedIterator = ProgressiveIterator.as(loadedPromise);
    let complete = false;
    // A listener counts each permanent failure, so a frame reports one.
    let reported = false;

    uncompressedIterator
      .forEach(async (image, done) => {
        if (signal?.aborted) {
          return;
        }
        const oldStatus = cache.getImageQuality(imageId);
        if (!image) {
          log.warn('No image retrieved', imageId);
          return;
        }
        const { imageQualityStatus } = image;
        complete ||= imageQualityStatus === ImageQualityStatus.FULL_RESOLUTION;
        image.imageQualityPending = !complete && (!done || !!next);
        if (image.imageQualityPending) {
          this.pendingImages.set(imageId, image);
        } else {
          this.pendingImages.delete(imageId);
        }
        if (oldStatus !== undefined && oldStatus > imageQualityStatus) {
          // We already have a better status, so don't update it
          this.updateStageStatus(request.stage, null, true);
          return;
        }

        if (done) {
          // A volume reads its voxels from the cache. The nearby copies of
          // this image wait with it, so one IMAGE_VOLUME_MODIFIED covers both.
          await untilImageCached(loadedPromise);
          if (signal?.aborted) {
            return;
          }
        }

        // The full cache can refuse the image. Its copies would keep the pixels
        // that the cache does not count.
        const refused = done && cache.getImage(imageId) !== image;

        this.listener.successCallback(imageId, image);
        this.displayedIterator.add(image);
        if (done) {
          this.updateStageStatus(request.stage);
        }
        if (!refused) {
          fillNearbyFrames(this.listener, request, image, signal);
        }
      }, errorCallback)
      .finally(() => {
        if (signal?.aborted) {
          // The image of a cancelled stage still reaches the cache, where it
          // must not pass for the final one.
          if (next) {
            const end = () => endReducedRequest(imageId, loadedPromise);
            loadedPromise.then(end, end);
          }
          return;
        }
        if (!complete && next) {
          // Updates the image cache to contain a partial image in whatever
          // the current status (none possibly), and remove the image load
          // instance but not the actual image cached value.
          endReducedRequest(imageId, loadedPromise);
          // After the update, the image can still be fetched in the old version
          // but a new request will be run and will replace the old version as
          // appropriate
          this.addRequest(next, options.streamingData);
        } else {
          if (!complete) {
            // No stage follows, so the image shown is final.
            const shown = cache.getImage(imageId);
            if (shown) {
              shown.imageQualityPending = false;
            }
            if (!reported) {
              this.listener.errorCallback(imageId, true, "Couldn't decode");
            }
          }
          this.outstandingRequests--;
          for (let skip = next; skip; skip = skip.next) {
            this.updateStageStatus(skip.stage, null, true);
          }
        }
        if (this.outstandingRequests <= 0) {
          this.displayedIterator.resolve();
        }
      });
    const doneLoad = uncompressedIterator.getDonePromise();
    // Errors already handled above in the callback
    return doneLoad.catch((e) => null);
  }

  /** Adds a request to the image load pool manager */
  protected addRequest(request, streamingData = {}) {
    if (this.signal?.aborted) {
      return;
    }
    const { imageId, stage } = request;
    const baseOptions = this.listener.getLoaderImageOptions(imageId);
    if (!baseOptions) {
      // Image no longer of interest
      return;
    }
    const { retrieveType = 'default' } = stage;
    const { retrieveOptions: keyedRetrieveOptions } = this;
    const retrieveOptions =
      keyedRetrieveOptions[retrieveType] || keyedRetrieveOptions.default;
    const options = {
      ...baseOptions,
      retrieveType,
      retrieveOptions,
      streamingData,
    };
    const priority = stage.priority ?? -5;
    const requestType = stage.requestType || RequestType.Interaction;
    // The volume id lets the volume cancel its queued requests, and keeps them
    // apart from a stack prefetch of the same images.
    const additionalDetails = {
      imageId,
      volumeId: this.listener.volumeId,
    };

    imageLoadPoolManager.addRequest(
      this.sendRequest.bind(this, request, options),
      requestType,
      additionalDetails,
      priority
    );
  }

  protected updateStageStatus(stage, failure?, skipped = false) {
    const { id } = stage;
    const stageStatus = this.stageStatusMap.get(id);
    if (!stageStatus) {
      return;
    }
    stageStatus.imageLoadPendingCount--;
    if (failure) {
      stageStatus.imageLoadFailedCount++;
    } else if (!skipped) {
      stageStatus.totalImageCount++;
    }
    if (!skipped && !stageStatus.stageStartTime) {
      stageStatus.stageStartTime = Date.now();
    }
    if (!stageStatus.imageLoadPendingCount) {
      const {
        imageLoadFailedCount: numberOfFailures,
        totalImageCount: numberOfImages,
        stageStartTime = Date.now(),
        startTime,
      } = stageStatus;
      const detail: EventTypes.ImageLoadStageEventDetail = {
        stageId: id,
        numberOfFailures,
        numberOfImages,
        stageDurationInMS: stageStartTime ? Date.now() - stageStartTime : null,
        startDurationInMS: Date.now() - startTime,
      };
      triggerEvent(eventTarget, Events.IMAGE_RETRIEVAL_STAGE, detail);
      this.stageStatusMap.delete(id);
    }
  }

  /**
   * Interleaves the values according to the stages definition. A position
   * between 0 and 1 is a fraction of the list, rounded to the nearest image,
   * so the position 0.5 is the image `floor(length / 2)`: the middle image
   * whose range gives the default window of a volume without a window in its
   * metadata (`getDefaultVolumeVOIRange`), which then waits for the first
   * request of the volume only.
   */
  protected createStageRequests() {
    const interleaved = new Array<ProgressiveRequest>();
    // Maps image id to the LAST progressive request - to allow tail append
    const imageRequests = new Map<string, ProgressiveRequest>();

    const addStageInstance = (stage, position) => {
      const index =
        position < 0
          ? this.imageIds.length + position
          : position < 1
            ? Math.round((this.imageIds.length - 1) * position)
            : position;
      const imageId = this.imageIds[index];
      if (!imageId) {
        throw new Error(`No value found to add to requests at ${position}`);
      }
      const request: ProgressiveRequest = {
        imageId,
        stage,
        index,
        nearbyRequests: this.findNearbyRequests(index, stage),
      };
      this.addStageStatus(stage);
      const existingRequest = imageRequests.get(imageId);
      if (existingRequest) {
        existingRequest.next = request;
      } else {
        interleaved.push(request);
      }
      imageRequests.set(imageId, request);
    };

    for (const stage of this.stages) {
      const indices =
        stage.positions ||
        decimate(this.imageIds, stage.decimate || 1, stage.offset ?? 0);
      indices.forEach((index) => {
        addStageInstance(stage, index);
      });
    }
    return interleaved;
  }

  /**
   * Finds nearby requests to fulfill to show the merge information earlier.
   * @param index - to use as the base value
   * @param imageIds - set of image ids to request
   * @param stage - to find information from
   * @returns Array of nearby frames to fill when the main stage is done
   */
  protected findNearbyRequests(index: number, stage): NearbyRequest[] {
    const nearby = new Array<NearbyRequest>();
    // A nearby fill shows a copy of another frame, which is a lossy
    // interleaved downsampling.
    if (!stage.nearbyFrames || !getLossyDownsampling().interleavedLoading) {
      return nearby;
    }
    for (const nearbyItem of stage.nearbyFrames) {
      const nearbyIndex = index + nearbyItem.offset;
      if (nearbyIndex < 0 || nearbyIndex >= this.imageIds.length) {
        continue;
      }
      nearby.push({
        itemId: this.imageIds[nearbyIndex],
        imageQualityStatus: nearbyItem.imageQualityStatus,
        index: nearbyIndex,
      });
    }

    return nearby;
  }

  protected addStageStatus(stage) {
    const { id } = stage;
    const stageStatus = this.stageStatusMap.get(id) || {
      stageId: id,
      startTime: Date.now(),
      stageStartTime: null,
      totalImageCount: 0,
      imageLoadFailedCount: 0,
      imageLoadPendingCount: 0,
    };
    stageStatus.imageLoadPendingCount++;
    this.stageStatusMap.set(id, stageStatus);
    return stageStatus;
  }
}

export function createProgressive(configuration: IRetrieveConfiguration) {
  return new ProgressiveRetrieveImages(configuration);
}

export default ProgressiveRetrieveImages;
