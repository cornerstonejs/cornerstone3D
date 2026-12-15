/** 5.x lock calls alone cannot identify who requested the change. */
export const lockNote =
  'Choose an undoable user action (annotation.get(uid)?.lock() or segmentation.get(id)?.segment(index)?.lock(), with unlock() to reverse) or application policy (setReadOnly(target, true) from @cornerstonejs/tools). Use editing: false for a whole pane.';
export const readNote =
  'Guard empty or optional IDs before lookup and choose a fallback for missing records.';
export const deleteNote =
  'Handle false when a user delete is refused. For deliberate application cleanup use unload({ annotationUID }), unload({ segmentationId }) or unload({ collectionId }). Never infer cleanup from a user delete.';
