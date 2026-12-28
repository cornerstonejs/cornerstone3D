import type { IImage } from '../types';

const isPTPrescaledWithSUV = (image: IImage): boolean => {
  const suvbw = image.preScale?.scalingParameters?.suvbw;
  return Boolean(image.preScale?.scaled && Number.isFinite(suvbw) && suvbw > 0);
};

export default isPTPrescaledWithSUV;
