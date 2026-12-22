import type { Types } from '@cornerstonejs/core';

export type PolySegConversionOptions = {
  segmentIndices?: number[];
  segmentationId?: string;
  viewport?: Types.IViewport;
  /**
   * The phase of a 4D series whose contours to convert. The default is the
   * phase of the reference, else the one that the viewport shows.
   */
  dimensionGroupNumber?: number;
  /** Override the grid used when rasterizing contours or surfaces. */
  reference?:
    | { volumeId: string; imageIds?: never }
    | { imageIds: string[]; volumeId?: never };
  isCurrent?: () => boolean;
};
