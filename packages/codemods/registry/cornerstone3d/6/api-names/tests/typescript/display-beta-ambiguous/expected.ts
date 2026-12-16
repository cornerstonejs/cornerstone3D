import { display, context } from '@cornerstonejs/tools';
function setup(viewport, selector) {
  const pane = context.forViewport(viewport);
  pane.set(appSettings);
  pane.set({ collections: { other: 'hidden' } });
  pane.update({ styles: {} });
  pane.update({ activeSegmentationId: null });
  pane.update({ scope: { measurement: [] } });
  display.update({ collections });
  context.forViewport(selector).preview.accept();
  pane.preview.reject(callback);
  return viewport => pane.preview.accept();
}
