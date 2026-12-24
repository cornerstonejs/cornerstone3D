import { segmentColor as getSegmentColor } from '../../display/colors';
import { getEnabledElement } from '@cornerstonejs/core';
import type { Types, PlanarViewport } from '@cornerstonejs/core';

import { BaseTool } from '../base';
import type {
  PublicToolProps,
  ToolProps,
  EventTypes,
  SVGDrawingHelper,
} from '../../types';
import triggerAnnotationRender from '../../utilities/triggerAnnotationRender';
import { getActiveSegmentation } from '../../stateManagement/segmentation/getActiveSegmentation';
import { getSegmentIndexAtWorldPoint } from '../../utilities/segmentation';
import { state } from '../../store/state';
import { drawTextBox as drawTextBoxSvg } from '../../drawingSvg';

/** The place in a pane where the pointer rests. */
type Hover = { viewport: PlanarViewport; canvas: Types.Point2 };

/**
 * Shows the label of the segment under the resting pointer, in the pane of
 * the pointer only. Each draw of that pane looks the segment up again, so the
 * label follows a scroll and an edit.
 */
class SegmentLabelTool extends BaseTool {
  static toolName: string;
  private hoverTimer: ReturnType<typeof setTimeout> | null;
  private hover?: Hover;
  /** Whether the last draw of the pane of the pointer had a label. */
  private isLabelDrawn = false;
  private data;

  constructor(
    toolProps: PublicToolProps & Record<string, unknown> = {
      data: {
        handles: {
          textBox: {
            worldPosition: <Types.Point3>[0, 0, 0],
            worldBoundingBox: {
              topLeft: <Types.Point3>[0, 0, 0],
              topRight: <Types.Point3>[0, 0, 0],
              bottomLeft: <Types.Point3>[0, 0, 0],
              bottomRight: <Types.Point3>[0, 0, 0],
            },
          },
        },
      },
    },
    defaultToolProps: ToolProps = {
      supportedInteractionTypes: ['Mouse'],
      configuration: {
        hoverTimeout: 100,
        searchRadius: 6, // search for border in a 6px radius
        color: null,
        background: null,
      },
    }
  ) {
    super(toolProps, defaultToolProps);
    this.data = toolProps.data ?? {
      handles: {
        textBox: {
          worldPosition: <Types.Point3>[0, 0, 0],
          worldBoundingBox: {
            topLeft: <Types.Point3>[0, 0, 0],
            topRight: <Types.Point3>[0, 0, 0],
            bottomLeft: <Types.Point3>[0, 0, 0],
            bottomRight: <Types.Point3>[0, 0, 0],
          },
        },
      },
    };
    this.hoverTimer = null;
  }

  mouseMoveCallback = (evt: EventTypes.InteractionEventType): boolean => {
    const { element, currentPoints } = evt.detail;

    this._cancelHoverTimer();
    // Registering the same listener again changes nothing.
    element.addEventListener('mouseleave', this._onPointerLeave, {
      once: true,
    });

    this.hoverTimer = setTimeout(() => {
      this.hoverTimer = null;

      const viewport = getEnabledElement(element)?.viewport as PlanarViewport;

      if (viewport && !state.isInteractingWithTool) {
        this._setHover({ viewport, canvas: currentPoints.canvas });
      }
    }, this.configuration.hoverTimeout);

    return true;
  };

  // An enabled or disabled tool gets no pointer moves.
  onSetToolEnabled = (): void => {
    this._forgetPointer();
  };

  onSetToolDisabled = (): void => {
    this._forgetPointer();
  };

  private _onPointerLeave = ({ currentTarget }: MouseEvent): void => {
    this._cancelHoverTimer();

    if (this.hover?.viewport.element === currentTarget) {
      this._setHover(undefined);
    }
  };

  private _cancelHoverTimer(): void {
    clearTimeout(this.hoverTimer);
    this.hoverTimer = null;
  }

  private _forgetPointer(): void {
    this._cancelHoverTimer();
    this._setHover(undefined);
  }

  /**
   * Moves the pointer. The pane that it was in is drawn once more to lose its
   * label, and the pane that it is in is drawn when it has a label to show.
   */
  private _setHover(hover: Hover | undefined): void {
    const previous = this.isLabelDrawn ? this.hover?.viewport : undefined;

    this.hover = hover;
    this.isLabelDrawn = false;

    if (previous) {
      triggerAnnotationRender(previous);
    }
    if (hover && hover.viewport !== previous && this._getHoveredSegment()) {
      triggerAnnotationRender(hover.viewport);
    }
  }

  /** The segment of the active segmentation that is under the pointer now. */
  private _getHoveredSegment():
    | { label: string | undefined; color: Types.Color }
    | undefined {
    const { viewport, canvas } = this.hover;
    const segmentation = getActiveSegmentation(viewport);

    if (!segmentation || !viewport.getImageData()) {
      return;
    }

    const { segmentationId } = segmentation;
    const segmentIndex = getSegmentIndexAtWorldPoint(
      segmentationId,
      viewport.canvasToWorld(canvas),
      { viewport }
    );

    if (!segmentIndex) {
      return;
    }

    return {
      label: segmentation.segments[segmentIndex]?.label,
      color:
        this.configuration.color ??
        getSegmentColor(viewport, segmentationId, segmentIndex),
    };
  }

  renderAnnotation(
    enabledElement: Types.IEnabledElement,
    svgDrawingHelper: SVGDrawingHelper
  ) {
    const { viewport } = enabledElement;

    // The tool group can have other panes, which the pointer is not in.
    if (viewport !== this.hover?.viewport) {
      return;
    }

    const segment = this._getHoveredSegment();

    this.isLabelDrawn = !!segment;

    if (!segment) {
      return;
    }

    const { label, color } = segment;
    const canvasCoordinates = this.hover.canvas;
    const offset = -15;
    const textBoxPosition = [
      canvasCoordinates[0] + offset,
      canvasCoordinates[1] + offset,
    ] as Types.Point2;

    const boundingBox = drawTextBoxSvg(
      svgDrawingHelper,
      'segmentSelectLabelAnnotation',
      'segmentSelectLabelTextBox',
      [label ?? '(unnamed segment)'],
      textBoxPosition,
      {
        color: `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${color[3]})`,
        background: this.configuration.background ?? undefined,
      }
    );

    const left = canvasCoordinates[0];
    const top = canvasCoordinates[1];
    const { width, height } = boundingBox;

    this.data.handles.textBox.worldBoundingBox = {
      topLeft: viewport.canvasToWorld([left, top]),
      topRight: viewport.canvasToWorld([left + width, top]),
      bottomLeft: viewport.canvasToWorld([left, top + height]),
      bottomRight: viewport.canvasToWorld([left + width, top + height]),
    };
  }
}

SegmentLabelTool.toolName = 'SegmentLabelTool';
export default SegmentLabelTool;
