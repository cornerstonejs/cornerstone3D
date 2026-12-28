import type { EventTypes } from '../../types';
import getToolForPointer from './getToolForPointer';

export default function getActiveToolForMouseEvent(
  evt: EventTypes.NormalizedMouseEventType
) {
  const { event, buttons } = evt.detail;
  const pressed = buttons ?? event?.buttons;
  return getToolForPointer(evt.detail, event, {
    buttons: typeof pressed === 'number' ? pressed : undefined,
  });
}
