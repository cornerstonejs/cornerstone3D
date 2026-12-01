import type { Types } from '@cornerstonejs/core';
import {
  utilities as csUtils,
  getEnabledElementByViewportId,
  volumeLoader,
} from '@cornerstonejs/core';

import { SegmentationRepresentations } from '../../enums';
import type {
  ContourRenderingConfig,
  LabelmapRenderingConfig,
  RenderingConfig,
  RepresentationsData,
  Segmentation,
  SegmentationRepresentation,
  SegmentationState,
} from '../../types/SegmentationStateTypes';
import type {
  LabelmapSegmentationDataStack,
  LabelmapSegmentationDataVolume,
} from '../../types/LabelmapTypes';
import vtkColorTransferFunction from '@kitware/vtk.js/Rendering/Core/ColorTransferFunction';
import vtkPiecewiseFunction from '@kitware/vtk.js/Common/DataModel/PiecewiseFunction';
import getViewportLabelmapRenderMode from './helpers/getViewportLabelmapRenderMode';
import {
  triggerSegmentationModified,
  triggerSegmentationRemoved,
  triggerSegmentationRepresentationModified,
  triggerSegmentationRepresentationRemoved,
} from './triggerSegmentationEvents';
import { segmentationStyle } from './SegmentationStyle';
import { triggerSegmentationAdded } from './events/triggerSegmentationAdded';
import { triggerSegmentationRepresentationAdded } from './events/triggerSegmentationRepresentationAdded';
import {
  ensureLabelmapState,
  getOrCreateDynamicLabelmapVolume,
  hasMultipleLabelmapImagesPerReferencedImageId,
  LabelmapImageReferenceResolver,
  syncLegacyLabelmapData,
} from './labelmapModel';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'stateManagement.segmentation.SegmentationStateManager'
);

const initialDefaultState: SegmentationState = {
  colorLUT: [],
  segmentations: [],
  viewportSegRepresentations: {},
};

