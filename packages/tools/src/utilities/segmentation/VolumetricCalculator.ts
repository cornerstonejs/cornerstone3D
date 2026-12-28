import type { Types } from '@cornerstonejs/core';
import type { NamedStatistics } from '../../types';
import {
  BasicStatsCalculator,
  InstanceBasicStatsCalculator,
} from '../math/basic/BasicStatsCalculator';
import { getCalibratedLengthUnitsAndScale } from '../getCalibratedUnits';

const TEST_MAX_LOCATIONS = 10;

interface VolumetricState {
  maxIJKs: Array<{
    value: number;
    pointLPS?: Types.Point3;
    pointIJK?: Types.Point3;
    sliceIndex?: number;
  }>;
  /** The sum of the voxel volumes, when the voxels carry their own. */
  volume?: number;
  /** The sum of value times voxel volume, when the voxels carry their own. */
  integral?: number;
  /** Whether a voxel has no known size. */
  hasUnknownSize: boolean;
}

/** `integral` is given when the voxels carry their own volume: with slices of
 * different depths it is not the mean times the volume. */
export type VolumetricStatistics = NamedStatistics & { integral?: number };

/** One voxel. The images of a stack can differ in slice spacing, so a voxel of
 * a stack carries its volume in mm³, or null when the image has no size in mm,
 * and the index of its image. */
type VolumetricVoxel = {
  value: number | Types.RGB;
  pointLPS?: Types.Point3 | null;
  pointIJK?: Types.Point3 | null;
  voxelVolume?: number | null;
  sliceIndex?: number;
};

function createVolumetricState(): VolumetricState {
  return {
    maxIJKs: [],
    hasUnknownSize: false,
  };
}

function volumetricStatsCallback(
  state: VolumetricState,
  data: VolumetricVoxel
): void {
  const { value, voxelVolume, sliceIndex } = data;
  if (voxelVolume === null) {
    state.hasUnknownSize = true;
  } else if (voxelVolume !== undefined) {
    state.volume = (state.volume ?? 0) + voxelVolume;
    if (typeof value === 'number')
      state.integral = (state.integral ?? 0) + value * voxelVolume;
  }
  const { maxIJKs } = state;
  const length = maxIJKs.length;

  if (
    typeof value !== 'number' ||
    (length >= TEST_MAX_LOCATIONS && value < maxIJKs[0].value)
  ) {
    return;
  }

  // Create a deep copy of the data object to prevent reference issues
  const dataCopy = {
    value: data.value as number,
    pointLPS: data.pointLPS
      ? ([data.pointLPS[0], data.pointLPS[1], data.pointLPS[2]] as Types.Point3)
      : undefined,
    pointIJK: data.pointIJK
      ? ([data.pointIJK[0], data.pointIJK[1], data.pointIJK[2]] as Types.Point3)
      : undefined,
    ...(sliceIndex !== undefined && { sliceIndex }),
  };

  if (!length || value >= maxIJKs[length - 1].value) {
    maxIJKs.push(dataCopy);
  } else {
    for (let i = 0; i < length; i++) {
      if (value <= maxIJKs[i].value) {
        maxIJKs.splice(i, 0, dataCopy);
        break;
      }
    }
  }

  if (length >= TEST_MAX_LOCATIONS) {
    maxIJKs.splice(0, 1);
  }
}

function volumetricGetStatistics(
  state: VolumetricState,
  stats: NamedStatistics,
  options: {
    spacing?: number[] | number;
    calibration?: unknown;
    hasPixelSpacing?: boolean;
    unit?: string;
  }
): VolumetricStatistics {
  const { spacing, calibration } = options;
  // Without a size in mm the volume is a number of voxels.
  const hasSize = options.hasPixelSpacing !== false && !state.hasUnknownSize;
  const { volumeUnit } = getCalibratedLengthUnitsAndScale(
    // Todo: fix this for volumes; we don't have calibration for volumes yet
    {
      calibration,
      hasPixelSpacing: hasSize,
    },
    []
  );
  const volumeScale =
    hasSize && spacing ? spacing[0] * spacing[1] * spacing[2] : 1;
  const summedVolume = hasSize ? state.volume : undefined;

  stats.volume = {
    value: Array.isArray(stats.count.value)
      ? stats.count.value.map((v: number) => v * volumeScale)
      : (summedVolume ?? stats.count.value * volumeScale),
    unit: volumeUnit,
    name: 'volume',
    label: 'Volume',
  };

  stats.maxIJKs = state.maxIJKs.filter(
    (entry): entry is { value: number; pointIJK: Types.Point3 } =>
      entry.pointIJK !== undefined
  );
  stats.array.push(stats.volume);

  const { integral } = state;

  // Reset state
  state.maxIJKs = [];
  state.volume = undefined;
  state.integral = undefined;
  state.hasUnknownSize = false;

  return hasSize && integral !== undefined
    ? Object.assign(stats, { integral })
    : stats;
}

/**
 * A basic stats calculator for volumetric data, generally for use with segmentations.
 */
export class VolumetricCalculator extends BasicStatsCalculator {
  private static volumetricState: VolumetricState = createVolumetricState();

  public static statsInit(options: { storePointData: boolean }): void {
    super.statsInit(options);
    this.volumetricState = createVolumetricState();
  }

  public static statsCallback(data: VolumetricVoxel): void {
    super.statsCallback(data);
    volumetricStatsCallback(this.volumetricState, data);
  }

  public static getStatistics(options?: {
    spacing?: number[] | number;
    unit?: string;
    calibration?: unknown;
    hasPixelSpacing?: boolean;
  }): VolumetricStatistics {
    const optionsWithUnit = {
      ...options,
      unit: options?.unit || 'none',
      calibration: options?.calibration,
      hasPixelSpacing: options?.hasPixelSpacing,
    };
    const stats = super.getStatistics(optionsWithUnit);
    return volumetricGetStatistics(
      this.volumetricState,
      stats,
      optionsWithUnit
    );
  }
}

/**
 * An instantiable version of VolumetricCalculator that uses instance state.
 */
export class InstanceVolumetricCalculator extends InstanceBasicStatsCalculator {
  private volumetricState: VolumetricState;

  constructor(options: { storePointData: boolean }) {
    super(options);
    this.volumetricState = createVolumetricState();
  }

  statsInit(options: { storePointData: boolean }): void {
    super.statsInit(options);
    this.volumetricState = createVolumetricState();
  }

  statsCallback(data: VolumetricVoxel): void {
    super.statsCallback(data);
    volumetricStatsCallback(this.volumetricState, data);
  }

  getStatistics(options?: {
    spacing?: number[] | number;
    unit?: string;
    calibration?: unknown;
    hasPixelSpacing?: boolean;
  }): VolumetricStatistics {
    const optionsWithUnit = {
      ...options,
      unit: options?.unit || 'none',
      calibration: options?.calibration,
      hasPixelSpacing: options?.hasPixelSpacing,
    };
    const stats = super.getStatistics(optionsWithUnit);
    return volumetricGetStatistics(
      this.volumetricState,
      stats,
      optionsWithUnit
    );
  }
}

export default VolumetricCalculator;
