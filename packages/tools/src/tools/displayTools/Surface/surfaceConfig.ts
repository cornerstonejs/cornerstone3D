import type { SurfaceStyle } from '../../../types/SurfaceTypes';

const defaultSurfaceConfig: SurfaceStyle = {
  renderFullSurface: false,
};

function getDefaultSurfaceStyle(): SurfaceStyle {
  return defaultSurfaceConfig;
}

export default getDefaultSurfaceStyle;
