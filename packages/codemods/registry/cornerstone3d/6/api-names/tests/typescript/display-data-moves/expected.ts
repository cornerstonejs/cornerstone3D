import * as cs from '@cornerstonejs/tools';

export function open(collectionId: string, segmentationId: string, locked: boolean) {
  const target = { segmentationId };
  const changed = cs.setReadOnly(target, true);
  cs.setReadOnly({ segmentationId, segmentIndex: 2 }, locked);
  return changed && cs.unload({ collectionId });
}
function unrelated(shared: any) {
  return shared.unload({ collectionId: 'A' });
}
