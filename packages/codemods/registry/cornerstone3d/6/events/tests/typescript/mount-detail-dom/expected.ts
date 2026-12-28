import { Enums as csEnums } from '@cornerstonejs/core';

export function mounted(viewport: { element: HTMLDivElement }) {
  viewport.element.addEventListener(csEnums.Events.DISPLAY_SETS_CHANGED, evt => {
    const { element } = evt.detail;
    console.log(element);
  });
  viewport.element.addEventListener('some-event', evt => {
    console.log(evt.detail);
  });
}
