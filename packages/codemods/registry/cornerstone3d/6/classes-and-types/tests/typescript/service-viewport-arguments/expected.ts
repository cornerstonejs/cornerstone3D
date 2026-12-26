import type { Types, PlanarViewport } from '@cornerstonejs/core';
import { histogram, isPlanar, adapter } from './windowLevel';

function cine(vp: PlanarViewport) {
  return vp.getCurrentImageIdIndex();
}

export function onSeries(service: any, id: string) {
  const vp = service.getCornerstoneViewport(id);
  const other = service.getDocument(id);
  histogram(vp);
  cine(vp);
  isPlanar(vp);
  adapter(vp).canReorientInPlace();
  histogram(other);
  cine(other);
}
