import { SegmentationRepresentations } from '../../../enums';
import type {
  SegmentationPublicInput,
  Segmentation,
  Segment,
  RepresentationData,
} from '../../../types/SegmentationStateTypes';
import type { ContourSegmentationData } from '../../../types/ContourTypes';
import type { Types } from '@cornerstonejs/core';
import { cache, utilities } from '@cornerstonejs/core';
import type { SurfaceSegmentationData } from '../../../types/SurfaceTypes';
import {
  ensureLabelmapState,
  syncLegacyLabelmapData,
} from './labelmapSegmentationState';

/**
 * It takes in a segmentation input and returns a segmentation with default values
 * @param segmentationInput - The input to the segmentation.
 * @returns A Segmentation object.
 * @internal
 */
function normalizeSegmentationInput(
  segmentationInput: SegmentationPublicInput
): Segmentation {
  const { segmentationId, representation } = segmentationInput;
  if ('config' in segmentationInput) {
    throw new Error(
      'Move config fields next to segmentationId in addSegmentations'
    );
  }
  const { type, data: inputData } = representation;
  const data = inputData ? { ...inputData } : {};

  if (type === SegmentationRepresentations.Contour) {
    normalizeContourData(data as ContourSegmentationData);
  }
  const normalizedSegments = normalizeSegments(
    segmentationInput.segments,
    type,
    data
  );

  const declared = Object.values(normalizedSegments).filter(
    (segment) => segment.segmentIndex > 0
  );
  const first =
    normalizedSegments[
      segmentationInput.segmentOrder?.find((index) => index > 0)
    ] ?? declared[0];
  const activeSegmentIndex =
    segmentationInput.activeSegmentIndex ?? first?.segmentIndex;

  for (const segment of declared) {
    segment.segmentUID ??= utilities.uuidv4();
  }
  const segmentation = {
    segmentationId,
    sourceRepresentation: type,
    collectionId: segmentationInput.collectionId ?? 'default',
    source: segmentationInput.source && { ...segmentationInput.source },
    label: segmentationInput.label ?? null,
    fallbackLabel: segmentationInput.fallbackLabel ?? null,
    // No label from the creator means no name that a user chose.
    labelIsGenerated:
      segmentationInput.labelIsGenerated ?? !segmentationInput.label,
    predecessorImageId: segmentationInput.predecessorImageId,
    cachedStats: segmentationInput.cachedStats ?? {},
    segments: normalizedSegments,
    activeSegmentIndex,
    segmentOrder:
      segmentationInput.segmentOrder ??
      Object.keys(normalizedSegments)
        .map(Number)
        .sort((a, b) => a - b),
    representationData: {
      [type]: {
        ...data,
      },
    },
  } as Segmentation;

  if (type === SegmentationRepresentations.Labelmap) {
    ensureLabelmapState(segmentation);
    syncLegacyLabelmapData(segmentation);
  }

  return segmentation;
}

/**
 * Normalize contour segmentation data to ensure compatibility and default values.
 * @param contourData - ContourSegmentationData to be normalized.
 */
function normalizeContourData(contourData: ContourSegmentationData): void {
  contourData.geometryIds = contourData.geometryIds ?? [];
  contourData.annotationUIDsMap = contourData.annotationUIDsMap ?? new Map();
}

/**
 * Normalize segments based on the segmentation type and provided configuration.
 * @param segmentsConfig - Configured segments, if any.
 * @param type - Segmentation representation type.
 * @param data - Representation data used for segment creation if needed.
 * @returns A normalized segments object.
 */
function normalizeSegments(
  segmentsConfig: { [key: number]: Partial<Segment> } | undefined,
  type: SegmentationRepresentations,
  data: RepresentationData
): { [key: number]: Segment } {
  const normalizedSegments: { [key: number]: Segment } = {};

  if (segmentsConfig) {
    Object.entries(segmentsConfig).forEach(([segmentIndex, segment]) => {
      const { label, locked, cachedStats, ...rest } = segment;
      const normalizedSegment = {
        segmentIndex: Number(segmentIndex),
        label: label ?? `Segment ${segmentIndex}`,
        locked: locked ?? false,
        cachedStats: cachedStats ?? {},
        ...rest,
      } as Segment;
      normalizedSegments[segmentIndex] = normalizedSegment;
    });
  } else if (type === SegmentationRepresentations.Contour) {
    normalizeContourSegments(
      normalizedSegments,
      data as ContourSegmentationData
    );
    if (!Object.keys(normalizedSegments).length) {
      normalizedSegments[1] = createDefaultSegment();
    }
  } else if (type === SegmentationRepresentations.Surface) {
    normalizeSurfaceSegments(
      normalizedSegments,
      data as SurfaceSegmentationData
    );
  } else {
    normalizedSegments[1] = createDefaultSegment();
  }

  return normalizedSegments;
}

/**
 * Normalize contour segments using geometry data from cache.
 * @param normalizedSegments - The object to store normalized segments.
 * @param surfaceData - SurfaceSegmentationData to extract geometry information.
 */
function normalizeContourSegments(
  normalizedSegments: { [key: number]: Segment },
  contourData: ContourSegmentationData
): void {
  const { geometryIds } = contourData;
  geometryIds?.forEach((geometryId) => {
    const geometry = cache.getGeometry(geometryId) as Types.IGeometry;
    if (geometry?.data) {
      const { segmentIndex } = geometry.data as Types.IContourSet;
      normalizedSegments[segmentIndex] = { segmentIndex } as Segment;
    }
  });
}

/**
 * Normalize surface segmentation segments using geometry data from cache.
 * @param normalizedSegments - The object to store normalized segments.
 * @param surfaceData - SurfaceSegmentationData to extract geometry information.
 */
function normalizeSurfaceSegments(
  normalizedSegments: { [key: number]: Segment },
  surfaceData: SurfaceSegmentationData
): void {
  const { geometryIds } = surfaceData;
  geometryIds?.forEach((geometryId) => {
    const geometry = cache.getGeometry(geometryId) as Types.IGeometry;
    if (geometry?.data) {
      const { segmentIndex } = geometry.data as Types.ISurface;
      normalizedSegments[segmentIndex] = { segmentIndex } as Segment;
    }
  });
}

/**
 * New masks start with one editable segment. Pass segments: {} for an empty import.
 */
function createDefaultSegment(): Segment {
  return {
    segmentIndex: 1,
    label: 'Segment 1',
    locked: false,
    cachedStats: {},
  } as Segment;
}

export default normalizeSegmentationInput;
