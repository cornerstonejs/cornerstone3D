import type { Types } from '@cornerstonejs/core';
import { getConfig } from '../../config';
import { visibleSegments } from '../../display/evaluation';
import type { Entry } from '../../stateManagement/records';

/** Which other segments an edit may take voxels from. */
export type OverwriteMode = 'all' | 'visible' | 'none';

/** A mode resolved for one action. Preview and Accept share the same value,
 * so a later change of an eye or of the configuration cannot alter the
 * proposal. Locks are never part of it. Every write checks them again. */
export type OverwritePolicy = 'all' | ReadonlySet<Entry>;

const NOTHING: ReadonlySet<Entry> = new Set();

/** An explicit mode wins over the configured one, which defaults to 'all'.
 * Visibility comes from the stored settings, not from the last render. */
export function resolveOverwritePolicy(
  owner: Entry,
  viewport?: Types.IViewport,
  mode: OverwriteMode = getConfig().segmentation?.overwriteMode ?? 'all'
): OverwritePolicy {
  if (mode === 'all') return mode;
  if (mode === 'none') return NOTHING;
  if (mode !== 'visible')
    throw new RangeError("Expected overwriteMode 'all', 'visible' or 'none'");
  if (!viewport)
    throw new Error(
      "overwriteMode 'visible' needs the viewport that shows the segments"
    );
  return visibleSegments(viewport, owner);
}

export function replaces(policy: OverwritePolicy, segment: Entry) {
  return policy === 'all' || policy.has(segment);
}
