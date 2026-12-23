import cache from '../cache/cache';
import * as metaData from '../metaData';
import { MetadataModules } from '../enums';
import { getScalingMode } from '../utilities/getScalingMode';
import type { PTScaling, ScalingParameters } from '../types';

/** The scaling of a PET volume, from the SUV factors of an image. */
export function toPTScaling({
  suvbw,
  suvlbm,
  suvbsa,
}: Partial<ScalingParameters>): PTScaling {
  return {
    ...(suvlbm && { suvbwToSuvlbm: suvlbm / suvbw }),
    ...(suvbsa && { suvbwToSuvbsa: suvbsa / suvbw }),
    ...(suvbw && { suvbw }),
  };
}

/**
 * The SUV factors of an image in the cache, or undefined when its pixels are not
 * in SUV. The loader states the factor that it used. An application can register
 * a factor after the image was loaded, which changes no pixel. The metadata
 * answer only for a loader that states no parameters.
 */
export function getAppliedSuvFactors(
  imageId: string
): Partial<ScalingParameters> | undefined {
  const { scaled, scalingParameters } = cache.getImage(imageId)?.preScale ?? {};

  if (!scaled) {
    return;
  }

  const factors = {
    modality: metaData.get(MetadataModules.GENERAL_SERIES, imageId)?.modality,
    ...metaData.get(MetadataModules.SCALING, imageId),
    ...(scalingParameters && { suvbw: undefined, ...scalingParameters }),
  } as ScalingParameters;

  return getScalingMode(factors) === 'PT_SUV' ? factors : undefined;
}
