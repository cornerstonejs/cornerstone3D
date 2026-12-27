import type { Types } from '@cornerstonejs/core';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import type { DraftRegion } from '../../../display/draft';

type Plane = {
  pixels: WeakRef<object>;
  axis: number;
  index: number;
};

type Cut = { revision: number; plane?: Plane };

const cuts = new WeakMap<Types.IViewport, WeakMap<LabelmapLayer, Cut>>();
const all = new WeakMap<Types.IViewport, number>();
let nextRevision = 0;

function cutOf(viewport: Types.IViewport, layer: LabelmapLayer) {
  let layers = cuts.get(viewport);
  if (!layers) cuts.set(viewport, (layers = new WeakMap()));
  let cut = layers.get(layer);
  if (!cut) layers.set(layer, (cut = { revision: 0 }));
  return cut;
}

/** Remember the plane actually copied, in the grid of the stored voxels.
 * A resampled or empty cut has no single plane to test. */
export function recordLabelmapCut(
  viewport: Types.IViewport,
  layer: LabelmapLayer,
  pixels: object | undefined,
  { sliceAxis, sliceIndex }: { sliceAxis?: number; sliceIndex: number }
) {
  cutOf(viewport, layer).plane =
    pixels && sliceAxis !== undefined
      ? { pixels: new WeakRef(pixels), axis: sliceAxis, index: sliceIndex }
      : undefined;
}

export function getLabelmapCutRevision(
  viewport: Types.IViewport,
  layer: LabelmapLayer
): number {
  // A later draft must preserve a full redraw queued for the same frame.
  return Math.max(
    all.get(viewport) ?? 0,
    cuts.get(viewport)?.get(layer)?.revision ?? 0
  );
}

/** An explicit redraw can mean that any voxel changed. */
export function invalidateLabelmapCuts(viewport: Types.IViewport) {
  all.set(viewport, ++nextRevision);
}

export function invalidateDraftCut(
  viewport: Types.IViewport,
  layer: LabelmapLayer,
  region?: DraftRegion
): 'skip' | 'draw' | 'mount' {
  const cut = cuts.get(viewport)?.get(layer);
  // A layer that has not yet installed its before-draw task needs a mount.
  if (!cut) return 'mount';
  const { plane } = cut;
  if (region && plane?.pixels.deref() === region.pixels) {
    const [first, last] = region.bounds[plane.axis];
    if (plane.index < first || plane.index > last) return 'skip';
  }
  cut.revision = ++nextRevision;
  return 'draw';
}
