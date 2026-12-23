import {
  cache,
  imageLoader,
  utilities as csUtils,
  volumeLoader,
} from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
import { VoxelRuns } from '../../../utilities/segmentation/voxelRuns';
import {
  getLabelmap,
  registerLabelmap,
  removeLabelmap,
} from './labelmapLayerStore';
import {
  getSegmentBinding,
  getSegmentsOnLabelmap,
  setSegmentBinding,
} from './labelmapSegmentBindings';
import { syncLegacyLabelmapData } from './labelmapPrimaryLayerFields';
import { segmentationEntry } from '../../records';
import {
  getDynamicLabelmapGroups,
  isDynamicLabelmapVolume,
} from './dynamicLabelmapVolume';
import { forEachLabelmapImageReference } from './labelmapImageIdMapping';
import {
  slicesOf,
  storedSlice,
  type LayerSlice,
  type SliceStore,
} from './layerSlices';
import { recordMove, recordMovedFrame } from './movedStorage';
import type { LabelmapRestoreStep } from './restoreStep';

// Work on the backing images of every phase, including when the volume
// exposes only its current group through imageIds.
function backingLayer(layer: LabelmapLayer): LabelmapLayer {
  const volume = layer.volumeId && cache.getVolume(layer.volumeId);
  if (isDynamicLabelmapVolume(volume)) {
    const groups = getDynamicLabelmapGroups(volume);
    return {
      ...layer,
      volumeId: undefined,
      imageIds: groups.flatMap((g) => g.imageIds),
      referencedImageIds: groups.flatMap((g) => g.referencedImageIds),
    };
  }
  return layer.imageIds?.length ? { ...layer, volumeId: undefined } : layer;
}

type MoveSegmentToPrivateLabelmapOptions = {
  /** When provided, receives an undo/redo step that reverses/replays the whole
   *  move (layer registration, bulk voxel move, and binding change).
   *  The step does NOT fire segmentation events itself - the recorder is
   *  expected to wrap it with the appropriate data-modified notification. */
  moveStepCallback?: (step: LabelmapRestoreStep) => void;
  /** Voxels without a segment can share the layer too. */
  evenAlone?: boolean;
};

function createPrivateVolumeLabelmap(
  segmentation: Segmentation,
  sourceLabelmap: LabelmapLayer
): LabelmapLayer {
  const sourceVolume = cache.getVolume(sourceLabelmap.volumeId);
  const volumeId = `${segmentation.segmentationId}-storage-${csUtils.uuidv4()}`;
  const referencedVolumeId =
    sourceLabelmap.referencedVolumeId ??
    sourceVolume?.referencedVolumeId ??
    sourceLabelmap.volumeId;

  const volume = volumeLoader.createAndCacheDerivedLabelmapVolume(
    referencedVolumeId,
    {
      volumeId,
    }
  );

  return {
    labelmapId: volumeId,
    storageKind: 'volume',
    volumeId,
    imageIds: volume.imageIds,
    referencedVolumeId,
    // The new volume has the order of the series. A list can have another one.
    referencedImageIds: volume.imageIds.map(
      (id, k) =>
        cache.getImage(id)?.referencedImageId ??
        (sourceLabelmap.referencedImageIds ??
          sourceVolume?.referencedImageIds)?.[k]
    ),
    labelToSegmentIndex: {},
  };
}

/** The source image of every mask image, in the order of the layer. */
function sourcesOf(layer: LabelmapLayer): string[] {
  const sources: string[] = [];
  forEachLabelmapImageReference(layer, (source) => sources.push(source));
  return sources;
}

/** The new layer has one image for each source image, also when several mask
 * images of the old one share it. */
function createPrivateStackLabelmap(
  segmentation: Segmentation,
  sourceLabelmap: LabelmapLayer
): LabelmapLayer {
  const referencedImageIds = [...new Set(sourcesOf(sourceLabelmap))];
  const sourceImageIds = sourceLabelmap.imageIds ?? [];
  const sourceImage = sourceImageIds[0]
    ? cache.getImage(sourceImageIds[0])
    : null;
  const targetType =
    sourceImage?.voxelManager?.getConstructor?.().name ?? 'Uint8Array';

  const images = imageLoader.createAndCacheDerivedImages(referencedImageIds, {
    getDerivedImageId: (referencedImageId) =>
      `${segmentation.segmentationId}-storage-${csUtils.uuidv4()}-${referencedImageId.slice(-12)}`,
    targetBuffer: {
      type: targetType as Types.PixelDataTypedArrayString,
    },
  });

  return {
    labelmapId: `${segmentation.segmentationId}-storage-${csUtils.uuidv4()}`,
    storageKind: 'stack',
    imageIds: images.map((image) => image.imageId),
    referencedVolumeId: sourceLabelmap.referencedVolumeId,
    referencedImageIds,
    labelToSegmentIndex: {},
  };
}

