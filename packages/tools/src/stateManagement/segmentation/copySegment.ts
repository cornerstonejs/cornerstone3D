import { utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import { segmentColor } from '../../display/colors';
import { check } from '../../display/evaluation';
import { segmentationPlace } from '../../display/scope';
import type { SegmentTarget, SegmentationTarget } from '../../display/types';
import type { Annotation } from '../../types/AnnotationTypes';
import type { Segment, Segmentation } from '../../types/SegmentationStateTypes';
import {
  contourPhaseReader,
  mayHavePhase,
} from '../../utilities/contourSegmentation/contourPhases';
import { finishInterpolation } from '../../utilities/contours/interpolation/interpolationQueue';
import { planCopy } from '../../utilities/segmentation/copyVoxels';
import { makePlace } from '../../utilities/segmentation/separateLayers';
import { storePlan } from '../../utilities/segmentation/storePlan';
import {
  presencePart,
  type PresencePart,
} from '../annotation/annotationPresence';
import { cloneFamilies } from '../annotation/copyAnnotations';
import { stageAnnotations } from '../annotation/stageAnnotations';
import { performEdit, type EditPart } from '../editHistory';
import {
  annotationEntry,
  destinationEntry,
  getEntry,
  guard,
  rejectChange,
  segmentationEntry,
  type Entry,
} from '../records';
import { nextSegmentIndex, segmentRow } from './segmentRow';
import {
  triggerSegmentationDataModified,
  triggerSegmentationModified,
} from './triggerSegmentationEvents';

export type CopySegmentOptions = {
  from: SegmentTarget;
  to: SegmentationTarget | SegmentTarget;
  /** Name for a newly created segment. Existing segments retain their own name. */
  label?: string;
  /** Override the source color when creating a new segment. */
  color?: Segment['color'];
  /** Copy one time point of a 4D segment. The default is all of them. A
   * contour of a 3D series has no time point, and is copied with each. */
  dimensionGroupNumber?: number;
  viewport?: Types.IViewport;
};

/** The contours that one phase shows. A contour of a 3D series, or of another
 * series of a fusion, belongs to every phase that it is shown with. */
function contoursOfPhase(uids: readonly string[], phase: number) {
  const phaseOf = contourPhaseReader();
  const places = uids.map(
    (uid) => (annotationEntry(uid)?.data() as Annotation)?.metadata
  );
  const found = uids.filter((_, i) => {
    const own = phaseOf(places[i]);
    return own === undefined || own === phase;
  });
  if (!found.length && uids.length && !mayHavePhase(places, phase))
    throw new Error('Unknown dimension group');
  return found;
}

/** Contours do not overwrite each other, so the copies only join the segment. */
function storeContours(
  records: Annotation[],
  entry: Entry,
  created: Partial<Segment> | undefined,
  phase: number | undefined,
  also: readonly EditPart[]
) {
  const { segmentationId, segmentIndex } = entry.target;
  const row = created && segmentRow(entry, created);
  let staged: ReturnType<typeof stageAnnotations>;
  let copies: PresencePart;
  performEdit({
    id: entry.key,
    operationType: 'segment',
    items: row ? [row.item] : [],
    affected: [entry],
    owned: () => copies.entries,
    parts: [
      ...also,
      {
        check: (undo, presence) => copies.check(undo, presence),
        replay(undo, first) {
          if (!undo) row?.insert();
          if (first) {
            const { collectionId } = entry;
            try {
              staged = stageAnnotations(records, { collectionId });
              staged.commit();
            } catch (error) {
              row?.remove();
              throw error;
            }
            copies = presencePart(records, true, ...(row ? [entry] : []));
          } else copies.replay(undo);
          if (undo) row?.remove();
        },
        announce(undo, first) {
          if (first) staged.announce(true);
          else copies.announce(undo);
          if (row) triggerSegmentationModified(segmentationId);
          triggerSegmentationDataModified(
            segmentationId,
            undefined,
            segmentIndex,
            { dimensionGroupNumber: phase }
          );
        },
      },
    ],
  });
}

/** An empty mask takes the frame of reference of its first copy. */
function framePart(parent: Entry, FrameOfReferenceUID: string): EditPart {
  const mask = () => parent.data() as Segmentation;
  let before: Segmentation['source'];
  let bound: Segmentation['source'];
  return {
    replay(undo) {
      const data = mask();
      if (!undo) {
        before = data.source;
        data.source = bound = { ...before, FrameOfReferenceUID };
      } else if (data.source === bound) data.source = before;
    },
  };
}

/**
 * Add to an existing segment or create a new one, as one step in history. The
 * copy never takes a voxel from another segment. Where a locked segment has
 * one, the copy leaves it out and the event reports `skippedVoxelCount`. The
 * source may be signed off. A new target gets its own lifetime even if an
 * index has been reused.
 */
export function copySegment(options: CopySegmentOptions): number | false {
  const { from, to, dimensionGroupNumber, viewport } = options;
  // The contours that an earlier stroke still waits for belong to the source.
  finishInterpolation();
  const source = getEntry(from);
  const parent = segmentationEntry(to.segmentationId);
  if (!source?.target.segmentIndex || !parent)
    return rejectChange('noTarget', to);
  const original = source.parent.data() as Segmentation;
  const mask = parent.data() as Segmentation;
  const index = to.segmentIndex ?? nextSegmentIndex(parent);
  const target = { segmentationId: to.segmentationId, segmentIndex: index };
  const existing = getEntry(target);
  if (!guard(existing ?? parent)) return false;
  if (viewport) {
    const result = check(viewport, 'edit', (existing ?? parent).target);
    if ('reason' in result)
      return rejectChange(result.reason, target, viewport);
  }
  if (source === existing) return index;
  const contour = original.representationData.Contour;
  // A converted map can be a source for a new editable mask, never a destination.
  const maps =
    mask.sourceRepresentation === 'Labelmap' &&
    original.representationData.Labelmap &&
    mask.representationData.Labelmap;
  if (
    !maps &&
    !(
      contour &&
      original.sourceRepresentation === 'Contour' &&
      mask.sourceRepresentation === 'Contour'
    )
  ) {
    throw new Error('copySegment cannot copy across representations');
  }
  const fromFrame = segmentationPlace(original).FrameOfReferenceUID;
  const toFrame = segmentationPlace(mask).FrameOfReferenceUID;
  if (fromFrame && toFrame && fromFrame !== toFrame)
    throw new Error('Incompatible frames of reference');

  const entry = destinationEntry(target);
  function newSegment(partial: boolean): Partial<Segment> {
    const { segmentUID: _uid, ...segment } = utilities.deepClone(
      source.data()
    ) as Segment;
    return {
      ...segment,
      locked: false,
      label: options.label ?? segment.label,
      color: options.color
        ? [...options.color]
        : (segment.color ??
          segmentColor(undefined, from.segmentationId, from.segmentIndex)),
      ...(partial ||
      dimensionGroupNumber !== undefined ||
      original.sourceRepresentation !== mask.sourceRepresentation
        ? { cachedStats: {} }
        : {}),
    };
  }

  const also: EditPart[] = [];
  if (!toFrame && fromFrame) also.push(framePart(parent, fromFrame));
  if (existing)
    also.push({
      replay() {
        (existing.data() as Segment).cachedStats = {};
      },
    });
  if (maps) {
    makePlace(entry);
    const { plan, skipped, reason, direct } = planCopy(
      source,
      entry,
      dimensionGroupNumber
    );
    const stored = storePlan(plan, [entry], direct, {
      id: entry.key,
      operationType: 'segment',
      segment: newSegment(skipped > 0),
      skippedVoxelCount: skipped,
      along: { parts: also },
    });
    if (stored) return index;
    if (reason) return rejectChange(reason, target, viewport);
    return existing ? index : false;
  }

  const uids = [...(contour.annotationUIDsMap?.get(from.segmentIndex) ?? [])];
  const { records } = cloneFamilies(
    dimensionGroupNumber === undefined
      ? uids
      : contoursOfPhase(uids, dimensionGroupNumber),
    mask.collectionId,
    target
  );
  if (!records.length) return existing ? index : false;
  if (!existing) makePlace(entry);
  storeContours(
    records,
    entry,
    existing ? undefined : newSegment(false),
    dimensionGroupNumber,
    also
  );
  return index;
}
