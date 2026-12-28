import * as cst from '@cornerstonejs/tools';
function setup(viewport, otherViewport, segmentationId) {
  const pane = cst.context.forViewport(viewport);
  const saved = pane.snapshot('effective');
  cst.context.forViewport(otherViewport).restore(saved);
  cst.context.forViewport(views.get(id)).restore({ collections: {} });
  pane.configure({ activeSegmentationId: segmentationId });
  pane.restore({ collections: { default: 'view' } });
  pane.snapshot();
  pane.list('annotation');
  cst.display.list("annotation");
  if ((cst.segmentation.getPreview(viewport) !== undefined)) (cst.segmentation.getPreview(viewport)?.accept() ?? false);
  return viewport ? (cst.segmentation.getPreview(viewport)?.reject() ?? false) : false;
}
function local(display, pane) {
  display.forViewport(v).set(saved);
  pane.preview.accept();
  pane.update(options);
  pane.list('measurement');
}
