import { display as shared } from '@cornerstonejs/tools';
import * as cs from '@cornerstonejs/tools';

export function open(collectionId: string, segmentationId: string, locked: boolean) {
  const target = { segmentationId };
  const changed = shared.setReadOnly(target, true);
  cs.display.setReadOnly({ segmentationId, segmentIndex: 2 }, locked);
  return changed && shared.unload({ collectionId });
}
function unrelated(shared: { unload(target: { collectionId: string }): boolean }) {
  return shared.unload({ collectionId: 'A' });
}
