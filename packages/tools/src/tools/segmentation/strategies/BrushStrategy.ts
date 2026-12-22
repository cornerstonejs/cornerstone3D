import { draftFor } from '../../../display/draft';
import type { LabelmapDraft } from '../../../display/draft';
import { check } from '../../../display/evaluation';
import { prepareSelectedSegment } from '../../../stateManagement/segmentation/addSegment';
import { editEntry, rejectChange } from '../../../stateManagement/records';
import {
  bindingForEdit,
  getLabelToSegmentIndex,
  resolveLabelmapForSegment,
} from '../../../stateManagement/segmentation/labelmapModel';
import { intersectedFrames } from '../../../stateManagement/segmentation/labelmapModel/labelmapGrid';
import { getSegmentation } from '../../../stateManagement/segmentation/getSegmentation';
import type { Segmentation } from '../../../types/SegmentationStateTypes';
import type { Types, PlanarViewport } from '@cornerstonejs/core';
import { Enums as CoreEnums } from '@cornerstonejs/core';

import { getVoxelManagerDimensionGroup } from '../../../stateManagement/segmentation/labelmapModel/dynamicLabelmapVolume';
import { triggerSegmentationDataModified } from '../../../stateManagement/segmentation/triggerSegmentationEvents';
import compositions from './compositions';
import { getStrategyData, type StrategyData } from './utils/getStrategyData';
import { StrategyCallbacks } from '../../../enums';
import type {
  LabelmapToolOperationDataAny,
  LabelmapToolOperationDataStack,
} from '../../../types/LabelmapToolOperationData';
import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import type { LabelmapMemo } from '../../../utilities/segmentation/createLabelmapMemo';
import { forFrame, frameMemos } from '../../../internal/frameStroke';
import {
  memoAsStep,
  createLabelmapMemo,
} from '../../../utilities/segmentation/createLabelmapMemo';
import {
  eraseCrossLayerOverwrites,
  prepareOverlapOperationData,
} from './utils/labelmapOverlap';
import type { LabelmapEditTransaction } from '../../../stateManagement/segmentation/helpers/labelmapSegmentationState';
import { shouldUseLazyLabelmapEditing } from '../utils/shouldUseLazyLabelmapEditing';
import type { BrushVoxelSlabFill } from './utils/brushVoxelSlab';
import type { OverwritePolicy } from '../../../utilities/segmentation/overwritePolicy';

function memoForFrame(
  stroke: LabelmapMemo,
  segmentationId: string,
  pixels: Types.IVoxelManager<number>
): LabelmapMemo {
  let frames = frameMemos.get(stroke);
  if (!frames) {
    frames = new Map();
    frameMemos.set(stroke, frames);
  }
  if (!frames.has(pixels)) {
    frames.set(pixels, createLabelmapMemo(segmentationId, pixels));
  }
  return frames.get(pixels);
}

function otherBrushFrames(data: InitializedOperationData) {
  const { imageId, brushVoxelSlabFill, viewport, strokePointsWorld } = data;
  if (
    !imageId ||
    brushVoxelSlabFill?.depthCoverage !== 'overlapping' ||
    viewport.type === CoreEnums.ViewportType.VIDEO
  )
    return [];
  const mask = getSegmentation(data.segmentationId);
  if (!mask) return [];
  return intersectedFrames(
    resolveLabelmapForSegment(mask, data.segmentIndex),
    imageId,
    strokePointsWorld?.length ? strokePointsWorld : [data.centerWorld],
    brushVoxelSlabFill.thicknessWorld / 2
  );
}

