import { describe, it, expect } from '@jest/globals';
import vtkActor from '@kitware/vtk.js/Rendering/Core/Actor';
import vtkMapper from '@kitware/vtk.js/Rendering/Core/Mapper';
import vtkPolyData from '@kitware/vtk.js/Common/DataModel/PolyData';
import vtkCellArray from '@kitware/vtk.js/Common/Core/CellArray';
import vtkVolume from '@kitware/vtk.js/Rendering/Core/Volume';
import {
  drawCpuPropLines,
  isCpuDrawnProp,
} from '../src/RenderingEngine/Viewports/Planar/planarCpuPropLines';

/** The slice on display: the plane z = 0, seen from +z. */
const PLANE = { point: [0, 0, 0], normal: [0, 0, 1] };

/** World to canvas pixels: 2 pixels per millimetre, y down, origin at 10, 20. */
const toCanvas = ([x, y]) => [10 + 2 * x, 20 - 2 * y];

/**
 * An actor of poly data: points, and cells as a vtk.js cell array of `kind`
 * ('lines' or 'polys'), drawn in red, 2 pixels wide.
 */
function createActor(points, cells, kind = 'lines') {
  const polyData = vtkPolyData.newInstance();
  const actor = vtkActor.newInstance();
  const mapper = vtkMapper.newInstance();

  polyData.getPoints().setData(Float32Array.from(points), 3);
  const cellArray = vtkCellArray.newInstance({
    values: Uint32Array.from(cells),
  });
  if (kind === 'lines') polyData.setLines(cellArray);
  else polyData.setPolys(cellArray);
  mapper.setInputData(polyData);
  actor.setMapper(mapper);
  actor.getProperty().setColor(1, 0, 0);
  actor.getProperty().setLineWidth(2);

  return actor;
}

/** A square of 4 mm on the slice, as one closed polyline. */
function square(z = 0) {
  return createActor([0, 0, z, 4, 0, z, 4, 4, z, 0, 4, z], [5, 0, 1, 2, 3, 0]);
}

function newContext() {
  return document.createElement('canvas').getContext('2d');
}

/** The strokes of the context: style, width, opacity and path of each. */
function strokesOf(context) {
  const strokes = [];
  let style = {};

  for (const event of context.__getEvents()) {
    if (['strokeStyle', 'lineWidth', 'globalAlpha'].includes(event.type)) {
      style = { ...style, [event.type]: event.props.value };
    }
    if (event.type === 'stroke') {
      strokes.push({
        ...style,
        path: event.props.path
          .filter(({ type }) => type === 'moveTo' || type === 'lineTo')
          .map(({ type, props }) => [type, props.x, props.y]),
      });
    }
  }

  return strokes;
}

describe('the lines of the props of the renderer, drawn on the CPU canvas', () => {
  it('draws a prop made of lines at the canvas points of its world points, in the colour, the line width and the opacity of its property', () => {
    const context = newContext();
    const actor = square();

    actor.getProperty().setOpacity(0.5);
    drawCpuPropLines(context, [actor], toCanvas, PLANE);

    expect(strokesOf(context)).toEqual([
      {
        strokeStyle: '#ff0000',
        lineWidth: 2,
        globalAlpha: 0.5,
        path: [
          ['moveTo', 10, 20],
          ['lineTo', 18, 20],
          ['lineTo', 18, 12],
          ['lineTo', 10, 12],
          ['lineTo', 10, 20],
        ],
      },
    ]);
  });

  it('draws nothing of a hidden prop, of a prop made of faces, of a volume or of a cut with no line', () => {
    const context = newContext();
    const hidden = square();
    const faces = createActor(
      [0, 0, 0, 4, 0, 0, 4, 4, 0],
      [3, 0, 1, 2],
      'polys'
    );
    const empty = createActor([], []);

    hidden.setVisibility(false);
    drawCpuPropLines(
      context,
      [hidden, faces, vtkVolume.newInstance(), empty],
      toCanvas,
      PLANE
    );

    expect(strokesOf(context)).toEqual([]);
  });

  it('counts as drawn on the CPU a prop made of lines, also of none, and not a prop made of faces or a volume', () => {
    expect(isCpuDrawnProp(square())).toBe(true);
    expect(isCpuDrawnProp(createActor([], []))).toBe(true);
    expect(
      isCpuDrawnProp(
        createActor([0, 0, 0, 4, 0, 0, 4, 4, 0], [3, 0, 1, 2], 'polys')
      )
    ).toBe(false);
    expect(isCpuDrawnProp(vtkVolume.newInstance())).toBe(false);
    expect(isCpuDrawnProp(vtkActor.newInstance())).toBe(false);
  });

  it('moves the points by the matrix of the actor, as the GPU does', () => {
    const context = newContext();
    const actor = square();

    actor.setPosition(1, -2, 0.001);
    drawCpuPropLines(context, [actor], toCanvas, PLANE);

    expect(strokesOf(context)[0].path[0]).toEqual(['moveTo', 12, 24]);
    expect(strokesOf(context)[0].path[2]).toEqual(['lineTo', 20, 16]);
  });

  it('draws the part of a line in front of the slice and on it, and not the part behind it, which the slice hides on the GPU', () => {
    const context = newContext();
    // From 2 mm in front of the slice to 2 mm behind it, and back in front.
    const actor = createActor([0, 0, 2, 4, 0, -2, 8, 0, 2], [3, 0, 1, 2]);

    drawCpuPropLines(context, [actor], toCanvas, PLANE);

    const [{ path }] = strokesOf(context);

    expect(path.map(([type]) => type)).toEqual([
      'moveTo',
      'lineTo',
      'moveTo',
      'lineTo',
    ]);
    expect(path[0]).toEqual(['moveTo', 10, 20]);
    expect(path[1][1]).toBeCloseTo(14.002, 3);
    expect(path[2][1]).toBeCloseTo(21.998, 3);
    expect(path[3]).toEqual(['lineTo', 26, 20]);
  });

  it('draws nothing of a prop that stands wholly behind the slice', () => {
    const context = newContext();

    drawCpuPropLines(context, [square(-1)], toCanvas, PLANE);

    expect(strokesOf(context)[0].path).toEqual([]);
  });

  it('leaves the transform, the style and the opacity of the context as they were', () => {
    const context = newContext();

    context.setTransform(2, 0, 0, 2, 5, 5);
    context.globalAlpha = 0.25;
    context.strokeStyle = '#00ff00';
    drawCpuPropLines(context, [square()], toCanvas, PLANE);

    expect(Array.from(context.getTransform().toFloat64Array())).toEqual([
      2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1, 0, 5, 5, 0, 1,
    ]);
    expect(context.globalAlpha).toBe(0.25);
    expect(context.strokeStyle).toBe('#00ff00');
  });
});
