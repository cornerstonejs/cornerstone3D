import { annotation, type Types as ToolTypes } from '@cornerstonejs/tools';
import { shownPhase } from '@cornerstonejs/tools/utilities/contourSegmentation/contourPhases';
import type { PolySegConversionOptions } from '../types';

type PhasedContour = { annotationUID: string; dimensionGroupNumber?: number };

/**
 * The phase whose contours a conversion takes, for contours of a 4D series. The
 * caller can name it, or the segmentation can belong to one. Else it is the one
 * that the viewport shows, or the only one that has contours. Contours of
 * several phases never go into one result.
 *
 * @returns undefined when no contour has a phase, so all of them are taken.
 */
export function selectPhase(
  contours: Iterable<PhasedContour>,
  { dimensionGroupNumber, viewport }: PolySegConversionOptions,
  source?: ToolTypes.Segmentation['source']
): number | undefined {
  const phases = new Map<number, string>();
  for (const { dimensionGroupNumber: phase, annotationUID } of contours)
    if (phase !== undefined && !phases.has(phase))
      phases.set(phase, annotationUID);
  if (!phases.size) return;
  const [[only, uid]] = phases;
  const phase =
    dimensionGroupNumber ??
    source?.dimensionGroupNumber ??
    (viewport &&
      shownPhase(viewport, annotation.state.getAnnotation(uid).metadata)) ??
    (phases.size === 1 ? only : undefined);
  if (phase === undefined)
    throw new Error(
      `The contours belong to ${phases.size} phases of a 4D series. Provide dimensionGroupNumber or a viewport that shows one of them.`
    );
  return phase;
}

/** A contour without a phase goes with every phase. */
export const inPhase =
  (phase: number | undefined) =>
  ({ dimensionGroupNumber: own }: { dimensionGroupNumber?: number }) =>
    phase === undefined || own === undefined || own === phase;
