// Compiled against the built packages with strictNullChecks on.
import {
  init,
  display,
  context,
  collections,
  batch,
  setReadOnly,
  annotation,
  segmentation,
  utilities,
  Enums,
  type Types,
} from '@cornerstonejs/tools';
import * as polySeg from '@cornerstonejs/polymorphic-segmentation';
import { adaptersRT } from '@cornerstonejs/adapters';
import { interpolate } from '@cornerstonejs/labelmap-interpolation';
import {
  metaData,
  type Types as Core,
  cornerstoneStreamingImageVolumeLoader,
  cornerstoneStreamingDynamicImageVolumeLoader,
  volumeLoader,
} from '@cornerstonejs/core';

volumeLoader.registerVolumeLoader(
  'study3d',
  cornerstoneStreamingImageVolumeLoader
);
volumeLoader.registerVolumeLoader(
  'study4d',
  cornerstoneStreamingDynamicImageVolumeLoader
);
// Apps also keep custom and built-in loaders in a single registry.
type RegisteredLoader = Parameters<typeof volumeLoader.registerVolumeLoader>[1];
declare const customVolumeLoader: Core.VolumeLoaderFn;
const loaders: RegisteredLoader[] = [
  customVolumeLoader,
  cornerstoneStreamingImageVolumeLoader,
  cornerstoneStreamingDynamicImageVolumeLoader,
];
loaders.forEach((loader, i) =>
  volumeLoader.registerVolumeLoader(`study${i}`, loader)
);
declare const openLocalVolume: (id: string) => Promise<Core.IImageVolume>;
volumeLoader.registerVolumeLoader('local', (id, options) => ({
  promise: openLocalVolume(String(options?.id ?? id)),
}));
// @ts-expect-error Registration does not make imageIds optional.
cornerstoneStreamingImageVolumeLoader('study3d:a');
// @ts-expect-error A dynamic stream also requires imageIds.
cornerstoneStreamingDynamicImageVolumeLoader('study4d:b', {});
const invalidVolumeLoader = () => ({ promise: Promise.resolve('invalid') });
// @ts-expect-error A loader must return a volume promise.
volumeLoader.registerVolumeLoader('invalid', invalidVolumeLoader);

type Fallback = Parameters<typeof volumeLoader.registerUnknownVolumeLoader>[0];
const fallbacks: Fallback[] = loaders;
const previous = volumeLoader.registerUnknownVolumeLoader(
  cornerstoneStreamingDynamicImageVolumeLoader
);
volumeLoader.registerUnknownVolumeLoader(cornerstoneStreamingImageVolumeLoader);
volumeLoader.registerUnknownVolumeLoader((id, options) => ({
  promise: openLocalVolume(String(options?.id ?? id)),
}));
fallbacks.forEach((loader) => volumeLoader.registerUnknownVolumeLoader(loader));
if (previous) {
  volumeLoader.registerUnknownVolumeLoader(previous);
  previous('study:a', { imageIds: ['image:1'] });
  // @ts-expect-error The previous fallback might be a streaming loader.
  previous('study:a');
  // @ts-expect-error A streaming loader needs image IDs.
  previous('study:a', {});
}
// @ts-expect-error Fallbacks must return a volume promise too.
volumeLoader.registerUnknownVolumeLoader(invalidVolumeLoader);

declare const viewport: Core.IViewport;
// The setup that the README of the add-on shows.
init({ addons: { polySeg } });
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

const view: Types.ViewportDisplay = context.forViewport(viewport);
const unsubscribe = view.subscribe((event) => {
  if (event.type === Enums.Events.SEGMENTATION_MODIFIED) view.list('segment');
});
unsubscribe();
const segment = { segmentationId: 'ct', segmentIndex: 2 };
const measure = { annotationUID: 'length' };
view.configure({ collections: { r1: 'edit', r2: 'view' } });
view.scope.configure({
  annotation: { displaySet: 'same', dimensionGroup: 'same' },
});
const scope: Types.ViewportScope = view.scope;
scope.exclude(measure);
scope.exclude({ segmentationId: segment.segmentationId });
scope.reset(segment);
scope.reset();
for (const target of scope.get().exclude)
  console.info(target.annotationUID ?? target.segmentationId);
