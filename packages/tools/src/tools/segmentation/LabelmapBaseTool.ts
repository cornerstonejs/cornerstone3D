import { segmentColor as getSegmentColor } from '../../display/colors';
import { getEnabledElement, utilities as csUtils } from '@cornerstonejs/core';
import type { Types } from '@cornerstonejs/core';

import { BaseTool } from '../base';
import {
  advanceMask,
  prepareMask,
  type Prompts,
} from '../../display/maskPreview';
import type { LabelmapDraft } from '../../display/draft';
import { sparseMarks } from '../../utilities/segmentation/editRegions';
import {
  volumeEdit,
  type EditMarks,
} from '../../utilities/segmentation/labelmapWrite';
import { matchesStroke, strokeTarget } from './labelmapContourStroke';
import { getSegmentsOnLabelmap } from '../../stateManagement/segmentation/labelmapModel';
import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import { getActiveSegmentation } from '../../stateManagement/segmentation/getActiveSegmentation';
import { getLockedSegmentIndices } from '../../stateManagement/segmentation/segmentLocking';

import { getSegmentation } from '../../stateManagement/segmentation/getSegmentation';
import { resolveLabelmapGrid } from '../../stateManagement/segmentation/labelmapModel/labelmapGrid';
import { getIrregularLabelmapFrames } from '../../stateManagement/segmentation/labelmapModel/labelmapImageIdMapping';
import { getActiveSegmentIndex } from '../../stateManagement/segmentation/getActiveSegmentIndex';
import { StrategyCallbacks } from '../../enums';
import { runEdit } from '../../display/runEdit';
import { getPreview } from '../../display/interactions';
import { getLabelmapReferenceVolume } from '../../utilities/segmentation/getReferenceVolumeForSegmentation';
import { check } from '../../display/evaluation';
import {
  editEntry,
  getEntry,
  rejectChange,
} from '../../stateManagement/records';
import * as LabelmapMemo from '../../utilities/segmentation/createLabelmapMemo';
import { allRecords } from '../../stateManagement/annotation/annotationIndex';
import { removeAnnotation } from '../../stateManagement/annotation/annotationState';
import { filterAnnotationsForDisplay } from '../../utilities/planar';
import { iterateContourFillVoxels } from './strategies/utils/contourVoxelSlab';
import type { LabelmapToolOperationData } from '../../types/LabelmapToolOperationData';
import { resolveLabelmapForSegment } from '../../stateManagement/segmentation/helpers/labelmapSegmentationState';
import getViewportICamera from '../../utilities/getViewportICamera';
import type { Annotations } from '../../types';
const { asUnitNormal } = csUtils.voxelSlab;

/**
 * A type for preview data/information, used to setup previews on hover, or
 * maintain the preview information.
 */
export type PreviewData = {
  /**
   *  The preview data returned from the strategy
   */
  preview: { draft?: LabelmapDraft; modified?: boolean };
  /** A timer id to allow cancelling the timer */
  timer?: number;
  /** The start time for the timer, to allow showing preview after a given length of time */
  timerStart: number;
  /**
   * The starting point where the use clicked down on, used to cancel preview
   * on drag, but preserve it if the user moves the mouse tiny amounts accidentally.
   */
  startPoint: Types.Point2;
  element: HTMLDivElement;
  /**
   * Record if this is a drag preview, that is, a preview which is being extended
   * by the user dragging to view more area.
   */
  isDrag: boolean;
};

type EditDataReturnType =
  | {
      volumeId: string;
      referencedVolumeId?: string;
      segmentsLocked: number[];
    }
  | {
      imageId: string;
      referencedVolumeId?: string;
      segmentsLocked: number[];
      override?: {
        voxelManager:
          | Types.IVoxelManager<number>
          | Types.IVoxelManager<Types.RGB>;
        imageData: vtkImageData;
      };
    }
  | null;

type ModifiedLabelmapToolOperationData = Omit<
  LabelmapToolOperationData,
  'voxelManager' | 'override'
