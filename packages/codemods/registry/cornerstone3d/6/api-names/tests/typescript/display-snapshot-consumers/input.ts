import { display } from '@cornerstonejs/tools';
function inPane(viewport, target) {
  const view = display.forViewport(viewport);
  const item = view.inspect(target);
  if (!item || item.mode === 'hidden') return;
  return view.snapshot().representation;
}
function legacyCapture(viewport, downloadViewport) {
  const settings = display.forViewport(viewport).snapshot('effective');
  settings.overrides = changeOverrides(settings.overrides);
  display.forViewport(downloadViewport).set(settings);
}
function unrelated(view) {
  return view.inspect(target).mode === 'hidden' || view.snapshot().representation;
}
