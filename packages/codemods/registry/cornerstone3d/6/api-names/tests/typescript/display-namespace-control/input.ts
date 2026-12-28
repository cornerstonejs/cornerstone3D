import * as cst from '@cornerstonejs/tools';
cst.display.forViewport(v).configure({ editing: false });
cst.display.setStyle('Labelmap', { useSliceRendering: false, smoothEdges: true, fillAlpha: 0.5 });
cst.display.forViewport(v).setStyle('Labelmap', { fillAlpha: 0.4, useSliceRendering: true });
cst.display.forViewport(v).setVisible({ segmentationId }, true);
cst.display.check('delete', { segmentationId });
function other(cst) { return cst.display.forViewport(v); }
