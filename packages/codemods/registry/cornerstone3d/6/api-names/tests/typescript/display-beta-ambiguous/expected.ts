import { display } from '@cornerstonejs/tools';
function setup(viewport, selector) {
  const pane = display.forViewport(viewport);
  pane.set(appSettings);
  pane.set({ collections: { other: 'hidden' } });
  pane.update({ styles: {} });
  pane.update({ activeSegmentationId: null });
  pane.update({ scope: { measurement: [] } });
  display.update({ collections });
  display.forViewport(selector).preview.accept();
  pane.preview.reject(callback);
  return viewport => pane.preview.accept();
}
