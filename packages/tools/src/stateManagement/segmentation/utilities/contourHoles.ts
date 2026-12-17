import { utilities, type Types } from '@cornerstonejs/core';
import { segmentationPlace } from '../../../display/scope';
import type { SegmentTarget, SegmentationTarget } from '../../../display/types';
import type {
  ContourHole,
  ContourSegmentationAnnotation as Contour,
  Segmentation,
} from '../../../types';
import {
  contourPlane,
  ring,
} from '../../../utilities/contourSegmentation/contourPlanes';
import {
  replaceContours,
  type RegionChange,
} from '../../../utilities/contourSegmentation/replaceContours';
import {
  holeFromAnnotation,
  validRegion,
} from '../../../utilities/contours/region';
import findContourHoles from '../../../utilities/contours/findContourHoles';
import { rejectChange, segmentationEntry } from '../../records';
import { editable, contours, type ContourEditOptions } from './contourEdits';

type Cut = { owner: Contour; hole: ContourHole };
type Selection = { annotation: Contour; holeId: string };

/** Explicit Fill Holes can also clean up old, unlinked outlines. Never infer
 * a cut during ordinary display, insertion or export. */
function unlinked(records: Contour[]) {
  const outlines = records.map((item) => {
    const plane = contourPlane(item);
    return ring(item.data.contour.polyline.map(plane.project));
  });
  const byInner = new Map<number, number[]>();
  for (const { contourIndex, holeIndexes } of findContourHoles(outlines)) {
    for (const index of holeIndexes) {
      const owners = byInner.get(index) ?? [];
      owners.push(contourIndex);
      byInner.set(index, owners);
    }
  }
  return byInner;
}

function plan(records: Contour[], selection?: Selection) {
  const cuts: Cut[] = [];
  const updated: RegionChange[] = [];
  const removed = new Set<Contour>();
  const planes = new Map<string, Contour[]>();
  for (const record of records) {
    if (!record.data.contour.closed) continue;
    const key = contourPlane(record)?.key;
    if (!key) continue;
    if (!planes.has(key)) planes.set(key, []);
    planes.get(key).push(record);
  }
  for (const items of planes.values()) {
    if (selection && !items.includes(selection.annotation)) continue;
    if (!selection && !items.some((item) => item.data.contour.holes?.length)) {
      for (const [i, parents] of unlinked(items)) {
        const hole = holeFromAnnotation(items[i]);
        if (
          !parents.every((index) =>
            validRegion(items[index], {
              ...items[index].data.contour,
              holes: [hole],
            })
          )
        )
          return;
        removed.add(items[i]);
        if (parents.length === 1) cuts.push({ owner: items[parents[0]], hole });
      }
      continue;
    }
    for (const owner of items) {
      if (selection && selection.annotation !== owner) continue;
      const current = owner.data.contour;
      if (!current.holes?.length) continue;
      const keep: ContourHole[] = [];
      for (const hole of current.holes) {
        if (selection && selection.holeId !== hole.holeId) {
          keep.push(hole);
          continue;
        }
        cuts.push({ owner, hole });
        // A filled hole consumes independent islands inside it. Verify the
        // entire boundary before removing anything, including on oblique planes.
        for (const item of items) {
          if (item === owner) continue;
          if (
            validRegion(owner, {
              closed: true,
              polyline: hole.polyline,
              holes: [{ polyline: item.data.contour.polyline }],
            })
          )
            removed.add(item);
        }
      }
      if (keep.length === current.holes.length) continue;
      const contour = { ...current };
      if (keep.length) contour.holes = keep;
      else delete contour.holes;
      updated.push({ annotation: owner, contour });
    }
  }
  return {
    cuts: cuts.filter((c) => !removed.has(c.owner)),
    updated: updated.filter((c) => !removed.has(c.annotation)),
    removed: [...removed],
  };
}

/** A single commit handles the source, absorbed islands and destination.
 * Permission checks include every consumed contour, even hidden islands. */
export function fillRegions(
  from: SegmentTarget,
  options: ContourEditOptions,
  to?: SegmentationTarget | SegmentTarget,
  selection?: Selection
): number | false {
  const { viewport } = options;
  if (!editable(from, viewport)) return false;
  const changes = plan(contours(from, viewport), selection);
  if (!changes?.cuts.length) return false;
  const { cuts, removed, updated } = changes;
  if (!to) return replaceContours(from, removed, [], options, updated);
  const destination = segmentationEntry(to.segmentationId);
  if (!destination) return rejectChange('noTarget', to, viewport);
  const mask = destination.data() as Segmentation;
  const frame = segmentationPlace(mask).FrameOfReferenceUID;
  if (
    frame &&
    cuts.some(
      ({ owner }) =>
        owner.metadata.FrameOfReferenceUID &&
        owner.metadata.FrameOfReferenceUID !== frame
    )
  )
    return rejectChange('frameOfReference', to, viewport);
  const target = {
    segmentationId: to.segmentationId,
    segmentIndex:
      to.segmentIndex ??
      Math.max(0, ...Object.keys(mask.segments).map(Number)) + 1,
  };
  const added: Contour[] = cuts.map(({ owner, hole }) => ({
    annotationUID: utilities.uuidv4(),
    metadata: {
      ...owner.metadata,
      toolName: 'PlanarFreehandContourSegmentationTool',
    },
    invalidated: true,
    data: {
      segmentation: { ...target },
      handles: utilities.deepClone(hole.handles ?? { points: [] }),
      contour: { closed: true, polyline: utilities.deepClone(hole.polyline) },
    },
  }));
  return replaceContours(target, removed, added, options, updated);
}
