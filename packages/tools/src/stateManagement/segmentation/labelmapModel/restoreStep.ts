import type { Types } from '@cornerstonejs/core';

/** One reversible change of the storage, such as a segment that gets a layer
 * of its own. The edit that caused it replays it as a part of its step. */
export type LabelmapRestoreStep = {
  canRestore?: Types.Memo['canRestore'];
  /** Tell observers, after the whole step was restored. */
  onRestored?: Types.Memo['onRestored'];
  segmentIndex?: number;
  /** Capture the layer after a composite edit (and after reversing it). */
  commit?: () => void;
  afterUndo?: () => void;
  undo: () => void;
  redo: () => void;
};
