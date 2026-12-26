import { utilities, type Types } from '@cornerstonejs/core';
import { rejectChange } from '../../stateManagement/records';
import type { ThresholdInformation } from './utilities';
import { getVoxelOverlap } from './utilities';
import type { Marks } from './editRegions';
import { volumeEdit } from './labelmapWrite';
import getOrCreateSegmentationVolume from './getOrCreateSegmentationVolume';

export type ThresholdRangeOptions = {
  /** Replace all segment values of the target phase. Requires every segment to be editable. */
  overwrite: boolean;
  segmentationId: string;
  boundsIJK?: Types.BoundsIJK;
  /** Require any (0) or all (1) overlapping voxels to match on a different grid. */
  overlapType?: number;
  segmentIndex?: number;
  viewport?: Types.IViewport;
};

const AXIAL = [1, 0, 0, 0, 1, 0, 0, 0, 1] as Types.Mat3;

function isUnbounded({ lower, upper }: ThresholdInformation) {
  return lower === -Infinity && upper === Infinity;
}

/** Both limits are inclusive. On a different grid, test the overlapping
 * source voxels in world space with the requested any/all rule. */
function rangeTest(
  destination: Types.IImageVolume,
  range: ThresholdInformation,
  options: ThresholdRangeOptions,
  allowMissing: boolean
) {
  const volume = utilities.getViewportVolume(options.viewport, range.volume);
  const pixels = volume.voxelManager as Types.IVoxelManager<number>;
  // Compare endpoints at the precision of the source samples. An epsilon
  // would admit adjacent representable values beyond an inclusive bound.
  const float32 = pixels.getConstructor?.() === Float32Array;
  const lower = float32 ? Math.fround(range.lower) : range.lower;
  const upper = float32 ? Math.fround(range.upper) : range.upper;
  // Do not let a missing slice compare equal to a stored zero.
  const isInRange = (sample: number | null) =>
    sample === null ? allowMissing : sample >= lower && sample <= upper;
  if (
    utilities.isEqual(destination.dimensions, volume.dimensions) &&
    utilities.isEqual(destination.spacing, volume.spacing) &&
    utilities.isEqual(destination.origin, volume.origin) &&
    utilities.isEqual(destination.direction, volume.direction)
  ) {
    return (index: number) => isInRange(pixels.getAtIndex(index));
  }
  const all = options.overlapType === 1;
  const isAxial = utilities.isEqual(destination.direction, AXIAL);
  return (_index: number, x: number, y: number, z: number) => {
    const center = utilities.transformIndexToWorld(destination.imageData, [
      x,
      y,
      z,
    ]);
    const [[x0, x1], [y0, y1], [z0, z1]] = getVoxelOverlap(
      volume.imageData,
      volume.dimensions,
      destination.spacing,
      center,
      isAxial ? undefined : destination.direction
    );
    for (let k = z0; k <= z1; k++)
      for (let j = y0; j <= y1; j++)
        for (let i = x0; i <= x1; i++) {
          const matches = isInRange(pixels.getAtIJK(i, j, k));
          if (matches !== all) return matches;
        }
    return all && x0 <= x1 && y0 <= y1 && z0 <= z1;
  };
}

/** Threshold the selected layer and group as one undo step. Refused and empty
 * edits return false. A successful call returns the volume containing the result.
 * A value threshold requires a sample. Alongside a value threshold, a source
 * with both limits open (-Infinity, Infinity) can clip the result to its grid
 * even before its images load. */
export default function thresholdVolumeByRange(
  segmentationVolume: Types.IImageVolume,
  ranges: ThresholdInformation[],
  options: ThresholdRangeOptions
): Types.IImageVolume | false {
  const { segmentationId, segmentIndex = 1, viewport, overwrite } = options;
  if (!segmentationId)
    throw new Error('thresholdVolumeByRange requires a segmentationId');
  const target = { segmentationId, segmentIndex };
  if (
    !ranges.length ||
    ranges.some(({ volume, lower, upper }) => !volume || !(lower <= upper))
  ) {
    throw new Error(
      'Provide at least one source volume with an ordered threshold range'
    );
  }
  const edit = volumeEdit(target, { viewport, everySegment: overwrite });
  if (!edit) return false;
  const { volume } = edit;
  if (
    segmentationVolume !== volume &&
    segmentationVolume !== getOrCreateSegmentationVolume(segmentationId)
  ) {
    return rejectChange('noTarget', target, viewport);
  }

  // A PET threshold can use the CT extent without requiring CT intensities.
  // If every range is open, still require samples to avoid painting empty data.
  const hasValueFilter = ranges.some((range) => !isUnbounded(range));
  const tests = ranges.map((range) =>
    rangeTest(volume, range, options, hasValueFilter && isUnbounded(range))
  );
  const size = volume.dimensions;
  const bounds = options.boundsIJK ?? edit.pixels.getDefaultBounds();
  if (
    bounds.length !== 3 ||
    bounds.some(
      ([min, max]) =>
        !Number.isFinite(min) || !Number.isFinite(max) || min > max
    )
  ) {
    throw new RangeError('Invalid threshold bounds');
  }
  const [[x0, x1], [y0, y1], [z0, z1]] = bounds.map(([min, max], i) => [
    Math.max(0, Math.ceil(min)),
    Math.min(size[i] - 1, Math.floor(max)),
  ]);
  if (x0 > x1 || y0 > y1 || z0 > z1) return false;
  const [width] = size;
  const inRange: Marks = {
    slices: new Set(Array.from({ length: z1 - z0 + 1 }, (_, i) => z0 + i)),
    visit(z, { paint }) {
      const base = z * edit.frame.size;
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const offset = y * width + x;
          if (tests.every((test) => test(base + offset, x, y, z)))
            paint(offset);
        }
      }
    },
  };
  const everything: Marks = {
    visit(_z, { clear, erase }) {
      if (clear) return clear();
      for (let i = 0; i < edit.frame.size; i++) erase(i);
    },
  };
  const changed = edit.commit([
    ...(overwrite
      ? [
          {
            marks: everything,
            policy: 'all' as const,
            scope: 'everySegment' as const,
          },
        ]
      : []),
    { marks: inRange },
  ]);
  return changed
    ? getOrCreateSegmentationVolume(segmentationId, segmentIndex)
    : false;
}
