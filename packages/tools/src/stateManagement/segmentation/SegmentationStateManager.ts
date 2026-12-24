import { applySegmentationPatch } from './helpers/applySegmentationPatch';
import { invalidateGeneratedSurfaces } from './generatedSurfaces';
import {
  collection,
  DEFAULT_COLLECTION,
  detach,
  guard,
  segmentationEntry,
  segmentationEntries,
  rejectChange,
} from '../records';
import {
  canUpdateMask,
  storeMask,
  syncSegments,
  validateMask,
} from '../segmentationStore';
import type { Types } from '@cornerstonejs/core';
import { cache, utilities as csUtils, volumeLoader } from '@cornerstonejs/core';

import type {
  RepresentationsData,
  Segmentation,
  SegmentationState,
  SegmentationPatch,
} from '../../types/SegmentationStateTypes';
import type { LabelmapSegmentationDataStack } from '../../types/LabelmapTypes';
import {
  triggerSegmentationModified,
  triggerSegmentationRemoved,
} from './triggerSegmentationEvents';
import { triggerSegmentationAdded } from './events/triggerSegmentationAdded';
import {
  ensureLabelmapState,
  getOrCreateDynamicLabelmapVolume,
  hasMultipleLabelmapImagesPerReferencedImageId,
  LabelmapImageReferenceResolver,
  syncLegacyLabelmapData,
} from './labelmapModel';
import { awaitsPhases } from './labelmapModel/labelmapFrames';
import { volumeOverImages } from './labelmapModel/labelmapLayerStore';
import { releaseReplacedLabelmap } from './labelmapModel/maskImageLifetime';
import {
  clearAllCachedSegmentIndices,
  clearCachedSegmentIndices,
} from '../../utilities/segmentation/utilities';
const initialDefaultState: SegmentationState = {
  segmentations: [],
};

/** Owns segmentation data and its image references. Display settings belong to the viewport. */
export default class SegmentationStateManager {
  private state: Readonly<SegmentationState>;
  public readonly uid: string;
  private readonly labelmapImageReferenceResolver: LabelmapImageReferenceResolver;

  /**
   * Creates an instance of SegmentationStateManager.
   * @param {string} [uid] - Optional unique identifier for the manager.
   */
  constructor(uid?: string) {
    uid ||= csUtils.uuidv4();
    this.state = Object.freeze(
      csUtils.deepClone(initialDefaultState) as SegmentationState
    );
    this.uid = uid;
    this.labelmapImageReferenceResolver = new LabelmapImageReferenceResolver(
      this.getSegmentation.bind(this)
    );
  }

  getState(): Readonly<SegmentationState> {
    if (this !== defaultSegmentationStateManager) return this.state;
    return Object.freeze({
      segmentations: Array.from(
        segmentationEntries(),
        (entry) => entry.value as Segmentation
      ),
    });
  }

  private updateState(updater: (state: SegmentationState) => void): void {
    const next = { segmentations: this.state.segmentations.slice() };
    updater(next);
    this.state = Object.freeze(next);
  }

  resetState(): void {
    if (this === defaultSegmentationStateManager) {
      for (const record of segmentationEntries()) detach(record);
    }
    this.labelmapImageReferenceResolver.reset();
    clearAllCachedSegmentIndices();
    this.state = Object.freeze(
      csUtils.deepClone(initialDefaultState) as SegmentationState
    );
  }

  /**
   * Returns the segmentation state for the given segmentation ID.
   * @param {string} segmentationId - The ID of the segmentation.
   * @returns {Segmentation | undefined} The segmentation state object or undefined if not found.
   */
  getSegmentation(segmentationId: string): Segmentation | undefined {
    if (this === defaultSegmentationStateManager) {
      return segmentationEntry(segmentationId)?.value as
        | Segmentation
        | undefined;
    }
    return this.state.segmentations.find(
      (segmentation) => segmentation.segmentationId === segmentationId
    );
  }

  /**
   * Updates an existing segmentation with new data.
   *
   * @param segmentationId - The unique identifier of the segmentation to update.
   * @param payload - An object containing the properties to update in the segmentation.
   *
   * @remarks
   * This method updates the state immutably. If the segmentation with the given ID is not found,
   * the method will return without making any changes.
   *
   * A payload that gives `label` a value, and gives `labelIsGenerated` no
   * value, clears the flag. Pass `labelIsGenerated: true` beside the label to
   * keep the flag set. A payload that carries `label` with the value
   * `undefined` is not a rename, and it leaves the flag alone.
   *
   * @example
   * ```typescript
   * segmentationStateManager.updateSegmentation('seg1', { label: 'newLabel' });
   * ```
   */
  updateSegmentation(
    segmentationId: string,
    payload: SegmentationPatch,
    suppressEvents = false
  ): boolean {
    return this.updateSegmentations(
      [{ segmentationId, payload }],
      suppressEvents
    );
  }

