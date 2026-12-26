import type { Types } from '@cornerstonejs/core';

type Pixels = Types.PixelDataTypedArray;
type LabelmapPlane = {
  scalarData: Pixels;
  dimensions: Types.Point3;
  origin: Types.Point3;
  spacing: Types.Point3;
  direction: Types.Mat3;
};
/** A volume with all its voxels, or with some of its slices by their number. */
type LabelmapVolume = Omit<LabelmapPlane, 'scalarData'> &
  ({ scalarData: Pixels } | { slices: Map<number, Pixels> });

/** The slices of a labelmap volume, for the tracer of single planes. Those of a
 * volume with all its voxels are views: the worker still receives one copy of
 * the shared buffer. */
export function volumePlanes(volume: LabelmapVolume): LabelmapPlane[] {
  const { dimensions, origin, spacing, direction } = volume;
  const [width, height, count] = dimensions;
  const size = width * height;
  const slices: Iterable<[number, Pixels]> =
    'slices' in volume
      ? volume.slices
      : Array.from({ length: count }, (_, k) => [
          k,
          volume.scalarData.subarray(k * size, (k + 1) * size),
        ]);
  return Array.from(slices, ([k, scalarData]) => ({
    scalarData,
    dimensions: [width, height, 1],
    origin: [0, 1, 2].map(
      (axis) => origin[axis] + k * spacing[2] * direction[6 + axis]
    ) as Types.Point3,
    spacing,
    direction,
  }));
}
