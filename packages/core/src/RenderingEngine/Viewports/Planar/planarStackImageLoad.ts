import { MetadataModules, RequestType } from '../../../enums';
import cache from '../../../cache/cache';
import { loadAndCacheImage } from '../../../loaders/imageLoader';
import type { ImageLoaderOptions } from '../../../loaders/imageLoader';
import { createProgressive } from '../../../loaders/ProgressiveRetrieveImages';
import * as metaData from '../../../metaData';
import type {
  IImage,
  IImagesLoader,
  IRetrieveConfiguration,
  ImageLoadListener,
} from '../../../types';
import imageRetrieveMetadataProvider from '../../../utilities/imageRetrieveMetadataProvider';
import { coreLog } from '../../../utilities/logger';
import type { PlanarStackImageLoadFailure } from './PlanarViewportTypes';

const log = coreLog.getLogger('RenderingEngine', 'planarStackImageLoad');

/** What `loadPlanarStackImage` needs to load one image of a stack. */
export type PlanarStackImageLoadArgs = {
  imageIds: string[];
  imageIdIndex: number;
  /** Gets the first image that arrives for the index. */
  onImage: (image: IImage) => unknown;
  /** Called once when the load of the image fails for good. */
  onError?: (failure: PlanarStackImageLoadFailure) => void;
};

/** What a rendering of a stack keeps for the loads of its images. */
export type PlanarStackImageRequests = {
  /**
   * The number of the last request. A request with another number is over: the
   * rendering went on to another image, or was removed.
   */
  loadRequestId: number;
  /** The loads that began last, `MOST_ON_THEIR_WAY` of them. */
  lastLoads?: PlanarStackImageLoad[];
};

/**
 * A load of an image. While the image is on its way, `onItsWay` resolves when it
 * is there or its load failed. It is undefined after that.
 */
export type PlanarStackImageLoad = { onItsWay?: Promise<void> };

/**
 * So many images are on their way before the next one waits. With one, a single
 * slow image would hold back all that come after it in a movement.
 */
const MOST_ON_THEIR_WAY = 2;

/**
 * The longest time that an image waits for one before it. In a fast scroll the
 * next step comes sooner.
 */
const LONGEST_WAIT_MS = 40;

/**
 * The loader of the images of a stack, as the legacy stack viewport chooses
 * it: the loader of the image retrieve configuration of the stack, which is
 * the progressive loader unless the configuration gives its own `create`.
 * Undefined when the image retrieve metadata provider has no configuration
 * for the image or for `stack`.
 */
export function getPlanarStackImagesLoader(
  imageId: string
): IImagesLoader | undefined {
  const configuration = metaData.get(
    imageRetrieveMetadataProvider.IMAGE_RETRIEVE_CONFIGURATION,
    imageId,
    'stack'
  ) as
    | (IRetrieveConfiguration & {
        create?: (configuration: IRetrieveConfiguration) => IImagesLoader;
      })
    | undefined;

  if (!configuration) {
    return;
  }

  return (configuration.create || createProgressive)(configuration);
}

/**
 * The options of the image loader for an image of a stack, as the legacy
 * stack viewport gives them: the transfer syntax of the image, an
 * interaction request of priority 5 and the image id with its index.
 */
export function getPlanarStackLoaderImageOptions(
  imageIds: string[],
  imageId: string
): ImageLoaderOptions {
  const { transferSyntaxUID } =
    (metaData.get(MetadataModules.TRANSFER_SYNTAX, imageId) as
      | { transferSyntaxUID?: string }
      | undefined) || {};

  return {
    useRGBA: false,
    transferSyntaxUID,
    priority: 5,
    requestType: RequestType.Interaction,
    additionalDetails: { imageId, imageIdIndex: imageIds.indexOf(imageId) },
  } as ImageLoaderOptions;
}

/**
 * Loads one image of a stack as the legacy stack viewport loads it: through
 * the loader of the image retrieve configuration of the stack when there is
 * one, else with `loadAndCacheImage` and the options of
 * `getPlanarStackLoaderImageOptions`. `onImage` gets the first image that
 * arrives; the better stages of a progressive load come after it as
 * IMAGE_LOADED events. A load that fails for good calls `onError` with the
 * error, the image id and its index. The image loader fires IMAGE_LOAD_FAILED
 * for the image by itself.
 *
 * @returns a promise that resolves when the load and `onImage` are done. It
 * resolves also when the load fails.
 */
