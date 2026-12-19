import { vec3 } from 'gl-matrix';
import {
  utilities,
  type Types,
  type PlanarViewport,
} from '@cornerstonejs/core';
import type { InitializedOperationData } from '../BrushStrategy';
import type BoundsIJK from '../../../../types/BoundsIJK';
import StrategyCallbacks from '../../../../enums/StrategyCallbacks';
import getViewportICamera from '../../../../utilities/getViewportICamera';

/**
 * The centres of a whole stroke filled in one call, in IJK: the stroke of a
 * stroke with an overwrite policy, which holds the mouse down point
 * and every drag point. An eager stroke fills one segment of two points per
 * call and gives none.
 */
function getWholeStrokeCentersIJK(
  operationData: InitializedOperationData
): Types.Point3[] {
  const { strokePointsWorld, imageData } = operationData;

  if (!strokePointsWorld || strokePointsWorld.length <= 2) {
    return [];
  }

  return strokePointsWorld.map((point) =>
    utilities.transformWorldToIndex(imageData, point)
  );
}

/** The grey value of a voxel: its value, or the length of a colour. */
function getGray(value: number | Types.RGB): number {
  return Array.isArray(value) ? vec3.len(value) : value;
}

/**
 * Initializes the threshold values for the dynamic threshold.
 * If the threshold is undefined/null, the threshold will be set
 * by looking at the area centered on the centerIJK, with a delta radius,
 * and taking the range of those pixel values.
 * If the threshold is already set, then the range will be extended by just the
 * center voxel at centerIJK.
 *
 * A stroke that needs to resolve an overwrite policy uses all its centers.
 * The radius and center are expressed in the grid of the intensity source.
 */
export default {
  [StrategyCallbacks.Initialize]: (operationData: InitializedOperationData) => {
    const {
      operationName,
      imageData,
      imageVoxelManager,
      configuration,
      segmentIndex,
      viewport,
    } = operationData;
    if (
      !configuration?.threshold?.isDynamic ||
      !imageVoxelManager ||
      !imageData ||
      !segmentIndex ||
      !operationData.centerWorld
    )
      return;
    const strokeCentersIJK = getWholeStrokeCentersIJK(operationData);
    const centerIJK =
      strokeCentersIJK[1] ??
      utilities.transformWorldToIndex(imageData, operationData.centerWorld);
    if (
      operationName === StrategyCallbacks.RejectPreview ||
      operationName === StrategyCallbacks.OnInteractionEnd
    ) {
      return;
    }

    const boundsIJK = imageData
      .getDimensions()
      .map((size) => [0, size - 1]) as BoundsIJK;
    const { range: oldThreshold, dynamicRadius = 0 } = configuration.threshold;
    const useDelta = oldThreshold ? 0 : dynamicRadius;
    const { viewPlaneNormal } = getViewportICamera(viewport);

    if (!viewPlaneNormal) {
      return;
    }

    const nestedBounds = boundsIJK.map((ijk, idx) => {
      const [min, max] = ijk;
      return [
        Math.max(min, centerIJK[idx] - useDelta),
        Math.min(max, centerIJK[idx] + useDelta),
      ];
    }) as BoundsIJK;
    const axes = imageData.getDirection();
    const fixed = [0, 1, 2].find((axis) => {
      const base = axis * 3;
      return (
        Math.abs(
          axes[base] * viewPlaneNormal[0] +
            axes[base + 1] * viewPlaneNormal[1] +
            axes[base + 2] * viewPlaneNormal[2]
        ) > 0.8
      );
    });
    if (fixed !== undefined)
      nestedBounds[fixed] = [centerIJK[fixed], centerIJK[fixed]];
    if (nestedBounds.some(([a, b], i) => a > b || a < 0 || b > boundsIJK[i][1]))
      return;
    const threshold = oldThreshold || [Infinity, -Infinity];
    // TODO - threshold on all three values separately
    const useDeltaSqr = useDelta * useDelta;
    const callback = ({ value, pointIJK }) => {
      const distance = vec3.sqrDist(centerIJK, pointIJK);
      if (distance > useDeltaSqr) {
        return;
      }
      const gray = getGray(value);
      if (!Number.isFinite(gray)) return;
      threshold[0] = Math.min(gray, threshold[0]);
      threshold[1] = Math.max(gray, threshold[1]);
    };
    imageVoxelManager.forEach(callback, { boundsIJK: nestedBounds });

    strokeCentersIJK.slice(2).forEach((strokeCenterIJK) => {
      if (
        strokeCenterIJK.some(
          (value, axis) =>
            value < boundsIJK[axis][0] || value > boundsIJK[axis][1]
        )
      ) {
        return;
      }

      const gray = getGray(imageVoxelManager.getAtIJKPoint(strokeCenterIJK));
      if (!Number.isFinite(gray)) return;
      threshold[0] = Math.min(gray, threshold[0]);
      threshold[1] = Math.max(gray, threshold[1]);
    });

    configuration.threshold.range = threshold;
  },
  // Setup a clear threshold value on mouse/touch down
  [StrategyCallbacks.OnInteractionStart]: (
    operationData: InitializedOperationData
  ) => {
    const { configuration } = operationData;

    if (!configuration?.threshold?.isDynamic) {
      return;
    }

    configuration.threshold.range = null;
  },
  /**
   * It computes the inner circle radius in canvas coordinates and stores it
   * This is used to show the user the area that is used to compute the threshold.
   */
  [StrategyCallbacks.ComputeInnerCircleRadius]: (
    operationData: InitializedOperationData
  ) => {
    const { configuration, viewport } = operationData;

    const thresholdConfig = configuration?.threshold;

    if (!thresholdConfig) {
      return;
    }

    const { dynamicRadius = 0, isDynamic } = thresholdConfig;

    if (!isDynamic) {
      thresholdConfig.dynamicRadiusInCanvas = 0;
      return;
    }

    if (dynamicRadius === 0) {
      return;
    }

    const imageData = (viewport as PlanarViewport).getImageData();

    if (!imageData) {
      return;
    }

    const { spacing } = imageData;
    const centerCanvas = [
      viewport.element.clientWidth / 2,
      viewport.element.clientHeight / 2,
    ] as Types.Point2;
    const radiusInWorld = dynamicRadius * spacing[0];
    const centerCursorInWorld = viewport.canvasToWorld(centerCanvas);

    const offSetCenterInWorld = centerCursorInWorld.map(
      (coord) => coord + radiusInWorld
    ) as Types.Point3;

    const offSetCenterCanvas = viewport.worldToCanvas(offSetCenterInWorld);
    const dynamicRadiusInCanvas = Math.abs(
      centerCanvas[0] - offSetCenterCanvas[0]
    );

    if (!thresholdConfig.dynamicRadiusInCanvas) {
      thresholdConfig.dynamicRadiusInCanvas = 0;
    }

    // Add a couple of pixels to the radius to make it more obvious what is
    // included.
    thresholdConfig.dynamicRadiusInCanvas = 3 + dynamicRadiusInCanvas;
  },
};
