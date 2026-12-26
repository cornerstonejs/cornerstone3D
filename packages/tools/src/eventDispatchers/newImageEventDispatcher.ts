import type { Types } from '@cornerstonejs/core';
import { Enums } from '@cornerstonejs/core';
import { ToolModes } from '../enums';
import { onImageShown } from '../stateManagement/annotation/annotationIndex';
import getToolsWithModesForMouseEvent from './shared/getToolsWithModesForMouseEvent';

const { Active, Passive, Enabled } = ToolModes;

/**
 * When a viewport shows another image, check what tools need to react to
 * this.
 *
 * - Measurements made on worse pixels of the image are marked as outdated,
 *   whatever the mode of their tool is.
 * - Then we get all tools which are active, passive or enabled on the element.
 * - If any of these tools have a `onNewImage` method, we call it.
 *
 * @param evt - The NEW_IMAGE event.
 */
const onNewImage = function (evt: Types.EventTypes.NewImageEvent) {
  onImageShown(evt.detail);

  // @ts-ignore
  const enabledTools = getToolsWithModesForMouseEvent(evt, [
    Active,
    Passive,
    Enabled,
  ]);

  enabledTools.forEach((tool) => {
    if (tool.onNewImage) {
      tool.onNewImage(evt);
    }
  });
};

const enable = function (element: HTMLDivElement) {
  element.addEventListener(Enums.Events.NEW_IMAGE, onNewImage as EventListener);
};

const disable = function (element: HTMLDivElement) {
  element.removeEventListener(
    Enums.Events.NEW_IMAGE,
    onNewImage as EventListener
  );
};

export default {
  enable,
  disable,
};
