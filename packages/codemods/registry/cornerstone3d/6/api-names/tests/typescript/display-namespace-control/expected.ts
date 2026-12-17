import * as cst from '@cornerstonejs/tools';
cst.context.forViewport(v).configure({ editing: false });
cst.segmentation.setDefaultStyle('Labelmap', { smoothEdges: true, fillAlpha: 0.5 });
cst.context.forViewport(v).setDefaultStyle('Labelmap', { fillAlpha: 0.4 });
cst.segmentation.get(segmentationId)?.display.forViewport(v).setVisible(true);
cst.display.check('delete', { segmentationId });
function other(cst) { return cst.display.forViewport(v); }
