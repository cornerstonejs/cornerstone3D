import vtkDataArray from '@kitware/vtk.js/Common/Core/DataArray';
import vtkImageData from '@kitware/vtk.js/Common/DataModel/ImageData';
import vtkImageMarchingSquares from '@kitware/vtk.js/Filters/General/ImageMarchingSquares';
import { findContoursFromReducedSet } from '../src/utilities/contours/contourFinder';
import { processContourHoles } from '../src/utilities/contours/detectContourHoles';
import { getDeduplicatedVTKPolyDataPoints } from '../src/utilities/contours/getDeduplicatedVTKPolyDataPoints';

/** Lines around a segment, from a filter that walks over the whole slice. */
function traceSlice(
  { dimensions, scalarData, origin, spacing, direction },
  segmentIndex
) {
  const [columns, rows] = dimensions;
  const image = vtkImageData.newInstance();
  // An empty border around the slice closes the outlines at its edge.
  image.setDimensions([columns + 2, rows + 2, 1]);
  image.setOrigin(
    origin.map(
      (value, axis) =>
        value - spacing[0] * direction[axis] - spacing[1] * direction[axis + 3]
    )
  );
  image.setSpacing(spacing);
  image.setDirection(direction);
  const values = new Uint8Array((columns + 2) * (rows + 2));
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < columns; i++)
      if (scalarData[j * columns + i] === segmentIndex)
        values[(j + 1) * (columns + 2) + i + 1] = 1;
  image
    .getPointData()
    .setScalars(vtkDataArray.newInstance({ numberOfComponents: 1, values }));
  const filter = vtkImageMarchingSquares.newInstance({
    slice: 0,
    slicingMode: 2,
  });
  filter.setInputData(image);
  filter.setContourValues([0.5]);
  return filter.getOutputData();
}

/**
 * What the compute worker gives for the contours of a labelmap, in the plainest
 * way: a walk over every pixel of every slice, for each segment. The worker
 * leaves out the pixels around a segment, and must still give the same points
 * in the same order, to the last digit.
 */
export function traceWholeSlices({ planes, indices }) {
  return indices.map((segmentIndex) => ({
    segment: { segmentIndex },
    sliceContours: planes.flatMap((plane, sliceIndex) => {
      const polyData = getDeduplicatedVTKPolyDataPoints(
        traceSlice(plane, segmentIndex)
      );
      if (!polyData.points.length) return [];
      const contours = processContourHoles(
        findContoursFromReducedSet(polyData.lines),
        polyData.points
      );
      return [{ contours, sliceIndex, polyData }];
    }),
  }));
}
