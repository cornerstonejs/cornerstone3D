import { context } from '@cornerstonejs/tools';
import { expect, test } from 'vitest';
import {
  imageLoader,
  utilities,
  eventTarget,
  Enums as CoreEnums,
  type PlanarViewport,
} from '@cornerstonejs/core';
import {
  LengthTool,
  annotation,
  display,
  segmentation,
  Enums,
  type Types,
} from '@cornerstonejs/tools';
import { viewer } from '../../packages/codemods/test/viewer/after';
import { setupTools } from './harness';

test('a migrated 5.x viewer keeps import protection, selection, and presentation separate', async () => {
  const ctx = await setupTools({
    tools: [LengthTool],
    activeTool: LengthTool.toolName,
  });
  const { viewport } = ctx;
  const history = utilities.HistoryMemo.DefaultHistoryMemo;
  const prior = { annotationUID: 'prior' };
  const mask = { segmentationId: 'liver' };
  const first = { ...mask, segmentIndex: 1 };
  const second = { ...mask, segmentIndex: 2 };
  const view = context.forViewport(viewport);
  const app = viewer(viewport);
  try {
    const images = imageLoader.createAndCacheDerivedLabelmapImages(
      ctx.imageIds
    );
    const initial = history.undoAvailable;
    const item = app.open(
      images.map((image) => image.imageId),
      [viewport.canvasToWorld([50, 50]), viewport.canvasToWorld([100, 100])]
    );
    expect(item?.annotationUID).toBe('prior');
    expect(history.undoAvailable).toBe(initial);
    expect(annotation.get('prior')?.isReadOnly).toBe(true);
    expect(app.isVisible()).toBe(false);
    expect(app.isVisible('')).toBe(false);
    expect(app.isVisible('missing')).toBe(false);
    expect(app.isVisible('prior')).toBe(true);
    expect(view.inspect(prior)?.visible).toBe(true);
    expect(view.inspect(first)?.visible).toBe(true);
    expect(
      segmentation.state.getSegmentation('liver')?.activeSegmentIndex
    ).toBe(1);

    annotation.get(prior.annotationUID).display.setVisible(false);
    expect(app.count()).toBe(1);
    expect(app.exportLengths().map((a) => a.annotationUID)).toEqual(['prior']);
    expect(app.isVisible('prior')).toBe(false);
    annotation.get(prior.annotationUID).display.setVisible(true);
    const old = annotation.get(prior.annotationUID).display.getStyle().lineDash;
    annotation.get(prior.annotationUID).display.setStyle({ lineDash: '7,1' });
    expect(
      annotation.get(prior.annotationUID).display.getStyle().lineDash
    ).toBe('7,1');
    app.recolor('prior');
    expect(
      annotation.get(prior.annotationUID).display.getStyle().lineDash
    ).toBe(old);
    expect(annotation.get(prior.annotationUID).display.getStyle().color).toBe(
      'gold'
    );

    segmentation
      .get(second.segmentationId)
      .segment(second.segmentIndex)
      .display.forViewport(viewport)
      .setVisible(false);
    app.hideMasks();
    expect(view.inspect(mask)?.visible).toBe(false);
    expect(view.inspect(prior)?.visible).toBe(true);
    expect(view.list('segmentation')).toHaveLength(1);
    app.showOne(1);
    expect(view.inspect(first)?.visible).toBe(true);
    expect(view.inspect(second)?.visible).toBe(false);

    expect(segmentation.get('liver')?.segment(2)?.lock()).toBe(true);
    expect(app.userDelete()).toBe(false);
    expect(segmentation.get('liver')).toBeDefined();
    expect(history.undo()).toBe(true);
    expect(annotation.get('prior')?.isReadOnly).toBe(true);
    expect(annotation.state.removeAnnotation('prior')).toBe(false);
    expect(app.userDelete()).toBe(true);
    expect(app.close()).toBe(true);
    expect(app.count()).toBe(0);
  } finally {
    ctx.cleanup();
  }
});

test('adding a second pane never multiplies imported rows or completion events', async () => {
  const ctx = await setupTools({
    tools: [LengthTool],
    activeTool: LengthTool.toolName,
  });
  const { renderingEngine, displaySetId, viewport, toolGroup } = ctx;
  const peerElement = document.createElement('div');
  peerElement.style.cssText = 'width:400px;height:400px';
  document.body.appendChild(peerElement);
  const singles: Types.EventTypes.AnnotationAddedEventDetail[] = [];
  const batches: Types.EventTypes.AnnotationsAddedEventDetail[] = [];
  const { ANNOTATION_ADDED, ANNOTATIONS_ADDED } = Enums.Events;
  function onSingle(event: Event) {
    singles.push((event as Types.EventTypes.AnnotationAddedEventType).detail);
  }
  function onBatch(event: Event) {
    batches.push((event as Types.EventTypes.AnnotationsAddedEventType).detail);
  }
  try {
    const viewportId = 'other-reader';
    renderingEngine.enableElement({
      viewportId,
      element: peerElement,
      type: CoreEnums.ViewportType.PLANAR,
    });
    const peer = renderingEngine.getViewport<PlanarViewport>(viewportId);
    toolGroup.addViewport(viewportId, renderingEngine.id);
    await peer.setDisplaySets({
      displaySetId,
      options: { initialImageIdIndex: 0 },
    });
    eventTarget.addEventListener(ANNOTATION_ADDED, onSingle);
    eventTarget.addEventListener(ANNOTATIONS_ADDED, onBatch);

    const length = LengthTool.hydrate(
      viewport,
      [viewport.canvasToWorld([35, 35]), viewport.canvasToWorld([120, 120])],
      { annotationUID: 'from-pane' }
    );
    expect(length?.annotationUID).toBe('from-pane');
    expect(singles).toHaveLength(1);
    expect(singles[0]).toMatchObject({
      viewportId: viewport.id,
      renderingEngineId: renderingEngine.id,
      annotation: { annotationUID: 'from-pane' },
    });

    const state = annotation.state;
    const copy = (annotationUID: string) => ({
      ...utilities.deepClone(length),
      annotationUID,
    });
    state.addAnnotation(copy('from-frame'));
    expect(singles).toHaveLength(2);
    expect(singles[1].viewportId).toBeUndefined();
    expect(singles[1].renderingEngineId).toBeUndefined();
    expect(() => state.addAnnotation(copy('from-frame'))).toThrow(/duplicate/i);
    expect(() =>
      state.addAnnotations([copy('ignored'), copy('from-pane')])
    ).toThrow(/duplicate/i);
    expect(state.getAnnotation('ignored')).toBeUndefined();
    expect(batches).toHaveLength(0);
    expect(state.addAnnotations([copy('one'), copy('two')])).toEqual([
      'one',
      'two',
    ]);
    const saved = state.save({ toolName: 'Length' });
    expect(state.restore(saved)).toBe(true);
    expect(singles).toHaveLength(2);
    expect(
      batches.map(({ annotations }) =>
        annotations.map((item) => item.annotationUID)
      )
    ).toEqual([
      ['one', 'two'],
      ['from-pane', 'from-frame', 'one', 'two'],
    ]);
    expect(batches.map((b) => b.collectionIds)).toEqual([
      ['default'],
      ['default'],
    ]);
    for (const pane of [viewport, peer]) {
      expect(context.forViewport(pane).list('annotation')).toHaveLength(4);
    }
  } finally {
    eventTarget.removeEventListener(ANNOTATION_ADDED, onSingle);
    eventTarget.removeEventListener(ANNOTATIONS_ADDED, onBatch);
    ctx.cleanup();
    peerElement.remove();
  }
});