/**
 * The SegmentationStateManager Class is responsible for managing the state of the
 * segmentations. It stores the segmentations, segmentation representations,
 * and viewport-specific visibility of the representations. It also stores a global
 * config for segmentation rendering. Note that this is a singleton state manager.
 */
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

  /**
   * Returns a copy of the current state of the segmentation.
   */
  getState(): Readonly<SegmentationState> {
    return this.state;
  }

  // Helper method to update state immutably
  private updateState(updater: (state: SegmentationState) => void): void {
    const newState = csUtils.deepClone(this.state) as SegmentationState;
    updater(newState);
    this.state = Object.freeze(newState);
  }

  /**
   * Returns the colorLUT at the specified index.
   * @param {number} lutIndex - The index of the color LUT to retrieve.
   * @returns {Types.ColorLUT | undefined} A ColorLUT object or undefined if not found.
   */
  getColorLUT(lutIndex: number): Types.ColorLUT | undefined {
    return this.state.colorLUT[lutIndex];
  }

  /**
   * Returns the next available color LUT index.
   * @returns {number} The next color LUT index.
   */
  getNextColorLUTIndex(): number {
    return this.state.colorLUT.length;
  }

  /**
   * Resets the state to the default state.
   */
  resetState(): void {
    this.labelmapImageReferenceResolver.reset();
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
    payload: Partial<Segmentation>
  ): void {
    this.updateState((draftState) => {
      const segmentation = draftState.segmentations.find(
        (segmentation) => segmentation.segmentationId === segmentationId
      );

      if (!segmentation) {
        cs3dLogger.warn(
          `Segmentation with id ${segmentationId} not found. Update aborted.`
        );
        return;
      }

      // Directly mutate the draft state
      Object.assign(segmentation, payload);

      // A rename with no flag means the user chose the label. The test reads
      // the value, not the key, because a payload built from an optional field
      // carries the key with the value `undefined`, and such a payload is not
      // a rename.
      if (
        payload.label !== undefined &&
        payload.labelIsGenerated === undefined
      ) {
        segmentation.labelIsGenerated = false;
      }

      if (segmentation.representationData?.Labelmap) {
        ensureLabelmapState(segmentation);
        syncLegacyLabelmapData(segmentation);
      }
    });

    triggerSegmentationModified(segmentationId);
  }

  /**
   * Adds a segmentation to the segmentations array.
   * @param {Segmentation} segmentation - The segmentation object to add.
   * @throws {Error} If a segmentation with the same ID already exists.
   */
  addSegmentation(segmentation: Segmentation): void {
    if (this.getSegmentation(segmentation.segmentationId)) {
      throw new Error(
        `Segmentation with id ${segmentation.segmentationId} already exists`
      );
    }

    this.updateState((state) => {
      const newSegmentation = csUtils.deepClone(segmentation) as Segmentation;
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
      state.segmentations.push(newSegmentation);
    });

    triggerSegmentationAdded(segmentation.segmentationId);
  }

  /**
   * Removes the segmentation from the segmentation state.
   * @param {string} segmentationId - The ID of the segmentation to remove.
   */
  removeSegmentation(segmentationId: string): void {
    // Purge cached image-id reference entries so stale labelmaps don't
    // accumulate across reloads.
    this.labelmapImageReferenceResolver.removeSegmentation(segmentationId);

    this.updateState((state) => {
      // Use Array.prototype.filter to create a new array instead of reassigning
      const filteredSegmentations = state.segmentations.filter(
        (segmentation) => segmentation.segmentationId !== segmentationId
      );

      // Update the state with the new filtered array
      state.segmentations.splice(
        0,
        state.segmentations.length,
        ...filteredSegmentations
      );
    });

    triggerSegmentationRemoved(segmentationId);
  }

  /**
   * Adds a segmentation representation to the specified viewport.
   * @param {string} viewportId - The ID of the viewport.
   * @param {string} segmentationId - The ID of the segmentation.
   * @param {SegmentationRepresentations} type - The type of segmentation representation.
   * @param {RenderingConfig} renderingConfig - The rendering configuration for the segmentation.
   */
  addSegmentationRepresentation(
    viewportId: string,
    segmentationId: string,
    type: SegmentationRepresentations,
    renderingConfig: RenderingConfig
  ): void {
    const enabledElement = getEnabledElementByViewportId(viewportId);

    if (!enabledElement) {
      return;
    }

    // Check if a representation of this type already exists in the viewport
    const existingRepresentations = this.getSegmentationRepresentations(
      viewportId,
      {
        type: type,
        segmentationId,
      }
    );

    if (existingRepresentations.length > 0) {
      cs3dLogger.debug(
        'A segmentation representation of type',
        type,
        'already exists in viewport',
        viewportId,
        'for segmentation',
        segmentationId
      );
      triggerSegmentationRepresentationModified(
        viewportId,
        segmentationId,
        type
      );
      return;
    }

    this.updateState((state) => {
      if (!state.viewportSegRepresentations[viewportId]) {
        state.viewportSegRepresentations[viewportId] = [];
        segmentationStyle.setRenderInactiveSegmentations(viewportId, true);
      }

      if (type !== SegmentationRepresentations.Labelmap) {
        this.addDefaultSegmentationRepresentation(
          state,
          viewportId,
          segmentationId,
          type,
          renderingConfig
        );
      } else {
        this.addLabelmapRepresentation(
          state,
          viewportId,
          segmentationId,
          renderingConfig
        );
      }
    });

    if (
      this.getSegmentationRepresentations(viewportId, { type, segmentationId })
        .length
    ) {
      triggerSegmentationRepresentationAdded(viewportId, segmentationId, type);
    }

    triggerSegmentationRepresentationModified(viewportId, segmentationId, type);
  }

  private addDefaultSegmentationRepresentation(
    state: SegmentationState,
    viewportId: string,
    segmentationId: string,
    type: SegmentationRepresentations,
    renderingConfig: RenderingConfig
  ) {
    const segmentation = state.segmentations.find(
      (segmentation) => segmentation.segmentationId === segmentationId
    );

    if (!segmentation) {
      return;
    }

    const segmentReps = {};
    Object.keys(segmentation.segments).forEach((segmentIndex) => {
      segmentReps[Number(segmentIndex)] = {
        visible: true,
      };
    });

    state.viewportSegRepresentations[viewportId].push({
      segmentationId,
      type,
      active: true,
      visible: true,
      // @ts-ignore
      colorLUTIndex: renderingConfig?.colorLUTIndex || 0,
      segments: segmentReps,
      config: {
        ...getDefaultRenderingConfig(type),
        ...renderingConfig,
      },
    });

    this._setActiveSegmentation(state, viewportId, segmentationId);
  }

  addLabelmapRepresentation(
    state: SegmentationState,
    viewportId: string,
    segmentationId: string,
    renderingConfig: RenderingConfig = getDefaultRenderingConfig(
      SegmentationRepresentations.Labelmap
    )
  ) {
    const enabledElement = getEnabledElementByViewportId(viewportId);

    if (!enabledElement) {
      return;
    }

    const segmentation = this.getSegmentation(segmentationId);

    if (!segmentation) {
      return;
    }

    const { representationData } = segmentation;

    // if type is labelmap and we don't have the representation data we need to get it
    // through polySeg so just return
    if (!representationData.Labelmap) {
      return this.addDefaultSegmentationRepresentation(
        state,
        viewportId,
        segmentationId,
        SegmentationRepresentations.Labelmap,
        renderingConfig
      );
    }

    this.processLabelmapRepresentationAddition(viewportId, segmentationId);

    this.addDefaultSegmentationRepresentation(
      state,
      viewportId,
      segmentationId,
      SegmentationRepresentations.Labelmap,
      renderingConfig
    );
  }

  /**
   * Processes the addition of a labelmap representation for a given viewport and segmentation.
   * This method handles various scenarios for representation rendering based on the viewport type
   * and the segmentation data.
   *
   * @param viewportId - The ID of the viewport where the labelmap representation will be added.
   * @param segmentationId - The ID of the segmentation to be processed.
   * @param renderingConfig - The configuration for rendering the labelmap representation.
   *
   * @remarks
   * This method handles four main scenarios:
   * 1. Stack Labelmap on Stack Viewport
   * 2. Stack Labelmap on Volume Viewport
   * 3. Volume Labelmap on Stack Viewport
   * 4. Volume Labelmap on Volume Viewport
   *
   * Each scenario requires different processing steps to ensure proper rendering and performance optimization.
   */
  public async processLabelmapRepresentationAddition(
    viewportId: string,
    segmentationId: string
  ) {
    const enabledElement = getEnabledElementByViewportId(viewportId);

    if (!enabledElement) {
      return;
    }

    const segmentation = this.getSegmentation(segmentationId);

    if (!segmentation) {
      return;
    }

    /**
     * Handle various scenarios for representation rendering:
     *
     * 1. Stack Labelmap on Stack Viewport:
     *    For performance, associate each viewport imageId with the correct
     *    labelmap imageId once, then store for later retrieval.
     *
     * 2. Stack Labelmap on Volume Viewport:
     *    Create a volume labelmap from the stack labelmap. Generate a volume
     *    buffer and create separate views for each stack labelmap imageId
     *    to avoid data duplication.
     *
     * 3. Volume Labelmap on Stack Viewport:
     *    Render associated linked imageIds if available. Verify metadata
     *    supports labelmap rendering on the stack viewport. Check for
     *    potential matches between imageIds and labelmap imageIds.
     *
     * 4. Volume Labelmap on Volume Viewport:
     *    Simplest scenario. Ensure the referencedFrameOfReferenceUID
     *    (from referencedVolumeId) matches between labelmap and viewport
     *    before rendering.
     */
    const volumeViewport =
      getViewportLabelmapRenderMode(enabledElement.viewport) === 'volume';

    const { representationData } = segmentation;

    const isBaseVolumeSegmentation = !!representationData.Labelmap.volumeId;
    if (!volumeViewport && !isBaseVolumeSegmentation) {
      // Stack Viewport
      !this.updateLabelmapSegmentationImageReferences(
        viewportId,
        segmentation.segmentationId
      );
    }
  }

  /**
   * Updates the segmentation image references for a given viewport and segmentation representation.
   * @param {string} viewportId - The ID of the viewport.
   * @param {string} segmentationId - The Id of the segmentation representation.
   * @returns {string | undefined} The labelmap imageId reference for the current imageId rendered on the viewport.
   */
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
    viewportId: string,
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
    viewportId: string,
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

  private removeSegmentationRepresentationsInternal(
    viewportId: string,
    specifier?: {
      segmentationId?: string;
      type?: SegmentationRepresentations;
    }
  ): Array<{
    segmentationId: string;
    type: SegmentationRepresentations;
  }> {
    const removedRepresentations: Array<{
      segmentationId: string;
      type: SegmentationRepresentations;
    }> = [];

    this.updateState((state) => {
      if (!state.viewportSegRepresentations[viewportId]) {
        return;
      }

      const currentRepresentations =
        state.viewportSegRepresentations[viewportId];
      let activeRepresentationRemoved = false;

      if (
        !specifier ||
        Object.values(specifier).every((value) => value === undefined)
      ) {
        // Remove all segmentation representations for the viewport
        removedRepresentations.push(...currentRepresentations);
        delete state.viewportSegRepresentations[viewportId];
      } else {
        const { segmentationId, type } = specifier;

        state.viewportSegRepresentations[viewportId] =
          currentRepresentations.filter((representation) => {
            const shouldRemove =
              (segmentationId &&
                type &&
                representation.segmentationId === segmentationId &&
                representation.type === type) ||
              (segmentationId &&
                !type &&
                representation.segmentationId === segmentationId) ||
              (!segmentationId && type && representation.type === type);

            if (shouldRemove) {
              removedRepresentations.push(representation);
              if (representation.active) {
                activeRepresentationRemoved = true;
              }
            }

            return !shouldRemove;
          });

        // If no representations left for the viewport, remove the viewport entry
        if (state.viewportSegRepresentations[viewportId].length === 0) {
          delete state.viewportSegRepresentations[viewportId];
        } else if (activeRepresentationRemoved) {
          const remainingRepresentations =
            state.viewportSegRepresentations[viewportId];
          const hasActiveRepresentation = remainingRepresentations.some(
            (representation) => representation.active
          );

          if (!hasActiveRepresentation) {
            // Set the first remaining representation as active
            remainingRepresentations[0].active = true;
          }
        }
      }

      // If all representations were removed and there was an active one among them,
      // we don't need to set a new active representation as the viewport entry was deleted.
    });

    return removedRepresentations;
  }

  /**
   * Removes segmentation representations from a viewport based on the provided specifier.
   *
   * @param viewportId - The ID of the viewport.
   * @param specifier - Optional. An object specifying which representations to remove.
   * @param specifier.segmentationId - Optional. The ID of the segmentation to remove.
   * @param specifier.type - Optional. The type of representation to remove.
   * @returns An array of removed segmentation representations.
   *
   * @remarks
   * If no specifier is provided, all segmentation representations for the viewport are removed.
   * If only segmentationId is provided, all representations of that segmentation are removed.
   * If only type is provided, all representations of that type are removed.
   * If both segmentationId and type are provided, only the specific representation is removed.
   */
  removeSegmentationRepresentations(
    viewportId: string,
    specifier?: {
      segmentationId?: string;
      type?: SegmentationRepresentations;
    }
  ): Array<{
    segmentationId: string;
    type: SegmentationRepresentations;
  }> {
    const removedRepresentations =
      this.removeSegmentationRepresentationsInternal(viewportId, specifier);

    // Trigger events for all removed representations
    removedRepresentations.forEach((representation) => {
      triggerSegmentationRepresentationRemoved(
        viewportId,
        representation.segmentationId,
        representation.type
      );
    });

    // If there are remaining representations, trigger a modified event for the
    // active one. `removeSegmentationRepresentationsInternal` keeps an active
    // representation that it finds at any index, so the active representation
    // is not always the first one.
    const activeRepresentation = this.getSegmentationRepresentations(
      viewportId
    ).find((representation) => representation.active);

    if (activeRepresentation) {
      triggerSegmentationRepresentationModified(
        viewportId,
        activeRepresentation.segmentationId,
        activeRepresentation.type
      );
    }

    return removedRepresentations;
  }

  /**
   * Removes a specific segmentation representation from a viewport.
   *
   * @param viewportId - The ID of the viewport.
   * @param specifier - An object specifying which representation to remove.
   * @param specifier.segmentationId - The ID of the segmentation to remove.
   * @param specifier.type - The type of representation to remove.
   * @param suppressEvent - Optional. If true, suppresses the removal event trigger.
   * @returns An array of removed segmentation representations (usually containing one item).
   *
   * @remarks
   * This method is more specific than removeSegmentationRepresentations as it requires both
   * segmentationId and type to be provided. It's useful when you need to remove a particular
   * representation without affecting others.
   */
  removeSegmentationRepresentation(
    viewportId: string,
    specifier: {
      segmentationId: string;
      type: SegmentationRepresentations;
    },
    suppressEvent?: boolean
  ): Array<{ segmentationId: string; type: SegmentationRepresentations }> {
    const removedRepresentations =
      this.removeSegmentationRepresentationsInternal(viewportId, specifier);

    if (!suppressEvent) {
      removedRepresentations.forEach(({ segmentationId, type }) => {
        triggerSegmentationRepresentationRemoved(
          viewportId,
          segmentationId,
          type
        );
      });
    }

    return removedRepresentations;
  }

  _setActiveSegmentation(
    state: SegmentationState,
    viewportId: string,
    segmentationId: string
  ): void {
    const viewport = state.viewportSegRepresentations[viewportId];

    if (!viewport) {
      return;
    }

    viewport.forEach((value) => {
      value.active = value.segmentationId === segmentationId;
    });
  }

  /**
   * Sets the active segmentation for a given viewport.
   * @param viewportId - The ID of the viewport.
   * @param segmentationId - The ID of the segmentation to set as active.
   */
  public setActiveSegmentation(
    viewportId: string,
    segmentationId: string
  ): void {
    this.updateState((state) => {
      const viewport = state.viewportSegRepresentations[viewportId];

      if (!viewport) {
        return;
      }

      viewport.forEach((value) => {
        value.active = value.segmentationId === segmentationId;
      });
    });

    triggerSegmentationRepresentationModified(viewportId, segmentationId);
  }

  /**
   * Retrieves the active segmentation representation for a given viewport.
   * @param viewportId - The ID of the viewport.
   * @returns The active segmentation representation, or undefined if not found.
   */
  getActiveSegmentation(viewportId: string): Segmentation | undefined {
    if (!this.state.viewportSegRepresentations[viewportId]) {
      return;
    }

    const activeSegRep = this.state.viewportSegRepresentations[viewportId].find(
      (segRep) => segRep.active
    );

    if (!activeSegRep) {
      return;
    }

    return this.getSegmentation(activeSegRep.segmentationId);
  }

  /**
   * Retrieves the segmentation representations for a given viewport.
   * @param viewportId - The ID of the viewport.
   * @param specifier - The specifier for the segmentation representations.
   * @returns The segmentation representations for the given viewport, or an empty array if not found.
   *
   * @remarks
   * This method filters the segmentation representations based on the provided specifier.
   * If no specifier is provided, it returns all segmentation representations for the viewport.
   * The filtering is done based on the segmentation type and/or segmentation ID if provided in the specifier.
   * If the viewport has no representations, an empty array is returned.
   */
  getSegmentationRepresentations(
    viewportId: string,
    specifier: {
      segmentationId?: string;
      type?: SegmentationRepresentations;
    } = {}
  ): SegmentationRepresentation[] {
    const viewportRepresentations =
      this.state.viewportSegRepresentations[viewportId];

    if (!viewportRepresentations) {
      return [];
    }

    // If no specifier is provided, return all entries
    if (!specifier.type && !specifier.segmentationId) {
      return viewportRepresentations;
    }

    return viewportRepresentations.filter((representation) => {
      const typeMatch = specifier.type
        ? representation.type === specifier.type
        : true;
      const idMatch = specifier.segmentationId
        ? representation.segmentationId === specifier.segmentationId
        : true;
      return typeMatch && idMatch;
    });
  }

  /**
   * Retrieves a specific segmentation representation for a given viewport.
   *
   * @param viewportId - The ID of the viewport.
   * @param specifier - An object specifying the segmentation to retrieve.
   * @param specifier.segmentationId - The ID of the segmentation.
   * @param specifier.type - The type of the segmentation representation.
   * @returns The first matching segmentation representation, or undefined if not found.
   *
   */
  getSegmentationRepresentation(
    viewportId: string,
    specifier: {
      segmentationId: string;
      type: SegmentationRepresentations;
    }
  ): SegmentationRepresentation | undefined {
    // if type is provided, return the first one that matches the type
    return this.getSegmentationRepresentations(viewportId, specifier)[0];
  }

  /**
   * Retrieves the visibility of a segmentation representation for a given viewport.
   * @param viewportId - The ID of the viewport.
   * @param specifier - The specifier for the segmentation representation.
   * @returns The visibility of the segmentation representation, or undefined if not found.
   */
  getSegmentationRepresentationVisibility(
    viewportId: string,
    specifier: {
      segmentationId: string;
      type: SegmentationRepresentations;
    }
  ): boolean {
    const viewportRepresentation = this.getSegmentationRepresentation(
      viewportId,
      specifier
    );

    return viewportRepresentation?.visible;
  }

  /**
   * Sets the visibility of a segmentation representation in a specific viewport.
   * @param viewportId - The ID of the viewport.
   * @param segmentationId - The ID of the segmentation.
   * @param type - The type of the segmentation representation.
   * @param visible - The visibility to set for the segmentation representation in the viewport.
   */
  setSegmentationRepresentationVisibility(
    viewportId: string,
    specifier: {
      segmentationId: string;
      type: SegmentationRepresentations;
    },
    visible: boolean
  ): void {
    this.updateState((state) => {
      const viewportRepresentations = state.viewportSegRepresentations[
        viewportId
      ]?.filter(
        (representation) =>
          representation.segmentationId === specifier.segmentationId &&
          representation.type === specifier.type
      );

      if (!viewportRepresentations) {
        return;
      }

      viewportRepresentations.forEach((representation) => {
        representation.visible = visible;

        Object.values(representation.segments).forEach((segment) => {
          segment.visible = visible;
        });
      });
    });

    triggerSegmentationRepresentationModified(
      viewportId,
      specifier.segmentationId,
      specifier.type
    );
  }

  /**
   * Adds a color LUT to the state.
   * @param colorLUT - The color LUT object to add.
   * @param lutIndex - The index of the color LUT table to add.
   */
  addColorLUT(colorLUT: Types.ColorLUT, lutIndex: number): void {
    this.updateState((state) => {
      if (state.colorLUT[lutIndex]) {
        cs3dLogger.warn('Color LUT table already exists, overwriting');
      }
      state.colorLUT[lutIndex] = csUtils.deepClone(colorLUT) as Types.ColorLUT;
    });
  }

  /**
   * Removes a color LUT from the state.
   * @param colorLUTIndex - The index of the color LUT table to remove.
   */
  removeColorLUT(colorLUTIndex: number): void {
    this.updateState((state) => {
      delete state.colorLUT[colorLUTIndex];
    });
  }

  /**
   * For simplicity we just take the last 15% of the imageId for each
   * and join them
   * @param imageIds - imageIds
   * @returns
   */
  _getStackIdForImageIds(imageIds: string[]): string {
    return imageIds
      .map((imageId) => imageId.slice(-Math.round(imageId.length * 0.15)))
      .join('_');
  }

  /**
   * Retrieves all viewport segmentation representations as an array.
   * @returns An array of objects, each containing a viewportId and its associated representations.
   */
  public getAllViewportSegmentationRepresentations(): Array<{
    viewportId: string;
    representations: SegmentationRepresentation[];
  }> {
    return Object.entries(this.state.viewportSegRepresentations).map(
      ([viewportId, representations]) => ({
        viewportId,
        representations,
      })
    );
  }

  /**
   * Retrieves all segmentation representations that reference a given segmentation ID.
   * @param {string} segmentationId - The ID of the segmentation.
   * @returns {SegmentationRepresentation[]} An array of segmentation representations.
   */
  getSegmentationRepresentationsBySegmentationId(
    segmentationId: string
  ): { viewportId: string; representations: SegmentationRepresentation[] }[] {
    const result: {
      viewportId: string;
      representations: SegmentationRepresentation[];
    }[] = [];

    Object.entries(this.state.viewportSegRepresentations).forEach(
      ([viewportId, viewportReps]) => {
        const filteredReps = viewportReps.filter(
          (representation) => representation.segmentationId === segmentationId
        );

        if (filteredReps.length > 0) {
          result.push({ viewportId, representations: filteredReps });
        }
      }
    );

    return result;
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
  options?: {
    viewportId: string;
    volumeId?: string;
    removeOriginal?: boolean;
  };
}): Promise<void> {
  const sourceSegmentation =
    defaultSegmentationStateManager.getSegmentation(segmentationId);
  const sourceLabelmapState = ensureLabelmapState(sourceSegmentation);
  const sourcePrimaryLayer =
    sourceLabelmapState?.labelmaps[sourceLabelmapState.primaryLabelmapId];

  // An overlapping SEG flattened into one layer holds several labelmap images
  // per referenced image, so its imageIds do not form a valid volume. Leave it
  // on the merged-volume path that getOrCreateLabelmapVolume builds instead.
  if (
    sourcePrimaryLayer &&
    hasMultipleLabelmapImagesPerReferencedImageId(sourcePrimaryLayer)
  ) {
    return;
  }

  const data = sourceSegmentation.representationData
    .Labelmap as LabelmapSegmentationDataStack;

  // A 4D labelmap already is one volume of the current dimension group. A volume of
  // the images of every dimension group has the wrong depth. Its layer tracks that
  // volume as geometryVolumeId and stays stack-backed, so the primary layer
  // must not take it as volumeId below.
  const dynamicVolume = getOrCreateDynamicLabelmapVolume(sourceSegmentation);
  if (dynamicVolume) {
    (data as unknown as LabelmapSegmentationDataVolume).volumeId =
      dynamicVolume.volumeId;
    return;
  }

  const { volumeId } = await internalComputeVolumeLabelmapFromStack({
    imageIds: data.imageIds,
    options,
  });

  // Re-read after the await: updateState() deep-clones the state, so the
  // segmentation fetched before the await may no longer be the live one.
  const segmentation =
    defaultSegmentationStateManager.getSegmentation(segmentationId);

  if (!segmentation) {
    return;
  }

  // The primary layer is the source of truth; the top-level volumeId is a
  // legacy mirror that syncLegacyLabelmapData overwrites on every update.
  // Writing only the mirror would lose the volumeId at the next update.
  const labelmapState = ensureLabelmapState(segmentation);
  const primaryLayer =
    labelmapState?.labelmaps[labelmapState.primaryLabelmapId];

  if (primaryLayer) {
    primaryLayer.volumeId = volumeId;
    primaryLayer.storageKind = 'volume';
  }

  syncLegacyLabelmapData(segmentation);
}

function getDefaultRenderingConfig(type: string): RenderingConfig {
  const cfun = vtkColorTransferFunction.newInstance();
  const ofun = vtkPiecewiseFunction.newInstance();
  ofun.addPoint(0, 0);

  if (type === SegmentationRepresentations.Labelmap) {
    return {
      cfun,
      ofun,
    } as LabelmapRenderingConfig;
  } else {
    return {} as ContourRenderingConfig;
  }
}

const defaultSegmentationStateManager = new SegmentationStateManager('DEFAULT');

export {
  internalConvertStackToVolumeLabelmap,
  internalComputeVolumeLabelmapFromStack,
  defaultSegmentationStateManager,
};
