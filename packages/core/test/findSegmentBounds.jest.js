import { findSegmentBounds } from '../src/utilities/findSegmentBounds';

const rows = [
  '1100003', //
  '0002000',
  '1000202',
  '0000000',
  '0044440',
];
const dimensions = [7, 5, 1];
const boundsOf = (segments, factor = 1, Labels = Uint8Array) =>
  Object.fromEntries(
    Array.from(
      findSegmentBounds(
        Labels.from(rows.join(''), (label) => factor * label),
        dimensions,
        segments
      ),
      ([label, [x, y]]) => [label, [x, y]]
    )
  );

it('gives the first and the last column and row of each segment', () => {
  const bounds = {
    1: [
      [0, 1],
      [0, 2],
    ],
    2: [
      [3, 6],
      [1, 2],
    ],
    3: [
      [6, 6],
      [0, 0],
    ],
    4: [
      [2, 5],
      [4, 4],
    ],
  };
  expect(boundsOf([1, 2, 3, 4])).toEqual(bounds);
  // One segment takes a way of its own.
  for (const segment of [1, 2, 3, 4])
    expect(boundsOf([segment])).toEqual({ [segment]: bounds[segment] });
});

it('leaves out a segment without a pixel, and labels nobody asked for', () => {
  expect(boundsOf([5])).toEqual({});
  expect(Object.keys(boundsOf([5, 3]))).toEqual(['3']);
  expect(boundsOf([])).toEqual({});
});

it('finds the background and labels that need more than 8 bits', () => {
  expect(boundsOf([0])).toEqual({
    0: [
      [0, 6],
      [0, 4],
    ],
  });
  expect(boundsOf([3 * 65537, 1], 65537, Uint32Array)).toEqual({
    [3 * 65537]: [
      [6, 6],
      [0, 0],
    ],
  });
  expect(boundsOf([600, 400], 200, Uint16Array)).toEqual({
    400: [
      [3, 6],
      [1, 2],
    ],
    600: [
      [6, 6],
      [0, 0],
    ],
  });
});

it('agrees with a voxel scan across rows, slices, empty planes and offset views', () => {
  const width = 11,
    height = 7,
    depth = 5;
  const pixels = new Uint16Array(width * height * depth + 2)
    .fill(65535)
    .subarray(1, -1);
  pixels.fill(0);
  pixels[width * height - 1] = pixels[2 * width * height] = 3;
  pixels[width * height * 4 + 5] = 301;
  pixels[pixels.length - 1] = 301;
  const dims = [width, height, depth];
  const labels = [301, 3, 0, 65535];
  const together = findSegmentBounds(pixels, dims, labels);
  for (const label of labels) {
    const coords = [];
    pixels.forEach((v, i) => {
      if (v === label)
        coords.push([
          i % width,
          Math.floor(i / width) % height,
          Math.floor(i / (width * height)),
        ]);
    });
    const expected = coords.length
      ? dims.map((_, axis) => {
          const indices = coords.map((p) => p[axis]);
          return [Math.min(...indices), Math.max(...indices)];
        })
      : undefined;
    expect(together.get(label)).toEqual(expected);
    expect(findSegmentBounds(pixels, dims, [label, label]).get(label)).toEqual(
      expected
    );
  }
  expect(findSegmentBounds(pixels, [width, height], [301]).size).toBe(0);
  expect(findSegmentBounds(pixels, [0, 0], labels).size).toBe(0);
});
