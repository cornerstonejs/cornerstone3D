import type { Types } from '@cornerstonejs/core';

/**
 * How often the voxels of the labelmaps of a viewport may have changed. The cut
 * of a labelmap at the plane of a view stays good for that plane until then
 * (`updateVolumeLabelmapImageMapperActors`).
 */
const revisions = new WeakMap<Types.IViewport, number>();

export function getLabelmapCutRevision(viewport: Types.IViewport): number {
  return revisions.get(viewport) ?? 0;
}

/** Makes the next draw of a viewport cut its labelmaps again. */
export function invalidateLabelmapCuts(viewport: Types.IViewport): void {
  revisions.set(viewport, getLabelmapCutRevision(viewport) + 1);
}
