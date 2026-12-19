import type { Types } from '@cornerstonejs/core';
import { MaskDelta } from '../../utilities/segmentation/maskDelta';
import type { SegmentTarget } from '../../display/types';
import { volumeEdit } from '../../utilities/segmentation/labelmapWrite';
import { runLabelmapJob } from '../../utilities/segmentation/labelmapJob';

/** The worker can mutate or transfer the mask. It never aliases stored voxels. */
export type SegmentMaskInput = {
  mask: Uint8Array;
  dimensions: Types.Point3;
  origin: Types.Point3;
  spacing: Types.Point3;
  direction: Types.Mat3;
  signal: AbortSignal;
};

/** A preview needs the originating pane to resolve access and phase. The segmentation owns it. */
export type SegmentMaskOptions = { recordHistory?: boolean } & (
  | { viewport: Types.IViewport; preview?: boolean }
  | { viewport?: never; preview?: false }
);

type MaskResult = ArrayLike<number> | undefined;

function validate(value: number) {
  if (value !== 0 && value !== 1)
    throw new RangeError('Expected a binary segment mask');
}

// Build the mask delta out of sight. Yield between chunks of work so the
// user can scroll, revoke access or cancel a large prediction. No committed
// buffer is read across these yields. runLabelmapJob revalidates immediately
// before publishing, including unreported changes to sibling layers.
async function preparePreview(
  before: Uint8Array,
  result: ArrayLike<number>,
  label: number,
  width: number,
  height: number,
  signal: AbortSignal
): Promise<MaskDelta | undefined> {
  const changes = new MaskDelta(width, height, label);
  const append = changes.rowBuilder(before, result);
  const scheduler = (globalThis as { scheduler?: { yield(): Promise<void> } })
    .scheduler;
  let deadline = performance.now() + 10;
  let checkAt = 16384;
  for (let i = 0; i < before.length; i += width) {
    append(i);
    if (i < checkAt) continue;
    checkAt = i + 16384;
    if (performance.now() >= deadline) {
      if (scheduler?.yield) await scheduler.yield();
      else await new Promise((resolve) => setTimeout(resolve, 0));
      if (signal.aborted) return;
      deadline = performance.now() + 10;
    }
  }
  return changes;
}

/** Compute a replacement binary mask for one segment. Return 1 for inside,
 * 0 for outside, or undefined to cancel. The library applies the difference
 * to the original phase after checking the target, access and stored data. */
export async function editSegmentMask(
  target: SegmentTarget,
  compute: (input: SegmentMaskInput) => MaskResult | Promise<MaskResult>,
  options: SegmentMaskOptions = {}
): Promise<boolean> {
  const edit = volumeEdit(target, options);
  if (!edit) return false;
  const { volume, pixels, label } = edit;
  const length = pixels.getScalarDataLength();
  const mask = new Uint8Array(length);
  const preview = options.preview;
  function run(signal: AbortSignal) {
    return compute({
      // The worker may change or transfer the input. A preview needs a
      // stable binary reference while its delta is being built.
      mask: preview ? mask.slice() : mask,
      signal,
      dimensions: [...volume.dimensions],
      origin: [...volume.origin],
      spacing: [...volume.spacing],
      direction: volume.direction.slice() as Types.Mat3,
    });
  }
  function checkLength(result: ArrayLike<number>) {
    if (result.length !== length)
      throw new RangeError('Result dimensions must match the segment mask');
  }
  if (preview) {
    return runLabelmapJob(
      edit,
      async (signal) => {
        const result = await run(signal);
        if (!result || signal.aborted) return;
        checkLength(result);
        const [width, height] = pixels.dimensions;
        return preparePreview(mask, result, label, width, height, signal);
      },
      (prepared) => !!prepared && edit.show(prepared),
      { binary: mask, retainsBinaryInput: true }
    );
  }
  return runLabelmapJob(
    edit,
    run,
    (result) => {
      if (!result) return false;
      checkLength(result);
      return edit.commit((visit) => {
        for (let i = 0; i < length; i++) {
          const value = result[i];
          validate(value);
          if (!!value !== (pixels.getAtIndex(i) === label))
            visit(value ? label : 0, i);
        }
      });
    },
    { binary: mask }
  );
}