  /** Validate the batch first. All readers see the same committed snapshot,
   * including a synchronous listener on the first modified segmentation. */
  updateSegmentations(
    updates: readonly { segmentationId: string; payload: SegmentationPatch }[],
    suppressEvents = false
  ): boolean {
    const managed = this === defaultSegmentationStateManager;
    const planned = new Map<string, Segmentation>();
    const replaced = new Set<string>();
    for (const { segmentationId, payload } of updates) {
      const current =
        planned.get(segmentationId) ?? this.getSegmentation(segmentationId);
      if (!current) return rejectChange('noTarget', { segmentationId });
      if (managed && !canUpdateMask(segmentationId, payload)) return false;
      if (
        payload.representationData &&
        payload.representationData.Labelmap !==
          current.representationData.Labelmap
      )
        replaced.add(segmentationId);
      planned.set(segmentationId, applySegmentationPatch(current, payload));
    }
    if (!planned.size) return false;
    if (!managed)
      this.state = Object.freeze({
        segmentations: this.state.segmentations.map(
          (mask) => planned.get(mask.segmentationId) ?? mask
        ),
      });
    for (const id of planned.keys()) {
      if (managed) {
        const entry = segmentationEntry(id);
        const prior = entry.data() as Segmentation;
        entry.value = planned.get(id);
        if (
          (prior.sourceRepresentation === 'Contour'
            ? prior.representationData.Contour !==
              entry.value.representationData.Contour
            : replaced.has(id)) ||
          entry.value.representationData.Surface !==
            prior.representationData.Surface ||
          entry.value.sourceRepresentation !== prior.sourceRepresentation
        )
          invalidateGeneratedSurfaces(entry);
        syncSegments(entry);
        entry.revision++;
        if (replaced.has(id)) releaseReplacedLabelmap(prior);
      }
      if (replaced.has(id))
        this.labelmapImageReferenceResolver.removeSegmentation(id);
    }
    if (!suppressEvents)
      for (const id of planned.keys()) triggerSegmentationModified(id);
    return true;
  }

  addSegmentation(
    segmentation: Segmentation,
    readOnly = false,
    suppressEvents = false
  ): void {
    const managed = this === defaultSegmentationStateManager;
    if (managed) {
      validateMask(segmentation);
      if (!guard(collection(segmentation.collectionId))) return;
    }
    if (this.getSegmentation(segmentation.segmentationId)) {
      throw new Error(
        `Segmentation with id ${segmentation.segmentationId} already exists`
      );
    }

    const newSegmentation = csUtils.deepClone(segmentation) as Segmentation;
    newSegmentation.collectionId ??= DEFAULT_COLLECTION;
    if (newSegmentation.representationData?.Labelmap) {
      ensureLabelmapState(newSegmentation);
      syncLegacyLabelmapData(newSegmentation);
    }
    const labelmapData = newSegmentation.representationData.Labelmap;
    if (labelmapData?.volumeId && !('imageIds' in labelmapData)) {
      const imageIds = this.getLabelmapImageIds(
        newSegmentation.representationData
      );
      (
        newSegmentation.representationData
          .Labelmap as LabelmapSegmentationDataStack
      ).imageIds = imageIds;
    }
    const { segmentationId } = segmentation;
    if (managed) storeMask(newSegmentation, readOnly);
    else this.updateState((state) => state.segmentations.push(newSegmentation));
    if (!suppressEvents) triggerSegmentationAdded(segmentationId);
  }

  /**
   * Removes the segmentation from the segmentation state.
   * @param {string} segmentationId - The ID of the segmentation to remove.
   */
  removeSegmentation(segmentationId: string): void {
    const entry =
      this === defaultSegmentationStateManager &&
      segmentationEntry(segmentationId);
    if (entry && !guard(entry, true)) return;
    // Purge cached image-id reference entries so stale labelmaps don't
    // accumulate across reloads.
    this.labelmapImageReferenceResolver.removeSegmentation(segmentationId);
    clearCachedSegmentIndices(segmentationId);

    if (entry) detach(entry);
    else if (this !== defaultSegmentationStateManager) {
      this.updateState((state) => {
        state.segmentations = state.segmentations.filter(
          (mask) => mask.segmentationId !== segmentationId
        );
      });
    }
    triggerSegmentationRemoved(segmentationId);
  }

  updateLabelmapSegmentationImageReferences(viewportId, segmentationId) {
    return this.labelmapImageReferenceResolver.updateLabelmapSegmentationImageReferences(
      viewportId,
      segmentationId
    );
  }

  /**
   * Retrieves the labelmap image IDs for a given representation data.
   * @param {RepresentationsData} representationData - The representation data.
   * @returns {string[]} An array of labelmap image IDs.
   */
  public getLabelmapImageIds(representationData: RepresentationsData) {
    return this.labelmapImageReferenceResolver.getLabelmapImageIds(
      representationData
    );
  }

