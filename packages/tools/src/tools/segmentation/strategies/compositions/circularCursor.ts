import { vec3 } from 'gl-matrix';

import type { Types } from '@cornerstonejs/core';

import type { InitializedOperationData } from '../BrushStrategy';
import type { SVGDrawingHelper } from '../../../../types';

import StrategyCallbacks from '../../../../enums/StrategyCallbacks';
import { drawCircle as drawCircleSvg } from '../../../../drawingSvg';
import getViewportICamera from '../../../../utilities/getViewportICamera';
import { getCenterAndRadiusInCanvas } from '../../../../utilities/getCenterAndRadiusInCanvas';
import { utilities as cornerstoneUtilities } from '@cornerstonejs/core';

const cs3dLogger = cornerstoneUtilities.logger.toolsLog.getLogger(
  'tools.segmentation.strategies.compositions.circularCursor'
);

export default {
  [StrategyCallbacks.CalculateCursorGeometry]: function (
    enabledElement,
    operationData: InitializedOperationData
  ) {
    if (!operationData) {
      return;
    }
    const { configuration, activeStrategy, hoverData } = operationData;
    const { viewport } = enabledElement;

    const camera = getViewportICamera(viewport);
    const { brushSize } = configuration;

    if (!camera.viewUp || !camera.viewPlaneNormal) {
      return;
    }

    const viewUp = vec3.fromValues(
      camera.viewUp[0],
      camera.viewUp[1],
      camera.viewUp[2]
    );
    const viewPlaneNormal = vec3.fromValues(
      camera.viewPlaneNormal[0],
      camera.viewPlaneNormal[1],
      camera.viewPlaneNormal[2]
    );
    const viewRight = vec3.create();

    vec3.cross(viewRight, viewUp, viewPlaneNormal);

    const { canvasToWorld } = viewport;
    const { centerCanvas } = hoverData;

    // in the world coordinate system, the brushSize is the radius of the circle
    // in mm
    const centerCursorInWorld: Types.Point3 = canvasToWorld([
      centerCanvas[0],
      centerCanvas[1],
    ]);

    const bottomCursorInWorld = vec3.create();
    const topCursorInWorld = vec3.create();
    const leftCursorInWorld = vec3.create();
    const rightCursorInWorld = vec3.create();

    // Calculate the bottom and top points of the circle in world coordinates
    for (let i = 0; i <= 2; i++) {
      bottomCursorInWorld[i] = centerCursorInWorld[i] - viewUp[i] * brushSize;
      topCursorInWorld[i] = centerCursorInWorld[i] + viewUp[i] * brushSize;
      leftCursorInWorld[i] = centerCursorInWorld[i] - viewRight[i] * brushSize;
      rightCursorInWorld[i] = centerCursorInWorld[i] + viewRight[i] * brushSize;
    }

    if (!hoverData) {
      return;
    }

    const { brushCursor } = hoverData;
    const { data } = brushCursor;

    if (data.handles === undefined) {
      data.handles = {};
    }

    data.handles.points = [
      bottomCursorInWorld,
      topCursorInWorld,
      leftCursorInWorld,
      rightCursorInWorld,
    ];

    const strategy = configuration.strategies[activeStrategy];

    // Note: i don't think this is the best way to implement this
    // but don't think we have a better way to do it for now
    if (typeof strategy?.computeInnerCircleRadius === 'function') {
      strategy.computeInnerCircleRadius({
        configuration,
        viewport,
      });
    }

    data.invalidated = false;
  },
  [StrategyCallbacks.RenderCursor]: function (
    enabledElement,
    operationData: InitializedOperationData,
    svgDrawingHelper: SVGDrawingHelper
  ) {
    if (!operationData) {
      return;
    }

    const { configuration, hoverData } = operationData;
    const { viewport } = enabledElement;
    const { brushCursor } = hoverData;

    const toolMetadata = brushCursor.metadata;
    if (!toolMetadata) {
      return;
    }

    const annotationUID = toolMetadata.brushCursorUID || 'brushCursor';

    const data = brushCursor.data;
    const color = `rgb(${toolMetadata.segmentColor?.slice(0, 3) || [0, 0, 0]})`;

    // If rendering engine has been destroyed while rendering
    if (!viewport.getRenderingEngine()) {
      cs3dLogger.warn('Rendering Engine has been destroyed');
      return;
    }

    const points = data.handles?.points || [];
    // getCenterAndRadiusInCanvas needs all four points (bottom, top, left, right)
    const currentCircle =
      points.length >= 4
        ? getCenterAndRadiusInCanvas(points.slice(0, 4), viewport)
        : undefined;

    if (currentCircle) {
      drawCircleSvg(
        svgDrawingHelper,
        annotationUID,
        'current-circle',
        currentCircle.center,
        currentCircle.radius,
        {
          color,
          lineWidth: 2,
          strokeOpacity: 1,
          lineDash:
            this.centerSegmentIndexInfo.segmentIndex === 0 ? [1, 2] : null,
        },
        'brush-cursor'
      );
    }

    const { dynamicRadiusInCanvas } = configuration?.threshold || {
      dynamicRadiusInCanvas: 0,
    };

    if (dynamicRadiusInCanvas && currentCircle) {
      const circleUID1 = 'dynamic-radius';
      drawCircleSvg(
        svgDrawingHelper,
        annotationUID,
        circleUID1,
        currentCircle.center,
        dynamicRadiusInCanvas,
        {
          color,
        },
        'brush-cursor'
      );
    }
  },
};
