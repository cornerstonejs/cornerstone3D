import type { Types } from '@cornerstonejs/core';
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

/** A preview has a viewport owner. Detached jobs always edit committed data. */
export type SegmentMaskOptions = { recordHistory?: boolean } & (
  | { viewport: Types.IViewport; preview?: boolean }
  | { viewport?: never; preview?: false }
);

type MaskResult = ArrayLike<number> | undefined;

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
  return runLabelmapJob(
    edit,
    (signal) => {
      const mask = new Uint8Array(length);
      for (let i = 0; i < length; i++)
        if (pixels.getAtIndex(i) === label) mask[i] = 1;
      return compute({
        mask,
        signal,
        dimensions: [...volume.dimensions],
        origin: [...volume.origin],
        spacing: [...volume.spacing],
        direction: volume.direction.slice() as Types.Mat3,
      });
    },
    (result) => {
      if (!result) return false;
      if (result.length !== length)
        throw new RangeError('Result dimensions must match the segment mask');
      return edit.commit((visit) => {
        for (let i = 0; i < length; i++) {
          const value = result[i];
          if (value !== 0 && value !== 1)
            throw new RangeError('Expected a binary segment mask');
          if (!!value !== (pixels.getAtIndex(i) === label))
            visit(value ? label : 0, i);
        }
      });
    }
  );
}
