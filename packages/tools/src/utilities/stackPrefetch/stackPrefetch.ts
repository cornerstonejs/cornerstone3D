import {
  imageLoader,
  Enums,
  eventTarget,
  imageLoadPoolManager,
  cache,
  metaData,
  utilities,
  triggerEvent,
} from '@cornerstonejs/core';
import {
  addToolState,
  getToolState,
  removeToolState,
  type StackPrefetchData,
} from './state';
import {
  getStackData,
  requestType,
  priority,
  getPromiseRemovedHandler,
  nearestIndex,
  range,
  isLoadedByProgressiveVolume,
  removeQueuedRequests,
} from './stackPrefetchUtils';
import { Events } from '../../enums';
import type { EventTypes } from '../../types';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';
import { finalRetrieveOptions } from '@cornerstonejs/core/loaders/retrieveQuality';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'utilities.stackPrefetch.stackPrefetch'
);

const { imageRetrieveMetadataProvider } = utilities;

let configuration = {
  maxImagesToPrefetch: Infinity,
  // Preserving the existing pool should be the default behaviour, as there might
  // be a volume of the same series already being loaded in the pool, and we don't want
  // to cancel it middle of the way when the other stack viewport mounts. Worst case scenario
  // there will be a few extra images in the pool but by the time that their turn comes
  // we will have already loaded the volume and it will get read from the CACHE,
  // so who cares
  preserveExistingPool: true,
};

const resetPrefetchTimeouts = new WeakMap<
  HTMLDivElement,
  ReturnType<typeof setTimeout>
>();
const resetPrefetchDelay = 10;
const loadingCancelledHandlers = new WeakMap<HTMLDivElement, EventListener>();

/**
 * Prefetches again when a volume of the images of the stack cancels its load,
 * because a progressive load of that volume removed the queued prefetch.
 */
function getLoadingCancelledHandler(element: HTMLDivElement): EventListener {
  return (evt) => {
    const { volumeId } = (evt as CustomEvent<{ volumeId: string }>).detail;

    try {
      const imageId = getStackData(element)?.imageIds[0];
      if (cache.getVolume(volumeId)?.getImageIdIndex(imageId) !== undefined) {
        prefetch(element);
      }
    } catch {
      // The element is no longer enabled.
    }
  };
}

