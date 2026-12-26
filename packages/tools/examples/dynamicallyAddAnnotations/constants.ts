export const ACQUISITION_VIEWPORT_ID = 'viewport-acquisition';
export const AXIAL_VIEWPORT_ID = 'viewport-axial';

export const typeToIdMap = {
  acquisition: ACQUISITION_VIEWPORT_ID,
  axial: AXIAL_VIEWPORT_ID,
} as const;

export const typeToStartIdMap = {
  canvas: 'canvas-start',
  image: 'image-start',
} as const;

export const typeToEndIdMap = {
  canvas: 'canvas-end',
  image: 'image-end',
} as const;
