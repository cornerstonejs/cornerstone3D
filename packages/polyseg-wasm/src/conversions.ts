import type {
  Labelmap,
  NativePolySegModule,
  PolyData,
  PolySegModule,
} from './types.js';

type Values = ArrayLike<number>;

function emptyMesh(): PolyData {
  return { points: new Float32Array(), polys: new Uint32Array() };
}

function emptyMask(): Labelmap {
  return {
    data: new Uint8Array(),
    dimensions: new Int32Array(3),
    origin: new Float32Array(3),
    spacing: new Float32Array([1, 1, 1]),
    direction: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1]),
  };
}

function checkPoints(points: Values) {
  if (points.length % 3) {
    throw new RangeError('Expected XYZ coordinate triples');
  }
  for (let i = 0; i < points.length; i++) {
    const coordinate = points[i];
    if (
      typeof coordinate !== 'number' ||
      !Number.isFinite(Math.fround(coordinate))
    ) {
      throw new RangeError('Invalid point coordinate');
    }
  }
}

function hasContours(points: Values, counts: Values) {
  checkPoints(points);
  let total = 0;
  for (let i = 0; i < counts.length; i++) {
    const count = counts[i];
    if (count === undefined || !Number.isInteger(count) || count <= 0) {
      throw new RangeError('Invalid contour point count');
    }
    total += count;
  }
  if (total * 3 !== points.length) {
    throw new RangeError('Contour point counts must cover all XYZ triples');
  }
  return total > 0;
}

function hasTriangles(points: Values, polys: Values) {
  checkPoints(points);
  if (!points.length && !polys.length) return false;
  if (!polys.length || polys.length % 4) {
    throw new RangeError('Expected triangle cells [3, a, b, c]');
  }
  for (let i = 0; i < polys.length; i++) {
    const id = polys[i];
    if (
      i % 4 === 0
        ? id !== 3
        : id === undefined ||
          !Number.isInteger(id) ||
          id < 0 ||
          id >= points.length / 3
    ) {
      throw new RangeError('Invalid triangle cell or point index');
    }
  }
  return true;
}

// This boundary gives callers typed results even when the native ABI has
// no output. Only an absent label or explicitly empty input is a valid miss.
function mesh({ points, polys }: Partial<PolyData>): PolyData {
  if (!points || !polys) throw new Error('PolySeg could not produce a mesh');
  return { points, polys };
}

function voxelCount(dimensions: Values) {
  let size = 1;
  if (dimensions.length !== 3) return NaN;
  for (let i = 0; i < 3; ++i) {
    const n = dimensions[i];
    if (n === undefined || !Number.isInteger(n) || n < 1) return NaN;
    size *= n;
  }
  return size;
}

function mask({
  data,
  dimensions,
  spacing,
  direction,
  origin,
}: Partial<Labelmap>): Labelmap {
  if (
    !data ||
    !dimensions ||
    !spacing ||
    !direction ||
    !origin ||
    data.length !== voxelCount(dimensions)
  ) {
    throw new Error('PolySeg could not produce a labelmap');
  }
  return { data, dimensions, spacing, direction, origin };
}

function validateGrid(
  data: Values,
  dimensions: Values,
  spacing: Values,
  direction: Values,
  origin: Values
) {
  const count = voxelCount(dimensions);
  if (!Number.isFinite(count) || count > 0x7fffffff || data.length < count) {
    throw new RangeError('Labelmap data must cover the grid dimensions');
  }
  if (
    spacing.length !== 3 ||
    direction.length !== 9 ||
    origin.length !== 3 ||
    Array.from(spacing).some((n) => n <= 0)
  ) {
    throw new RangeError('Invalid labelmap geometry');
  }
  checkPoints(spacing);
  checkPoints(direction);
  checkPoints(origin);
}

export function checkedConversions(module: NativePolySegModule): PolySegModule {
  // Preserve the Emscripten heap views, callbacks and profiling hooks.
  const {
    convertContourRoiToSurface,
    convertContourRoiToRibbon,
    convertContourRoiToLabelmap,
    convertSurfaceToLabelmap,
    convertRibbonToLabelmap,
    convertLabelmapToSurface,
  } = module;
  const conversions: PolySegModule = {
    convertContourRoiToSurface(points, counts) {
      return hasContours(points, counts)
        ? mesh(convertContourRoiToSurface(points, counts))
        : emptyMesh();
    },
    convertContourRoiToRibbon(points, counts) {
      return hasContours(points, counts)
        ? mesh(convertContourRoiToRibbon(points, counts))
        : emptyMesh();
    },
    convertContourRoiToLabelmap(points, counts) {
      return hasContours(points, counts)
        ? mask(convertContourRoiToLabelmap(points, counts))
        : emptyMask();
    },
    convertSurfaceToLabelmap(points, polys, ...grid) {
      return hasTriangles(points, polys)
        ? mask(convertSurfaceToLabelmap(points, polys, ...grid))
        : emptyMask();
    },
    convertRibbonToLabelmap(points, polys, ...grid) {
      return hasTriangles(points, polys)
        ? mask(convertRibbonToLabelmap(points, polys, ...grid))
        : emptyMask();
    },
    convertLabelmapToSurface(
      data,
      dimensions,
      spacing,
      direction,
      origin,
      isoValues
    ) {
      validateGrid(data, dimensions, spacing, direction, origin);
      if (!isoValues.length) return emptyMesh();
      const output = convertLabelmapToSurface(
        data,
        dimensions,
        spacing,
        direction,
        origin,
        isoValues
      );
      return output.points == null && output.polys == null
        ? emptyMesh()
        : mesh(output);
    },
  };
  return Object.assign(module, conversions);
}