function prefetch(element) {
  // Get the stackPrefetch tool data
  const stackPrefetchData = getToolState(element);

  if (!stackPrefetchData) {
    return;
  }

  const stackPrefetch = (stackPrefetchData || {}) as StackPrefetchData;
  const stack = getStackData(element);

  if (!stack?.imageIds?.length) {
    cs3dLogger.warn('CornerstoneTools.stackPrefetch: No images in stack.');
    return;
  }

  if (isLoadedByProgressiveVolume(stack.imageIds)) {
    return;
  }

  const { currentImageIdIndex } = stack;

  // If all the requests are complete, disable the stackPrefetch tool
  stackPrefetch.enabled =
    stackPrefetch.enabled && (stackPrefetch.indicesToRequest?.length ?? 0) > 0;

  // Make sure the tool is still enabled
  if (stackPrefetch.enabled === false) {
    return;
  }

  // Remove an imageIdIndex from the list of indices to request
  // This fires when the individual image loading deferred is resolved
  function removeFromList(imageIdIndex) {
    const index = stackPrefetch.indicesToRequest.indexOf(imageIdIndex);

    if (index > -1) {
      // Don't remove last element if imageIdIndex not found
      stackPrefetch.indicesToRequest.splice(index, 1);
    }
  }

  // Remove all already cached images from the
  // IndicesToRequest array
  stackPrefetchData.indicesToRequest.sort((a, b) => a - b);
  const indicesToRequestCopy = stackPrefetch.indicesToRequest.slice();

  indicesToRequestCopy.forEach(function (imageIdIndex) {
    const imageId = stack.imageIds[imageIdIndex];

    if (!imageId) {
      return;
    }

    const distance = Math.abs(currentImageIdIndex - imageIdIndex);
    // For nearby objects, ensure the last accessed time is updated
    // by using getImageLoadObject.
    // For more distant objects, just check if available, but dont
    // change the access time.
    // This allows throwing data that hasn't been accessed and is not
    // nearby.
    const imageCached =
      distance < 6
        ? cache.getImageLoadObject(imageId)
        : cache.isLoaded(imageId);

    if (imageCached) {
      // Already in cache
      removeFromList(imageIdIndex);
    }
  });

  // Stop here if there are no images left to request
  // After those in the cache have been removed
  if (!stackPrefetch.indicesToRequest.length) {
    return;
  }

  // Clear the requestPool of prefetch requests, if needed.
  if (!configuration.preserveExistingPool) {
    imageLoadPoolManager.clearRequestStack(requestType);
  }

  // Identify the nearest imageIdIndex to the currentImageIdIndex
  const nearest = nearestIndex(
    stackPrefetch.indicesToRequest,
    stack.currentImageIdIndex
  );

  let imageId;
  let nextImageIdIndex;
  const preventCache = false;

  function doneCallback(imageId) {
    const imageIdIndex = stack.imageIds.indexOf(imageId);

    removeFromList(imageIdIndex);

    // If all requests are complete, trigger the STACK_PREFETCH_COMPLETE event,
    // providing the last imageId and triggering element so that the stack can
    // be identified
    if (stackPrefetch.indicesToRequest.length === 0) {
      const eventDetail: EventTypes.StackPrefetchCompleteEventDetail = {
        element: element,
        lastPrefetchedImageId: imageId,
      };
      triggerEvent(eventTarget, Events.STACK_PREFETCH_COMPLETE, eventDetail);
    }
  }

  // Prefetch images around the current image (before and after)
  let lowerIndex = nearest.low;
  let higherIndex = nearest.high;
  const imageIdsToPrefetch = [];

  while (
    lowerIndex >= 0 ||
    higherIndex < stackPrefetch.indicesToRequest.length
  ) {
    const currentIndex = stack.currentImageIdIndex;
    const shouldSkipLower =
      currentIndex - stackPrefetch.indicesToRequest[lowerIndex] >
      configuration.maxImagesToPrefetch;
    const shouldSkipHigher =
      stackPrefetch.indicesToRequest[higherIndex] - currentIndex >
      configuration.maxImagesToPrefetch;

    const shouldLoadLower = !shouldSkipLower && lowerIndex >= 0;
    const shouldLoadHigher =
      !shouldSkipHigher && higherIndex < stackPrefetch.indicesToRequest.length;

    if (!shouldLoadHigher && !shouldLoadLower) {
      break;
    }

    if (shouldLoadLower) {
      nextImageIdIndex = stackPrefetch.indicesToRequest[lowerIndex--];
      imageId = stack.imageIds[nextImageIdIndex];
      imageIdsToPrefetch.push(imageId);
    }

    if (shouldLoadHigher) {
      nextImageIdIndex = stackPrefetch.indicesToRequest[higherIndex++];
      imageId = stack.imageIds[nextImageIdIndex];
      imageIdsToPrefetch.push(imageId);
    }
  }

  const requestFn = (imageId, options) => {
    const { retrieveOptions = {} } =
      metaData.get(
        imageRetrieveMetadataProvider.IMAGE_RETRIEVE_CONFIGURATION,
        imageId,
        'stack'
      ) || {};
    options.retrieveOptions = {
      ...options.retrieveOptions,
      // No later stage follows a prefetch, so it asks for the whole image.
      ...finalRetrieveOptions(retrieveOptions),
    };
    return imageLoader
      .loadAndCacheImage(imageId, options)
      .then(() => doneCallback(imageId));
  };

  imageIdsToPrefetch.forEach((imageId) => {
    // IMPORTANT: Request type should be passed if not the 'interaction'
    // highest priority will be used for the request type in the imageRetrievalPool
    const options = {
      requestType,
    };

    imageLoadPoolManager.addRequest(
      requestFn.bind(null, imageId, options),
      requestType,
      // Additional details
      {
        imageId,
        element,
      },
      priority
      // addToBeginning
    );
  });
}

