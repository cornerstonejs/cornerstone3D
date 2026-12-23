import { cache, type Types } from '@cornerstonejs/core';
import { isAwaited } from '../../records';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type {
  LabelmapSegmentationData,
  LabelmapLayer,
  SegmentLabelmapBindingState,
} from '../../../types/LabelmapTypes';

const SOURCE_REPRESENTATION_NAME = 'binaryLabelmap';

type LabelmapSegmentationWithState = LabelmapSegmentationData & {
  labelmaps: {
    [labelmapId: string]: LabelmapLayer;
  };
  segmentBindings: {
    [segmentIndex: number]: SegmentLabelmapBindingState;
  };
  primaryLabelmapId: string;
};

function getSegmentOrder(segmentation: Segmentation): number[] {
  if (segmentation.segmentOrder?.length) {
    return [...segmentation.segmentOrder];
  }

  return Object.keys(segmentation.segments)
    .map(Number)
    .sort((a, b) => a - b);
}

function getPrimaryLabelmapId(segmentationId: string): string {
  return `${segmentationId}-storage-0`;
}

/** The library made this layer for a segment that overlaps others. */
export function isPrivateLabelmap(segmentationId: string, labelmapId: string) {
  return (
    labelmapId.startsWith(`${segmentationId}-storage-`) &&
    labelmapId !== getPrimaryLabelmapId(segmentationId)
  );
}

function getPrimaryLabelmapType(
  labelmapData: LabelmapSegmentationData
): 'volume' | 'stack' {
  return labelmapData.volumeId ? 'volume' : 'stack';
}

function createPrimaryLabelmapLayer(
  segmentation: Segmentation,
  labelmapData: LabelmapSegmentationData,
  labelmapId = getPrimaryLabelmapId(segmentation.segmentationId)
): LabelmapLayer {
  const layer: LabelmapLayer = {
    labelmapId,
    storageKind: getPrimaryLabelmapType(labelmapData),
    labelToSegmentIndex: {},
  };

  if (labelmapData.volumeId != null) {
    layer.volumeId = labelmapData.volumeId;
  }

  if (labelmapData.referencedVolumeId != null) {
    layer.referencedVolumeId = labelmapData.referencedVolumeId;
  }

  if (labelmapData.referencedImageIds != null) {
    layer.referencedImageIds = labelmapData.referencedImageIds;
  }

  if (labelmapData.imageIds != null) {
    layer.imageIds = labelmapData.imageIds;
  }

  return layer;
}

function resolvePrimaryLabelmapId(
  segmentation: Segmentation,
  labelmapData: LabelmapSegmentationData
): string {
  const storedLabelmapId = labelmapData.primaryLabelmapId;

  if (storedLabelmapId && labelmapData.labelmaps?.[storedLabelmapId]) {
    return storedLabelmapId;
  }

  const fallbackLabelmapId =
    Object.keys(labelmapData.labelmaps ?? {})[0] ??
    getPrimaryLabelmapId(segmentation.segmentationId);

  labelmapData.primaryLabelmapId = fallbackLabelmapId;

  return fallbackLabelmapId;
}

const normalized = new WeakMap<
  LabelmapSegmentationData,
  { order: number[]; length: number }
>();

/** A segment index is a public identifier. Its stored value must round trip
 * through the actual voxel type. 255 is an ordinary label in a byte mask. */
export function fitsLabel(
  pixels: Pick<Types.IVoxelManager<number>, 'getConstructor'> | undefined,
  label: number
) {
  if (!Number.isSafeInteger(label) || label <= 0) return false;
  if (label <= 127) return true;
  const Constructor = pixels?.getConstructor?.();
  if (!Constructor) return true;
  const sample = new Constructor(1);
  sample[0] = label;
  return sample[0] === label;
}

function storage(layer: LabelmapLayer) {
  const volume = layer.volumeId && cache.getVolume(layer.volumeId);
  const imageId = layer.imageIds?.find((id) => cache.getImage(id));
  return (
    volume?.voxelManager ??
    (imageId ? cache.getImage(imageId).voxelManager : undefined)
  );
}

/** A label for a segment that the layer does not have yet: its own number, or
 * the first free one. Undefined when the voxel type has no other. */
