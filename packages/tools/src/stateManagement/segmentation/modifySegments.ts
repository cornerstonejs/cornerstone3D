import { utilities, type Types } from '@cornerstonejs/core';
import { timelineOf } from '@cornerstonejs/core/utilities/historyMemo/bridge';
import {
  binaryImage,
  checkGrid,
  imageMarks,
  strokeMarks,
  type Marks,
  type SegmentGrid,
  type SegmentImage,
  type SegmentOperation,
  type SegmentStroke,
} from '../../utilities/segmentation/editRegions';
import { GridMismatch } from '../../utilities/segmentation/labelmapFrame';
import { runLabelmapJob } from '../../utilities/segmentation/labelmapJob';
import {
  openLabelmapEdit,
  type OpenLabelmapEdit,
} from '../../utilities/segmentation/labelmapWrite';
import type { OverwriteMode } from '../../utilities/segmentation/overwritePolicy';
import { entryOf, type LiveSegment } from '../locking';
import { rejectChange } from '../records';

/** What a calculation gets. The mask is a private copy of the target: 1
 * inside and 0 outside. The function may change it or transfer it to a worker. */
export type SegmentMaskInput = SegmentGrid & {
  mask: Uint8Array;
  signal: AbortSignal;
};

/**
 * Calculates a binary image on the grid of the segmentation: 1 where the
 * operation applies and 0 elsewhere. Return undefined to cancel. The second
 * argument builds a binary image of the voxels that hold any other segment.
 */
export type SegmentCalculation = (
  input: SegmentMaskInput,
  otherSegments: () => Uint8Array
) => ArrayLike<number> | undefined | Promise<ArrayLike<number> | undefined>;

export type ModifySegmentOptions = {
  /** Checks access in this pane and supplies its time point. A preview needs
   * none. With overwriteMode 'visible' it decides which segments are visible. */
  viewport?: Types.IViewport;
  /** The time point of a 4D segmentation. The viewport is the default. */
  dimensionGroupNumber?: number;
  /** For this action only. The default is the configured
   * `segmentation.overwriteMode`, or 'all'. Locks apply in every mode. */
  overwriteMode?: OverwriteMode;
  /** Show the result until `getPreview(viewport)` accepts or rejects it. */
  preview?: boolean;
};

export type SegmentEdit = { target: LiveSegment } & (
  | {
      operation: 'add' | 'remove';
      input: SegmentImage | SegmentStroke | SegmentCalculation;
    }
  | { operation: 'set'; input: SegmentImage | SegmentCalculation }
);

/** A listener can ask for an edit while Undo or Redo is changing data. The edit
 * is a step of its own, so it starts when that replay is complete. */
function replayEnds(): Promise<void> | undefined {
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  if (!timelineOf(history).replaying()) return;
  return new Promise((resolve) => history.afterGroup(resolve, resolve));
}

/** Validate a finished region. Nothing has been written at this point. */
function marksOf(
  { frame, volume }: OpenLabelmapEdit,
  operation: SegmentOperation,
  input: SegmentImage | SegmentStroke
): Marks {
  checkGrid(input?.grid, {
    dimensions: volume.dimensions,
    origin: volume.origin,
    spacing: volume.spacing,
    direction: volume.direction,
    FrameOfReferenceUID: volume.metadata?.FrameOfReferenceUID,
  });
  const { size, length } = frame;
  if (input.data)
    return imageMarks(binaryImage(input.data, length), size, operation);
  if (operation === 'set')
    throw new TypeError("'set' needs an image of the whole grid");
  return strokeMarks(input.runs, size, length, operation);
}

function calculate(
  edit: OpenLabelmapEdit,
  n: number,
  calculation: SegmentCalculation,
  mask: Uint8Array,
  signal: AbortSignal
) {
  const { dimensions, origin, spacing, direction, metadata } = edit.volume;
  return calculation(
    {
      mask,
      signal,
      dimensions: [...dimensions],
      origin: [...origin],
      spacing: [...spacing],
      direction: Array.from(direction) as Types.Mat3,
      FrameOfReferenceUID: metadata?.FrameOfReferenceUID,
    },
    () => edit.frame.occupied(edit.bindings[n])
  );
}

