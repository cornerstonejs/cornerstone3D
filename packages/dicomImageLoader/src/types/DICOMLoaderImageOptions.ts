import type { Types } from '@cornerstonejs/core';
import type { LoadRequestFunction } from './LoadRequestFunction';
import type { StreamingData } from '../imageLoader/wadors/loadImage';

export interface DICOMLoaderImageOptions {
  useRGBA?: boolean;
  allowFloatRendering?: boolean;
  preScale?: {
    enabled: boolean;
    scalingParameters?: Types.ScalingParameters;
  };
  targetBuffer?: {
    type: Types.PixelDataTypedArrayString;
    arrayBuffer: ArrayBufferLike;
    length: number;
    offset: number;
    /** Resizes the decoded frame. The default is the size of the image. */
    rows?: number;
    columns?: number;
    /**
     * How the frame is resized: 'replicate' (the default) copies pixels, and
     * 'bilinear' takes the mean of neighbors, for grayscale images only.
     */
    scalingType?: 'replicate' | 'bilinear';
  };
  loader?: LoadRequestFunction;
  decodeLevel?: number;
  retrieveOptions?: Types.RetrieveOptions;
  streamingData?: StreamingData;
}