export function freeLabel(
  layer: LabelmapLayer,
  index: number,
  reserved?: Set<number>
): number | undefined {
  const labels = layer.labelToSegmentIndex;
  if (
    (!labels?.[index] || labels[index] === index) &&
    !reserved?.has(index) &&
    (index <= 127 || fitsLabel(storage(layer), index))
  )
    return index;
  let next = 1;
  while (labels?.[next] || reserved?.has(next)) next++;
  if (fitsLabel(storage(layer), next)) return next;
}

export function noFreeLabel(cause?: unknown) {
  return new RangeError(
    'No free label in this layer. Use a wider labelmap or add another layer.',
    { cause }
  );
}

/**
 * Normalizes sparse or legacy labelmap representation data into the current
 * internal state shape. This mutates the segmentation so later render paths and
 * state helpers can use stable labelmap and segment binding maps without
 * rebuilding the default layer identity on every call.
 */
function ensureLabelmapState(
  segmentation: Segmentation
): LabelmapSegmentationWithState | undefined {
  const labelmapData = segmentation.representationData.Labelmap;

  if (!labelmapData) {
    return;
  }

  const order = segmentation.segmentOrder;
  const previous = normalized.get(labelmapData);
  if (
    order &&
    previous?.order === order &&
    previous.length === order.length &&
    labelmapData.labelmaps?.[labelmapData.primaryLabelmapId]
  ) {
    return labelmapData as LabelmapSegmentationWithState;
  }
  labelmapData.labelmaps ||= {};

  const primaryLabelmapId = resolvePrimaryLabelmapId(
    segmentation,
    labelmapData
  );

  labelmapData.labelmaps[primaryLabelmapId] ||= createPrimaryLabelmapLayer(
    segmentation,
    labelmapData,
    primaryLabelmapId
  );

  labelmapData.segmentBindings ||= {};
  labelmapData.sourceRepresentationName ||= SOURCE_REPRESENTATION_NAME;

  Object.values(labelmapData.labelmaps).forEach((layer) => {
    layer.labelToSegmentIndex = {};
  });

  Object.entries(labelmapData.segmentBindings).forEach(
    ([segmentIndex, binding]) => {
      const layer = labelmapData.labelmaps[binding.labelmapId];
      if (!layer) {
        return;
      }

      if (
        !fitsLabel(
          binding.labelValue > 127 ? storage(layer) : undefined,
          binding.labelValue
        ) ||
        layer.labelToSegmentIndex[binding.labelValue]
      ) {
        throw new RangeError(
          'Invalid or duplicate label value ' +
            binding.labelValue +
            ' for ' +
            layer.labelmapId
        );
      }
      layer.labelToSegmentIndex[binding.labelValue] = Number(segmentIndex);
    }
  );

  const primary = labelmapData.labelmaps[primaryLabelmapId];
  const unbound = new Set(
    getSegmentOrder(segmentation).filter(
      (index) =>
        index &&
        !labelmapData.segmentBindings[index] &&
        segmentation.segments[index]
    )
  );
  for (const index of unbound) {
    unbound.delete(index);
    const labelValue = freeLabel(primary, index, unbound);
    if (!labelValue) throw noFreeLabel();
    labelmapData.segmentBindings[index] = {
      labelmapId: primaryLabelmapId,
      labelValue,
    };
    primary.labelToSegmentIndex[labelValue] = index;
  }
  if (order) normalized.set(labelmapData, { order, length: order.length });
  return labelmapData as LabelmapSegmentationWithState;
}

export {
  SOURCE_REPRESENTATION_NAME,
  ensureLabelmapState,
  getPrimaryLabelmapId,
  getSegmentOrder,
};
export type { LabelmapSegmentationWithState };

/** A number without a segment has no binding. Work that waits there can still
 * need a layer of its own, because it overlaps a segment on the shared one. */
const reserved = new WeakMap<
  LabelmapSegmentationData,
  Map<number, SegmentLabelmapBindingState>
>();

/** Undefined gives the place up again. */
export function reservePlace(
  segmentation: Segmentation,
  segmentIndex: number,
  binding?: SegmentLabelmapBindingState
) {
  const data = ensureLabelmapState(segmentation);
  let places = reserved.get(data);
  if (!places) reserved.set(data, (places = new Map()));
  if (binding) places.set(segmentIndex, binding);
  else places.delete(segmentIndex);
}

