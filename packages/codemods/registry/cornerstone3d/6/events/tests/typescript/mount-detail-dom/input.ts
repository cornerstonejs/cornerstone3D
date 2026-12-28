import { Enums as csEnums } from '@cornerstonejs/core';

export function mounted(viewport: { element: HTMLDivElement }) {
  viewport.element.addEventListener(csEnums.Events.VIEWPORT_NEW_IMAGE_SET, evt => {
    const { element } = evt.detail;
    console.log(element);
  });
  viewport.element.addEventListener('some-event', evt => {
    console.log(evt.detail);
  });
}
