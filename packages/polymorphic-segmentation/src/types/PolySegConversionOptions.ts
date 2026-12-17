import type { Types } from '@cornerstonejs/core';

export type PolySegConversionOptions = {
  segmentIndices?: number[];
  segmentationId?: string;
  viewport?: Types.IViewport;
  /** Override the grid used when rasterizing contours or surfaces. */
  reference?:
    | { volumeId: string; imageIds?: never }
    | { imageIds: string[]; volumeId?: never };
  isCurrent?: () => boolean;
};
