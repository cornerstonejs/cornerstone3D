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
  /**
   * The SUV peak of a segment: the mean in a sphere of 1 cm³. Only for a PET in
   * SUV on every slice under the segment. See `getStatistics` for its place.
   */
  peakValue?: Statistics & { name: 'peakValue' };
  /** The center of the sphere of `peakValue` in the patient, in mm. */
  peakPoint?: Statistics & { name: 'peakLPS'; value: Types.Point3 };
  /**
   * Value times volume, summed over the segment, for example in mm³·SUV. Only
   * for a PET in SUV, as `peakValue`.
   */
  lesionGlycolysis?: Statistics & { name: 'lesionGlycolysis' };
  /** Where the maximum and the minimum lie in the patient. Missing without
   * voxels, as for an empty segment. */
  maxLPS?: Statistics & { name: 'maxLPS'; value: Types.Point3 };
  minLPS?: Statistics & { name: 'minLPS'; value: Types.Point3 };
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
