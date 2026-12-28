import { coreLog } from './logger';

const log = coreLog.getLogger('utilities', 'viewChangeBridge');

/**
 * Hears of a viewport, or of a 4D volume whose dimension group its viewports
 * follow, before it shows something else. `changes` tells whether the request
 * asks for anything new.
 */
type ViewChangeListener = (subject: object, changes: () => boolean) => void;

const listeners = new Set<ViewChangeListener>();
const always = () => true;

/** Internal link between the views of Core and the input handling of Tools. */
export function beforeViewChange(listener: ViewChangeListener): () => void {
  listeners.add(listener);

  return () => {
    listeners.delete(listener);
  };
}

/**
 * Tells that a view is about to change, while it still shows what the user
 * sees. Call it before the new view is worked out: a listener can finish input
 * that changes the view itself.
 */
export function announceViewChange(subject: object, changes = always): void {
  for (const listener of [...listeners]) {
    try {
      listener(subject, changes);
    } catch (error) {
      log.error('A listener before a change of the view failed', error);
    }
  }
}
