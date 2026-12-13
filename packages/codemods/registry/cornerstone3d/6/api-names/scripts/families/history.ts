/**
 * HistoryMemo.undo and redo still work. A lock setter has the same spelling
 * at every call site, but the choice of history depends on who made the change.
 */
export const lockNote =
  'setLocked records a user action. For a policy use setReadOnly instead';