const rules: Types.ScopeRules = { segmentation: { dimensionGroup: 'same' } };
scope.configure(rules);
// Saved layouts keep their scope, including the exclusions.
view.restore({ scope: { ...scope.get(), exclude: [segment, measure] } });
init({ display: { scope: { annotation: {}, exclude: [measure] } } });
// One type for the application and the viewport default.
const sourceType: Types.DefaultRepresentation = 'source';
init({ display: { defaultRepresentation: sourceType } });
view.configure({ defaultRepresentation: 'Surface' });
view.configure({ defaultRepresentation: sourceType });
// @ts-expect-error 'source' is the name of the source type.
view.configure({ defaultRepresentation: 'auto' });
// @ts-expect-error 'source' is the name of the source type.
init({ display: { defaultRepresentation: 'auto' } });
// The application default can also take one value per viewport type.
init({
  display: { defaultRepresentation: { planar: 'source', volume3d: 'Surface' } },
});
init({ display: { defaultRepresentation: { video: sourceType } } });
// @ts-expect-error A viewport's own default is one value.
view.configure({ defaultRepresentation: { planar: 'Contour' } });
// @ts-expect-error A type that draws no segmentation has no default.
init({ display: { defaultRepresentation: { wholeSlide: 'Labelmap' } } });
// @ts-expect-error 'source' is the name of the source type.
init({ display: { defaultRepresentation: { volume3d: 'auto' } } });
// A 3D viewport shows segmentations only as surfaces.
const { SegmentationRepresentations } = Enums;
init({ display: { defaultRepresentation: { volume3d: 'source' } } });
init({
  display: {
    defaultRepresentation: { volume3d: SegmentationRepresentations.Surface },
  },
});
// @ts-expect-error A 3D viewport draws no labelmap.
init({ display: { defaultRepresentation: { volume3d: 'Labelmap' } } });
// @ts-expect-error Nor contours.
init({ display: { defaultRepresentation: { volume3d: 'Contour' } } });
init({
  display: {
    // @ts-expect-error The enum member is refused too.
    defaultRepresentation: { volume3d: SegmentationRepresentations.Labelmap },
  },
});
const savedDefault = view.snapshot().defaultRepresentation;
// @ts-expect-error A saved choice of any type must be checked first.
init({ display: { defaultRepresentation: { volume3d: savedDefault } } });
// Planar and video viewports take every representation.
init({
  display: { defaultRepresentation: { planar: 'Labelmap', video: 'Contour' } },
});
const ownDefault: Types.DefaultRepresentation | undefined =
  view.snapshot().defaultRepresentation;
view.restore({ defaultRepresentation: ownDefault });
// Follow the application default again.
const dropped: boolean = view.resetDefaultRepresentation();
// @ts-expect-error The reset takes no value.
view.resetDefaultRepresentation('Surface');
// @ts-expect-error Unknown representation.
init({ display: { defaultRepresentation: 'Mesh' } });
view.restore({
  // @ts-expect-error A saved item choice is always concrete.
  overrides: [{ target: { segmentationId: 'ct' }, representation: 'source' }],
});
// @ts-expect-error Scope changes go through view.scope.
view.configure({ scope: { segmentation: {} } });
// @ts-expect-error Exceptions change one target at a time.
scope.configure({ exclude: [segment] });
// @ts-expect-error A collection is not a finding.
scope.exclude({ collectionId: 'r1' });
// @ts-expect-error A missing target must not reset the whole scope.
scope.reset(undefined);
// @ts-expect-error The scope belongs to its viewport.
view.scope = scope;
const drawing = annotation
  .get(measure.annotationUID)!
  .display.forViewport(viewport);
