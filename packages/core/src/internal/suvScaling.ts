import cache from '../cache/cache';
import * as metaData from '../metaData';
import { MetadataModules } from '../enums';
import { getScalingMode } from '../utilities/getScalingMode';
import type { IImage, PTScaling, ScalingParameters } from '../types';

type SuvFactors = Pick<ScalingParameters, 'suvbw' | 'suvlbm' | 'suvbsa'>;

/** The scaling of a PET in SUV, from its factors. */
export function toPTScaling({ suvbw, suvlbm, suvbsa }: SuvFactors): PTScaling {
  return {
    ...(suvlbm && { suvbwToSuvlbm: suvlbm / suvbw }),
    ...(suvbsa && { suvbwToSuvbsa: suvbsa / suvbw }),
    ...(suvbw && { suvbw }),
  };
}

/**
 * The factors to SUV of an image, or undefined when it has none. The loader
 * states the factor that it used. An application can register another one later,
 * which changes no pixel. The metadata answer only for a loader that states no
 * parameters.
 */
export function getSuvFactors(image: IImage): SuvFactors | undefined {
  const { imageId, preScale } = image;
  const known: Partial<ScalingParameters> =
    metaData.get(MetadataModules.SCALING, imageId) ?? {};
  const used: Partial<ScalingParameters> = preScale?.scalingParameters ?? known;
  const modality =
    used.modality ??
    metaData.get(MetadataModules.GENERAL_SERIES, imageId)?.modality;

  if (getScalingMode({ ...used, modality } as ScalingParameters) !== 'PT_SUV') {
    return;
  }

  // The images of a stack state the factor for body weight only. The others
  // keep their ratio to it.
  const { suvbw } = used;
  const { suvlbm, suvbsa } =
    used.suvlbm || used.suvbsa ? used : scaleFactors(known, suvbw);

  return { suvbw, suvlbm, suvbsa };
}

function scaleFactors(known: SuvFactors, suvbw: number): SuvFactors {
  const change = suvbw / known.suvbw;

  return {
    suvlbm: known.suvlbm && known.suvlbm * change,
    suvbsa: known.suvbsa && known.suvbsa * change,
  };
}

/**
 * The factors to SUV of an image in the cache whose pixels are in SUV,
 * undefined for any other.
 */
export function getAppliedSuvFactors(imageId: string): SuvFactors | undefined {
  const image = cache.getImage(imageId);

  return image?.preScale?.scaled ? getSuvFactors(image) : undefined;
}
