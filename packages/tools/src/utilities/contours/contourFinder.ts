type Line = { a: number; b: number };
type FoundContour = {
  type: 'CLOSED_PLANAR' | 'OPEN_PLANAR';
  contourPoints: number[];
};

/**
 * Join directed line segments into contours. Follow each outline in a loop:
 * the outline of a radiograph has more points than the call stack has room for.
 */
export function findContours(lines: Line[]): FoundContour[] {
  const byStart = new Map<number, number[]>();
  // Take the lines that share a start in their given order, from the end.
  for (let i = lines.length - 1; i >= 0; i--) {
    const starts = byStart.get(lines[i].a);
    if (starts) starts.push(i);
    else byStart.set(lines[i].a, [i]);
  }
  const used = new Uint8Array(lines.length);
  const next = (point: number) => {
    const starts = byStart.get(point);
    while (starts?.length) {
      const index = starts.pop();
      if (used[index]) continue;
      used[index] = 1;
      return lines[index];
    }
  };

  const contours: FoundContour[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const { a, b } = lines[i];
    const contourPoints = [a, b];
    let type: FoundContour['type'] = 'OPEN_PLANAR';
    for (let line = next(b); line; line = next(line.b)) {
      contourPoints.push(line.b);
      if (line.b === a) {
        type = 'CLOSED_PLANAR';
        break;
      }
    }
    contours.push({ type, contourPoints });
  }
  return contours.reverse();
}

export function findContoursFromReducedSet(lines: Line[]) {
  return findContours(lines);
}

export default {
  findContours,
  findContoursFromReducedSet,
};