function createPrivateLabelmap(
  segmentation: Segmentation,
  sourceLabelmap: LabelmapLayer
): LabelmapLayer {
  const source = backingLayer(sourceLabelmap);
  return source.volumeId
    ? createPrivateVolumeLabelmap(segmentation, source)
    : createPrivateStackLabelmap(segmentation, source);
}

/** One slice of a layer move. */
type MovedSlice = {
  target: SliceStore;
  /** The images that the voxels came from, and go back to. */
  sources: SliceStore[];
  /** Which image had which voxels, when several share the slice. */
  parts?: Uint8Array[];
};

const sizeOf = ({ pixels: { dimensions } }: SliceStore) =>
  dimensions[0] * dimensions[1];

function isEmpty(store: SliceStore) {
  const values = storedSlice(store, sizeOf(store));
  for (let i = 0; i < values.length; i++) if (values[i]) return false;
  return true;
}

/** Change the marked voxels of one slice. */
function relabel(
  { pixels, offset }: SliceStore,
  marks: ArrayLike<number>,
  before: number,
  after: number
) {
  const runs = new VoxelRuns(pixels);
  for (let i = 0; i < marks.length; i++) {
    if (!marks[i]) continue;
    const start = i;
    while (i < marks.length && marks[i]) i++;
    runs.addRun(offset + start, offset + i, before, after);
  }
  runs.apply(false, true);
}

/** Pair the slices of the two layers by source image. A volume without names
 * for its slices has them in the same order as its copy. */
function pairSlices(
  source: Map<string, LayerSlice>,
  copy: Map<string, LayerSlice> | undefined
) {
  const ordered = [...(copy?.values() ?? [])];
  const named = [...source.keys()].every((reference) => copy?.has(reference));
  const slices = new Map<string, MovedSlice>();
  [...source].forEach(([reference, { stores }], k) => {
    const slice = named ? copy.get(reference) : ordered[k];
    const [target] = slice?.stores ?? [];
    if (
      ordered.length !== source.size ||
      !stores.every(({ pixels }) =>
        [0, 1].every(
          (axis) => pixels.dimensions[axis] === target?.pixels.dimensions[axis]
        )
      )
    )
      throw new Error('Missing or incompatible private labelmap frame');
    slices.set(reference, { target, sources: stores });
  });
  return slices;
}

/**
 * Store a segment on a layer of its own. Nobody sees a move, so a step repeats
 * it with whatever the segment has at that time. Voxels that an application
 * added or removed meanwhile move with it.
 */
