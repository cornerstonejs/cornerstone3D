import type { RequestType } from '../enums';
import type { ScalingParameters } from './ScalingParameters';

export default interface ImageLoadRequests {
  callLoadImage: (
    imageId: string,
    imageIdIndex: number,
    options: unknown
  ) => Promise<void>;
  imageId: string;
  imageIdIndex: number;
  options: {
    targetBuffer: {
      type: string;
      /**
       * The size that the decoded image must hold. A request that states no
       * size keeps the size that the decoder really produced, and the reader
       * of the image scales it.
       */
      rows?: number;
      columns?: number;
    };
    preScale: {
      enabled: boolean;
      scalingParameters: ScalingParameters;
    };
    transferPixelData: boolean;
  };
  priority: number;
  requestType: RequestType;
  /**
   * The details that belong with the request in the pool. The volume finds its
   * queued requests by them.
   */
  additionalDetails: {
    volumeId: string;
    imageIdIndex: number;
  };
}