export function loadPlanarStackImage({
  imageIds,
  imageIdIndex,
  onImage,
  onError,
}: PlanarStackImageLoadArgs): Promise<void> {
  const imageId = imageIds[imageIdIndex];
  let shown: Promise<unknown> = Promise.resolve();
  let delivered = false;
  let failed = false;
  const listener: ImageLoadListener = {
    successCallback: (_loadedImageId, image: IImage) => {
      if (delivered) {
        return;
      }

      delivered = true;

      try {
        shown = Promise.resolve(onImage(image));
      } catch (error) {
        shown = Promise.reject(error);
      }
    },
    errorCallback: (_failedImageId, permanent: boolean, error: unknown) => {
      if (!permanent || failed) {
        return;
      }

      failed = true;
      onError?.({ error, imageIdIndex, imageId });
    },
    getLoaderImageOptions: (loadImageId) => ({
      ...getPlanarStackLoaderImageOptions(imageIds, loadImageId),
    }),
  };
  const imagesLoader = getPlanarStackImagesLoader(imageId);
  const loading = imagesLoader
    ? imagesLoader.loadImages([imageId], listener)
    : loadAndCacheImage(
        imageId,
        getPlanarStackLoaderImageOptions(imageIds, imageId)
      ).then(
        (image) => listener.successCallback(imageId, image),
        (error) => listener.errorCallback(imageId, true, error)
      );

  return Promise.resolve(loading)
    .catch((error) => listener.errorCallback(imageId, true, error))
    .then(() => shown)
    .then(
      () => undefined,
      (error) => {
        log.warn(`Showing the image ${imageId} failed`, error);
      }
    );
}

/**
 * Loads the image that a rendering goes to, unless the rendering goes on to
 * another one before the load begins.
 *
 * Otherwise a fast scroll over images that are not loaded would load every
 * image that passes by, and the one where the user stops would come after them
 * all. So an image waits while the two whose loads began last are on their way:
 * until one of them is there or has failed, and `LONGEST_WAIT_MS` at most, as
 * they may never come. An image that is loaded does not wait, and one that a
 * prefetch loads waits no longer than for that load.
 *
 * @param rendering - The rendering. Its `loadRequestId` is that of this image.
 * @returns a promise as that of `loadPlanarStackImage`. It resolves without a
 * load for an image that passed by.
 */
export function loadPlanarStackImageUnlessPassed(
  rendering: PlanarStackImageRequests,
  args: PlanarStackImageLoadArgs
): Promise<void> {
  const { lastLoads = [], loadRequestId } = rendering;
  const { imageIds, imageIdIndex, onError } = args;
  const imageId = imageIds[imageIdIndex];

  if (cache.isLoaded(imageId)) {
    return loadPlanarStackImage(args);
  }

  const onTheirWay = lastLoads.flatMap(({ onItsWay }) => onItsWay ?? []);

  if (onTheirWay.length < MOST_ON_THEIR_WAY) {
    return loadImageOnItsWay(rendering, args);
  }

  return waitForFirst(
    [...onTheirWay, cache.getImageLoadObject(imageId)?.promise],
    LONGEST_WAIT_MS
  )
    .then(() =>
      rendering.loadRequestId === loadRequestId
        ? loadImageOnItsWay(rendering, args)
        : undefined
    )
    .catch((error) => {
      // Code of the application threw, as a metadata provider. The call that
      // asked for the image has returned, so the image fails in its place.
      log.error(`Loading the image ${imageId} failed`, error);
      onError?.({ error, imageIdIndex, imageId });
    });
}

/**
 * Loads an image, which is on its way until its first stage is there. The image
 * that a listener of NEW_IMAGE asks for then does not wait for it, nor does the
 * next one while better stages load.
 */
function loadImageOnItsWay(
  rendering: PlanarStackImageRequests,
  args: PlanarStackImageLoadArgs
): Promise<void> {
  const load: PlanarStackImageLoad = {};
  let arrive: () => void;

  load.onItsWay = new Promise((resolve) => {
    arrive = () => {
      load.onItsWay = undefined;
      resolve();
    };
  });

  const loading = loadPlanarStackImage({
    ...args,
    onImage: (image) => {
      arrive();
      return args.onImage(image);
    },
  });

  // Not before the call: a load that throws never ends. One that never ends is
  // forgotten here, when newer ones begin.
  rendering.lastLoads = [...(rendering.lastLoads ?? []), load].slice(
    -MOST_ON_THEIR_WAY
  );
  void loading.then(arrive);

  return loading;
}

/** Resolves when one of the loads ends, also by a failure, or after `ms`. */
function waitForFirst(
  loads: (Promise<unknown> | undefined)[],
  ms: number
): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    const end = () => {
      clearTimeout(timer);
      resolve();
    };

    loads.forEach((load) => load?.then(end, end));
  });
}
