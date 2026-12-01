import { toArray } from './toArray';

// An odd-group hex key ("00291001") or a private block key ("0029:ACME").
const PRIVATE_KEY = /^[0-9A-F]{3}[13579BDF](?:[0-9A-F]{4}$|:)/i;

/**
 * Deletes the private elements from naturalized sequence items, recursively.
 * A one-item sequence can be the item object, so `items` can be an item or an array.
 */
export function stripPrivateTags(items) {
  for (const item of toArray(items)) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    for (const key of Object.keys(item)) {
      if (PRIVATE_KEY.test(key)) {
        delete item[key];
        delete item._vrMap?.[key];
      } else if (key !== '_vrMap' && typeof item[key] === 'object') {
        stripPrivateTags(item[key]);
      }
    }
  }
}
