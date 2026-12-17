import type { EventTypes } from '../../types';
import getToolForPointer from './getToolForPointer';

export default function getActiveToolForTouchEvent(
  evt: EventTypes.NormalizedTouchEventType
) {
  const { event } = evt.detail;
  return getToolForPointer(evt.detail, event, {
    touches: Object.keys(event.touches).length,
  });
}
