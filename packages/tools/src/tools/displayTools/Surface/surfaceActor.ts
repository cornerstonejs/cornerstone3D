import type { Types } from '@cornerstonejs/core';
import vtkMapper from '@kitware/vtk.js/Rendering/Core/Mapper';
import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import vtkPolyData from '@kitware/vtk.js/Common/DataModel/PolyData';
import vtkCellArray from '@kitware/vtk.js/Common/Core/CellArray';
import { surfaceCut } from './surfaceCut';

type ActorData = {
  surface: Types.ISurface;
  full: boolean;
  points?: ArrayLike<number>;
  cells?: ArrayLike<number>;
  length?: number;
  pointCount?: number;
};
const data = new WeakMap<vtkActor, ActorData>();

export function createSurfaceActor(): vtkActor {
  const actor = vtkActor.newInstance();
  actor.setMapper(vtkMapper.newInstance({}));
  actor.getProperty().setLineWidth(2);
  return actor;
}

export function setSurface(
  actor: vtkActor,
  surface: Types.ISurface,
  full: boolean
) {
  const previous = data.get(actor);
  if (previous?.full === full) previous.surface = surface;
  else data.set(actor, { surface, full });
  actor.setVisibility(surface.visible);
  const [r, g, b] = surface.color;
  actor.getProperty().setColor(r / 255, g / 255, b / 255);
}

/** A clipped strip of a filled mesh can be subpixel even at the widest
 * part of a sphere. Draw the physical lines of intersection instead.
 * Returns whether what the actor draws changed. */
export function updateSurfacePlane(
  actor: vtkActor,
  origin: Types.Point3,
  normal: Types.Point3
): boolean {
  const model = data.get(actor);
  const { surface, full } = model;
  const wasVisible = actor.getVisibility();
  if (!full && (!origin || !normal)) {
    actor.setVisibility(false);
    return wasVisible;
  }
  actor.setVisibility(surface.visible);
  if (!surface.visible) return wasVisible;
  const cut = full ? undefined : surfaceCut(surface, origin, normal);
  const points = cut?.points ?? surface.points;
  const cells = cut?.lines ?? surface.polys;
  if (
    model.points === points &&
    model.cells === cells &&
    model.pointCount === points.length &&
    model.length === cells.length
  )
    return !wasVisible;
  const polyData = vtkPolyData.newInstance();
  polyData.getPoints().setData(cut?.points ?? Float32Array.from(points), 3);
  const connectivity = vtkCellArray.newInstance({
    values: Uint32Array.from(cells),
  });
  if (cut) polyData.setLines(connectivity);
  else polyData.setPolys(connectivity);
  // A tiny shift toward the camera prevents z fighting with the source image.
  // The viewport uses parallel projection. The polyline remains on its plane.
  if (cut)
    actor.setPosition(normal[0] * 0.001, normal[1] * 0.001, normal[2] * 0.001);
  else actor.setPosition(0, 0, 0);
  actor.getMapper().setInputData(polyData);
  Object.assign(model, {
    points,
    cells,
    pointCount: points.length,
    length: cells.length,
  });
  return true;
}
