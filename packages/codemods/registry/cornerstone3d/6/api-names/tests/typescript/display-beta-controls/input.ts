import * as cst from '@cornerstonejs/tools';
function setup(viewport, otherViewport, segmentationId) {
  const pane = cst.display.forViewport(viewport);
  const saved = pane.snapshot('effective');
  cst.display.forViewport(otherViewport).set(saved);
  cst.display.forViewport(views.get(id)).set({ collections: {} });
  pane.update({ activeSegmentationId: segmentationId });
  pane.set({ collections: { default: 'view' } });
  pane.snapshot('overrides',);
  pane.list('measurement');
  cst.display.list("measurement");
  if (pane.preview.pending) pane.preview.accept();
  return viewport ? cst.display.forViewport(viewport).preview.reject() : false;
}
function local(display, pane) {
  display.forViewport(v).set(saved);
  pane.preview.accept();
  pane.update(options);
  pane.list('measurement');
}
