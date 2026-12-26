/** Planar views show the intersection by default. A 3D view always shows the surface. */
export type SurfaceStyle = {
  renderFullSurface?: boolean;
};

export type SurfaceStateStyles = SurfaceStyle;

export type SurfaceSegmentationData = {
  geometryIds: Map<number, string>;
};