const organs = segmentation.get('ct')!;
const local = organs.display.forViewport(viewport);
const part = organs.segment(2)!.display.forViewport(viewport);
drawing.setVisible(false);
drawing.resetVisibility();
annotation.setDefaultStyle({ color: 'yellow' });
annotation.setDefaultStyle('Length', { color: 'orange' });
segmentation.setDefaultStyle('Labelmap', { fillAlpha: 0.4 });
part.setStyle({ color: [10, 20, 30] });
part.resetStyle('color');
local.resetRepresentation();
view.scope.configure({ segmentation: {} });
part.setStyle({ color: [22, 137, 141] });
local.setRepresentation('Labelmap');
// @ts-expect-error 'source' is only a default. An item names its type.
local.setRepresentation('source');
// @ts-expect-error Also for the shared choice.
organs.display.setRepresentation('source');
view.setDefaultStyle('Labelmap', { fillAlpha: 0.5 });
annotation.resetDefaultStyle('Length', 'lineDash');
annotation.resetDefaultStyle('Length');
annotation.resetDefaultStyle('*');
// @ts-expect-error A reset must name a tool or the general annotation default.
annotation.resetDefaultStyle();
segmentation.resetDefaultStyle('Labelmap', 'fillAlpha');
view.resetDefaultStyle({ toolName: 'Length' }, 'lineWidth');
view.resetDefaultStyle('Labelmap', 'fillAlpha');
view.resetDefaultStyle({ toolName: 'Angle' });
view.resetDefaultStyle('Surface');
// @ts-expect-error A drawing tool does not inherit labelmap opacity.
annotation.resetDefaultStyle('Length', 'fillAlpha');
// @ts-expect-error A surface cannot inherit labelmap opacity.
segmentation.resetDefaultStyle('Surface', 'fillAlpha');
// @ts-expect-error A labelmap cannot inherit contour dashes.
view.resetDefaultStyle('Labelmap', 'outlineDash');
// @ts-expect-error A drawing tool cannot inherit labelmap smoothing.
view.resetDefaultStyle({ toolName: 'Length' }, 'smoothEdges');
// @ts-expect-error Await work before collecting synchronous changes.
batch(async () => drawing.setVisible(false));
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
for (const row of view.list('segment'))
  segmentation
    .get(row.target.segmentationId)
    ?.segment(row.target.segmentIndex)
    ?.display.forViewport(viewport)
    .getColor();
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
if (id) annotation.get(id)?.display.setVisible(true);
const snapshot = annotation.state.save({ collectionId: 'r1' });
annotation.state.restore(snapshot);
declare const volume: Core.IImageVolume;
const liver = segmentation.get('ct')?.segment(1);
const spleen = segmentation.get('ct')?.segment(2);
if (liver && spleen) {
  const image: Types.SegmentImage = { grid: volume, data: new Uint8Array(8) };
  const stroke: Types.SegmentStroke = { grid: volume, runs: [0, 4] };
  const edited: Promise<boolean> = segmentation.modifySegment(
    liver,
    'add',
    stroke
  );
  segmentation.modifySegment(liver, 'remove', stroke, {
    dimensionGroupNumber: 2,
  });
  segmentation.modifySegment(liver, 'set', image, { overwriteMode: 'none' });
  const overwriteMode: Types.OverwriteMode = 'visible';
  segmentation.modifySegment(liver, 'add', image, { overwriteMode });
  segmentation.setOverwriteMode(overwriteMode);
  const configured: Types.OverwriteMode = segmentation.getOverwriteMode();
  segmentation.modifySegment(liver, 'add', image, {
    overwriteMode: configured,
  });
  // @ts-expect-error Only 'all', 'visible' and 'none'.
  segmentation.setOverwriteMode('some');
  // @ts-expect-error There is no mode to go back to. Name one.
  segmentation.setOverwriteMode(undefined);
  segmentation.modifySegment(liver, 'set', ({ mask }) => mask, {
    preview: true,
    viewport,
  });
  segmentation.modifySegment(liver, 'add', async (input, otherSegments) => {
    const free = otherSegments();
    return input.signal.aborted ? undefined : free;
  });
  segmentation.modifySegments(
    [
      { target: liver, operation: 'set', input: image },
      { target: spleen, operation: 'remove', input: stroke },
    ],
    { preview: true }
  );
  edited.then((changed) => changed);
  // @ts-expect-error A part of the grid is no complete shape.
  segmentation.modifySegment(liver, 'set', stroke);
  segmentation.modifySegments([
    // @ts-expect-error Also inside a group.
    { target: liver, operation: 'set', input: stroke },
  ]);
  // @ts-expect-error IDs can name another segment later. Pass the live one.
  segmentation.modifySegment(segment, 'add', stroke);
  // @ts-expect-error The operation is explicit.
  segmentation.modifySegment(liver, image);
  // @ts-expect-error A region needs its grid.
  segmentation.modifySegment(liver, 'add', { data: new Uint8Array(8) });
}
interpolate({ ...segment, viewport, preview: true });