export type InitializedOperationData = LabelmapToolOperationDataAny & {
  // Allow initialization that is operation specific by keying on the name
  operationName?: string;

  centerSegmentIndexInfo: {
    segmentIndex: number;
    hasSegmentIndex: boolean;
  };
  // Additional data for performing the strategy
  enabledElement: Types.IEnabledElement;
  centerIJK?: Types.Point3;
  centerWorld: Types.Point3;
  isInObject: (point: Types.Point3) => boolean;
  isInObjectBoundsIJK: Types.BoundsIJK;
  /**
   * When set, {@link compositions.regionFill} takes the voxels from the shared
   * voxel slab iterator, which walks the brush shape itself, instead of the
   * axis-aligned IJK bounding box around it.
   */
  brushVoxelSlabFill?: BrushVoxelSlabFill;
  viewport: Types.IViewport;
  imageData?: vtkImageData;
  imageVoxelManager?:
    | Types.IVoxelManager<number>
    | Types.IVoxelManager<Types.RGB>;
  segmentationVoxelManager: Types.IVoxelManager<number>;
  segmentationImageData: vtkImageData;
  draft?: LabelmapDraft;
  previewColor?: [number, number, number, number];
  brushStrategy: BrushStrategy;
  activeStrategy: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  configuration?: {
    [key: string]: unknown;
    brushSize: number;
    centerSegmentIndex?: {
      segmentIndex: number;
    };
    threshold?: {
      range?: number[];
      isDynamic: boolean;
      dynamicRadius: number;
      dynamicRadiusInCanvas?: number;
    };
  };
  hoverData?: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    brushCursor: any;
    segmentationId: string;
    segmentIndex: number;
    segmentColor: [number, number, number, number];
    viewportsToRender: Types.IViewport[];
    centerCanvas?: Array<number>;
    viewport: Types.IViewport;
  };
  memo?: LabelmapMemo;
  modified?: boolean;
  previewOnHover?: boolean;
  labelValue?: number;
  labelmapId?: string;
  labelToSegmentIndex?: Record<number, number>;
  overwriteSegmentIndices?: number[];
  overwritePolicy?: OverwritePolicy;
  /** Voxels of the edited layer that this fill claims for the segment, after
   * the threshold and the locks, whether or not they changed. */
  claimed?: Set<number>;
  imageId?: string;
  labelmapEditTransaction?: LabelmapEditTransaction;
};

export type StrategyFunction = (
  operationData: InitializedOperationData,
  ...args
) => unknown;

/** These two stack hooks prepare the voxel managers before initialization. */
export type VolumePreparation = {
  viewport?: PlanarViewport;
  operationData: LabelmapToolOperationDataStack & Partial<StrategyData>;
};

export type CompositionInstance = {
  [callback in StrategyCallbacks]?: callback extends
    | StrategyCallbacks.EnsureSegmentationVolumeFor3DManipulation
    | StrategyCallbacks.EnsureImageVolumeFor3DManipulation
    ? (data: VolumePreparation) => void
    : StrategyFunction;
};

export type CompositionFunction = () => CompositionInstance;

export type Composition = CompositionFunction | CompositionInstance;

/**
 * A brush strategy is a composition of individual parts which together form
 * the strategy for a brush tool.
 *
 * Parts of a strategy:
 * 1. Fill strategy - how the fill gets done (left/right, 3d, paint fill etc)
 * 2. Set value strategy - can clear values or set them, or something else?
 * 3. In object strategy - how to tell if a point is contained in the object
 *    * Bounding box getter for the object strategy
 * 4. threshold - how to determine if a point is within a threshold value
 * 5. preview - how to display preview information
 * 6. Various strategy customizations such as erase
 *
 * These combine to form an actual brush:
 *
 * Circle - convexFill, defaultSetValue, inEllipse/bounding box ellipse, empty threshold
 * Rectangle - - convexFill, defaultSetValue, inRectangle/bounding box rectangle, empty threshold
 * might also get parameter values from input,  init for setup of convexFill
 *
 * The pieces are combined to generate a strategyFunction, which performs
 * the actual strategy operation, as well as various callbacks for the strategy
 * to allow more control over behavior in the specific strategy (such as displaying
 * preview)
 */

export default class BrushStrategy {
  public ensureSegmentationVolumeFor3DManipulation?: (
    data: VolumePreparation
  ) => void;
  public ensureImageVolumeFor3DManipulation?: (data: VolumePreparation) => void;
  /**
   * Provide some default initializers for various situations, mostly for
   * external use to allow defining new brushes
   */
  public static COMPOSITIONS = compositions;

