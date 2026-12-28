import type { ImageLoadListener } from '../types';
import cache from '../cache/cache';
import { coreLog } from '../utilities/logger';

const log = coreLog.getLogger('loaders', 'fillNearbyFrames');

/** Actually fills the nearby frames from the given frame */
export function fillNearbyFrames(
  listener: ImageLoadListener,
  request,
  image,
  signal?: AbortSignal
) {
  if (!request?.nearbyRequests?.length) {
    // Not filling nearby images with a copy of this
    return;
  }

  for (const nearbyItem of request.nearbyRequests) {
    // A delivery callback can synchronously cancel the rest of this load.
    if (signal?.aborted) {
      return;
    }
    try {
      const { itemId: targetId, imageQualityStatus } = nearbyItem;
      const nearbyImage = {
        ...image,
        imageId: targetId,
        imageQualityStatus,
      };

      // This will deliver the partial image as something that can be
      // immediate rendered, but won't replace any future fetches.
      if (!cache.setPartialImage(targetId, nearbyImage)) {
        continue;
      }
      listener.successCallback(targetId, nearbyImage);
    } catch (e) {
      log.warn("Couldn't fill nearby item ", nearbyItem.itemId, e);
    }
  }
}
