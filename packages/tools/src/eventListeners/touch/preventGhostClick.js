// Ignore compatibility mouse events generated for a touch on this
// element. A real touch immediately after a mouse drag is valid input.
const lastTouch = new WeakMap();
const mouseEvents = ['mousedown', 'mouseup', 'mousemove'];
const touchEvents = ['touchstart', 'touchend'];

function remember(event) {
  lastTouch.set(event.currentTarget, Date.now());
}

function suppress(event) {
  const synthetic =
    event.sourceCapabilities?.firesTouchEvents ??
    Date.now() - lastTouch.get(event.currentTarget) <= 2000;
  if (!synthetic) return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

function disable(element) {
  lastTouch.delete(element);
  for (const name of mouseEvents) element.removeEventListener(name, suppress);
  for (const name of touchEvents) element.removeEventListener(name, remember);
}

function enable(element) {
  disable(element);
  for (const name of mouseEvents)
    element.addEventListener(name, suppress, { passive: false });
  for (const name of touchEvents)
    element.addEventListener(name, remember, { passive: true });
}

export default { enable, disable };
