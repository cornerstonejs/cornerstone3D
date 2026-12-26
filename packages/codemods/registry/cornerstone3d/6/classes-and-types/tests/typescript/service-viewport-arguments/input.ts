import type { Types } from '@cornerstonejs/core';
import { histogram, isPlanar, adapter } from './windowLevel';

function cine(vp: Types.IBaseVolumeViewport) {
  return vp.getCurrentImageIdIndex();
}

export function onSeries(service: ViewerService, id: string) {
  const vp = service.getCornerstoneViewport(id);
  const other = service.getDocument(id);
  histogram(vp);
  cine(vp);
  isPlanar(vp);
  adapter(vp).canReorientInPlace();
  histogram(other);
  cine(other);
}

interface ViewerService {
  getCornerstoneViewport(id: string): Parameters<typeof cine>[0];
  getDocument(id: string): unknown;
}
