import type { Types } from '@cornerstonejs/core';
import type { LabelmapToolOperationDataAny } from '../types/LabelmapToolOperationData';
import type { LabelmapMemo } from '../utilities/segmentation/createLabelmapMemo';

// Only the brush can request a neighboring plane. Keep the frame identity on
// that operation so it cannot leak to another stroke or a custom strategy.
const frame = Symbol('brushFrame');
type FrameOperation = LabelmapToolOperationDataAny & { [frame]?: string };

export function forFrame(
  data: LabelmapToolOperationDataAny,
  reference: string,
  createMemo: LabelmapToolOperationDataAny['createMemo']
): FrameOperation {
  return { ...data, [frame]: reference, createMemo };
}

export function frameReferenceOf(data: FrameOperation) {
  return data[frame];
}

// A single sphere stroke can touch independent, irregularly spaced images.
// Reuse the history writer of each touched frame over the whole drag.
export const frameMemos = new WeakMap<
  LabelmapMemo,
  Map<Types.IVoxelManager<number>, LabelmapMemo>
>();
