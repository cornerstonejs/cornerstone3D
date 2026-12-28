import { segmentation } from '@cornerstonejs/tools';
segmentation.config.style.setStyle({ type: 'Labelmap' }, { useSliceRendering: true, smoothEdges: true });
segmentation.addLabelmapRepresentationToViewport(id, [{ segmentationId, config: { useSliceRendering: false, fillAlpha: 0.4 } }]);
segmentation.addSegmentationRepresentations(id, [{ segmentationId, type, config: { useSliceRendering: choose(), smoothEdges: true } }]);
segmentation.setDefaultStyle('Labelmap', { useSliceRendering: false, ...preferences });
segmentation.removeSegmentationRepresentation(id, { segmentationId });
unrelated.setStyle({ useSliceRendering: true });
segmentation.removeAllSegmentationRepresentations();