/**
 * Change several segments of one segmentation and one time point as a single
 * action. All targets and inputs are checked before the first write. The
 * edits apply in order, so the last one wins a shared voxel under the
 * overwrite policy. The group is always one undo step. With `preview` that
 * step shows the proposal, and a later Accept or Reject is a step of its own.
 *
 * Start a slow calculation inside the call by passing a function. It runs on
 * the voxels of this moment. The result is refused when they change meanwhile.
 *
 * @returns false when nothing changed or the edit was refused or cancelled.
 *   `CHANGE_REFUSED` gives the reason of a refusal.
 */
export async function modifySegments(
  edits: readonly SegmentEdit[],
  options: ModifySegmentOptions = {}
): Promise<boolean> {
  const { preview = false, viewport } = options;
  const targets = edits.map(({ target, operation }) => {
    const entry = entryOf(target);
    if (!entry?.target.segmentIndex)
      throw new TypeError(
        'Expected a live segment from segmentation.get(id)?.segment(index)'
      );
    if (!['add', 'remove', 'set'].includes(operation))
      throw new RangeError("Expected operation 'add', 'remove' or 'set'");
    return entry;
  });
  if (!targets.length) return false;
  if (targets.some(({ parent }) => parent !== targets[0].parent))
    throw new Error('A grouped edit belongs to one segmentation');
  const replay = replayEnds();
  // Without one, a finished region is stored before this call returns.
  if (replay) await replay;
  const edit = openLabelmapEdit(targets, { ...options, preview });
  if (!edit) return false;
  if (
    edit.dimensionGroupNumber &&
    !viewport &&
    options.dimensionGroupNumber === undefined
  )
    return rejectChange('scope', targets[0].target);

  const inputs = edits.map(({ input }) =>
    typeof input === 'function' ? input : undefined
  );
  const ready = edits.map(({ operation, input }) =>
    typeof input === 'function' ? undefined : marksOf(edit, operation, input)
  );
  const group = (marks: readonly Marks[]) =>
    marks.map((mark, n) => ({ target: targets[n], marks: mark }));
  if (!inputs.some(Boolean)) return edit.commit(group(ready));

  const { size, length } = edit.frame;
  const masks = inputs.map((input) => input && new Uint8Array(length));
  try {
    return await runLabelmapJob(
      edit,
      async (signal) => {
        const results = await Promise.all(
          inputs.map(
            (input, n) =>
              input &&
              // The comparison before a preview reads the original again.
              calculate(
                edit,
                n,
                input,
                preview ? masks[n].slice() : masks[n],
                signal
              )
          )
        );
        if (signal.aborted) return;
        if (results.some((result, n) => inputs[n] && !result)) return;
        const marks = results.map((result, n) =>
          result
            ? imageMarks(binaryImage(result, length), size, edits[n].operation)
            : ready[n]
        );
        return edit.prepare(group(marks), signal);
      },
      (publish) => !!publish && publish(),
      { masks, retainsMasks: preview }
    );
  } catch (error) {
    if (error instanceof GridMismatch)
      return rejectChange('representation', targets[0].target, viewport);
    throw error;
  }
}

/**
 * Change one segment. `add` extends it, `remove` erases only this segment
 * inside the region, and `set` replaces its whole shape. `add` and `set` take
 * voxels from other segments as `overwriteMode` allows, also where the target
 * already was. The library manages overlap, layers, locks and undo.
 *
 * ```ts
 * const liver = segmentation.get('organs')?.segment(1);
 * if (liver) await segmentation.modifySegment(liver, 'add', { grid, data });
 * ```
 */
export function modifySegment(
  segment: LiveSegment,
  operation: 'add' | 'remove',
  input: SegmentImage | SegmentStroke | SegmentCalculation,
  options?: ModifySegmentOptions
): Promise<boolean>;
export function modifySegment(
  segment: LiveSegment,
  operation: 'set',
  input: SegmentImage | SegmentCalculation,
  options?: ModifySegmentOptions
): Promise<boolean>;
export function modifySegment(
  target: LiveSegment,
  operation: SegmentOperation,
  input: SegmentImage | SegmentStroke | SegmentCalculation,
  options?: ModifySegmentOptions
): Promise<boolean> {
  return modifySegments([{ target, operation, input } as SegmentEdit], options);
}
