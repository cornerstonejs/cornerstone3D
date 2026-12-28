/**
 * Brush fills over the shared voxel slab iterator.
 *
 * Each builder here describes a brush shape - circle/ellipse, sphere,
 * rectangle - as a `VoxelSlabShape` from `csUtils.voxelSlab`, and the fill
 * enumerates the voxels of that shape with `iterateVoxelsInShape`. The shapes,
 * the iterator, the slab thickness rules and the area semantics of a thick-slab
 * fill are documented in
 * `docs/docs/concepts/cornerstone-tools/segmentation/planar-fill-iteration.md`.
 * The membership rule that a brush shares with the area annotation tools is
 * documented in
 * `docs/docs/concepts/cornerstone-tools/annotation/voxel-statistics.md`.
 *
 * This file holds no shape geometry. It adds only the wrapping that a brush
 * needs and an annotation does not:
 *
 * - the volume geometry, read from the `vtkImageData` that a brush strategy
 *   carries as `segmentationImageData`;
 * - the in-plane axes, from the camera's `viewUp` and the normal, or from the
 *   corners of a rectangle;
 * - the stroke centres, resampled so that consecutive shapes overlap;
 * - the thickness, taken from the view slab because a brush records none of
 *   its own;
 * - the index bounds, through the `getShapeIndexBounds` that the annotation
 *   side also uses;
 * - the iteration, in the callback shape that `VoxelManager.forEach` uses.
 */
import { vec3 } from 'gl-matrix';
import { iterateShapeRuns } from '@cornerstonejs/core/utilities/voxelSlab/iterateVoxelsInShape';
import type { Types } from '@cornerstonejs/core';
import { utilities as csUtils } from '@cornerstonejs/core';
import type vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';

import type { LabelmapDraft } from '../../../../display/draft';
import { getShapeIndexBounds } from '../../../../utilities/sampleAreaAnnotationVoxels';

/**
 * Diagnostics for a brush fill. Call `brushFillLog.setLevel('debug')` to see
 * the depth spread of the voxels that a fill writes.
 */
export const brushFillLog: csUtils.logger.Logger =
  csUtils.logger.toolsLog.getLogger('segmentation', 'brushVoxelSlab');

export const debugBrushFill = () => (brushFillLog.getLevel?.() ?? 5) <= 1;

const {
  createEllipseShape,
  createRectangleShape,
  createUnionShape,
  getSlabEpsilon,
  getSlabHalfWidth,
  getVoxelThicknessAlongNormal,
  isSlabDepthLowInclusive,
  iterateVoxelsInShape,
  resolveReferencePlaneThickness,
  signedDistanceToPlane,
} = csUtils.voxelSlab;

type SlabDepthCoverage = csUtils.voxelSlab.SlabDepthCoverage;

type VoxelSlabShape = csUtils.voxelSlab.VoxelSlabShape;

/** The volume geometry the iterator reads, as a labelmap's image data gives it. */
type BrushVolume = {
  dimensions: Types.Point3;
  direction: Types.Mat3;
  spacing: Types.Point3;
  origin: Types.Point3;
};

/**
 * A brush fill, ready to hand to {@link forEachBrushFillVoxel}.
 *
 * Attached to `InitializedOperationData.brushVoxelSlabFill` by the initialize
 * callback of a brush strategy, and consumed by the `regionFill` composition.
 */
export interface BrushVoxelSlabFill {
  volume: BrushVolume;
  /** The view plane anchor, in world coordinates. */
  planePoint: Types.Point3;
  /** The unit view plane normal. */
  viewPlaneNormal: Types.Point3;
  /**
   * The slab thickness along the normal, in mm, before the coverage rule is
   * applied.
   */
  thicknessWorld: number;
  /**
   * Which voxels along the normal the fill writes. A flat brush takes
   * `'centerInside'`, so consecutive fills tile and a brush stroke on one
   * plane writes one layer. A shape that carries its own depth takes
   * `'overlapping'`, because its own runs already bound the depth.
   */
  depthCoverage: SlabDepthCoverage;
  /** Inclusive index bounds the iteration is confined to. */
  bounds: Types.BoundsIJK;
  /** The brush shape's exact in-plane runs. */
  shape: VoxelSlabShape;
}