export function reservedPlace(
  data: LabelmapSegmentationData,
  segmentIndex: number
): SegmentLabelmapBindingState | undefined {
  const place = reserved.get(data)?.get(segmentIndex);
  return place && data.labelmaps?.[place.labelmapId] ? place : undefined;
}

/** Whether the layer has to stay for such a number, although it is empty. */
export function isReservedLayer(
  data: LabelmapSegmentationData,
  labelmapId: string
) {
  return [...(reserved.get(data)?.values() ?? [])].some(
    (place) => place.labelmapId === labelmapId
  );
}

/** Layers for the segments that the primary one has no label for. They stay
 * without a segment, because a step or a stroke can still name them. */
const spare = new WeakMap<LabelmapSegmentationData, Set<string>>();

export function addSpareLayer(segmentation: Segmentation, labelmapId: string) {
  const data = ensureLabelmapState(segmentation);
  const ids = spare.get(data) ?? new Set();
  spare.set(data, ids.add(labelmapId));
}

export function isSpareLayer(
  data: LabelmapSegmentationData,
  labelmapId: string
) {
  return !!spare.get(data)?.has(labelmapId);
}

/** Every layer that takes new segments, in the order in which they fill up. */
function sharedLayers(data: LabelmapSegmentationWithState): LabelmapLayer[] {
  return [data.primaryLabelmapId, ...(spare.get(data) ?? [])].flatMap(
    (labelmapId) => data.labelmaps[labelmapId] ?? []
  );
}

/** The labels of numbers that have no segment yet. Strokes can wait on two of
 * them, so they cannot share one. */
const promised = new WeakMap<LabelmapLayer, Map<number, number>>();

function promisedLabel(layer: LabelmapLayer, segmentIndex: number) {
  const label = promised.get(layer)?.get(segmentIndex);
  return label && !layer.labelToSegmentIndex?.[label] ? label : undefined;
}

function promiseLabel(
  layer: LabelmapLayer,
  segmentIndex: number,
  segmentationId: string
): number | undefined {
  let labels = promised.get(layer);
  if (!labels) promised.set(layer, (labels = new Map()));
  labels.delete(segmentIndex);
  const free = () => freeLabel(layer, segmentIndex, new Set(labels.values()));
  let label = free();
  if (label === undefined) {
    // Most of the others never get a segment. Work that waits keeps its label.
    for (const other of labels.keys())
      if (!isAwaited({ segmentationId, segmentIndex: other }))
        labels.delete(other);
    label = free();
  }
  if (label !== undefined) labels.set(segmentIndex, label);
  return label;
}

/** Whether work waits at a number that has its label on this layer. */
export function hasPromises(segmentation: Segmentation, layer: LabelmapLayer) {
  const { segmentationId } = segmentation;
  return [...(promised.get(layer)?.keys() ?? [])].some((segmentIndex) =>
    isAwaited({ segmentationId, segmentIndex })
  );
}

/** Where an edit stores the segment. */
export function placeForEdit(
  segmentation: Segmentation,
  segmentIndex: number
): SegmentLabelmapBindingState | undefined {
  const data = ensureLabelmapState(segmentation);
  if (!data || !Number.isInteger(segmentIndex)) return;
  const place =
    data.segmentBindings[segmentIndex] ?? reservedPlace(data, segmentIndex);
  if (place) return place;
  const layers = sharedLayers(data);
  // Work that waits stays where it is, also when another layer gets room.
  for (const read of [promisedLabel, promiseLabel])
    for (const layer of layers) {
      const labelValue = read(layer, segmentIndex, segmentation.segmentationId);
      if (labelValue !== undefined)
        return { labelmapId: layer.labelmapId, labelValue };
    }
}

/** The layer that stores a segment, or takes it with the first voxel. */
export function resolveLabelmapForSegment(
  segmentation: Segmentation,
  segmentIndex: number
): LabelmapLayer | undefined {
  const data = ensureLabelmapState(segmentation);
  const place = placeForEdit(segmentation, segmentIndex);
  return data?.labelmaps[place?.labelmapId ?? data.primaryLabelmapId];
}
