import { ImageQualityStatus } from '../enums';
import type { RangeRetrieveOptions, RetrieveOptions } from '../types';

/**
 * The quality of the image that a request with these options ends with. A
 * request for a part of the bytes gives a reduced image, and only its last
 * range (`rangeIndex` -1) gives the full one.
 */
export function expectedImageQuality(
  retrieveOptions?: RetrieveOptions
): ImageQualityStatus {
  const { rangeIndex = -1 } = (retrieveOptions ??
    {}) as Partial<RangeRetrieveOptions>;

  if (rangeIndex !== -1) {
    return retrieveOptions.decodeLevel === 0
      ? ImageQualityStatus.LOSSY
      : ImageQualityStatus.SUBRESOLUTION;
  }

  return (
    retrieveOptions?.imageQualityStatus ?? ImageQualityStatus.FULL_RESOLUTION
  );
}

/**
 * The options for a request that no better stage follows: the default ones of
 * the configuration, else the first that give the full image. A configuration
 * of reduced stages alone gives none, so the image is retrieved as stored.
 */
export function finalRetrieveOptions(
  retrieveOptions: Record<string, RetrieveOptions> = {}
): RetrieveOptions | undefined {
  return (
    retrieveOptions.default ??
    Object.values(retrieveOptions).find(
      (options) =>
        expectedImageQuality(options) === ImageQualityStatus.FULL_RESOLUTION
    )
  );
}
