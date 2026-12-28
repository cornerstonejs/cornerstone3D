import type { Types } from '@cornerstonejs/core';
import type { CustomToolMeasurements } from '../index';

/** One value, or one value per channel of a colour image. */
type ChannelValue = number | readonly number[];

/** Pixel statistics of the measured region. A value is missing when the
 * region is outside the image, or when an imported result does not have it. */
type IntensityValues = {
  readonly mean?: ChannelValue;
  readonly max?: ChannelValue;
  readonly min?: ChannelValue;
  readonly stdDev?: ChannelValue;
  /** The unit of the pixel values, such as HU or SUV. */
  readonly modalityUnit?: string;
};

type AreaValues = IntensityValues & {
  readonly area: number;
  readonly areaUnit: string;
};

type BidirectionalValues = {
  /** The long axis. */
  readonly length: number;
  /** The short axis. */
  readonly width: number;
  readonly unit: string;
};

/** Statistics of the region over all of its slices. */
type SliceRangeValues = IntensityValues & {
  /** The area of the drawn shape. */
  readonly area?: number;
  readonly areaUnit?: string;
};

/** The values of each measurement tool of the library, by tool name. */
export interface ToolMeasurements {
  Length: { readonly length: number; readonly unit: string };
  Height: { readonly height: number; readonly unit: string };
  /** In degrees. */
  Angle: { readonly angle: number };
  /** In degrees. The arcs are drawn from each line to the line that joins
   * their midpoints. */
  CobbAngle: {
    readonly angle: number;
    readonly arc1Angle?: number;
    readonly arc2Angle?: number;
  };
  Bidirectional: BidirectionalValues;
  SegmentBidirectional: BidirectionalValues;
  Probe: {
    readonly value: ChannelValue;
    /** One unit, or one per value. */
    readonly modalityUnit?: string | readonly string[];
    /** The index of the sampled voxel. */
    readonly index?: Readonly<Types.Point3>;
  };
  /** The perimeter is in `radiusUnit`. */
  CircleROI: AreaValues & {
    readonly radius?: number;
    readonly radiusUnit?: string;
    readonly perimeter?: number;
  };
  EllipticalROI: AreaValues;
  RectangleROI: AreaValues;
  /** A closed contour has an area and a perimeter, an open one a length.
   * Lengths are in `unit`. */
  PlanarFreehandROI: IntensityValues & {
    readonly area?: number;
    readonly areaUnit?: string;
    readonly perimeter?: number;
    readonly length?: number;
    readonly unit?: string;
  };
  SplineROI: { readonly area: number; readonly areaUnit: string };
  LivewireContour: { readonly area: number; readonly areaUnit: string };
  /** The calibrated values at the two points, and their units. A pair of
   * points in different regions reports the distance in pixels as
   * `xValues[0]`, with `isUnitless`. */
  UltrasoundDirectionalTool: {
    readonly xValues: readonly number[];
    readonly yValues: readonly number[];
    readonly units: readonly string[];
    readonly isHorizontal?: boolean;
    readonly isUnitless: boolean;
  };
  CircleROIStartEndThreshold: SliceRangeValues;
  RectangleROIStartEndThreshold: SliceRangeValues;
}

type Measurements = ToolMeasurements & CustomToolMeasurements;

/**
 * One measured target of an annotation. Check `toolName` before reading the
 * values: the check selects the values of that tool.
 */
export type MeasurementResult = {
  [K in keyof Measurements]: {
    /** The tool whose values these are. An instance added with
     * `addToolInstance` reports the values of its parent tool. */
    readonly toolName: K;
    /** The measured image, volume or frame of reference. Compare it with
     * another target id. Its format can change. */
    readonly targetId: string;
  } & Readonly<Measurements[K]>;
}[keyof Measurements];

/** The values a tool reads from one stored result. */
export type MeasurementValues = Readonly<Record<string, unknown>>;
