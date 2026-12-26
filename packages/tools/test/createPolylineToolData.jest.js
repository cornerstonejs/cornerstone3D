import createPolylineToolData from '../src/utilities/contours/interpolation/createPolylineToolData';

const square = [
  [0, 0, 4],
  [9, 0, 4],
  [9, 9, 4],
  [0, 9, 4],
];

/** A contour that the user drew and that has been measured. */
function drawnContour() {
  return {
    annotationUID: 'drawn',
    metadata: { toolName: 'PlanarFreehandContourSegmentationTool' },
    data: {
      contour: { polyline: square, closed: true },
      handles: { points: [square[0]] },
      cachedStats: { 'imageId:4': { area: 449, mean: 424 } },
    },
  };
}

describe('createPolylineToolData', () => {
  it('gives an interpolated contour results of its own', () => {
    const drawn = drawnContour();
    const interpolated = createPolylineToolData(
      square.map(([x, y]) => [x, y, 6]),
      { points: [] },
      drawn,
      []
    );

    expect(interpolated.data.cachedStats).toEqual({});

    // Showing the interpolated contour measures it.
    interpolated.data.cachedStats['imageId:6'] = { area: 313, mean: 624 };
    expect(drawn.data.cachedStats).toEqual({
      'imageId:4': { area: 449, mean: 424 },
    });
  });
});
