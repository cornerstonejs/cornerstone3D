import type { LabelmapToolOperationDataAny } from '../types/LabelmapToolOperationData';

// Only the brush can request a neighboring plane. Keep the frame identity on
// that operation so it cannot leak to another stroke or a custom strategy.
const frame = Symbol('brushFrame');
type FrameOperation = LabelmapToolOperationDataAny & { [frame]?: string };

export function forFrame(
  data: LabelmapToolOperationDataAny,
  reference: string
): FrameOperation {
  return { ...data, [frame]: reference };
}

export function frameReferenceOf(data: FrameOperation) {
  return data[frame];
}
