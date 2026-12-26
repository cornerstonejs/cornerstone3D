import type { Types } from '@cornerstonejs/core';

/** One reversible change of the storage, such as a segment that gets a layer
 * of its own. The edit that caused it replays it as a part of its step. */
export type LabelmapRestoreStep = {
  canRestore?: Types.Memo['canRestore'];
  segmentIndex?: number;
  undo: () => void;
  redo: () => void;
};