// @ts-expect-error Access changes go through live lock methods.
drawing.setStyle({ locked: true });
// @ts-expect-error Use setVisible() for the eye.
drawing.setStyle({ visibility: false });
// @ts-expect-error Use the viewport or both ID components.
context.forViewport('v');
// @ts-expect-error Replaced by modifySegment.
segmentation.editSegmentMask(segment, ({ mask }) => mask);
// @ts-expect-error One identifier per kind.
display.inspect({ ...measure, ...segment });
// @ts-expect-error Item controls are available through the live object.
view.setVisible(measure, false);
// @ts-expect-error There is a single public lookup for viewport controls.
display.forViewport(viewport);
// @ts-expect-error Only a whole segmentation owns the representation.
part.setRepresentation('Contour');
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
drawing.setStyle({ fillAlpha: 0.4 });
// @ts-expect-error A representation cannot use a different renderer's style.
view.setDefaultStyle('Surface', { fillAlpha: 0.4 });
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
drawing.setStyle(maskSettings);
// @ts-expect-error A drawing never has labelmap opacity.
drawing.getStyle().fillAlpha;
// @ts-expect-error A surface cannot set a fill alpha.
view.restore({ styles: { Surface: maskSettings } });
// @ts-expect-error An annotation cannot have a segmentation override.
view.restore({ overrides: [{ target: measure, style: maskSettings }] });
// @ts-expect-error Highlights must match the target.
drawing.setHighlight(maskSettings);
view.setDefaultStyle('Contour', maskSettings);
part.setStyle(maskSettings, 'Labelmap');
const reading = { collectionId: 'report' };
const report = collections.get(reading.collectionId)!.display;
report.setStyle({ lineDash: '4,4' });
report.forViewport(viewport).setStyle({ lineDash: '4,4', fillAlpha: 0.4 });
report.forViewport(viewport).getStyle().lineDash;
// @ts-expect-error Collection membership does not determine the color.
report.setStyle({ color: 'blue' });
view.restore({ overrides: [{ target: reading, style: { lineDash: '4,4' } }] });
// @ts-expect-error A mask has no annotation line style.
local.setStyle({ lineDash: '4,4' });
// @ts-expect-error A representation narrows the collection's fields.
report.forViewport(viewport).setStyle({ lineDash: '4,4' }, 'Contour');
// @ts-expect-error A collection cannot select a representation.
report.forViewport(viewport).setRepresentation('Surface');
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
  interface CustomToolMeasurements {
    Diameter: { diameter: number; unit: string };
  }
}
view.setDefaultStyle({ toolName: 'Guide' }, { guideColor: 'blue' });