> & {
  voxelManager?: Types.IVoxelManager<number> | Types.IVoxelManager<Types.RGB>;
  override?: {
    voxelManager: Types.IVoxelManager<number> | Types.IVoxelManager<Types.RGB>;
    imageData: vtkImageData;
  };
};

/**
 * Labelmap tool containing shared functionality for labelmap tools.
 */
export default class LabelmapBaseTool extends BaseTool {
  protected _editData: EditDataReturnType;

  protected centerSegmentIndexInfo: {
    segmentIndex: number;
    hasSegmentIndex: boolean;
  };

  protected _hoverData?: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    brushCursor: any;
    segmentationId: string;
    segmentIndex: number;
    segmentColor: [number, number, number, number];
    viewportsToRender: Types.IViewport[];
    centerCanvas?: Array<number>;
    viewport: Types.IViewport;
  };

  // Timer and cursor belong to the tool. Draft contents belong to the read.
  private pointerPreview?: PreviewData;

  protected memoMap: WeakMap<
    Types.IVoxelManager<number>,
    LabelmapMemo.LabelmapMemo
  >;
  protected memo: LabelmapMemo.LabelmapMemo;

  constructor(toolProps, defaultToolProps) {
    super(toolProps, defaultToolProps);
    this.memoMap = new WeakMap();
    this.centerSegmentIndexInfo = {
      segmentIndex: null,
      hasSegmentIndex: false,
    };
  }

  protected get _previewData() {
    return (this.pointerPreview ??= {
      preview: null,
      element: null,
      timerStart: 0,
      timer: null,
      startPoint: [NaN, NaN],
      isDrag: false,
    });
  }

  protected _setPreview(results) {
    this._previewData.preview = results?.modified ? results : null;
  }

  /**
   * Creates a labelmap memo instance, which stores the changes made to the
   * labelmap rather than the initial state.
   */
  public createMemo(segmentationId: string, segmentationVoxelManager) {
    const voxelManagerId = segmentationVoxelManager;

    if (
      this.memo &&
      this.memo.segmentationVoxelManager === segmentationVoxelManager
    ) {
      return this.memo;
    }

    let memo = this.memoMap.get(voxelManagerId);

    if (!memo) {
      memo = LabelmapMemo.createLabelmapMemo(
        segmentationId,
        segmentationVoxelManager
      );
      this.memoMap.set(voxelManagerId, memo);
    } else {
      // If the memo was previously committed, we need a fresh one
      if (memo.redoVoxelManager || ('committed' in memo && memo.committed)) {
        memo = LabelmapMemo.createLabelmapMemo(
          segmentationId,
          segmentationVoxelManager
        );
        this.memoMap.set(voxelManagerId, memo);
      }
    }

    this.memo = memo;
    return memo;
  }

  /** Preflight on pointer down only. Hover and cursor probes stay silent. */
  protected getPaintTarget(viewport: Types.IViewport) {
    const active = this.getActiveSegmentationData(viewport);
    const target = active && {
      segmentationId: active.segmentationId,
      segmentIndex: active.segmentIndex,
    };
    const decision = check(viewport, 'paint', target);
    if ('reason' in decision) {
      rejectChange(decision.reason, target, viewport);
      return;
    }
    return target;
  }

  protected createEditData(element: HTMLDivElement): EditDataReturnType {
    const { viewport } = getEnabledElement(element);
    const active = getActiveSegmentation(viewport);
    if (!active) return;
    const { segmentationId } = active;
    const segmentsLocked = getLockedSegmentIndices(segmentationId);
    const activeSegmentIndex = getActiveSegmentIndex(segmentationId);
    const layer =
      activeSegmentIndex &&
      resolveLabelmapForSegment(active, activeSegmentIndex);
    const grid = layer && resolveLabelmapGrid(active, layer, viewport);
    if (!grid) return;
    // A frame of a volume over irregular images reads its own image. The
    // reconstruction would sample a neighboring image near a gap.
    const framed = !grid.volume && getIrregularLabelmapFrames(layer);
    const referencedVolumeId =
      this.configuration.threshold?.volumeId ??
      (framed
        ? undefined
        : (getLabelmapReferenceVolume(viewport, active, layer)?.volumeId ??
          grid.volume?.referencedVolumeId));
    return grid.volume
      ? { volumeId: grid.volume.volumeId, referencedVolumeId, segmentsLocked }
      : { imageId: grid.imageId, referencedVolumeId, segmentsLocked };
  }

  protected createHoverData(element, centerCanvas?) {
    const enabledElement = getEnabledElement(element);
    const { viewport } = enabledElement;

    const camera = getViewportICamera(viewport);
    const { viewPlaneNormal, viewUp } = camera;

    if (!viewPlaneNormal || !viewUp) {
      return;
    }

    const viewportsToRender = [viewport];

    const activeSegmentationData = this.getActiveSegmentationData(viewport);

    if (!activeSegmentationData) {
      return;
    }

    const { segmentIndex, segmentationId, segmentColor } =
      activeSegmentationData;

    // Center of circle in canvas Coordinates
    const brushCursor = {
      metadata: {
        viewPlaneNormal: <Types.Point3>[...viewPlaneNormal],
        viewUp: <Types.Point3>[...viewUp],
        FrameOfReferenceUID: viewport.getFrameOfReferenceUID(),
        referencedImageId: '',
        toolName: this.getToolName(),
        segmentColor,
      },
      data: {},
    };

    return {
      brushCursor,
      centerCanvas,
      segmentIndex,
      viewport,
      segmentationId,
      segmentColor,
      viewportsToRender,
    };
  }

  protected getActiveSegmentationData(viewport) {
    const viewportId = viewport.id;
    const activeRepresentation = getActiveSegmentation(viewport);

    if (!activeRepresentation) {
      return;
    }

    const { segmentationId } = activeRepresentation;
    const segmentIndex = getActiveSegmentIndex(segmentationId);

    if (!segmentIndex) {
      return;
    }

    const segmentColor = getSegmentColor(
      viewport,
      segmentationId,
      segmentIndex
    );

    return {
      segmentIndex,
      segmentationId,
      segmentColor,
    };
  }

  protected getOperationData(
    element?,
    silent = false
  ): ModifiedLabelmapToolOperationData | undefined {
    const editData = this._editData || this.createEditData(element);
    const hoverData = this._hoverData || this.createHoverData(element);

    if (!editData || !hoverData) {
      return;
    }

    const { segmentIndex, segmentationId, brushCursor } = hoverData;
    const { data, metadata = {} } = brushCursor || {};
    const { viewPlaneNormal, viewUp } = metadata;
    const points = data?.editPoints || data?.handles?.points;

    const configColor =
      this.configuration.preview?.previewColors?.[segmentIndex];
    const { viewport } = getEnabledElement(element) || {};

    if (!viewport || !segmentIndex || !segmentationId) {
      return;
    }

    const segmentColor = getSegmentColor(
      viewport,
      segmentationId,
      segmentIndex
    );

    if (!configColor && !segmentColor) {
      return;
    }

    const target = { segmentationId, segmentIndex };
    if (segmentIndex > 0) {
      const decision = check(viewport, 'paint', target);
      if ('reason' in decision) {
        if (!silent) rejectChange(decision.reason, target, viewport);
        return;
      }
    }
    // A pending mask is shared by eligible panes, but a normal brush always
    // commits its own stroke independently of that pending work.
    const previewEnabled = !!this.configuration.preview?.enabled;
    let previewColor = null;
    if (previewEnabled) {
      previewColor = configColor || lightenColor(...segmentColor);
    }

    const operationData = {
      ...editData,
      points,
      segmentIndex,
      viewPlaneNormal,
      previewOnHover: false,
      toolGroupId: this.toolGroupId,
      segmentationId,
      viewUp,
      centerSegmentIndexInfo: this.centerSegmentIndexInfo,
      activeStrategy: this.configuration.activeStrategy,
      configuration: this.configuration,
      // Provide the preview information so that data can be used directly
      previewColor,
      previewEnabled,
      createMemo: this.createMemo.bind(this),
      hoverData: this._hoverData,
    };
    return operationData;
  }

  /** @internal Group the mask and the cursor move in one action. */
  public advanceMask = advanceMask;

  /** @internal The AI add-on supplies the input and a sparse foreground.
   * It never takes ownership of the brush cursor or the labelmap buffer. */
  public prepareMask(
    viewport: Types.IViewport,
    prompts?: Prompts,
    retry?: () => void
  ) {
    return prepareMask(
      viewport,
      () => this.addPreview(viewport.element),
      prompts,
      retry
    );
  }

  /** Keep a decoder or worker result on the segment where it started. */
  public runPreview<T>(
    viewport: Types.IViewport,
    compute: (signal: AbortSignal) => Promise<T>,
    apply: (result: T) => void,
    promptTarget?: { segmentationId: string; segmentIndex: number }
  ): Promise<boolean> {
    if (promptTarget)
      return runEdit(viewport, promptTarget, 'paint', compute, apply);
    const segmentationId = getActiveSegmentation(viewport)?.segmentationId;
    const segmentIndex =
      segmentationId && getActiveSegmentIndex(segmentationId);
    if (!segmentIndex) return Promise.resolve(false);
    return runEdit(
      viewport,
      { segmentationId, segmentIndex },
      'paint',
      compute,
      apply,
      () =>
        getActiveSegmentation(viewport)?.segmentationId === segmentationId &&
        getActiveSegmentIndex(segmentationId) === segmentIndex
    );
  }

  /**
   * Adds a preview that can be filled with data.
   */
  public addPreview(
    element = this._previewData.element,
    options?: { acceptReject: boolean }
  ) {
    const { _previewData } = this;
    const acceptReject = options?.acceptReject;
    if (acceptReject === true) {
      this.acceptPreview(element);
    } else if (acceptReject === false) {
      this.rejectPreview(element);
    }
    const enabledElement = getEnabledElement(element);
    const operationData = this.getOperationData(element);

    if (!enabledElement || !operationData) {
      return;
    }

    const results = this.applyActiveStrategyCallback(
      enabledElement,
      operationData,
      StrategyCallbacks.AddPreview
    );
    _previewData.isDrag = true;
    // If the results are modified, we store it as preview data
    if (results?.modified) {
      _previewData.preview = results;
      _previewData.element = element;
    }
    return results;
  }

  /**
   * Reject the selected segmentation's preview in this phase. Undo reopens
   * a published result. Stored mask pixels stay unchanged.
   */
  public rejectPreview(element = this._previewData.element) {
    if (!element) return false;
    const viewport = getEnabledElement(element)?.viewport;
    if (!viewport) return false;
    const rejected = getPreview(viewport)?.reject() ?? false;
    this._previewData.preview = null;
    this._previewData.isDrag = false;
    return rejected;
  }

  public acceptPreview(element = this._previewData.element) {
    if (!element) return false;
    const viewport = getEnabledElement(element)?.viewport;
    if (!viewport) return false;
    const accepted = getPreview(viewport)?.accept() ?? false;
    if (accepted || !getPreview(viewport)) {
      this._previewData.preview = null;
      this._previewData.isDrag = false;
    }
    return accepted;
  }

  public static viewportContoursToLabelmap(
    viewport: Types.IViewport,
    options?: {
      removeContours?: boolean;
      annotationFilter?: (annotations: Annotations) => Annotations;
      strokeStartPoint?: Types.Point3;
    }
  ) {
    const removeContours = options?.removeContours ?? true;
    const target = strokeTarget(viewport);
    if (!target) return false;
    const { segmentationId, segmentIndex } = target;
    const candidates = filterAnnotationsForDisplay(
      viewport,
      allRecords().filter(
        (item) =>
          item.data.contour?.polyline?.length >= 3 &&
          (getEntry({ annotationUID: item.annotationUID }) ||
            matchesStroke(item, viewport))
      )
    );
    const selected = options?.annotationFilter?.(candidates) ?? candidates;
    const viewAnnotations = candidates.filter((item) =>
      selected.includes(item)
    );
    if (!viewAnnotations.length) return false;

    // A consuming fill must be allowed to remove all of its sources.
    for (const { annotationUID } of viewAnnotations) {
      if (!removeContours || !getEntry({ annotationUID })) continue;
      const result = check(viewport, 'delete', { annotationUID });
      if ('reason' in result)
        return rejectChange(result.reason, { annotationUID }, viewport);
    }

    const mask = getSegmentation(segmentationId);
    const layer = resolveLabelmapForSegment(mask, segmentIndex);
    if (!layer) return false;
    const resolved = resolveLabelmapGrid(mask, layer, viewport);
    // As the brush does: this pane cannot establish the destination frame.
    if (!resolved) return rejectChange('representation', target, viewport);
    const { imageData, voxelManager: pixels } = resolved;
    const volume = {
      dimensions: imageData.getDimensions(),
      direction: imageData.getDirection(),
      spacing: imageData.getSpacing(),
      origin: imageData.getOrigin(),
    };

    // Values in a private layer can differ from public segment indices.
    const editable = new Map<number, boolean>();
    const canPaint = (index: number) => {
      if (!index) return true;
      if (!editable.has(index)) {
        editable.set(
          index,
          check(viewport, 'paint', { segmentationId, segmentIndex: index })
            .allowed
        );
      }
      return editable.get(index);
    };
    const edit = volumeEdit(target, {
      viewport,
      volume: resolved.volume,
      singleImage: resolved.volume ? undefined : { id: resolved.imageId },
      recordHistory: true,
    });
    if (!edit) return false;
    const { size } = edit.frame;
    const edits: EditMarks[] = [];
    const camera = getViewportICamera(viewport);
    for (const annotation of viewAnnotations) {
      const { polyline } = annotation.data.contour;
      const viewPlaneNormal = asUnitNormal(
        annotation.metadata?.viewPlaneNormal ?? camera.viewPlaneNormal
      );
      const valueAt = (point: Types.Point3) => {
        const ijk = imageData
          .worldToIndex(point)
          .map(Math.round) as Types.Point3;
        if (ijk.some((v, axis) => v < 0 || v >= pixels.dimensions[axis]))
          return 0;
        return pixels.getAtIJKPoint(ijk) ?? 0;
      };
      const start = valueAt(options?.strokeStartPoint ?? polyline[0]);
      const crosses = polyline.some((point) => valueAt(point) !== start);
      // Crossing a border extends the region the stroke started in.
      // Enclosing a uniform area toggles it.
      const from = layer.labelToSegmentIndex?.[start] ?? start;
      const paint = crosses ? !!start : !start;
      const index = paint && start && canPaint(from) ? from : segmentIndex;
      const region = new Set<number>();
      for (const ijk of iterateContourFillVoxels({
        volume,
        holes: annotation.data.contour.holes?.map((h) => h.polyline),
        polyline,
        viewPlaneNormal,
        imageData,
      })) {
        const at = pixels.toIndex(ijk);
        const previous = pixels.getAtIndex(at);
        if (canPaint(layer.labelToSegmentIndex?.[previous] ?? previous))
          region.add(at);
      }
      const mark = (segment: number, inside: boolean) =>
        edits.push({
          target: editEntry({ segmentationId, segmentIndex: segment }),
          marks: sparseMarks(size, (visit) =>
            region.forEach((at) => visit(at, inside))
          ),
        });
      if (paint) mark(index, true);
      // Clearing an area removes each editable segment of this layer there.
      else
        for (const segment of getSegmentsOnLabelmap(mask, layer.labelmapId))
          if (canPaint(segment)) mark(segment, false);
    }

    const history = csUtils.HistoryMemo.DefaultHistoryMemo;
    history.startGroupRecording();
    try {
      const changed = edits.length > 0 && edit.commit(edits);
      if (changed && removeContours) {
        for (const item of viewAnnotations)
          removeAnnotation(item.annotationUID, { recordHistory: true });
      }
      return changed;
    } finally {
      history.endGroupRecording();
    }
  }
}

function lightenColor(r, g, b, a, factor = 0.4) {
  return [
    Math.round(r + (255 - r) * factor),
    Math.round(g + (255 - g) * factor),
    Math.round(b + (255 - b) * factor),
    a,
  ];
}
