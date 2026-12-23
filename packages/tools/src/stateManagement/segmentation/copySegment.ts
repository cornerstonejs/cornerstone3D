import { recordEdit } from '../editHistory';
import { labelmapFrameGroup } from './labelmapModel/labelmapFrames';
import {
  captureSegmentPixels,
  pixelSources,
} from './labelmapModel/segmentPixels';
import { cache, utilities } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { SegmentTarget, SegmentationTarget } from '../../display/types';
import type { Entry } from '../records';
import {
  annotationEntry,
  attach,
  checkWrite,
  detach,
  getEntry,
  guard,
  keepPlace,
  protectedBy,
  rejectChange,
  segmentationEntry,
} from '../records';
import { check } from '../../display/evaluation';
import { segmentColor } from '../../display/colors';
import { segmentationPlace } from '../../display/scope';
import { syncSegments } from '../segmentationStore';
import type { Annotation } from '../../types/AnnotationTypes';
import type { Segment, Segmentation } from '../../types/SegmentationStateTypes';
import type { LabelmapLayer } from '../../types/LabelmapTypes';
import { VoxelReplay } from '../../utilities/segmentation/voxelReplay';
import {
  getDynamicLabelmapGroups,
  isDynamicLabelmapVolume,
} from './labelmapModel/dynamicLabelmapVolume';
import type { LabelmapRestoreStep } from '../../utilities/segmentation/createLabelmapMemo';
import { addAnnotations } from '../annotation/annotationState';
import {
  cloneFamilies,
  copiedAnnotationsMemo,
} from '../annotation/copyAnnotations';
import {
  contourPhaseReader,
  mayHavePhase,
} from '../../utilities/contourSegmentation/contourPhases';
import { insertSegment, takeSegment } from './addSegment';
import {
  getLabelmapForSegment,
  getLabelmaps,
  getSegmentBinding,
  moveSegmentToPrivateLabelmap,
  setSegmentBinding,
} from './labelmapModel';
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
  recordHistory?: boolean;
};

type Frame = {
  pixels: Types.IVoxelManager<number>;
  offset: number;
  length: number;
  group?: number;
};
type Write = { reference: string; indices: number[]; group?: number };

/** Pair by referenced frame, never by the incidental order of two stacks. */
function frames(layer: LabelmapLayer) {
  const volume = layer.volumeId && cache.getVolume(layer.volumeId);
  const refs = layer.referencedImageIds ?? volume?.referencedImageIds;
  const result = new Map<string, Frame>();
  if (isDynamicLabelmapVolume(volume)) {
    // The cached volume's manager and imageIds follow the shared cursor.
    // History and copies need stable managers and sorted IDs in every group.
    for (const {
      dimensionGroupNumber: group,
      voxelManager: pixels,
      referencedImageIds,
    } of getDynamicLabelmapGroups(volume)) {
      const length = pixels.dimensions[0] * pixels.dimensions[1];
      referencedImageIds.forEach((reference, index) => {
        if (result.has(reference))
          throw new Error('Ambiguous labelmap frame ' + reference);
        result.set(reference, {
          pixels,
          length,
          offset: index * length,
          group,
        });
      });
    }
    return result;
  }
  if (volume && !refs?.length) {
    const key = layer.referencedVolumeId ?? volume.referencedVolumeId;
    if (!key)
      throw new Error('copySegment needs a source volume or referenced images');
    result.set(key, {
      pixels: volume.voxelManager as Types.IVoxelManager<number>,
      offset: 0,
      length: volume.voxelManager.getScalarDataLength(),
    });
    return result;
  }
  if (!refs?.length) throw new Error('copySegment needs referenced images');
  for (const [index, reference] of refs.entries()) {
    const id = layer.imageIds?.[index];
    const pixels = (volume?.voxelManager ??
      (id && cache.getImage(id)?.voxelManager)) as Types.IVoxelManager<number>;
    if (!pixels || result.has(reference))
      throw new Error('Missing or ambiguous labelmap frame ' + reference);
    const length = pixels.dimensions[0] * pixels.dimensions[1];
    result.set(reference, {
      pixels,
      length,
      offset: volume ? index * length : 0,
      group: labelmapFrameGroup(layer, reference),
    });
  }
  return result;
}

