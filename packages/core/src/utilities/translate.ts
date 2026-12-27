import { getConfiguration } from '../init';
import type { TranslationValues } from '../types';
import { coreLog } from './logger';

const log = coreLog.getLogger('utilities', 'translate');

/** The keys with a reported error, because the hook runs on each render. */
const reportedKeys = new Set<string>();

/**
 * Gives the text to show to the user for one of the built-in texts, through
 * the `translate` hook of the configuration.
 *
 * Call this when the text is shown, and do not store the result. Then the text
 * follows a change of the language.
 *
 * Without a hook the result is `defaultText`. The same applies when the hook
 * throws or gives no visible text, so a failed translation never hides a text
 * or stops a render. This matters for the fidelity indicator, which must not
 * disappear (FIDELITY-UI-11).
 *
 * @param key - The stable identifier of the text, for example `measurement.area`
 * @param defaultText - The complete English text
 * @param values - The variable parts of `defaultText`, for a translation that
 * places them itself
 */
export default function translate(
  key: string,
  defaultText: string,
  values?: TranslationValues
): string {
  try {
    const text: unknown = getConfiguration().translate?.(
      key,
      defaultText,
      values
    );

    return typeof text === 'string' && text.trim() ? text : defaultText;
  } catch (error) {
    if (!reportedKeys.has(key)) {
      reportedKeys.add(key);
      log.warn(`The translate hook failed for the key "${key}"`, error);
    }

    return defaultText;
  }
}
