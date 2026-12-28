import type { LabelmapLayer } from '../../../types/LabelmapTypes';

type Place = { layer: LabelmapLayer; label: number };

/**
 * The library stores a segment on another layer when it has to overlap its
 * neighbors. The segment and the source images stay the same, so a pending
 * preview can follow. These links are the only way to follow: storage that an
 * application puts in the same place, even under the same id, has none.
 */
const places = new WeakMap<LabelmapLayer, Place & { movedTo: number }>();
const frames = new WeakMap<object, object>();

export function recordMove(from: Place, to: Place) {
  places.set(to.layer, { ...from, movedTo: to.label });
}

/** `to` stores the voxels that `from` had for the same source image. */
export function recordMovedFrame(from: object, to: object) {
  frames.set(to, from);
}

/** Where the segment with this label was before the library moved it. */
export function originalPlace(layer: LabelmapLayer, label: number): Place {
  const from = places.get(layer);
  return from?.movedTo === label
    ? originalPlace(from.layer, from.label)
    : { layer, label };
}

/** The voxel buffer that this one replaced. It is only compared, never read. */
export function originalFrame(pixels: object | undefined): object | undefined {
  let frame = pixels;
  while (frame && frames.has(frame)) frame = frames.get(frame);
  return frame;
}