/**
 * Starts the prefetch of an element again a moment after it shows a new
 * image, with one timer for each element, so a scroll of one viewport does
 * not cancel the restart of another.
 */
function onImageUpdated(e) {
  const element = e.target;

  // Start prefetching again (after a delay)
  // When the user has scrolled to a new image
  clearTimeout(resetPrefetchTimeouts.get(element));
  resetPrefetchTimeouts.set(
    element,
    setTimeout(function () {
      resetPrefetchTimeouts.delete(element);

      // If playClip is enabled and the user loads a different series in the viewport
      // An exception will be thrown because the element will not be enabled anymore
      try {
        prefetch(element);
      } catch (error) {
        return;
      }
    }, resetPrefetchDelay)
  );
}

function enable(element) {
  const stack = getStackData(element);

  if (!stack || !stack.imageIds || stack.imageIds.length === 0) {
    cs3dLogger.warn('CornerstoneTools.stackPrefetch: No images in stack.');
    return;
  }

  // Use the currentImageIdIndex from the stack as the initialImageIdIndex
  const stackPrefetchData = {
    indicesToRequest: range(0, stack.imageIds.length - 1),
    enabled: true,
    direction: 1,
  };

  // Remove the currentImageIdIndex from the list to request
  const indexOfCurrentImage = stackPrefetchData.indicesToRequest.indexOf(
    stack.currentImageIdIndex
  );

  stackPrefetchData.indicesToRequest.splice(indexOfCurrentImage, 1);

  addToolState(element, stackPrefetchData);

  prefetch(element);

  element.removeEventListener(Enums.Events.NEW_IMAGE, onImageUpdated);
  element.addEventListener(Enums.Events.NEW_IMAGE, onImageUpdated);

  const promiseRemovedHandler = getPromiseRemovedHandler(element);

  eventTarget.removeEventListener(
    Enums.Events.IMAGE_CACHE_IMAGE_REMOVED,
    promiseRemovedHandler
  );
  eventTarget.addEventListener(
    Enums.Events.IMAGE_CACHE_IMAGE_REMOVED,
    promiseRemovedHandler
  );

  removeLoadingCancelledHandler(element);
  const loadingCancelledHandler = getLoadingCancelledHandler(element);
  loadingCancelledHandlers.set(element, loadingCancelledHandler);
  eventTarget.addEventListener(
    Enums.Events.IMAGE_VOLUME_LOADING_CANCELLED,
    loadingCancelledHandler
  );
}

function removeLoadingCancelledHandler(element: HTMLDivElement) {
  eventTarget.removeEventListener(
    Enums.Events.IMAGE_VOLUME_LOADING_CANCELLED,
    loadingCancelledHandlers.get(element)
  );
  loadingCancelledHandlers.delete(element);
}

/**
 * Stops the prefetch of an element and lets go of everything it keeps for
 * it: its listeners, its timer, its state and its requests that wait in the
 * image load pool, and only those: the prefetch requests of other viewports
 * and the requests of the volumes stay. The tools call it when the element
 * is disabled (a viewport that is disabled or whose rendering engine is
 * destroyed), so an application need not; a second call does nothing.
 */
function disable(element) {
  clearTimeout(resetPrefetchTimeouts.get(element));
  resetPrefetchTimeouts.delete(element);
  element.removeEventListener(Enums.Events.NEW_IMAGE, onImageUpdated);

  const promiseRemovedHandler = getPromiseRemovedHandler(element);

  eventTarget.removeEventListener(
    Enums.Events.IMAGE_CACHE_IMAGE_REMOVED,
    promiseRemovedHandler
  );
  removeLoadingCancelledHandler(element);

  const stackPrefetchData = getToolState(element);
  // If there is actually something to disable, disable it

  if (stackPrefetchData) {
    stackPrefetchData.enabled = false;
  }

  removeQueuedRequests(element);
  removeToolState(element);
}

function getConfiguration() {
  return configuration;
}

function setConfiguration(config) {
  configuration = config;
}

const stackPrefetch = { enable, disable, getConfiguration, setConfiguration };

export default stackPrefetch;