function moveSegmentToPrivateLabelmap(
  segmentation: Segmentation,
  segmentIndex: number,
  options: MoveSegmentToPrivateLabelmapOptions = {}
): LabelmapLayer | undefined {
  const binding = getSegmentBinding(segmentation, segmentIndex);
  const sourceLabelmap =
    binding && getLabelmap(segmentation, binding.labelmapId);
  if (!sourceLabelmap) {
    return;
  }

  const stored = slicesOf(sourceLabelmap);
  // Nobody can tell which of several images of a slice should take an edit.
  const several =
    !!stored && [...stored.values()].some(({ stores }) => stores.length > 1);
  if (
    !several &&
    !options.evenAlone &&
    getSegmentsOnLabelmap(segmentation, sourceLabelmap.labelmapId).length <= 1
  ) {
    return sourceLabelmap;
  }
  if (!stored)
    throw new Error('Cannot move a segment with a missing source frame');
  const privateLabelmap = createPrivateLabelmap(segmentation, sourceLabelmap);
  const slices = pairSlices(stored, slicesOf(privateLabelmap));
  const { labelmapId, labelValue } = binding;
  const newBinding = { labelmapId: privateLabelmap.labelmapId, labelValue: 1 };

  recordMove(
    { layer: sourceLabelmap, label: labelValue },
    { layer: privateLabelmap, label: 1 }
  );
  for (const { sources, target } of slices.values())
    if (sources.length === 1)
      recordMovedFrame(sources[0].pixels, target.pixels);

  function leave(mask: Segmentation, now: Map<string, LayerSlice>) {
    registerLabelmap(mask, privateLabelmap);
    for (const [reference, slice] of slices) {
      const { target } = slice;
      const size = sizeOf(target);
      slice.sources = now.get(reference)?.stores ?? [];
      const parts = slice.sources.map((store) => {
        const values = storedSlice(store, size);
        const marks = new Uint8Array(size);
        for (let i = 0; i < size; i++)
          if (values[i] === labelValue) marks[i] = 1;
        return marks;
      });
      slice.sources.forEach((store, k) => {
        relabel(target, parts[k], 0, 1);
        relabel(store, parts[k], labelValue, 0);
      });
      slice.parts = parts.length > 1 ? parts : undefined;
    }
    setSegmentBinding(mask, segmentIndex, { ...newBinding });
    syncLegacyLabelmapData(mask);
  }

  /** What each image takes back. An added voxel goes to the first one. */
  function returning({ target, sources, parts }: MovedSlice) {
    const size = sizeOf(target);
    const values = storedSlice(target, size);
    if (!parts)
      return sources.slice(0, 1).map((store) => ({ store, marks: values }));
    return sources.map((store, k) => {
      const marks = new Uint8Array(size);
      for (let i = 0; i < size; i++) {
        const added = !k && !parts.some((part) => part[i]);
        if (values[i] && (parts[k][i] || added)) marks[i] = 1;
      }
      return { store, marks };
    });
  }

  /** An application can have stored something that a move back would replace,
   * lose or mix up with the segment. */
  function inTheWay(slice: MovedSlice) {
    const { target, sources } = slice;
    const size = sizeOf(target);
    const own = storedSlice(target, size);
    for (let i = 0; i < size; i++) if (own[i] > 1) return true;
    for (const store of sources)
      if (storedSlice(store, size).includes(labelValue)) return true;
    for (const { store, marks } of returning(slice)) {
      const values = storedSlice(store, size);
      for (let i = 0; i < size; i++) if (marks[i] && values[i]) return true;
    }
    return false;
  }

  // The segment keeps its layer in that case. Its voxels are the same there.
  let stays = false;
  function comeBack(mask: Segmentation) {
    stays = [...slices.values()].some(inTheWay);
    if (stays) return;
    for (const slice of slices.values()) {
      for (const { store, marks } of returning(slice))
        relabel(store, marks, 0, labelValue);
      const { target } = slice;
      relabel(target, storedSlice(target, sizeOf(target)), 1, 0);
    }
    setSegmentBinding(mask, segmentIndex, { ...binding });
    removeLabelmap(mask, privateLabelmap.labelmapId);
    syncLegacyLabelmapData(mask);
  }

  leave(segmentation, stored);

  const entry = segmentationEntry(segmentation.segmentationId);
  const current = () => (entry ? (entry.data() as Segmentation) : segmentation);
  options.moveStepCallback?.({
    segmentIndex,
    canRestore(undo) {
      const mask = current();
      const actual = getSegmentBinding(mask, segmentIndex);
      const expected = undo || stays ? newBinding : binding;
      if (
        (actual || undo) &&
        (actual?.labelmapId !== expected.labelmapId ||
          actual.labelValue !== expected.labelValue)
      )
        return 'retired';
      const source = getLabelmap(mask, labelmapId);
      const occupant = source?.labelToSegmentIndex?.[labelValue];
      const now = source && slicesOf(source);
      if (!now || (occupant && occupant !== segmentIndex)) return 'retired';
      for (const [reference, slice] of slices) {
        const { target, sources } = slice;
        if (!target.current()) return 'retired';
        // Redo installs the layer again, so it has to be empty.
        if (!undo && !stays && !isEmpty(target)) return 'retired';
        const { stores = [] } = now.get(reference) ?? {};
        const inPlace = sources.every(({ pixels }) =>
          stores.some((store) => store.pixels === pixels)
        );
        // An application replaced an image that the voxels came from.
        if (undo && !inPlace && !isEmpty(target)) return 'retired';
      }
      return true;
    },
    undo: () => comeBack(current()),
    redo() {
      const mask = current();
      if (!stays) leave(mask, slicesOf(getLabelmap(mask, labelmapId)));
      stays = false;
    },
  });

  return privateLabelmap;
}

export { createPrivateLabelmap, moveSegmentToPrivateLabelmap };
