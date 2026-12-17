import { display, annotation } from '@cornerstonejs/tools';
import type { Types as Tools } from '@cornerstonejs/tools';
const { getAnnotations } = annotation.state;
getAnnotations(name, element);
display.unload({ segmentationId, segmentIndex: 1 });
display.setLocked(target, false);
display.setReadOnly(possibleTargets, value);
display.setReadOnly({ ...target }, true);
const settings = display.collections;
const old = display.renderInactiveSegmentations;
jest.mocked(display.forViewport).mockReturnValue(view);
expect(display.setVisible).toHaveBeenCalled();
const { setStyle } = display;
declare const patch: Tools.DisplayStyle;
declare const valid: Tools.DisplayStyle<'Labelmap'>;
declare const scroll: Tools.ScrollOptions;
function other(display, annotation) {
  const { getAnnotations } = annotation.state;
  getAnnotations(name, element);
  display.setReadOnly(target, true);
  return display.collections;
}