  protected static childFunctions = {
    [StrategyCallbacks.OnInteractionStart]: addListMethod(
      StrategyCallbacks.OnInteractionStart,
      StrategyCallbacks.Initialize
    ),
    [StrategyCallbacks.OnInteractionEnd]: addListMethod(
      StrategyCallbacks.OnInteractionEnd,
      StrategyCallbacks.Initialize
    ),
    [StrategyCallbacks.Fill]: addListMethod(StrategyCallbacks.Fill),
    [StrategyCallbacks.Initialize]: addListMethod(StrategyCallbacks.Initialize),
    [StrategyCallbacks.CreateIsInThreshold]: addSingletonMethod(
      StrategyCallbacks.CreateIsInThreshold
    ),
    [StrategyCallbacks.Interpolate]: addListMethod(
      StrategyCallbacks.Interpolate,
      StrategyCallbacks.Initialize
    ),
    [StrategyCallbacks.AcceptPreview]: addListMethod(
      StrategyCallbacks.AcceptPreview,
      StrategyCallbacks.Initialize
    ),
    [StrategyCallbacks.RejectPreview]: addListMethod(
      StrategyCallbacks.RejectPreview,
      StrategyCallbacks.Initialize
    ),
    [StrategyCallbacks.INTERNAL_setValue]: addSingletonMethod(
      StrategyCallbacks.INTERNAL_setValue
    ),
    [StrategyCallbacks.Preview]: addSingletonMethod(
      StrategyCallbacks.Preview,
      false
    ),
    [StrategyCallbacks.ComputeInnerCircleRadius]: addListMethod(
      StrategyCallbacks.ComputeInnerCircleRadius
    ),
    [StrategyCallbacks.EnsureSegmentationVolumeFor3DManipulation]:
      addListMethod(
        StrategyCallbacks.EnsureSegmentationVolumeFor3DManipulation
      ),
    [StrategyCallbacks.EnsureImageVolumeFor3DManipulation]: addListMethod(
      StrategyCallbacks.EnsureImageVolumeFor3DManipulation
    ),
    [StrategyCallbacks.AddPreview]: addListMethod(StrategyCallbacks.AddPreview),
    [StrategyCallbacks.GetStatistics]: addSingletonMethod(
      StrategyCallbacks.GetStatistics
    ),
    [StrategyCallbacks.CalculateCursorGeometry]: addSingletonMethod(
      StrategyCallbacks.CalculateCursorGeometry,
      true
    ),
    [StrategyCallbacks.RenderCursor]: addSingletonMethod(
      StrategyCallbacks.RenderCursor,
      true
    ),
    // Add other exposed fields below
    // initializers is exposed on the function to allow extension of the composition object
    compositions: null,
  };

  public compositions: Composition[];
  public strategyFunction: (enabledElement, operationData) => unknown;

  protected configurationName: string;
  protected _initialize = [];
  protected _fill = [];
  protected _acceptPreview: [];
  protected _onInteractionStart = [];

  constructor(name, ...initializers: Composition[]) {
    this.configurationName = name;

    // Ensuring backwards compatibility - always have a circular cursor if none is defined
    const cursorGeometryInitializer = initializers.find((init) =>
      init.hasOwnProperty(StrategyCallbacks.CalculateCursorGeometry)
    );
    const renderCursorInitializer = initializers.find((init) =>
      init.hasOwnProperty(StrategyCallbacks.RenderCursor)
    );

    if (!cursorGeometryInitializer) {
      initializers.push({
        [StrategyCallbacks.CalculateCursorGeometry]:
          compositions.circularCursor.calculateCursorGeometry,
      });
    }

    if (!renderCursorInitializer) {
      initializers.push({
        [StrategyCallbacks.RenderCursor]:
          compositions.circularCursor.renderCursor,
      });
    }

    this.compositions = initializers;
    initializers.forEach((initializer) => {
      const result =
        typeof initializer === 'function' ? initializer() : initializer;
      if (!result) {
        return;
      }
      for (const key in result) {
        if (!BrushStrategy.childFunctions[key]) {
          throw new Error(`Didn't find ${key} as a brush strategy`);
        }
        BrushStrategy.childFunctions[key](this, result[key]);
      }
    });
    this.strategyFunction = (enabledElement, operationData) => {
      return this.fill(enabledElement, operationData);
    };

    for (const key of Object.keys(BrushStrategy.childFunctions)) {
      this.strategyFunction[key] = this[key];
    }
  }