function planVoxels(
  source: Segmentation,
  target: Segmentation,
  from: number,
  to: number,
  group?: number
) {
  const sourceLayer = getLabelmapForSegment(source, from);
  if (!sourceLayer) throw new Error('Unknown source labelmap');
  const sourceValue = getSegmentBinding(source, from).labelValue;
  const layers = getLabelmaps(target);
  const ownLayer = getLabelmapForSegment(target, to) ?? layers[0];
  if (!ownLayer) throw new Error('Unknown target labelmap');
  const targetLayers = layers.map((layer) => ({ layer, data: frames(layer) }));
  const writes: Write[] = [];
  let move = false;
  let skippedVoxelCount = 0;
  let refusal: 'readOnly' | 'locked';
  let matchedGroup = false;
  for (const [reference, input] of frames(sourceLayer)) {
    if (group !== undefined && input.group !== group) continue;
    matchedGroup = true;
    const output = targetLayers.map(({ layer, data }) => {
      const frame = data.get(reference);
      if (
        !frame ||
        input.length !== frame.length ||
        input.pixels.dimensions[0] !== frame.pixels.dimensions[0]
      ) {
        throw new Error(
          'copySegment requires the same source images and dimensions'
        );
      }
      return { layer, frame };
    });
    const indices: number[] = [];
    for (let i = 0; i < input.length; i++) {
      if (input.pixels.getAtIndex(input.offset + i) !== sourceValue) continue;
      let overlap = false;
      let skip = false;
      for (const { layer, frame } of output) {
        const label = frame.pixels.getAtIndex(frame.offset + i);
        if (!label) continue;
        const index = layer.labelToSegmentIndex?.[label] ?? label;
        const occupant = getEntry({
          segmentationId: target.segmentationId,
          segmentIndex: index,
        });
        if (index === to) {
          skip = true;
          break;
        }
        if (occupant && !checkWrite(occupant).allowed) {
          skippedVoxelCount++;
          refusal = protectedBy(occupant, 'readOnly') ? 'readOnly' : 'locked';
          skip = true;
          break;
        }
        if (layer === ownLayer) overlap = true;
      }
      if (!skip) {
        indices.push(i);
        if (overlap) move = true;
      }
    }
    if (indices.length)
      writes.push({
        reference,
        indices,
        group: output[0].frame.group ?? input.group,
      });
  }
  if (!matchedGroup) throw new Error('Unknown dimension group');
  return { writes, move, skippedVoxelCount, refusal };
}

function copyVoxels(
  mask: Segmentation,
  index: number,
  plan: ReturnType<typeof planVoxels>
): Types.Memo {
  let move: LabelmapRestoreStep;
  if (plan.move) {
    moveSegmentToPrivateLabelmap(mask, index, {
      moveStepCallback: (step) => {
        move = step;
      },
    });
  }
  let output: Map<string, Frame>;
  try {
    output = frames(getLabelmapForSegment(mask, index));
    for (const { reference } of plan.writes) {
      if (!output.has(reference))
        throw new Error('Missing frame in copy destination ' + reference);
    }
  } catch (error) {
    move?.undo();
    throw error;
  }
  const label = getSegmentBinding(mask, index).labelValue;
  const sources = pixelSources(getLabelmapForSegment(mask, index));
  const replay = new VoxelReplay();
  function write(undo: boolean) {
    for (const { reference, indices } of plan.writes) {
      const { pixels, offset } = output.get(reference);
      for (const i of indices) replay.write(pixels, i + offset, 0, label, undo);
    }
  }
  function restorable(undo: boolean) {
    return plan.writes.some(({ reference, indices }) => {
      const { pixels, offset } = output.get(reference);
      return indices.some((i) =>
        replay.owns(pixels, i + offset, undo ? label : 0)
      );
    });
  }
  write(false);
  move?.commit?.();
  return {
    canRestore(undo, presence) {
      if (!sources?.every((source) => source.current())) return 'retired';
      if (presence) return true;
      if (move) return move.canRestore?.(undo) ?? true;
      return restorable(undo) || 'superseded';
    },
    restoreMemo(undo = true) {
      if (!undo) move?.redo();
      write(undo);
      if (undo) move?.undo();
    },
  };
}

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

/**
 * Add to an existing segment or create a new one. The source may be signed
 * off. A new target gets its own lifetime even if an index has been reused.
 */