// The live objects read their data and never write it.
const line = annotation.get(measure.annotationUID);
if (line) {
  const uid: string = line.annotationUID;
  const toolName: string | undefined = line.toolName;
  const label: string | undefined = line.label;
  console.info(uid, toolName, label);
  const results = line.getMeasurements({ viewport });
  const [result] = results;
  if (result?.toolName === 'Length') {
    const length: number = result.length;
    const unit: string = result.unit;
    console.info(length, unit);
    // @ts-expect-error A result is read-only.
    result.length = 0;
  }
  if (result?.toolName === 'RectangleROI') {
    const area: number = result.area;
    const mean: number | readonly number[] | undefined = result.mean;
    console.info(area, mean, result.areaUnit, result.modalityUnit);
    // @ts-expect-error A rectangle has no length.
    console.info(result.length);
  }
  if (result?.toolName === 'Diameter') console.info(result.diameter);
  // @ts-expect-error The list of results is read-only.
  results.push(result);
  // @ts-expect-error The handle has no writable label.
  line.label = 'Lesion 1';
  // @ts-expect-error Nor a raw data mirror.
  console.info(line.data);
  // @ts-expect-error Only the plural method reads measurements.
  line.getMeasurement();
  // @ts-expect-error Pass the viewport object, or nothing.
  line.getMeasurements({});
}
const kidney = organs.segment(2);
if (kidney) {
  const index: number = kidney.segmentIndex;
  const segmentUID: string | undefined = kidney.segmentUID;
  console.info(index, segmentUID, kidney.label, kidney.segmentationId);
  kidney.computeStatistics({ viewport }).then((stats) => {
    if (!stats) return;
    console.info(stats.mean.value, stats.mean.unit);
    // Only a PET in SUV has a peak and a glycolysis.
    const peak: number | number[] | undefined = stats.peakValue?.value;
    const place: Core.Point3 | undefined = stats.peakPoint?.value;
    const units = [stats.peakValue?.unit, stats.lesionGlycolysis?.unit];
    console.info(peak, place, units, stats.frameNumber);
    const hottest: Core.Point3 | undefined = stats.maxLPS?.value;
    // @ts-expect-error An empty segment has no hottest voxel.
    console.info(hottest, stats.maxLPS.value);
    // @ts-expect-error A segment that is not in SUV has no peak.
    console.info(stats.peakValue.value);
    // @ts-expect-error Nor a place for it.
    console.info(stats.peakPoint.value);
  });
  // @ts-expect-error The segment index is the identity of the handle.
  kidney.segmentIndex = 3;
  // @ts-expect-error A segment has no measurements.
  kidney.getMeasurements();
}
declare const ownPet: Core.IImageVolume;
ownPet.scaling = { PT: { suvbw: 0.0003 } };
utilities.segmentation
  .getStatistics({ segmentationId: 'organs', segmentIndices: [1, 2] })
  .then((stats) => {
    // @ts-expect-error A phase without masks has no statistics.
    console.info(stats.mean);
    if (stats && 'mean' in stats) console.info(stats.peakValue?.unit);
  });
utilities.segmentation
  .computeMetabolicStats({ segmentationIds: ['organs'], segmentIndex: 1 })
  .then(({ tmtv, tlg }) => {
    console.info(tmtv.toFixed(1), tlg?.toFixed(1));
    // @ts-expect-error A PET that is not in SUV has no glycolysis.
    console.info(tlg.toFixed(1));
  });
const selected: number | undefined = organs.activeSegmentIndex;
console.info(selected, organs.label, organs.segmentationId);
// @ts-expect-error Change the selection with segmentIndex.setActiveSegmentIndex.
organs.activeSegmentIndex = 1;
// @ts-expect-error A segmentation has no measurements.
organs.getMeasurements();
display.addScopeKey('study', ({ displaySetId }) => displaySetId);
display.addScopeKey('coverage', {
  matches: ({ sameSource }, minimum) => sameSource === true && minimum >= 0,
});
display.addScopeKey('reviewed', {
  annotation: (record, value) => !!record.data.reviewed === value,
});
view.scope.configure({
  annotation: { coverage: 0.8, study: 'same' },
  where: { reviewed: true },
});
// @ts-expect-error Unknown application scope key.
view.scope.configure({ segmentation: { covergae: 0.8 } });
// @ts-expect-error Wrong parameter type.
view.scope.configure({ segmentation: { coverage: 'same' } });
// @ts-expect-error A record key does not belong in a source rule.
view.scope.configure({ segmentation: { reviewed: false } });

const layerOptions: Types.DisplayStyle<'Labelmap'> = { smoothEdges: true };
view.setDefaultStyle('Labelmap', layerOptions);
// @ts-expect-error Rendering is chosen automatically.
view.setDefaultStyle('Labelmap', { useSliceRendering: true });
const invalidStyle: Types.DisplayStyle<Types.AnnotationTarget> = {
  // @ts-expect-error Styles are constrained even before reaching a setter.
  fillAlpha: 0.8,
};
// @ts-expect-error A segment cannot choose the layer's rendering path.
part.setStyle({ useSliceRendering: true });
// @ts-expect-error The layer owns smoothing, including during a highlight.
part.setHighlight({ smoothEdges: true });
view.restore({
  // @ts-expect-error Reject invalid segment style in a snapshot.
  overrides: [{ target: segment, style: { smoothEdges: true } }],
});
view.restore({
  // @ts-expect-error Reject a segment's per-representation layer settings.
  overrides: [{ target: segment, styles: { Labelmap: layerOptions } }],
});
