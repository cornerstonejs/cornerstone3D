import type { Types } from '@cornerstonejs/core';
import { mountOf, uniqueViewport } from '../../display/mounted';
import type { SegmentationRepresentations } from '../../enums';
import type { SegmentationRepresentation } from '../../types/SegmentationStateTypes';

/**
 * Retrieves segmentation representations for a specific segmentation in a given viewport.
 *
 * @param viewportId - The ID of the viewport.
 * @param segmentationId - The ID of the segmentation.
 * @returns An array of SegmentationRepresentation objects or an empty array if no representations are found.
 *
 * @remarks
 * This method filters the segmentation representations based on the provided specifier.
 * If no specifier is provided, it returns all segmentation representations for the viewport.
 * if only the segmentationId is provided, it returns all representations of the segmentation.
 * if only the type is provided, it returns all representations of the type.
 * if both the segmentationId and type are provided, it returns all representations of the segmentation with the given type
 * which will be an array of length 1
 */
export function getSegmentationRepresentations(
  viewportId: string | Types.IViewport,
  specifier: {
    segmentationId?: string;
    type?: SegmentationRepresentations;
  } = {}
): SegmentationRepresentation[] | [] {
  const pane =
    typeof viewportId === 'string' ? uniqueViewport(viewportId) : viewportId;
  const mount = pane && mountOf(pane);
  if (mount)
    return mount.current.filter(
      (rep) =>
        (!specifier.segmentationId ||
          specifier.segmentationId === rep.segmentationId) &&
        (!specifier.type || specifier.type === rep.type)
    );
  return [];
}

/**
 * Retrieves a specific segmentation representation for a given viewport and specifier.
 *
 * @param viewportId - The ID of the viewport.
 * @param specifier - The specifier object containing segmentationId and type.
 * @returns A SegmentationRepresentation object if found, or undefined if not found.
 *
 */
export function getSegmentationRepresentation(
  viewportId: string | Types.IViewport,
  specifier: {
    segmentationId: string;
    type: SegmentationRepresentations;
  }
): SegmentationRepresentation | undefined {
  if (!specifier.segmentationId || !specifier.type) {
    throw new Error(
      'getSegmentationRepresentation: No segmentationId or type provided, you need to provide at least one of them'
    );
  }

  const representations = getSegmentationRepresentations(viewportId, specifier);

  return representations?.[0];
}