export function copySegment(options: CopySegmentOptions): number | false {
  const { from, to, dimensionGroupNumber, viewport, recordHistory } = options;
  const source = getEntry(from);
  const parent = segmentationEntry(to.segmentationId);
  if (!source?.target.segmentIndex || !parent)
    return rejectChange('noTarget', to);
  const original = source.parent.data() as Segmentation;
  const mask = parent.data() as Segmentation;
  const index =
    to.segmentIndex ??
    Math.max(0, ...Object.keys(mask.segments).map(Number)) + 1;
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
  const plan = maps
    ? planVoxels(original, mask, from.segmentIndex, index, dimensionGroupNumber)
    : undefined;
  const contours = maps
    ? []
    : [...(contour.annotationUIDsMap?.get(from.segmentIndex) ?? [])];
  const records =
    !maps &&
    cloneFamilies(
      dimensionGroupNumber === undefined
        ? contours
        : contoursOfPhase(contours, dimensionGroupNumber),
      mask.collectionId,
      target
    ).records;
  if (!(plan?.writes.length || records?.length)) {
    if (plan?.refusal) return rejectChange(plan.refusal, target, viewport);
    return existing ? index : false;
  }

  const record = utilities.deepClone(source.data()) as Segment;
  record.segmentIndex = index;
  record.segmentUID = utilities.uuidv4();
  record.locked = false;
  record.label = options.label ?? record.label;
  record.color = options.color
    ? [...options.color]
    : (record.color ??
      segmentColor(undefined, from.segmentationId, from.segmentIndex));
  if (
    plan?.skippedVoxelCount ||
    dimensionGroupNumber !== undefined ||
    original.sourceRepresentation !== mask.sourceRepresentation
  )
    record.cachedStats = {};
  const originalSource = mask.source;
  if (!existing) {
    insertSegment(mask, record);
    syncSegments(parent);
  }
  if (!toFrame && fromFrame)
    mask.source = { ...mask.source, FrameOfReferenceUID: fromFrame };
  const entry: Entry = getEntry(target);
  const binding = maps && getSegmentBinding(mask, index);
  let changes: Types.Memo;
  try {
    if (maps) changes = copyVoxels(mask, index, plan);
    else if (records.length) {
      addAnnotations(records, { collectionId: mask.collectionId });
      changes = copiedAnnotationsMemo(records, existing ? undefined : entry);
    }
  } catch (error) {
    if (!existing) {
      takeSegment(mask, index);
      detach(entry);
    }
    mask.source = originalSource;
    throw error;
  }

  function notify(initial = false) {
    if (existing) (existing.data() as Segment).cachedStats = {};
    if (!existing) triggerSegmentationModified(target.segmentationId);
    const groups = new Set(plan?.writes.map((write) => write.group));
    if (!groups.size) groups.add(dimensionGroupNumber);
    for (const group of groups) {
      triggerSegmentationDataModified(target.segmentationId, undefined, index, {
        dimensionGroupNumber: group,
        skippedVoxelCount: initial ? plan?.skippedVoxelCount : undefined,
      });
    }
  }
  if (recordHistory) {
    let copied =
      !existing && maps ? captureSegmentPixels(mask, index) : undefined;
    if (!existing) keepPlace(entry);
    recordEdit({
      id: entry.key,
      operationType: 'segment',
      item: existing ? undefined : { entry, added: true },
      affected: existing ? [entry] : [],
      parts: [
        {
          check(undo, presence) {
            if (
              undo &&
              !presence &&
              copied &&
              !copied(parent.data() as Segmentation)
            )
              return 'retired';
            const status = changes?.canRestore?.(undo, presence) ?? true;
            // The row itself comes and goes, whatever became of its voxels.
            return status === 'superseded' && !existing ? true : status;
          },
          replay(undo) {
            const current = parent.data() as Segmentation;
            if (!undo && !existing) {
              insertSegment(current, record);
              if (binding) setSegmentBinding(current, index, binding);
              attach(entry);
            }
            changes?.restoreMemo(undo);
            if (!undo && copied) copied = captureSegmentPixels(current, index);
            if (undo && !existing) {
              takeSegment(current, index);
              detach(entry, true);
            }
          },
          announce: () => notify(),
        },
      ],
    });
  }
  notify(true);
  return index;
}
