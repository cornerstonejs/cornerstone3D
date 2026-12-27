import translate from '../../../utilities/translate';
import type { FidelityLineState } from './fidelityIndicatorState';

export type FidelityLabelText = 'Low Fidelity' | 'Transient Low Fidelity';

/**
 * Permanent on-viewport fidelity label (FIDELITY-UI-2).
 * Null when the view is full fidelity or has no data (`done` / `hidden`).
 * `lossy` is a standing reduction, also when a load or an interaction runs
 * over another part of the view.
 *
 * This is the decision, in English. {@link fidelityLabelToShow} gives the text
 * for the user.
 */
export function fidelityLabelOf(
  state: FidelityLineState | 'hidden'
): FidelityLabelText | null {
  if (state === 'hidden' || state === 'done') {
    return null;
  }

  return state === 'lossy' ? 'Low Fidelity' : 'Transient Low Fidelity';
}

const LABEL_KEYS: Record<FidelityLabelText, string> = {
  'Low Fidelity': 'fidelity.label.low',
  'Transient Low Fidelity': 'fidelity.label.transientLow',
};

/** The label of {@link fidelityLabelOf} in the language of the application. */
export function fidelityLabelToShow(
  state: FidelityLineState | 'hidden'
): string | null {
  const label = fidelityLabelOf(state);

  return label && translate(LABEL_KEYS[label], label);
}