  /**
   * Performs a fill of the given region.
   * Returns the preview data if the fill performs a preview, and otherwise
   * returns null.
   */
  public fill = (
    enabledElement: Types.IEnabledElement,
    operationData: LabelmapToolOperationDataAny
  ) => {
    const initializedData = this.initialize(
      enabledElement,
      operationData,
      StrategyCallbacks.Fill
    );

    if (!initializedData) {
      return;
    }

    const references = otherBrushFrames(initializedData);
    const nextFrame = (reference: string) =>
      this.initialize(
        enabledElement,
        forFrame(operationData, reference, (id, pixels) =>
          memoForFrame(initializedData.memo, id, pixels)
        ),
        StrategyCallbacks.Fill
      );

    if (initializedData.draft) {
      // Do not move layers, erase sibling layers, or invalidate statistics
      // for hover. A draft only affects the view until it is accepted.
      this._fill.forEach((func) => func(initializedData));
      for (const reference of references) {
        const frame = nextFrame(reference);
        if (!frame?.draft) continue;
        this._fill.forEach((func) => func(frame));
        if (frame.draft.active) {
          if (!initializedData.draft.active)
            initializedData.draft = frame.draft;
          else initializedData.draft.joinStroke(frame.draft);
        }
      }
      initializedData.modified = initializedData.draft.changes.size > 0;
      return initializedData;
    }

    const { segmentationId, segmentIndex: index } = initializedData;
    const finishSegment =
      segmentationId && index > 0
        ? prepareSelectedSegment(
            editEntry({ segmentationId, segmentIndex: index })
          )
        : undefined;
    let changed = false;
    let modifiedSlices: number[];
    try {
      modifiedSlices = this.fillLabelmap(initializedData, !!finishSegment);
      changed = !!modifiedSlices;
      for (const reference of references) {
        const frame = nextFrame(reference);
        if (frame && this.fillLabelmap(frame, !!finishSegment)) {
          changed = true;
          // Each frame has its own k = 0. A reconstructed view can order
          // these frames differently, so refresh all affected representations.
          modifiedSlices = undefined;
        }
      }
    } finally {
      if (finishSegment && !changed) {
        // A strategy can throw or reject every voxel after a tentative
        // allocation. Undo only this first fill before releasing its binding.
        const { memo, segmentationVoxelManager, labelmapEditTransaction } =
          initializedData;
        const history = memo?.voxelManager;
        if (history?.modifiedSlices.size) {
          history.forEach(({ index, value }) =>
            segmentationVoxelManager.setAtIndex(index, Number(value ?? 0))
          );
          history.clear();
        }
        labelmapEditTransaction?.moveStep?.undo();
        if (memo) memo.priorSteps = undefined;
      }
      finishSegment?.(changed);
    }
    if (changed) {
      triggerSegmentationDataModified(segmentationId, modifiedSlices, index, {
        dimensionGroupNumber: getVoxelManagerDimensionGroup(
          initializedData.segmentationVoxelManager
        ),
      });
    }
    return initializedData;
  };

  private fillLabelmap(
    initializedData: InitializedOperationData,
    firstStroke: boolean
  ): number[] | undefined {
    const isLazyLabelmapEditing = shouldUseLazyLabelmapEditing();
    const shouldPrepareOverlap =
      !isLazyLabelmapEditing || !initializedData.previewOnHover;
    const originalSegmentationVoxelManager =
      initializedData.segmentationVoxelManager;
    const originalSegmentationImageData = initializedData.segmentationImageData;

    if (shouldPrepareOverlap) {
      prepareOverlapOperationData(initializedData);
    }

    if (
      initializedData.memo?.segmentationVoxelManager !==
      initializedData.segmentationVoxelManager
    ) {
      // Mid-stroke voxel-manager swap (the segment moved to a private layer):
      // commit the earlier same-stroke writes and ride them on the new memo so
      // the whole stroke stays one undo/redo unit.
      const previousMemo = initializedData.memo;
      initializedData.memo = initializedData.createMemo(
        initializedData.segmentationId,
        initializedData.segmentationVoxelManager
      );
      if (
        previousMemo &&
        previousMemo !== initializedData.memo &&
        previousMemo.commitMemo?.()
      ) {
        (initializedData.memo.priorSteps ||= []).push(memoAsStep(previousMemo));
      }
    }

    // Record the segment move (layer registration + bulk voxel move + binding
    // change) on the stroke's memo, so undo removes the private layer and
    // returns the segment to its previous layer, and redo replays the move.
    // The raw step doesn't fire events itself (keeps the labelmap model free
    // of the event-layer import), so wrap it with the data-modified trigger.
    const moveStep = initializedData.labelmapEditTransaction?.moveStep;
    if (moveStep && initializedData.memo) {
      const { segmentationId } = initializedData;
      (initializedData.memo.priorSteps ||= []).push({
        ...moveStep,
        segmentIndex: initializedData.segmentIndex,
        undo: () => {
          moveStep.undo();
          triggerSegmentationDataModified(segmentationId);
        },
        redo: () => {
          moveStep.redo();
          triggerSegmentationDataModified(segmentationId);
        },
      });
    }

    if (
      initializedData.segmentationVoxelManager !==
        originalSegmentationVoxelManager ||
      initializedData.segmentationImageData !== originalSegmentationImageData
    ) {
      initializedData.labelToSegmentIndex =
        initializedData.labelmapEditTransaction?.activeLayer?.labelToSegmentIndex;
      initializedData.memo.labelToSegmentIndex =
        initializedData.labelToSegmentIndex;
      this._initialize.forEach((func) => func(initializedData));
    }

    this._fill.forEach((func) => func(initializedData));

    const { segmentationVoxelManager, memo } = initializedData;
    const painted = !!memo?.voxelManager?.modifiedSlices?.size;
    if (firstStroke && !painted) return;
    const crossLayerModifiedSlices = eraseCrossLayerOverwrites(initializedData);
    if (
      !painted &&
      !moveStep &&
      !crossLayerModifiedSlices.length &&
      memo?.voxelManager
    )
      return;
    return Array.from(
      new Set<number>([
        // The layer's voxel manager can span many strokes. The memo records
        // just this stroke in the same spatial grid, including each drag step.
        ...(
          memo?.voxelManager ?? segmentationVoxelManager
        ).getArrayOfModifiedSlices(),
        ...crossLayerModifiedSlices,
      ])
    );
  }

