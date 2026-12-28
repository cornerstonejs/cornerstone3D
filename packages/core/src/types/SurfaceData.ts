import type Point3 from './Point3';

type PublicSurfaceData = SurfaceData;

interface SurfaceData {
  id: string;
  /** XYZ triples. Oblique conversions preserve double precision. */
  points: number[] | Float32Array | Float64Array;
  /** VTK cells with a vertex count before the indices of each cell. */
  polys: number[] | Uint32Array;
  frameOfReferenceUID: string;
  color?: Point3;
  segmentIndex?: number;
}

export type { PublicSurfaceData, SurfaceData };
