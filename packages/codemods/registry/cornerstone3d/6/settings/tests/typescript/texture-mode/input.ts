import { init, setSliceFirst as choose, Types, type PlanarMountOptions } from '@cornerstonejs/core';
import * as core from '@cornerstonejs/core';
init({rendering: {planar: {sliceFirst: true}}});
choose(false);
core.setSliceFirst(on());
export async function mount(viewport: Types.IViewport, displaySetId: string) {
  const options: PlanarMountOptions = {sliceFirst: true};
  await viewport.setDisplaySets({displaySetId, options:{sliceFirst: false}});
  await viewport.addDisplaySet(displaySetId, {sliceFirst: true});
  return options;
}
