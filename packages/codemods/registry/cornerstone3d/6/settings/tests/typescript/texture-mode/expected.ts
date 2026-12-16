import { init, Types, type PlanarMountOptions } from '@cornerstonejs/core';
import * as core from '@cornerstonejs/core';
init({rendering: {planar: {textureMode: 'auto'}}});
core.setTextureMode('3d');
core.setTextureMode((on()) === false ? '3d' : 'auto');
export async function mount(viewport: Types.IViewport, displaySetId: string) {
  const options: PlanarMountOptions = {textureMode: 'auto'};
  await viewport.setDisplaySets({displaySetId, options:{textureMode: '3d'}});
  await viewport.addDisplaySet(displaySetId, {textureMode: 'auto'});
  return options;
}
