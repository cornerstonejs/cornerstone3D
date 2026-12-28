import type vtkProp from '@kitware/vtk.js/Rendering/Core/Prop';
import type vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import type vtkPolyData from '@kitware/vtk.js/Common/DataModel/PolyData';
import type { Point2, Point3 } from '../../../types';

/**
 * How far, in millimetres, a point of a line may stand behind the plane of
 * the slice and still be drawn, so that a line that lies in the plane is
 * drawn as on the GPU.
 */
const BEHIND_SLICE_TOLERANCE = 1e-3;

/** The plane of the slice on display, with its normal toward the viewer. */
export type PlanarCpuSlicePlane = {
  point: Point3;
  normal: Point3;
};

/**
 * The poly data of a prop that the CPU path draws: a vtk.js actor whose
 * mapper gives poly data made of lines only, also of no line at all, such as
 * the cut of a surface by a slice that misses it. Any other prop, a surface
 * made of faces among them, is not drawn on the CPU.
 *
 * @param prop - A prop of the renderer of a planar viewport.
 * @returns The poly data of the lines, or undefined for a prop that the CPU
 *   does not draw.
 */
function getCpuLineData(prop: vtkProp): vtkPolyData | undefined {
  if (!prop?.isA?.('vtkActor')) {
    return;
  }

  const data = (prop as vtkActor).getMapper?.()?.getInputData?.() as
    | vtkPolyData
    | undefined;

  if (
    !data?.isA?.('vtkPolyData') ||
    data.getPolys().getNumberOfCells() ||
    data.getStrips().getNumberOfCells() ||
    data.getVerts().getNumberOfCells()
  ) {
    return;
  }

  return data;
}

/**
 * Whether the CPU path draws a prop of the renderer of a planar viewport: a
 * prop made of lines (`getCpuLineData`).
 *
 * @param prop - A prop of the renderer.
 */
function isCpuDrawnProp(prop: vtkProp): boolean {
  return !!getCpuLineData(prop);
}

/**
 * The map from world points to canvas pixels as six numbers: the canvas
 * point of a world point p is [a0 + a1 x + a2 y + a3 z, b0 + ...]. The view
 * of a planar viewport is a parallel projection, so the map is affine and
 * four points of it give it.
 */
function getAffineToCanvas(
  toCanvas: (point: Point3) => Point2,
  [x, y, z]: Point3
): number[] {
  const origin = toCanvas([x, y, z]);
  const alongX = toCanvas([x + 1, y, z]);
  const alongY = toCanvas([x, y + 1, z]);
  const alongZ = toCanvas([x, y, z + 1]);
  const row = (axis: 0 | 1) => {
    const ax = alongX[axis] - origin[axis];
    const ay = alongY[axis] - origin[axis];
    const az = alongZ[axis] - origin[axis];

    return [origin[axis] - ax * x - ay * y - az * z, ax, ay, az];
  };

  return [...row(0), ...row(1)];
}

/**
 * Draws on the 2D canvas of a planar viewport the props of its renderer that
 * the CPU path draws (`isCpuDrawnProp`), as the GPU draws them: each line in
 * world coordinates, moved by the matrix of its actor, in the colour, the
 * opacity and the line width (in pixels of the canvas) of its property. A
 * hidden prop is not drawn. The parts of a line behind the slice are not
 * drawn: the slice hides them on the GPU where it covers them.
 *
 * @param context - The 2D context of the canvas.
 * @param props - The props of the renderer, without the actors of the
 *   display sets of the viewport.
 * @param toCanvas - The map from a world point to canvas pixels.
 * @param plane - The plane of the slice on display.
 */
function drawCpuPropLines(
  context: CanvasRenderingContext2D,
  props: vtkProp[],
  toCanvas: (point: Point3) => Point2,
  plane: PlanarCpuSlicePlane
): void {
  const shown = props.filter(
    (prop) => prop.getVisibility() && getCpuLineData(prop)?.getNumberOfLines()
  );

  if (!shown.length) {
    return;
  }

  const [a0, a1, a2, a3, b0, b1, b2, b3] = getAffineToCanvas(
    toCanvas,
    plane.point
  );
  const [nx, ny, nz] = plane.normal;
  const sliceHeight =
    nx * plane.point[0] + ny * plane.point[1] + nz * plane.point[2];

  context.save();

  try {
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.lineJoin = 'round';
    context.lineCap = 'round';

    for (const prop of shown) {
      const actor = prop as vtkActor;
      const data = getCpuLineData(actor);
      const property = actor.getProperty();
      const [red, green, blue] = property.getColor();
      const matrix = actor.getMatrix();
      const moved = !actor.getIsIdentity();
      const points = data.getPoints().getData();
      const cells = data.getLines().getData();
      const world: Point3 = [0, 0, 0];
      let previous: { x: number; y: number; h: number; on: boolean };

      const pointAt = (id: number) => {
        const i = id * 3;
        let x = points[i];
        let y = points[i + 1];
        let z = points[i + 2];

        if (moved) {
          world[0] = matrix[0] * x + matrix[1] * y + matrix[2] * z + matrix[3];
          world[1] = matrix[4] * x + matrix[5] * y + matrix[6] * z + matrix[7];
          world[2] =
            matrix[8] * x + matrix[9] * y + matrix[10] * z + matrix[11];
          [x, y, z] = world;
        }

        const h = nx * x + ny * y + nz * z - sliceHeight;

        return {
          x: a0 + a1 * x + a2 * y + a3 * z,
          y: b0 + b1 * x + b2 * y + b3 * z,
          h,
          on: h >= -BEHIND_SLICE_TOLERANCE,
        };
      };

      context.globalAlpha = property.getOpacity();
      context.strokeStyle = `rgb(${Math.round(red * 255)}, ${Math.round(
        green * 255
      )}, ${Math.round(blue * 255)})`;
      context.lineWidth = property.getLineWidth();
      context.beginPath();

      for (let offset = 0; offset < cells.length; ) {
        const count = cells[offset];

        previous = undefined;

        for (let k = 1; k <= count; k++) {
          const point = pointAt(cells[offset + k]);

          if (!previous) {
            if (point.on) {
              context.moveTo(point.x, point.y);
            }
          } else if (previous.on && point.on) {
            context.lineTo(point.x, point.y);
          } else if (previous.on !== point.on) {
            // The line crosses the plane behind which nothing is drawn.
            const t =
              (previous.h + BEHIND_SLICE_TOLERANCE) / (previous.h - point.h);
            const x = previous.x + t * (point.x - previous.x);
            const y = previous.y + t * (point.y - previous.y);

            if (previous.on) {
              context.lineTo(x, y);
            } else {
              context.moveTo(x, y);
              context.lineTo(point.x, point.y);
            }
          }

          previous = point;
        }

        offset += count + 1;
      }

      context.stroke();
    }
  } finally {
    context.restore();
  }
}

export { drawCpuPropLines, isCpuDrawnProp };