  protected initialize(
    enabledElement: Types.IEnabledElement,
    operationData: LabelmapToolOperationDataAny,
    operationName?: string
  ): InitializedOperationData {
    const { viewport } = enabledElement;

    const data = getStrategyData({
      operationData,
      viewport,
      strategy: this,
    });

    if (
      !data ||
      !data.segmentationVoxelManager ||
      !data.segmentationImageData
    ) {
      return null;
    }

    const {
      imageVoxelManager,
      segmentationVoxelManager,
      segmentationImageData,
    } = data;

    const { segmentationId, segmentIndex } = operationData;
    const target = { segmentationId, segmentIndex };
    const entry = segmentationId && segmentIndex > 0 && editEntry(target);
    const editing =
      operationName !== StrategyCallbacks.GetStatistics &&
      operationName !== StrategyCallbacks.RejectPreview &&
      operationName !== StrategyCallbacks.AcceptPreview;
    if (segmentationId && segmentIndex > 0 && editing) {
      const result = check(viewport, 'paint', target);
      if ('reason' in result) {
        if (!operationData.previewOnHover)
          rejectChange(result.reason, target, viewport);
        return null;
      }
    }
    const binding =
      entry &&
      bindingForEdit(entry.parent.data() as Segmentation, segmentIndex);
    const draft =
      entry &&
      editing &&
      (operationData.previewEnabled ||
        operationName === StrategyCallbacks.AddPreview)
        ? draftFor({
            viewport,
            target,
            pixels: segmentationVoxelManager,
            imageId: data.imageId,
            volumeId: data.volumeId,
            color: operationData.previewColor,
            hover: operationData.previewOnHover,
          })
        : undefined;
    const memo =
      draft?.memo ??
      operationData.createMemo(segmentationId, segmentationVoxelManager);

    // @ts-expect-error
    const initializedData: InitializedOperationData = {
      operationName,
      ...operationData,
      imageId: data.imageId,
      volumeId: data.volumeId,
      segmentIndex: operationData.segmentIndex,
      enabledElement,
      imageVoxelManager,
      imageData: data.imageData,
      segmentationVoxelManager: draft?.view ?? segmentationVoxelManager,
      draft,
      labelValue: binding?.labelValue ?? operationData.labelValue,
      labelmapId: binding?.labelmapId ?? operationData.labelmapId,
      segmentationImageData,
      viewport,
      centerWorld: null,
      isInObject: null,
      isInObjectBoundsIJK: null,
      brushStrategy: this,
      memo,
    };

    if (entry && initializedData.labelmapId) {
      initializedData.labelToSegmentIndex = getLabelToSegmentIndex(
        entry.parent.data() as Segmentation,
        initializedData.labelmapId
      );
      if (binding)
        initializedData.labelToSegmentIndex[binding.labelValue] = segmentIndex;
      if (!draft && initializedData.memo) {
        initializedData.memo.labelToSegmentIndex =
          initializedData.labelToSegmentIndex;
      }
    }
    this._initialize.forEach((func) => func(initializedData));
    return initializedData;
  }

