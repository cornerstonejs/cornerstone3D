import type { Types, VideoViewport } from '@cornerstonejs/core';
import { released } from '../display/lifetime';
import { scopeContext } from '../display/scope';
import type { DisplayTarget } from '../display/types';
import {
  editEntry,
  captureRevision as capture,
} from '../stateManagement/records';

/**
 * The frame of a video that shows, whose pixels a calculation reads. Its frame
 * number is already the one that was asked for while the browser seeks it.
 */
const shownFrameOf = (viewport: Types.IViewport): string | undefined =>
  viewport.type === 'video'
    ? (viewport as unknown as VideoViewport).getCurrentImageId()
    : undefined;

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
  const frame = shownFrameOf(viewport);
  return () => {
    if (!current() || released(viewport)) return false;
    const next = scopeContext(viewport).sources;
    if (frame !== shownFrameOf(viewport)) return false;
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
