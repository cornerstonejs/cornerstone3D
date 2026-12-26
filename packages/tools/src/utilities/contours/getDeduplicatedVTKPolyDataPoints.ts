/**
 * Iterate through polyData from vtkjs and merge any points that are the same
 * then update merged point references within lines array
 * @param polyData - vtkPolyData
 * @param bypass - bypass the duplicate point removal
 * @returns the updated polyData
 */
export function getDeduplicatedVTKPolyDataPoints(polyData, bypass = false) {
  const points = polyData.getPoints();
  const lines = polyData.getLines();

  // Todo: This is cloning which is not ideal, we should move to use the PointsArrayManager
  // that will get merged soon
  const pointsArray = new Array(points.getNumberOfPoints())
    .fill(0)
    .map((_, i) => points.getPoint(i).slice());

  const linesArray = new Array(lines.getNumberOfCells()).fill(0).map((_, i) => {
    const cell = lines.getCell(i * 3).slice();
    return { a: cell[0], b: cell[1] };
  });

  if (bypass) {
    return { points: pointsArray, lines: linesArray };
  }

  // A negative zero prints as 0, so equal coordinates share a key.
  const newPoints = [];
  const indexByPoint = new Map();
  const merged = pointsArray.map((point) => {
    const key = point.join();
    let index = indexByPoint.get(key);
    if (index === undefined) {
      index = newPoints.push(point) - 1;
      indexByPoint.set(key, index);
    }
    return index;
  });
  for (const line of linesArray) {
    line.a = merged[line.a];
    line.b = merged[line.b];
  }

  const newLines = linesArray.filter((line) => line.a !== line.b);

  return { points: newPoints, lines: newLines };
}

export default { getDeduplicatedVTKPolyDataPoints };
