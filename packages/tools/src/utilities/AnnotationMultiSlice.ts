import { Enums } from '@cornerstonejs/core';
import type { Annotation } from '../types';
import { hasNoDisplaySet } from '../internal/viewportDrawing';
import {
  canMoveAnnotation,
  moveRestriction,
  notifyReferenceChange,
} from '../stateManagement/annotation/annotationPlane';

export type FramesRange = [number, number] | number;

/**
 * The index of the slice on display. While a stack loads the image of a scroll,
 * and after that load failed, `getCurrentImageIdIndex` is already the index of
 * the image that was asked for, and so it is while a video seeks a frame. The
 * user marks the one that they see. A video refers to its range while it
 * plays, so its image id names the frame.
 */
function shownSliceIndex(viewport): number {
  const sliceIndex =
    viewport.type === Enums.ViewportType.VIDEO
      ? viewport.getImageIds?.().indexOf(viewport.getCurrentImageId())
      : viewport.getViewReference()?.sliceIndex;

  return sliceIndex >= 0 ? sliceIndex : viewport.getCurrentImageIdIndex();
}

/** A range is specified as zero-based slice indices. Frame numbers in the
 * user interface and the video playback range start at one. */
export default class AnnotationMultiSlice {
  /**
   * Sets the given annotation start slice index to the provided value (or
   * the index of the image on display).
   */
  public static setStartRange(
    viewport,
    annotation,
    startRange = shownSliceIndex(viewport)
  ) {
    return this.setRange(viewport, annotation, startRange);
  }

  /**
   * Sets the end of the range to the specified value.
   * If that is a single image, will be set as a non-range value.
   */
  public static setEndRange(
    viewport,
    annotation,
    endRange = shownSliceIndex(viewport)
  ) {
    return this.setRange(viewport, annotation, undefined, endRange);
  }

  /** Keep the range on the phase of the start image. For video each
   * frame supplies its own dimension group. */
  public static setRange(
    viewport,
    annotation,
    startRange?: number,
    endRange?: number
  ) {
    if (!canMoveAnnotation(annotation, viewport)) return false;
    const { metadata } = annotation;

    if (startRange === undefined) {
      startRange = metadata.sliceIndex < endRange ? metadata.sliceIndex : 0;
      if (endRange === undefined) {
        endRange = viewport.getNumberOfSlices() - 1;
      }
    }
    const previousEnd = metadata.multiSliceReference?.sliceIndex;
    if (endRange === undefined) {
      endRange =
        previousEnd >= startRange
          ? previousEnd
          : viewport.getNumberOfSlices() - 1;
    }
    endRange = Math.max(startRange, endRange);
    const start = viewport.getViewReference({ sliceIndex: startRange });
    const end =
      endRange === startRange
        ? undefined
        : viewport.getViewReference({ sliceIndex: endRange });
    metadata.sliceIndex = startRange;
    metadata.referencedImageId = start?.referencedImageId;
    metadata.referencedImageURI = undefined;
    if (
      metadata.dimensionGroupNumber !== undefined ||
      start?.dimensionGroupNumber !== undefined
    ) {
      metadata.dimensionGroupNumber = start?.dimensionGroupNumber;
    }
    metadata.multiSliceReference =
      endRange === startRange
        ? undefined
        : {
            sliceIndex: endRange,
            referencedImageId: end?.referencedImageId,
            ...(end?.dimensionGroupNumber !== undefined
              ? { dimensionGroupNumber: end.dimensionGroupNumber }
              : {}),
          };
    moveRestriction(annotation, start);
    notifyReferenceChange(annotation, viewport);
    this.setViewportFrameRange(viewport, metadata);
    return true;
  }

  /**
   * Sets the annotation to display a single image rather than a range of
   * images.
   */
  public static setSingle(
    viewport,
    annotation,
    current = shownSliceIndex(viewport)
  ) {
    return this.setRange(viewport, annotation, current, current);
  }

  /**
   * Gets the frame range or single frame item from an annotation.
   */
  public static getFrameRange(
    annotation: Annotation
  ): number | [number, number] {
    const { metadata } = annotation;
    const { sliceIndex, multiSliceReference } = metadata;
    const rangeEndSliceIndex = multiSliceReference?.sliceIndex;
    return rangeEndSliceIndex
      ? [sliceIndex + 1, rangeEndSliceIndex + 1]
      : sliceIndex + 1;
  }

  public static getFrameRangeStr(annotation: Annotation) {
    const range = this.getFrameRange(annotation);
    return Array.isArray(range) ? `${range[0]}-${range[1]}` : String(range);
  }

  /**
   * This sets the viewport frame range if it has a frame range.  This is the
   * playback range for display, which a video viewport takes as the
   * `frameRange` key of its view state.
   */
  public static setViewportFrameRange(viewport, specifier) {
    if (!specifier.multiSliceReference?.sliceIndex) {
      return;
    }

    const frameRange = [
      specifier.sliceIndex + 1,
      specifier.multiSliceReference.sliceIndex + 1,
    ];

    if (
      viewport.type === Enums.ViewportType.VIDEO &&
      !hasNoDisplaySet(viewport)
    ) {
      viewport.setViewState({ frameRange });
    }
  }
}
