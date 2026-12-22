import type { Types } from '@cornerstonejs/core';

type LabelmapPlane = {
  scalarData: Types.PixelDataTypedArray;
  dimensions: Types.Point3;
  origin: Types.Point3;
  spacing: Types.Point3;
  direction: Types.Mat3;
};

/** The slices of a labelmap volume, for the tracer of single planes. They are
 * views: the worker still receives one copy of the shared buffer. */
export function volumePlanes(volume: LabelmapPlane): LabelmapPlane[] {
  const { scalarData, dimensions, origin, spacing, direction } = volume;
  const [width, height, count] = dimensions;
  const size = width * height;
  return Array.from({ length: count }, (_, k) => ({
    scalarData: scalarData.subarray(k * size, (k + 1) * size),
    dimensions: [width, height, 1],
    origin: [0, 1, 2].map(
      (axis) => origin[axis] + k * spacing[2] * direction[6 + axis]
    ) as Types.Point3,
    spacing,
    direction,
  }));
}