  /**
   * Function called to initialize the start of the strategy.  Often this is
   * on mouse down, so calling this initDown.
   * Over-written by the strategy composition.
   */
  public onInteractionStart = (
    enabledElement: Types.IEnabledElement,
    operationData: LabelmapToolOperationDataAny
  ) => {
    const initializedData = this.initialize(enabledElement, operationData);
    if (!initializedData) {
      // Happens if there isn't a labelmap to apply to
      return;
    }
    this._onInteractionStart.forEach((func) =>
      func.call(this, initializedData)
    );
  };

  /**
   * Function called when a strategy is complete in some way.
   * Often called on mouse up, hence the name.
   *
   * Over-written by the strategy composition.
   */
  public onInteractionEnd: (
    enabledElement: Types.IEnabledElement,
    operationData: LabelmapToolOperationDataAny
  ) => void;

  /**
   * Reject the preview.
   * Over-written by the strategy composition.
   */
  public rejectPreview: (
    enabledElement: Types.IEnabledElement,
    operationData: LabelmapToolOperationDataAny
  ) => void;

  /**
   * Adds a preview to the view, without filling it with any contents, returning
   * the initialized preview data.
   */
  public addPreview = (
    enabledElement,
    operationData: LabelmapToolOperationDataAny
  ) => {
    const initializedData = this.initialize(
      enabledElement,
      operationData,
      StrategyCallbacks.AddPreview
    );

    if (!initializedData) {
      // Happens when there is no label map
      return;
    }

    return initializedData;
  };

  /**
   * Accept the preview, making it part of the overall segmentation
   *
   * Over-written by the strategy composition.
   */
  public acceptPreview: (
    enabledElement: Types.IEnabledElement,
    operationData: LabelmapToolOperationDataAny
  ) => void;

  /**
   * Display a preview at the current position.  This will typically
   * using the onInteractionStart, fill and onInteractionEnd methods,
   * plus optional use of a preview.
   *
   * Over-written by the strategy composition.
   * @returns preview data if a preview is displayed.
   */
  public preview: (
    enabledElement: Types.IEnabledElement,
    operationData: LabelmapToolOperationDataAny
  ) => unknown;

  /** Interpolate the labelmaps */
  public interpolate: (
    enabledElement: Types.IEnabledElement,
    operationData: LabelmapToolOperationDataAny
  ) => unknown;

  /**
   * Over-written by the strategy composition.
   */
  public setValue: (operationData: InitializedOperationData, data) => void;

  /**
   * Over-written by the strategy composition.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public createIsInThreshold: (operationData: InitializedOperationData) => any;

  public calculateCursorGeometry: (
    enabledElement: Types.IEnabledElement,
    operationData: InitializedOperationData
  ) => void;
}
/**
 * Adds a list method to the set of defined methods.
 */
function addListMethod(name: string, createInitialized?: string) {
  const listName = `_${name}`;
  return (brushStrategy, func) => {
    brushStrategy[listName] ||= [];
    brushStrategy[listName].push(func);
    brushStrategy[name] ||= createInitialized
      ? (enabledElement, operationData, ...args) => {
          const initializedData = brushStrategy[createInitialized](
            enabledElement,
            operationData,
            name
          );
          if (!initializedData) return;
          let returnValue;
          brushStrategy[listName].forEach((func) => {
            const value = func.call(brushStrategy, initializedData, ...args);
            returnValue ||= value;
          });
          return returnValue;
        }
      : (operationData, ...args) => {
          brushStrategy[listName].forEach((func) =>
            func.call(brushStrategy, operationData, ...args)
          );
        };
  };
}

/**
 * Adds a singleton method, throwing an exception if it is already defined
 */
function addSingletonMethod(name: string, isInitialized = true) {
  return (brushStrategy, func) => {
    if (brushStrategy[name]) {
      throw new Error(`The singleton method ${name} already exists`);
    }
    brushStrategy[name] = isInitialized
      ? func
      : (enabledElement, operationData, ...args) => {
          // Store the enabled element in the operation data so we can use single
          // argument calls
          operationData.enabledElement = enabledElement;
          return func.call(brushStrategy, operationData, ...args);
        };
  };
}
