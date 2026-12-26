import { display, context } from '@cornerstonejs/tools';
function inPane(viewport, target) {
  const view = context.forViewport(viewport);
  const item = view.inspect(target);
  if (!item || item.mode === undefined) return;
  return view.snapshot().defaultRepresentation;
}
function legacyCapture(viewport, downloadViewport) {
  const settings = display.forViewport(viewport).snapshot('effective');
  settings.overrides = changeOverrides(settings.overrides);
  display.forViewport(downloadViewport).set(settings);
}
function unrelated(view) {
  return view.inspect(target).mode === 'hidden' || view.snapshot().representation;
}
