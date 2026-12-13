// Compiled against the built packages with strictNullChecks on.
import {
  display,
  annotation,
  segmentation,
  Enums,
  type Types,
} from '@cornerstonejs/tools';
import { adaptersRT } from '@cornerstonejs/adapters';
import { interpolate } from '@cornerstonejs/labelmap-interpolation';
import { metaData, type Types as Core } from '@cornerstonejs/core';

declare const viewport: Core.IViewport;
declare const record: Types.Annotation;
declare const mask: Types.Segmentation;
const { generateRTSSFromRepresentation, generateRTSSFromAnnotations } =
  adaptersRT.Cornerstone3D.RTSS;
generateRTSSFromAnnotations([record]);
generateRTSSFromAnnotations([record], { segmentation: mask });
// @ts-expect-error Annotations come first. The segmentation is an option.
generateRTSSFromAnnotations(mask, [record]);
generateRTSSFromRepresentation(mask, {
  viewport,
  metadataProvider: { get: metaData.get },
  Manufacturer: 'Viewer',
});
// @ts-expect-error A viewport ID alone is ambiguous between engines.
generateRTSSFromRepresentation(mask, { viewport: 'left' });
declare const imported:
  | Types.ToolSpecificAnnotationTypes.SegmentBidirectionalAnnotation
  | Types.ToolSpecificAnnotationTypes.RectangleROIStartEndThresholdAnnotation
  | Types.ToolSpecificAnnotationTypes.CircleROIStartEndThresholdAnnotation
  | Types.ToolSpecificAnnotationTypes.VideoRedactionAnnotation;
// @ts-expect-error Annotations cannot retain a live viewport.
imported.metadata.enabledElement;
const group: number | undefined = imported.metadata.dimensionGroupNumber;
const source: string | undefined = imported.metadata.displaySetId;
const provider = (type: string, id: string) =>
  type === 'dimensionGroup' && id === source ? group : undefined;
metaData.addProvider(provider);
metaData.removeProvider(provider);

const view: Types.ViewportDisplay = display.forViewport(viewport);
const unsubscribe = view.subscribe((event) => {
  if (event.type === Enums.Events.SEGMENTATION_MODIFIED) view.list('segment');
});
unsubscribe();
const segment = { segmentationId: 'ct', segmentIndex: 2 };
const measure = { annotationUID: 'length' };
view.set({
  collections: { r1: 'edit', r2: 'view' },
  scope: { measurement: ['displaySet', 'dimensionGroup'] },
});
view.setVisible(measure, false);
view.update({ scope: { labelmap: [] }, drawTo: null });
view.setStyle(segment, { color: [22, 137, 141] });
view.setRepresentation({ segmentationId: 'ct' }, 'Labelmap');
view.setStyle('Labelmap', { fillAlpha: 0.5 });
display.setLocked([measure, segment], true);
display.setReadOnly({ collectionId: 'r2' }, true);
const decision = view.check('paint', segment);
if (!decision.allowed) console.info(decision.reason);
for (const row of view.list('segmentation'))
  segmentation.state.getSegmentation(row.target.segmentationId);
for (const row of view.list('segment')) view.getSegmentColor(row.target);
for (const row of display.list('contour'))
  annotation.state.getAnnotation(row.target.annotationUID);
segmentation.addSegmentations([
  {
    segmentationId: 'ct',
    activeSegmentIndex: 2,
    segments: { 2: { label: 'Lesion' } },
    representation: {
      type: Enums.SegmentationRepresentations.Labelmap,
      data: { imageIds: [] },
    },
  },
]);
const id = annotation.state.addAnnotation(record, { viewport });
if (id) display.setVisible({ annotationUID: id }, true);
const snapshot = annotation.state.save({ collectionId: 'r1' });
annotation.state.restore(snapshot);
segmentation.editSegmentMask(segment, ({ mask }) => mask, {
  viewport,
  preview: true,
});
interpolate({ ...segment, viewport, preview: true });

// @ts-expect-error Access changes go through display.setLocked().
view.setStyle(measure, { locked: true });
// @ts-expect-error Use setVisible() for the eye.
view.setStyle(measure, { visibility: false });
// @ts-expect-error Use the viewport or both ID components.
display.forViewport('v');
// @ts-expect-error A draft needs an originating pane.
segmentation.editSegmentMask(segment, ({ mask }) => mask, { preview: true });
// @ts-expect-error One identifier per kind.
display.setVisible({ ...measure, ...segment }, false);
// @ts-expect-error A measurement cannot be a paint target.
view.check('paint', measure);
// @ts-expect-error An edit needs an explicit target.
view.check('edit');
// @ts-expect-error Nothing may be selected.
view.activeSegmentationId.toUpperCase();
// @ts-expect-error Drawing may be ambiguous.
view.drawTo.toUpperCase();
// @ts-expect-error A removed measurement has no inspection.
view.inspect(measure).visible;
// @ts-expect-error A removed segment has no inspection.
display.inspect(segment).locked;
// @ts-expect-error There may be no finding with this UID.
annotation.state.getAnnotation('missing').metadata;
// @ts-expect-error A rejected import has no ID.
annotation.state.addAnnotation(record).toUpperCase();
// @ts-expect-error Only public annotation commands can change stored data.
import { storeAnnotation } from '@cornerstonejs/tools/annotation/annotationIndex';
// @ts-expect-error Unchecked internal commands must stay private.
import { insertSegment } from '@cornerstonejs/tools/segmentation/addSegment';
