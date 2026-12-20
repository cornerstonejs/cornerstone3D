/**
 * The rules for the optional device name a person types before Submit. The
 * page applies them before it sends, and the docs site's function
 * (packages/docs/netlify/functions/debug-submit.mts) applies them again on
 * its own. No imports and no DOM, so both can run this file.
 *
 * The rules keep a make and model, such as `Galaxy S24+` or `MacBook Pro (M4
 * Max)`, and refuse what looks like a contact, an address, a serial number or
 * an identifier, in the digits of any script. They cannot recognize a
 * person's name.
 */

/** The most code points a name may have; a longer one is refused whole. */
export const DEVICE_NAME_MAX = 60;

/**
 * The most UTF-16 units the typed text may have before it is normalized:
 * four a code point leave room for marks and surrogate pairs that NFKC folds
 * into one, and nothing longer is read further.
 */
const RAW_MAX = DEVICE_NAME_MAX * 4;

/** What the page shows when it refuses a name, and the function answers. */
export const DEVICE_NAME_REFUSED =
  'Please enter just the make and model, or leave this blank.';

export type DeviceNameCheck =
  | { kind: 'absent' }
  | { kind: 'valid'; name: string }
  | { kind: 'invalid' };

/** Letters and marks of any script, digits, spaces and `. , + - ( )`. */
const ALLOWED = /^[\p{L}\p{M}\p{Nd} .,+\-()]+$/u;
const LETTER = /\p{L}/u;
/** A decimal digit of any script: `٣`, `३` and `3` count alike. */
const DIGITS = /\p{Nd}/gu;
/** A control or format character: bidi overrides, zero-width characters. */
const CONTROL_OR_FORMAT = /[\p{Cc}\p{Cf}]/u;
/** A possessive, as in a person's device: `Sam's iPhone`. */
const POSSESSIVE = /\p{L}['’]s\b/iu;
/** A dot followed by letters, as in a domain name. */
const DOMAIN = /[\p{L}\p{Nd}]\.\p{L}{2,}/u;
const UUID = /[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}/i;
/**
 * A label that names an identifier, spaced or not, at the start of a word:
 * `Serial C02X…`, `SerialNumber 123`, `AssetTag 9`, `IMEI1 35…`. The long
 * labels match as the start of a word, so a serial glued to its label
 * (`SerialC02X…`) is caught too; the short ones only as a word of their own.
 */
const LABEL =
  /(?<![\p{L}\p{Nd}])(?:serial|imei|meid|udid|uuid|iccid|imsi|asset|service ?tag|inventory|(?:s\.?n\.?|esn)(?!\p{L}))/iu;
/** Eight digits in a row, of any script. */
const LONG_DIGITS = /\p{Nd}{8,}/u;
/** A run of digits, spaces and phone punctuation, checked for its digits. */
const PHONE_RUN = /[+(]?\p{Nd}[\p{Nd} ().-]*\p{Nd}/gu;
/** An IPv4 address, in the digits of any script. */
const IPV4 = /(?<![\p{Nd}.])\p{Nd}{1,3}(?:\.\p{Nd}{1,3}){3}(?!\p{Nd})/u;
/** A hardware (MAC) address: six pairs, or three groups of four. */
const MAC =
  /(?<![\p{L}\p{Nd}])(?:[\p{Nd}a-f]{2}(?:-[\p{Nd}a-f]{2}){5}|[\p{Nd}a-f]{4}(?:\.[\p{Nd}a-f]{4}){2})(?![\p{L}\p{Nd}])/iu;

/** The digits of a text, counted by code point whatever their script. */
const digitCount = (text: string) => text.match(DIGITS)?.length ?? 0;

function looksLikePhone(text: string): boolean {
  return (text.match(PHONE_RUN) ?? []).some((run) => digitCount(run) >= 7);
}

/** True when a text has more than `max` code points; stops counting there. */
function longerThan(text: string, max: number): boolean {
  let count = 0;

  for (const _ of text) {
    if (++count > max) {
      return true;
    }
  }

  return false;
}

/**
 * The name as kept, absent when blank, or invalid. Text longer than a name
 * can be is refused before it is read further; the rest is normalized with
 * NFKC, trimmed and its whitespace collapsed, and its code points counted
 * before any pattern reads it.
 */
export function checkDeviceName(value: unknown): DeviceNameCheck {
  if (value === undefined || value === null) {
    return { kind: 'absent' };
  }

  if (typeof value !== 'string' || value.length > RAW_MAX) {
    return { kind: 'invalid' };
  }

  const name = value.normalize('NFKC').trim().replace(/\s+/gu, ' ');

  if (!name) {
    return { kind: 'absent' };
  }

  if (longerThan(name, DEVICE_NAME_MAX)) {
    return { kind: 'invalid' };
  }

  if (
    CONTROL_OR_FORMAT.test(name) ||
    !ALLOWED.test(name) ||
    !LETTER.test(name) ||
    POSSESSIVE.test(name) ||
    DOMAIN.test(name) ||
    UUID.test(name) ||
    LABEL.test(name) ||
    LONG_DIGITS.test(name) ||
    IPV4.test(name) ||
    MAC.test(name) ||
    looksLikePhone(name)
  ) {
    return { kind: 'invalid' };
  }

  return { kind: 'valid', name };
}