/** The geometry an `InitializedOperationData` carries as `segmentationImageData`. */
function volumeFromImageData(imageData: vtkImageData): BrushVolume {
  return {
    dimensions: imageData.getDimensions() as Types.Point3,
    direction: imageData.getDirection() as Types.Mat3,
    spacing: imageData.getSpacing() as Types.Point3,
    origin: imageData.getOrigin() as Types.Point3,
  };
}

/** The viewport's in-plane x axis, from the view up and the normal. */
function getViewRight(
  viewUp: Types.Point3,
  viewPlaneNormal: Types.Point3
): Types.Point3 {
  const right = vec3.cross(
    vec3.create(),
    viewUp as vec3,
    viewPlaneNormal as vec3
  );
  return vec3.normalize(right, right) as unknown as Types.Point3;
}

/**
 * The centres of a brush stroke, resampled so consecutive discs overlap.
 *
 * The pointer reports a handful of positions per stroke, and a fast drag leaves
 * them further apart than the brush is wide, which makes the union of discs a
 * dotted line. A sample every `stepWorld` fills the gaps; half the smaller
 * radius guarantees an overlap.
 */
function densifyStrokeCenters(
  centers: Types.Point3[],
  stepWorld: number
): Types.Point3[] {
  if (centers.length <= 1 || !(stepWorld > 0)) {
    return centers;
  }

  const dense: Types.Point3[] = [centers[0]];

  for (let index = 1; index < centers.length; index++) {
    const from = centers[index - 1];
    const to = centers[index];
    const delta = [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
    const length = Math.hypot(delta[0], delta[1], delta[2]);
    const steps = Math.max(1, Math.ceil(length / stepWorld));

    for (let step = 1; step <= steps; step++) {
      const t = step / steps;
      dense.push([
        from[0] + delta[0] * t,
        from[1] + delta[1] * t,
        from[2] + delta[2] * t,
      ] as Types.Point3);
    }
  }

  return dense;
}

/**
 * Assembles a fill from one shape per stroke centre.
 *
 * Everything except the shape is identical for all three brushes, and the
 * order is the order that `sampleAreaAnnotationVoxels` uses: resolve the
 * thickness, let a shape with depth of its own override it, then bound the
 * index space with that same thickness. Bounds computed from a different
 * thickness than the iterator uses drop the outermost layer.
 *
 * @returns null when the brush covers nothing, which tells `regionFill` to fall
 * back to the bounding-box walk rather than paint an empty region.
 */
function buildBrushFill({
  segmentationImageData,
  planePoint,
  viewPlaneNormal,
  centersWorld,
  boundsMargin,
  viewThicknessWorld,
  createShape,
}: {
  segmentationImageData: vtkImageData;
  planePoint: Types.Point3;
  viewPlaneNormal: Types.Point3;
  centersWorld: Types.Point3[];
  boundsMargin: number;
  /** The **full** depth the view shows, in mm. Not the half thickness. */
  viewThicknessWorld?: number;
  createShape: (args: {
    volume: BrushVolume;
    planePoint: Types.Point3;
    viewPlaneNormal: Types.Point3;
    centerWorld: Types.Point3;
  }) => VoxelSlabShape | null;
}): BrushVoxelSlabFill | null {
  if (!centersWorld.length) {
    return null;
  }

  const volume = volumeFromImageData(segmentationImageData);
  const voxelThickness = getVoxelThicknessAlongNormal(volume, viewPlaneNormal);

  const shapes = centersWorld
    .map((centerWorld) =>
      createShape({ volume, planePoint, viewPlaneNormal, centerWorld })
    )
    .filter(Boolean) as VoxelSlabShape[];

  // A degenerate brush - a preview with fewer than two points, or a rectangle
  // dragged to zero width - reaches the shape factories, which reject it.
  if (!shapes.length) {
    return null;
  }

  const shape = createUnionShape(shapes);

  // A shape that carries its own depth - a sphere - bounds the depth with its
  // own runs, so the slab only has to reach every voxel the shape touches. A
  // flat brush takes its depth from the view, and writes one layer per plane.
  const requiredThickness = shape.getRequiredThickness();
  const carriesOwnDepth = requiredThickness > 0;
  const depthCoverage: SlabDepthCoverage = carriesOwnDepth
    ? 'overlapping'
    : 'centerInside';
  const thicknessWorld = resolveReferencePlaneThickness(
    carriesOwnDepth ? requiredThickness : viewThicknessWorld,
    voxelThickness
  );

  // A flat stroke on one mask slice picks its depth in grid order, even if
  // the view is reversed. Leave the cursor, in-plane footprint, and camera
  // alone. An oblique plane or a thicker fill still uses the slab iterator.
  if (!carriesOwnDepth && thicknessWorld <= voxelThickness) {
    const axis = csUtils.getExactSliceAxis(
      { ...volume, imageData: segmentationImageData },
      viewPlaneNormal
    );
    if (axis !== undefined) {
      const ijk = csUtils.transformWorldToIndexContinuous(
        segmentationImageData,
        planePoint
      );
      ijk[axis] = Math.round(ijk[axis]);
      planePoint = csUtils.transformIndexToWorld(
        segmentationImageData,
        ijk
      ) as Types.Point3;
    }
  }

  return {
    volume,
    planePoint,
    viewPlaneNormal,
    thicknessWorld,
    depthCoverage,
    bounds: getShapeIndexBounds(
      centersWorld,
      volume,
      segmentationImageData,
      viewPlaneNormal,
      getSlabHalfWidth(thicknessWorld, voxelThickness, depthCoverage),
      boundsMargin
    ),
    shape,
  };
}

/**
 * A circle or ellipse brush: a flat disc in the view plane, per stroke centre.
 *
 * Flat, not an ellipsoid. An ellipsoid tapers to zero thickness at its rim, so
 * on an oblique plane it leaves holes there. The flat disc keeps the full slab
 * thickness out to the edge, and stays watertight.
 *
 * @param operationData.viewThicknessWorld - The **full** depth the view shows,
 * in mm. Omit, or pass 0, to paint a single oblique layer.
 */
export function createCircleBrushFill(operationData: {
  segmentationImageData: vtkImageData;
  viewUp: Types.Point3;
  viewPlaneNormal: Types.Point3;
  centerWorld: Types.Point3;
  xRadius: number;
  yRadius: number;
  strokeCentersWorld?: Types.Point3[];
  viewThicknessWorld?: number;
}): BrushVoxelSlabFill | null {
  const {
    segmentationImageData,
    viewUp,
    viewPlaneNormal,
    centerWorld,
    xRadius,
    yRadius,
    viewThicknessWorld,
  } = operationData;

  if (!(xRadius > 0) || !(yRadius > 0)) {
    return null;
  }

  const viewRight = getViewRight(viewUp, viewPlaneNormal);
  const centers = operationData.strokeCentersWorld?.length
    ? operationData.strokeCentersWorld
    : [centerWorld];

  return buildBrushFill({
    segmentationImageData,
    // Every disc is projected onto this one plane, so a stroke paints one
    // oblique layer however far the pointer travelled.
    planePoint: centerWorld,
    viewPlaneNormal,
    centersWorld: densifyStrokeCenters(centers, Math.min(xRadius, yRadius) / 2),
    boundsMargin: Math.max(xRadius, yRadius),
    viewThicknessWorld,
    createShape: ({ volume, planePoint, centerWorld: center }) =>
      createEllipseShape({
        volume,
        planePoint,
        viewPlaneNormal,
        centerWorld: center,
        majorAxis: viewRight,
        majorRadius: xRadius,
        minorRadius: yRadius,
      }),
  });
}

/**
 * A sphere brush: a solid ellipsoid per stroke centre.
 *
 * The two in-plane radii are the ones the cursor is drawn from, so the brush
 * paints what the user sees. They are equal on a square viewport, which makes
 * the shape a sphere.
 *
 * The shape reports the depth it needs, so the view slab thickness never
 * enters. Unlike the circle brush, the centres are not projected onto the
 * plane, so a stroke sweeps a true tube.
 */
export function createSphereBrushFill(operationData: {
  segmentationImageData: vtkImageData;
  viewUp: Types.Point3;
  viewPlaneNormal: Types.Point3;
  centerWorld: Types.Point3;
  xRadius: number;
  yRadius: number;
  strokeCentersWorld?: Types.Point3[];
}): BrushVoxelSlabFill | null {
  const {
    segmentationImageData,
    viewUp,
    viewPlaneNormal,
    centerWorld,
    xRadius,
    yRadius,
  } = operationData;

  if (!(xRadius > 0) || !(yRadius > 0)) {
    return null;
  }

  // The viewport stretches the two in-plane axes, and the caller divides each
  // radius by the aspect ratio to undo that stretch. The normal is not drawn,
  // so it carries no stretch, and the unstretched radius is the larger of the
  // two - `getNormalizedAspectRatio` scales the smaller axis to 1.
  const depthRadius = Math.max(xRadius, yRadius);
  const viewRight = getViewRight(viewUp, viewPlaneNormal);

  const centers = operationData.strokeCentersWorld?.length
    ? operationData.strokeCentersWorld
    : [centerWorld];

  return buildBrushFill({
    segmentationImageData,
    planePoint: centerWorld,
    viewPlaneNormal,
    centersWorld: densifyStrokeCenters(centers, Math.min(xRadius, yRadius) / 2),
    boundsMargin: depthRadius,
    createShape: ({ volume, planePoint, centerWorld: center }) =>
      createEllipseShape({
        volume,
        planePoint,
        viewPlaneNormal,
        centerWorld: center,
        majorAxis: viewRight,
        majorRadius: xRadius,
        minorRadius: yRadius,
        depthRadius,
      }),
  });
}

/**
 * A rectangle brush, from four coplanar corners in winding order.
 *
 * The plane comes from the corners themselves rather than from the camera, so
 * the fill matches the rectangle the user drew even if the camera has since
 * moved. `orderRectangleCorners` supplies the winding, which makes `p0 -> p1`
 * and `p0 -> p3` the two edges and `p0 -> p2` the diagonal.
 */
export function createRectangleBrushFill(operationData: {
  segmentationImageData: vtkImageData;
  cornersWorld: Types.Point3[];
  /** Used only when the corners are degenerate and define no plane. */
  viewPlaneNormal?: Types.Point3;
}): BrushVoxelSlabFill | null {
  const { segmentationImageData, cornersWorld } = operationData;

  if (cornersWorld.length < 4) {
    return null;
  }

  const [p0, p1, , p3] = cornersWorld;

  const majorAxis = vec3.sub(vec3.create(), p1 as vec3, p0 as vec3);
  const minorAxis = vec3.sub(vec3.create(), p3 as vec3, p0 as vec3);
  const majorHalfLength = vec3.length(majorAxis) / 2;
  const minorHalfLength = vec3.length(minorAxis) / 2;

  if (!(majorHalfLength > 0) || !(minorHalfLength > 0)) {
    return null;
  }

  // The rectangle's own normal, which is independent of the viewport. Two
  // parallel edges cross to zero and describe no plane, so fall back to the
  // recorded view normal.
  const normal = vec3.cross(vec3.create(), majorAxis, minorAxis);
  if (!(vec3.squaredLength(normal) > 0)) {
    if (!operationData.viewPlaneNormal) {
      return null;
    }
    vec3.copy(normal, operationData.viewPlaneNormal as vec3);
  }
  vec3.normalize(normal, normal);

  const center = vec3.lerp(
    vec3.create(),
    p0 as vec3,
    cornersWorld[2] as vec3,
    0.5
  ) as unknown as Types.Point3;

  return buildBrushFill({
    segmentationImageData,
    planePoint: center,
    viewPlaneNormal: normal as unknown as Types.Point3,
    centersWorld: [center],
    // The corners enclose the rectangle, but the bounds are taken from the
    // centre, so the half diagonal is how far the shape reaches past it.
    boundsMargin: Math.hypot(majorHalfLength, minorHalfLength),
    createShape: ({ volume, planePoint, viewPlaneNormal, centerWorld }) =>
      createRectangleShape({
        volume,
        planePoint,
        viewPlaneNormal,
        centerWorld,
        majorAxis: majorAxis as unknown as Types.Point3,
        majorHalfLength,
        minorHalfLength,
      }),
  });
}

/**
 * A point test that selects the same voxels as {@link forEachBrushFillVoxel}.
 *
 * `regionFill` paints through the iterator, and the cross-layer erase, the
 * labelmap overlap and the segment index paths each test one point at a time
 * through `VoxelManager.forEach`. The two must agree. When they disagree,
 * another layer loses the labels that the brush never painted, and keeps the
 * labels that a thick-slab fill should have removed.
 *
 * `VoxelManager.forEach` calls the test as `(pointLPS, pointIJK)`, and the
 * non-LPS branches pass a null `pointLPS`, so the test converts the index
 * itself. `imageData.indexToWorld` gives the voxel centre already.
 *
 * @param fill - The fill that `regionFill` paints.
 * @param imageData - The labelmap image data, for the index conversion.
 */
export function createBrushFillPredicate(
  fill: BrushVoxelSlabFill,
  imageData?: vtkImageData
): (pointLPS: Types.Point3 | null, pointIJK?: Types.Point3) => boolean {
  const { planePoint, viewPlaneNormal, shape } = fill;

  // The same interval that `buildIndexSpaceSlab` gives the iterator: the
  // epsilon shifts a half-open interval and narrows an open one.
  const voxelThickness = getVoxelThicknessAlongNormal(
    fill.volume,
    viewPlaneNormal
  );
  const halfWidth = getSlabHalfWidth(
    fill.thicknessWorld,
    voxelThickness,
    fill.depthCoverage
  );
  const epsilon = getSlabEpsilon(voxelThickness);
  const halfOpen = isSlabDepthLowInclusive(fill.depthCoverage);
  const depthLow = halfOpen ? -halfWidth - epsilon : -halfWidth + epsilon;
  const depthHigh = halfWidth - epsilon;

  const scratch: Types.Point3 = [0, 0, 0];

  return (pointLPS: Types.Point3 | null, pointIJK?: Types.Point3): boolean => {
    let world = pointLPS;

    if (!world) {
      if (!pointIJK || !imageData) {
        return false;
      }
      world = imageData.indexToWorld(
        pointIJK as unknown as vec3,
        scratch as unknown as vec3
      ) as unknown as Types.Point3;
    }

    const depth = signedDistanceToPlane(world, planePoint, viewPlaneNormal);
    const withinDepth = halfOpen
      ? depth >= depthLow && depth < depthHigh
      : depth > depthLow && depth < depthHigh;

    return withinDepth && shape.containsPoint(world);
  };
}

/**
 * Records a fill on the operation data, together with the point test and the
 * bounds that every other composition reads.
 *
 * A brush strategy calls this instead of assigning `brushVoxelSlabFill`, so
 * that the fill and `isInObject` never describe two different regions. A null
 * fill leaves the operation data as it is, and the bounding-box walk stands.
 */
export function applyBrushFill(
  operationData: {
    segmentationImageData?: vtkImageData;
    brushVoxelSlabFill?: BrushVoxelSlabFill | null;
    isInObject?: (pointLPS, pointIJK) => boolean;
    isInObjectBoundsIJK?: Types.BoundsIJK;
  },
  fill: BrushVoxelSlabFill | null
): void {
  if (!fill) {
    return;
  }

  operationData.brushVoxelSlabFill = fill;
  operationData.isInObject = createBrushFillPredicate(
    fill,
    operationData.segmentationImageData
  );
  operationData.isInObjectBoundsIJK = fill.bounds;
}

function brushIteration(fill: BrushVoxelSlabFill) {
  return {
    volume: fill.volume,
    planePoint: fill.planePoint,
    viewPlaneNormal: fill.viewPlaneNormal,
    referencePlaneThickness: fill.thicknessWorld,
    depthCoverage: fill.depthCoverage,
    bounds: fill.bounds,
    getShapeRuns: fill.shape.getRuns,
  };
}

/** A plain fill already knows the value to write. It needs no coordinates
 * in world space, depth or read of the old value from the draft. */
export function writeBrushRuns(
  fill: BrushVoxelSlabFill,
  pixels: Types.IVoxelManager<number>,
  value: number,
  draft?: LabelmapDraft
) {
  const [width, height] = pixels.dimensions;
  const strides = [1, width, width * height];
  for (const { slab, outer, row, runMin, runMax } of iterateShapeRuns(
    brushIteration(fill)
  )) {
    const { outerAxis, rowAxis, columnAxis } = slab;
    const offset = outer * strides[outerAxis] + row * strides[rowAxis];
    const step = strides[columnAxis];
    const first = offset + runMin * step;
    const last = offset + runMax * step;
    if (
      columnAxis !== 2 &&
      draft?.view === pixels &&
      draft.writeRun(first, last, step, value)
    )
      continue;
    for (let column = runMin; column <= runMax; column++)
      pixels.setAtIndex(offset + column * step, value);
  }
}

/**
 * Visits every voxel of a brush fill, in the callback shape that
 * `VoxelManager.forEach` uses.
 *
 * The iterator already computes each voxel's world centre, so `pointLPS` costs
 * nothing beyond the copy.
 */
export function forEachBrushFillVoxel(
  fill: BrushVoxelSlabFill,
  voxelManager: Types.IVoxelManager<number>,
  callback: (args: {
    value: number;
    index: number;
    pointIJK: Types.Point3;
    pointLPS: Types.Point3;
  }) => void
): void {
  const iteration = iterateVoxelsInShape(brushIteration(fill));

  // Diagnostics. A fill of one digital plane holds voxels whose depths span
  // less than one voxel thickness.
  const debug = debugBrushFill();
  const depths: number[] = [];
  // Accumulated in the loop. `Math.max(...depths)` throws a RangeError once a
  // thick-slab fill holds enough voxels to overflow the argument stack.
  let minDepth = Infinity;
  let maxDepth = -Infinity;
  let painted = 0;

  for (const { ijk, center } of iteration) {
    if (debug) {
      const depth =
        (center[0] - fill.planePoint[0]) * fill.viewPlaneNormal[0] +
        (center[1] - fill.planePoint[1]) * fill.viewPlaneNormal[1] +
        (center[2] - fill.planePoint[2]) * fill.viewPlaneNormal[2];
      depths.push(depth);
      minDepth = Math.min(minDepth, depth);
      maxDepth = Math.max(maxDepth, depth);
    }
    painted++;

    // ijk and center are reused between iterations, so copy before the
    // callback, which records them in an undo memo.
    const pointIJK: Types.Point3 = [ijk[0], ijk[1], ijk[2]];
    const index = voxelManager.toIndex(pointIJK);

    callback({
      value: voxelManager.getAtIndex(index),
      index,
      pointIJK,
      pointLPS: [center[0], center[1], center[2]],
    });
  }

  if (!debug) {
    return;
  }

  // An empty fill has no depth at all, and the span below would be NaN.
  if (!painted) {
    brushFillLog.debug('brush fill painted=0');
    return;
  }

  const voxelThickness = getVoxelThicknessAlongNormal(
    fill.volume,
    fill.viewPlaneNormal
  );
  // Round to a tenth of a voxel, so that two voxels of one layer count once.
  const layers = new Set(
    depths.map((depth) => Math.round((depth / voxelThickness) * 10) / 10)
  );
  const sorted = [...layers].sort((a, b) => a - b);

  // A single digital plane gives a span below 1. A span at or above 1 means
  // the fill wrote into the neighbouring plane.
  const span = (maxDepth - minDepth) / voxelThickness;
  const halfWidth = getSlabHalfWidth(
    fill.thicknessWorld,
    voxelThickness,
    fill.depthCoverage
  );

  brushFillLog.debug(
    `brush fill painted=${painted} T_v=${voxelThickness.toFixed(4)} ` +
      `coverage=${fill.depthCoverage} ` +
      `halfWidth=${halfWidth.toFixed(4)} ` +
      `halfWidth/T_v=${(halfWidth / voxelThickness).toFixed(4)} ` +
      `depthSpanInVoxels=${span.toFixed(4)} ` +
      `distinctLayers=${sorted.length} ` +
      `${span < 1 ? 'ONE PLANE' : 'MORE THAN ONE PLANE'}`,
    {
      minDepth,
      maxDepth,
      layersInVoxels: sorted.length <= 24 ? sorted : `${sorted.length} values`,
      planePoint: fill.planePoint,
      viewPlaneNormal: fill.viewPlaneNormal,
    }
  );
}
