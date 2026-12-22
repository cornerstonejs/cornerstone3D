import type { Types } from '@cornerstonejs/core';
import type { MeasurementType } from '../enums/MeasurementType';

export type Statistics = {
  name: string;
  label?: string;
  value: number | number[];
  unit: null | string;
  pointIJK?: Types.Point3;
  pointLPS?: Types.Point3;
  type?: MeasurementType;
};

export type NamedStatistics = {
  mean: Statistics & { name: 'mean' };
  max: Statistics & { name: 'max' };
  min: Statistics & { name: 'min' };
  stdDev: Statistics & { name: 'stdDev' };
  count: Statistics & { name: 'count' };
  area?: Statistics & { name: 'area' };
  volume?: Statistics & { name: 'volume' };
  pointsInShape?: Types.IPointsManager<Types.Point3>;
  median?: Statistics & { name: 'median' };
  skewness?: Statistics & { name: 'skewness' };
  kurtosis?: Statistics & { name: 'kurtosis' };
  voxelCount?: Statistics & { name: 'count' };
  lesionGlycolysis?: Statistics & { name: 'lesionGlycolysis' };
  maxLPS?: Statistics & { name: 'maxLPS' };
  minLPS?: Statistics & { name: 'minLPS' };
  center?: Statistics & { name: 'center' };
  /**
   * A set of stats callback arguments containing maximum values.
   * This can be used to test peak intensities in the areas.
   * In a labelmap measured image by image, `sliceIndex` is the image.
   */
  maxIJKs?: Array<{
    value: number;
    pointIJK: Types.Point3;
    pointLPS?: Types.Point3;
    sliceIndex?: number;
  }>;
  /**
   * The frame of a video whose pixels the statistics read: the statistics of
   * a labelmap over a video are those of the frame on display.
   */
  frameNumber?: number;
  array: Statistics[];
};
