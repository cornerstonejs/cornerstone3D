// Compiled against the built packages with strictNullChecks on.
import {
  display,
  batch,
  setReadOnly,
  annotation,
  segmentation,
  Enums,
  type Types,
} from '@cornerstonejs/tools';
import * as polySeg from '@cornerstonejs/polymorphic-segmentation';
import { adaptersRT } from '@cornerstonejs/adapters';
import { interpolate } from '@cornerstonejs/labelmap-interpolation';
import { metaData, type Types as Core } from '@cornerstonejs/core';

declare const viewport: Core.IViewport;
// @ts-expect-error A cutting viewport is required.
polySeg.computeContourCuts('mask');
// @ts-expect-error No 5.x name can silently skip storage.
polySeg.computeContourData('mask', { viewport });
// @ts-expect-error Use createContourAnnotations and explicitly save the records.
polySeg.createAndAddContourSegmentationsFromClippedSurfaces(
  new Map(),
  viewport,
  'target'
);
// @ts-expect-error No alias for the intermediate branch signature.
polySeg.createContoursFromClippedSurfaces(new Map(), viewport, 'target');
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
view.configure({
  collections: { r1: 'edit', r2: 'view' },
  scope: { annotation: { displaySet: 'same', dimensionGroup: 'same' } },
});
view.setVisible(measure, false);
view.configure({ scope: { segmentation: {} } });
view.setStyle(segment, { color: [22, 137, 141] });
view.setRepresentation({ segmentationId: 'ct' }, 'Labelmap');
view.setStyle('Labelmap', { fillAlpha: 0.5 });
// @ts-expect-error Await work before collecting synchronous changes.
batch(async () => view.setVisible(measure, false));
batch(
  () => {
    annotation.get(measure.annotationUID)?.lock();
    segmentation
      .get(segment.segmentationId)
      ?.segment(segment.segmentIndex)
      ?.lock();
  },
  { viewport }
);
setReadOnly({ collectionId: 'r2' }, true);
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

// @ts-expect-error Access changes go through live lock methods.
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

// @ts-expect-error A drawing has no labelmap opacity.
view.setStyle(measure, { fillAlpha: 0.4 });
// @ts-expect-error A representation cannot use a different renderer's style.
view.setStyle('Surface', { fillAlpha: 0.4 });
// @ts-expect-error A setter belongs outside pane configuration.
view.configure({ overrides: [] });
// @ts-expect-error Local access cannot inherit from a global map.
view.configure({ collections: null });
// @ts-expect-error A stored query does not accept an element selector.
annotation.state.getAnnotations('Length', viewport.element);
// @ts-expect-error Count stored records using the array length.
annotation.state.getNumberOfAnnotations();

const maskSettings = { color: 'red', fillAlpha: 0.5 };
// @ts-expect-error Values assigned to variables retain the renderer constraint.
view.setStyle(measure, maskSettings);
// @ts-expect-error A drawing never has labelmap opacity.
view.getStyle(measure).fillAlpha;
// @ts-expect-error A surface cannot set a fill alpha.
view.restore({ styles: { Surface: maskSettings } });
// @ts-expect-error An annotation cannot have a segmentation override.
view.restore({ overrides: [{ target: measure, style: maskSettings }] });
// @ts-expect-error Highlights must match the target.
view.setHighlight(measure, maskSettings);
view.setStyle('Contour', maskSettings);
view.setStyle(segment, maskSettings, 'Labelmap');
const reading = { collectionId: 'report' };
display.setStyle(reading, { lineDash: '4,4' });
view.setStyle(reading, { lineDash: '4,4', fillAlpha: 0.4 });
view.getStyle(reading).lineDash;
view.restore({ overrides: [{ target: reading, style: { lineDash: '4,4' } }] });
// @ts-expect-error A mask has no annotation line style.
view.setStyle({ segmentationId: 'ct' }, { lineDash: '4,4' });
// @ts-expect-error A representation narrows the collection's fields.
view.setStyle(reading, { lineDash: '4,4' }, 'Contour');
// @ts-expect-error A collection cannot select a representation.
view.setRepresentation(reading, 'Surface');
declare module '@cornerstonejs/tools' {
  interface SourceScopeKeys {
    study: 'same';
    coverage: number;
  }
  interface RecordScopeKeys {
    reviewed: boolean;
  }
  interface CustomToolStyles {
    guideColor?: string;
  }
}
view.setStyle({ toolName: 'Guide' }, { guideColor: 'blue' });
display.addScopeKey('study', ({ displaySetId }) => displaySetId);
display.addScopeKey('coverage', {
  matches: ({ sameSource }, minimum) => sameSource === true && minimum >= 0,
});
display.addScopeKey('reviewed', {
  annotation: (record, value) => !!record.data.reviewed === value,
});
view.configure({
  scope: {
    annotation: { coverage: 0.8, study: 'same' },
    where: { reviewed: true },
  },
});
// @ts-expect-error Unknown application scope key.
view.configure({ scope: { segmentation: { covergae: 0.8 } } });
// @ts-expect-error Wrong parameter type.
view.configure({ scope: { segmentation: { coverage: 'same' } } });
// @ts-expect-error A record key does not belong in a source rule.
view.configure({ scope: { segmentation: { reviewed: false } } });

const layerOptions: Types.DisplayStyle<'Labelmap'> = { smoothEdges: true };
view.setStyle('Labelmap', layerOptions);
const invalidStyle: Types.DisplayStyle<Types.AnnotationTarget> = {
  // @ts-expect-error Styles are constrained even before reaching a setter.
  fillAlpha: 0.8,
};
// @ts-expect-error A segment cannot choose the layer's rendering path.
view.setStyle(segment, { useSliceRendering: true });
// @ts-expect-error The layer owns smoothing, including during a highlight.
view.setHighlight(segment, { smoothEdges: true });
view.restore({
  // @ts-expect-error Reject invalid segment style in a snapshot.
  overrides: [{ target: segment, style: { smoothEdges: true } }],
});
view.restore({
  // @ts-expect-error Reject a segment's per-representation layer settings.
  overrides: [{ target: segment, styles: { Labelmap: layerOptions } }],
});
