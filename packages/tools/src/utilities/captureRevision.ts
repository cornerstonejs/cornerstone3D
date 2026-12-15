import type { Types } from '@cornerstonejs/core';
import { released } from '../display/lifetime';
import { scopeContext } from '../display/scope';
import type { DisplayTarget } from '../display/types';
import {
  editEntry,
  captureRevision as capture,
} from '../stateManagement/records';

/**
 * Capture a target before an asynchronous calculation. Check the returned
 * function again immediately before publishing. Removing, replacing or
 * editing the target invalidates it, even if an undo restores the value.
 * With a viewport, also check its lifetime, source sets and dimension groups.
 * Panning, zooming and changing the active viewport do not cancel the job.
 * Check current edit access separately when committing an edit.
 */
export function captureRevision(
  target: DisplayTarget,
  viewport?: Types.IViewport
): () => boolean {
  const entry = editEntry(target);
  if (!entry || (viewport && released(viewport))) return () => false;
  const current = capture(entry);
  if (!viewport) return current;
  const { sources } = scopeContext(viewport);
  const frame =
    viewport.type === 'video'
      ? (
          viewport as Types.IViewport & { getFrameNumber: () => number }
        ).getFrameNumber()
      : undefined;
  return () => {
    if (!current() || released(viewport)) return false;
    const next = scopeContext(viewport).sources;
    if (
      frame != null &&
      (
        viewport as Types.IViewport & { getFrameNumber: () => number }
      ).getFrameNumber() !== frame
    )
      return false;
    return (
      sources.length === next.length &&
      sources.every(
        (source, i) =>
          source.displaySetId === next[i].displaySetId &&
          source.volumeId === next[i].volumeId &&
          source.FrameOfReferenceUID === next[i].FrameOfReferenceUID &&
          source.dimensionGroupNumber === next[i].dimensionGroupNumber
      )
    );
  };
}