  getLabelmapImageIdsForImageId(imageId: string, segmentationId: string) {
    return this.labelmapImageReferenceResolver.getLabelmapImageIdsForImageId(
      imageId,
      segmentationId
    );
  }

  /**
   * Retrieves the stack labelmap imageIds associated with the current imageId
   * that is rendered on the viewport.
   * @param viewportId - The ID of the viewport.
   * @param segmentationId - The UID of the segmentation representation.
   * @returns A Map object containing the image ID reference map, or undefined if the enabled element is not found.
   */
  getCurrentLabelmapImageIdsForViewport(
    viewportId: string | Types.IViewport,
    segmentationId: string
  ): string[] | undefined {
    return this.labelmapImageReferenceResolver.getCurrentLabelmapImageIdsForViewport(
      viewportId,
      segmentationId
    );
  }

  /**
   * Retrieves the stack labelmap imageId associated with the current imageId
   * that is rendered on the viewport.
   * @param viewportId - The ID of the viewport.
   * @param segmentationId - The UID of the segmentation representation.
   * @returns A Map object containing the image ID reference map, or undefined if the enabled element is not found.
   */
  getCurrentLabelmapImageIdForViewport(
    viewportId: string | Types.IViewport,
    segmentationId: string
  ): string | undefined {
    return this.labelmapImageReferenceResolver.getCurrentLabelmapImageIdForViewport(
      viewportId,
      segmentationId
    );
  }

  /**
   * Retrieves all labelmap image IDs associated with a segmentation for a given viewport.
   *
   * @param viewportId - The ID of the viewport.
   * @param segmentationId - The ID of the segmentation.
   * @returns An array of labelmap image IDs. Returns an empty array if the segmentation is not found.
   */
  getStackSegmentationImageIdsForViewport(
    viewportId: string,
    segmentationId: string
  ): string[] {
    return this.labelmapImageReferenceResolver.getStackSegmentationImageIdsForViewport(
      viewportId,
      segmentationId
    );
  }
}

async function internalComputeVolumeLabelmapFromStack({
  imageIds,
  options,
}: {
  imageIds: string[];
  options?: {
    volumeId?: string;
  };
}): Promise<{ volumeId: string }> {
  const segmentationImageIds = imageIds;

  const volumeId = options?.volumeId || csUtils.uuidv4();

  // Todo: fix this
  await volumeLoader.createAndCacheVolumeFromImages(
    volumeId,
    segmentationImageIds
  );

  return { volumeId };
}

async function internalConvertStackToVolumeLabelmap({
  segmentationId,
  options,
}: {
  segmentationId: string;
  options?: { volumeId?: string };
}): Promise<boolean> {
  const source =
    defaultSegmentationStateManager.getSegmentation(segmentationId);
  const entry = segmentationEntry(segmentationId);
  if (!source || !entry || !guard(entry, true)) return false;
  const state = ensureLabelmapState(source);
  const layer = state?.labelmaps[state.primaryLabelmapId];
  if (
    !layer?.imageIds?.length ||
    hasMultipleLabelmapImagesPerReferencedImageId(layer)
  )
    return false;

  // A 4D volume is a projection of all groups. The stack remains authoritative.
  const dynamic = getOrCreateDynamicLabelmapVolume(source);
  if (dynamic) {
    state.volumeId = dynamic.volumeId;
    return true;
  }
  // A 3D volume would hold the slices of every phase, and stay the storage of
  // the mask. The caller can convert once the headers name the phases.
  if (awaitsPhases(layer)) return false;

  const imageIds = layer.imageIds.slice();
  const { volumeId } = await internalComputeVolumeLabelmapFromStack({
    imageIds,
    options,
  });
  // Renaming the mask is harmless. Replacing it or its image list retires the job.
  if (entry !== segmentationEntry(segmentationId) || !guard(entry, true))
    return false;
  const live = defaultSegmentationStateManager.getSegmentation(segmentationId);
  const current = ensureLabelmapState(live);
  if (
    current?.labelmaps[current.primaryLabelmapId] !== layer ||
    layer.imageIds?.length !== imageIds.length ||
    imageIds.some((id, i) => id !== layer.imageIds[i])
  )
    return false;
  layer.volumeId = volumeId;
  layer.storageKind = 'volume';
  // An application can still give the mask other images. They win.
  const volume = cache.getVolume(volumeId);
  if (volume)
    volumeOverImages(volume, imageIds, {
      onReplaced: () => syncLegacyLabelmapData(entry.data() as Segmentation),
    });
  syncLegacyLabelmapData(live);
  entry.revision++;
  return true;
}

const defaultSegmentationStateManager = new SegmentationStateManager('DEFAULT');

export {
  internalConvertStackToVolumeLabelmap,
  internalComputeVolumeLabelmapFromStack,
  defaultSegmentationStateManager,
};
