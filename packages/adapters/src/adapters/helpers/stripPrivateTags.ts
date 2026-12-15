import { DicomMetaDictionary } from '@dcmjs-org/core';
import { toArray } from './toArray';

// An odd-group hex key ("00291001") or a private block key ("0029:ACME").
const PRIVATE_KEY = /^[0-9A-F]{3}[13579BDF](?:[0-9A-F]{4}$|:)/i;

/** True for a private hex or block key, or a keyword registered for an odd-group tag. */
function isPrivateKey(key: string): boolean {
  if (PRIVATE_KEY.test(key)) {
    return true;
  }
  // The tag is "(GGGG,EEEE)": character 4 is the last digit of the group.
  const tag = DicomMetaDictionary.entryForName(key)?.tag;
  return !!tag && parseInt(tag[4], 16) % 2 === 1;
}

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
      if (isPrivateKey(key)) {
        delete item[key];
        delete item._vrMap?.[key];
      } else if (key !== '_vrMap' && typeof item[key] === 'object') {
        stripPrivateTags(item[key]);
      }
    }
  }
}
