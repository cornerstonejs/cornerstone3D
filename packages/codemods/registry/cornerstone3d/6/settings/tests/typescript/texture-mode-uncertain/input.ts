import { init, setSliceFirst, Types } from '@cornerstonejs/core';
const defaultOptions = { rendering: { planar: { sliceFirst: false, textureMode: 'auto' } } };
init(defaultOptions);
const later = setSliceFirst;
other.init({ rendering: {planar: {sliceFirst: true}} });
function load(viewport: Types.IViewport, setSliceFirst) {
  setSliceFirst(true);
  viewport.setDisplaySets({displaySetId, options:{sliceFirst: true, ...more}});
  app.setDisplaySets({displaySetId, options:{sliceFirst: true}});
}
