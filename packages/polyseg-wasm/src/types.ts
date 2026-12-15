/** Emscripten module options, including overrides for custom asset hosting. */
export type PolySegOptions = {
  updateProgress?: (progress: number) => void;
  locateFile?: (file: string, prefix: string) => string;
  wasmBinary?: ArrayBuffer | Uint8Array;
  onAbort?: (reason: unknown) => void;
  [option: string]: unknown;
};

export type PolyData = {
  /** Flat XYZ triples. */
  points: Float32Array;
  /** VTK cells, each given as a count followed by point indices. */
  polys: Uint32Array;
};

export type Labelmap = {
  data: Uint8Array;
  dimensions: Int32Array;
  spacing: Float32Array;
  direction: Float32Array;
  origin: Float32Array;
};

type Values = ArrayLike<number>;
type FromContours<T> = (points: Values, pointsPerContour: Values) => T;

// The original six-argument ABI requires the grid arguments even though
// the native converters choose their own output geometry.
type Rasterize = (
  points: Values,
  polys: Values,
  dimensions: Values,
  spacing: Values,
  direction: Values,
  origin: Values
) => Labelmap;

export type PolySegModule = {
  /** Replace the progress handler between synchronous conversions. */
  updateProgress?: (progress: number) => void;
  convertContourRoiToSurface: FromContours<PolyData>;
  convertContourRoiToRibbon: FromContours<PolyData>;
  convertContourRoiToLabelmap: FromContours<Labelmap>;
  convertSurfaceToLabelmap: Rasterize;
  convertRibbonToLabelmap: Rasterize;
  /** The native module returns undefined fields when no isosurface exists. */
  convertLabelmapToSurface(
    data: Values,
    dimensions: Values,
    spacing: Values,
    direction: Values,
    origin: Values,
    isoValues: Values
  ): PolyData | { points: undefined; polys: undefined };
};
