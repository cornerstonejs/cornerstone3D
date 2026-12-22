import {
  cache,
  imageLoader,
  utilities as csUtils,
  volumeLoader,
} from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type { LabelmapLayer } from '../../../types/LabelmapTypes';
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
  pixelSources,
  forEachIndex,
  labelRuns,
  matchesLabelRuns,
} from './segmentPixels';
import {
  getDynamicLabelmapGroups,
  isDynamicLabelmapVolume,
} from './dynamicLabelmapVolume';
import { recordMove, recordMovedFrame } from './movedStorage';
import type { LabelmapRestoreStep } from '../../../utilities/segmentation/createLabelmapMemo';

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
    referencedImageIds:
      sourceLabelmap.referencedImageIds ?? sourceVolume?.referencedImageIds,
    labelToSegmentIndex: {},
  };
}

function createPrivateStackLabelmap(
  segmentation: Segmentation,
  sourceLabelmap: LabelmapLayer
): LabelmapLayer {
  const referencedImageIds =
    sourceLabelmap.referencedImageIds ?? sourceLabelmap.imageIds ?? [];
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

function moveSegmentToPrivateLabelmap(
  segmentation: Segmentation,
  segmentIndex: number,
  options: MoveSegmentToPrivateLabelmapOptions = {}
): LabelmapLayer | undefined {
  const binding = getSegmentBinding(segmentation, segmentIndex);
  if (!binding) {
    return;
  }

  const sourceLabelmap = getLabelmap(segmentation, binding.labelmapId);
  if (!sourceLabelmap) {
    return;
  }

  if (
    getSegmentsOnLabelmap(segmentation, sourceLabelmap.labelmapId).length <= 1
  ) {
    return sourceLabelmap;
  }

  const backing = backingLayer(sourceLabelmap);
  let sources = pixelSources(backing);
  if (!sources)
    throw new Error('Cannot move a segment with a missing source frame');
  const privateLabelmap = createPrivateLabelmap(segmentation, sourceLabelmap);
  let targets = pixelSources(privateLabelmap);
  const frames = targets ?? [];
  if (targets?.length !== sources.length) {
    // One of the two volumes stores its voxels without images.
    sources = pixelSources(backing, true);
    targets = pixelSources(privateLabelmap, true);
  }
  if (
    targets?.length !== sources.length ||
    sources.some(({ pixels }, i) =>
      pixels.dimensions.some(
        (size, k) => size !== targets[i].pixels.dimensions[k]
      )
    )
  ) {
    throw new Error('Missing or incompatible private labelmap frame');
  }

  recordMove(
    { layer: sourceLabelmap, label: binding.labelValue },
    { layer: privateLabelmap, label: 1 }
  );
  frames.forEach(({ pixels }, i) =>
    recordMovedFrame((sources[i] ?? sources[0]).pixels, pixels)
  );

  // Collect all runs before changing one. Moving a voxel while visiting an
  // RLE row can split or remove the very run being visited.
  const moves = sources.map((source, i) => {
    const moved = labelRuns(source.pixels, binding.labelValue);
    return { source, target: targets[i], moved, after: moved, before: moved };
  });

  function transfer(undo: boolean) {
    for (const { source, target, moved } of moves) {
      forEachIndex(moved, (index) => {
        target.pixels.setAtIndex(index, undo ? 0 : 1);
        source.pixels.setAtIndex(index, undo ? binding.labelValue : 0);
      });
    }
  }
  registerLabelmap(segmentation, privateLabelmap);
  transfer(false);
  const previousBinding = { ...binding };
  const newBinding = {
    labelmapId: privateLabelmap.labelmapId,
    labelValue: 1,
  };

  setSegmentBinding(segmentation, segmentIndex, { ...newBinding });
  syncLegacyLabelmapData(segmentation);

  // Hand the caller an undo/redo step for the WHOLE move so it can be
  // recorded on the stroke's memo: without it, undo restores voxels but leaves
  // the private layer, its binding, and the bulk-moved voxels behind,
  // stranding the segment outside its history.
  const entry = segmentationEntry(segmentation.segmentationId);
  const current = () => (entry ? (entry.data() as Segmentation) : segmentation);
  options.moveStepCallback?.({
    segmentIndex,
    // The stroke can add pixels after moving, or start painting before it
    // decides to split. Check the state at the boundary of the entire step.
    commit() {
      for (const frame of moves)
        frame.after = labelRuns(frame.target.pixels, 1);
    },
    afterUndo() {
      for (const frame of moves)
        frame.before = labelRuns(
          frame.source.pixels,
          previousBinding.labelValue
        );
    },
    canRestore(undo) {
      const mask = current();
      const actual = getSegmentBinding(mask, segmentIndex);
      const expected = undo ? newBinding : previousBinding;
      if (
        (actual || undo) &&
        (actual?.labelmapId !== expected.labelmapId ||
          actual.labelValue !== expected.labelValue)
      )
        return 'retired';
      const source = getLabelmap(mask, previousBinding.labelmapId);
      const occupant =
        source?.labelToSegmentIndex?.[previousBinding.labelValue];
      if (!source || (occupant && occupant !== segmentIndex)) return 'retired';
      if (
        undo &&
        getSegmentsOnLabelmap(mask, newBinding.labelmapId).length !== 1
      )
        return 'retired';
      for (const { source, target, moved, before, after } of moves) {
        if (!source.current() || !target.current()) return 'retired';
        if (
          !matchesLabelRuns(target.pixels, 1, undo ? after : [], true) ||
          !matchesLabelRuns(
            source.pixels,
            previousBinding.labelValue,
            undo ? [] : before
          )
        )
          return 'retired';
        if (undo) {
          for (let i = 0; i < moved.length; i += 2) {
            for (let index = moved[i]; index < moved[i + 1]; index++) {
              if (source.pixels.getAtIndex(index)) return 'retired';
            }
          }
        }
      }
      return true;
    },
    undo: () => {
      const segmentation = current();
      transfer(true);
      setSegmentBinding(segmentation, segmentIndex, { ...previousBinding });
      removeLabelmap(segmentation, privateLabelmap.labelmapId);
      syncLegacyLabelmapData(segmentation);
    },
    redo: () => {
      const segmentation = current();
      registerLabelmap(segmentation, privateLabelmap);
      transfer(false);
      setSegmentBinding(segmentation, segmentIndex, { ...newBinding });
      syncLegacyLabelmapData(segmentation);
    },
  });

  return privateLabelmap;
}

export { createPrivateLabelmap, moveSegmentToPrivateLabelmap };
