import { cache, type Types } from '@cornerstonejs/core';
import { isAwaited } from '../../records';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type {
  LabelmapSegmentationData,
  LabelmapLayer,
  SegmentLabelmapBindingState,
} from '../../../types/LabelmapTypes';
import { getDynamicLabelmapImageIds } from './dynamicLabelmapVolume';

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
  isTaken: (label: number) => boolean
): number | undefined {
  const labels = layer.labelToSegmentIndex;
  if (
    (!labels?.[index] || labels[index] === index) &&
    !isTaken(index) &&
    (index <= 127 || fitsLabel(storage(layer), index))
  )
    return index;
  let next = 1;
  while (labels?.[next] || isTaken(next)) next++;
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

  const unbound = new Set(
    getSegmentOrder(segmentation).filter(
      (index) =>
        index &&
        !labelmapData.segmentBindings[index] &&
        segmentation.segments[index]
    )
  );
  const layers = sharedLayers(labelmapData);
  const waiting = new Map(
    layers.map((layer) => [
      layer,
      awaitedLabels(labelmapData, layer, segmentation.segmentationId),
    ])
  );
  for (const index of unbound) {
    unbound.delete(index);
    // A stroke that waits at another number keeps its label if it can.
    const isNamed = (label: number) => unbound.has(label);
    const place =
      findPlace(layers, (layer) =>
        freeLabel(
          layer,
          index,
          (label) => isNamed(label) || waiting.get(layer).includes(label)
        )
      ) ?? findPlace(layers, (layer) => freeLabel(layer, index, isNamed));
    if (!place) throw noFreeLabel();
    labelmapData.segmentBindings[index] = place;
    const { labelToSegmentIndex } = labelmapData.labelmaps[place.labelmapId];
    labelToSegmentIndex[place.labelValue] = index;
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

/**
 * What is known about numbers without a segment. They have no binding, and work
 * can wait there for a decision.
 */
type Places = {
  /** Their labels on each shared layer. Strokes can wait at two numbers, so
   * those cannot have the same one. */
  promised: Map<string, Map<number, number>>;
  /** A layer of its own, for work that overlaps a segment on the shared one. */
  reserved: Map<number, SegmentLabelmapBindingState>;
  /** Layers for the segments that the primary one has no label for. They stay
   * without a segment, because a step or a stroke can still name them. */
  spare: Set<string>;
};
const places = new WeakMap<LabelmapSegmentationData, Places>();

function placesOf(data: LabelmapSegmentationData): Places {
  let known = places.get(data);
  if (!known) {
    known = { promised: new Map(), reserved: new Map(), spare: new Set() };
    places.set(data, known);
  }
  return known;
}

/** The copy of a map describes the same layers, so work goes on waiting there. */
export function carryPlaces(
  from: LabelmapSegmentationData,
  to: LabelmapSegmentationData
) {
  places.set(to, structuredClone(placesOf(from)));
}

/** Undefined gives the place up again. */
export function reservePlace(
  segmentation: Segmentation,
  segmentIndex: number,
  binding?: SegmentLabelmapBindingState
) {
  const { reserved } = placesOf(ensureLabelmapState(segmentation));
  if (binding) reserved.set(segmentIndex, binding);
  else reserved.delete(segmentIndex);
}

export function reservedPlace(
  data: LabelmapSegmentationData,
  segmentIndex: number
): SegmentLabelmapBindingState | undefined {
  const place = placesOf(data).reserved.get(segmentIndex);
  return place && data.labelmaps?.[place.labelmapId] ? place : undefined;
}

/** Whether the layer has to stay for such a number, although it is empty. */
export function isReservedLayer(
  data: LabelmapSegmentationData,
  labelmapId: string
) {
  return [...placesOf(data).reserved.values()].some(
    (place) => place.labelmapId === labelmapId
  );
}

export function addSpareLayer(segmentation: Segmentation, labelmapId: string) {
  placesOf(ensureLabelmapState(segmentation)).spare.add(labelmapId);
}

export function isSpareLayer(
  data: LabelmapSegmentationData,
  labelmapId: string
) {
  return placesOf(data).spare.has(labelmapId);
}

/** Every layer that takes new segments, in the order in which they fill up. */
function sharedLayers(data: LabelmapSegmentationData): LabelmapLayer[] {
  return [data.primaryLabelmapId, ...placesOf(data).spare].flatMap(
    (labelmapId) => data.labelmaps[labelmapId] ?? []
  );
}

/** The labels of numbers where work waits that is not finished or decided. */
function awaitedLabels(
  data: LabelmapSegmentationData,
  { labelmapId }: LabelmapLayer,
  segmentationId: string
): number[] {
  const labels = placesOf(data).promised.get(labelmapId) ?? [];
  return [...labels].flatMap(([segmentIndex, label]) =>
    isAwaited({ segmentationId, segmentIndex }) ? label : []
  );
}

/** Every label that the voxels of a layer have, with or without a segment. */
function storedLabels(layer: LabelmapLayer): Set<number> {
  const volume = layer.volumeId && cache.getVolume(layer.volumeId);
  const imageIds =
    (volume && (getDynamicLabelmapImageIds(volume) ?? volume.imageIds)) ||
    layer.imageIds;
  // A volume with an array of its own stores the voxels itself.
  const pixels =
    imageIds?.length && !volume?.voxelManager.getWritableScalarData?.()
      ? imageIds.map((id) => cache.getImage(id)?.voxelManager)
      : [volume?.voxelManager];
  const labels = new Set<number>();
  for (const buffer of pixels) {
    const values = buffer?.getScalarData() ?? [];
    let last = 0;
    for (let i = 0; i < values.length; i++)
      if (values[i] !== last) labels.add((last = values[i]));
  }
  return labels;
}

/** Give a number without a segment a label, and keep it for that number. Work
 * can wait there, and so can a step that Redo brings back. A label that is not
 * its own number must be new, or the segment would get voxels that an
 * application wrote for another one. */
function promiseLabel(
  data: LabelmapSegmentationData,
  layer: LabelmapLayer,
  segmentIndex: number
): number | undefined {
  const { promised } = placesOf(data);
  const { labelmapId } = layer;
  const labels = promised.get(labelmapId) ?? new Map<number, number>();
  promised.set(labelmapId, labels);
  labels.delete(segmentIndex);
  const taken = new Set(labels.values());
  let stored: Set<number>;
  const isTaken = (label: number) =>
    taken.has(label) ||
    (label !== segmentIndex &&
      fitsLabel(storage(layer), label) &&
      (stored ??= storedLabels(layer)).has(label));
  const label = freeLabel(layer, segmentIndex, isTaken);
  if (label !== undefined) labels.set(segmentIndex, label);
  return label;
}

function findPlace(
  layers: readonly LabelmapLayer[],
  labelOn: (layer: LabelmapLayer) => number | undefined
): SegmentLabelmapBindingState | undefined {
  for (const layer of layers) {
    const labelValue = labelOn(layer);
    if (labelValue !== undefined)
      return { labelmapId: layer.labelmapId, labelValue };
  }
}

/** Where an edit stores the segment. */
export function placeForEdit(
  segmentation: Segmentation,
  segmentIndex: number
): SegmentLabelmapBindingState | undefined {
  const data = ensureLabelmapState(segmentation);
  if (!data) return;
  // An eraser names no segment. It starts on the first layer.
  if (!segmentIndex)
    return { labelmapId: data.primaryLabelmapId, labelValue: 0 };
  const place =
    data.segmentBindings[segmentIndex] ?? reservedPlace(data, segmentIndex);
  if (place) return place;
  const layers = sharedLayers(data);
  // Work that waits stays where it is, also when another layer gets room.
  return (
    findPlace(layers, ({ labelmapId, labelToSegmentIndex }) => {
      const label = placesOf(data).promised.get(labelmapId)?.get(segmentIndex);
      return labelToSegmentIndex?.[label] ? undefined : label;
    }) ?? findPlace(layers, (layer) => promiseLabel(data, layer, segmentIndex))
  );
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
