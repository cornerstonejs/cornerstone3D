import { MetadataModules } from '../enums';
import { registrations, indexSources, findIds } from './displaySetIndex';
import {
  clearTypedCacheData,
  getCacheData,
  setCacheData,
} from '../utilities/metadataProvider/cacheData';
import type { DisplaySetDescriptor } from './DisplaySetDescriptor';

const DISPLAY_SET = MetadataModules.DISPLAY_SET;

function readRegistered(
  displaySetId: string
): DisplaySetDescriptor | undefined {
  if (!registrations.has(displaySetId)) return;
  const descriptor = getCacheData(DISPLAY_SET, displaySetId) as
    | DisplaySetDescriptor
    | undefined;
  if (descriptor) indexSources(displaySetId, descriptor);
  return descriptor;
}

/**
 * Points an image id at the newest display set that was registered with it, or
 * at none. `leavingId` is a display set that gives the image id up.
 */
function resolveAlias(aliasId: string, leavingId?: string): void {
  const nextId = findIds(aliasId)
    .filter(
      (id) => id !== leavingId && registrations.get(id)?.aliases.has(aliasId)
    )
    .pop();
  const next = nextId && readRegistered(nextId);

  if (next) {
    setCacheData(DISPLAY_SET, aliasId, next);
  } else {
    clearTypedCacheData(DISPLAY_SET, aliasId);
  }
}

/**
 * Takes `displaySet` out of the alias keys of `displaySetId` that still hold
 * it, except the keys in `keep`. Such a key goes back to another display set
 * with the same image id. A key that another display set wrote since then is
 * left as it is, and so is a key that is a display set id.
 */
function clearAliases(
  displaySetId: string,
  displaySet: object | undefined,
  keep: ReadonlySet<string> = new Set()
): void {
  for (const aliasId of registrations.get(displaySetId)?.aliases ?? []) {
    if (
      !keep.has(aliasId) &&
      !registrations.has(aliasId) &&
      displaySet !== undefined &&
      getCacheData(DISPLAY_SET, aliasId) === displaySet
    ) {
      resolveAlias(aliasId, displaySetId);
    }
  }
}

/**
 * Stores `displaySet` itself (no copy) in `MetadataModules.DISPLAY_SET` under
 * `displaySetId`, replacing what was registered under it, and under each id
 * of `aliasIds` that is not a display set id. An alias that is one is written
 * when that display set is removed. Without `aliasIds`, a display set
 * registered again as the same object keeps its aliases, and a new object
 * drops the aliases of the old one.
 */
export function writeDisplaySet(
  displaySetId: string,
  displaySet: object,
  aliasIds?: Iterable<string>
): void {
  if (!displaySetId) {
    throw new Error('A display set is registered under a non-empty id');
  }

  const previous = readRegistered(displaySetId);
  let aliases: Set<string>;

  if (aliasIds) {
    aliases = new Set(
      [...aliasIds].filter((aliasId) => aliasId && aliasId !== displaySetId)
    );
  } else {
    aliases =
      previous === displaySet
        ? (registrations.get(displaySetId)?.aliases ?? new Set())
        : new Set();
  }

  clearAliases(displaySetId, previous, aliases);
  setCacheData(DISPLAY_SET, displaySetId, displaySet);
  indexSources(displaySetId, displaySet as DisplaySetDescriptor, aliases);

  for (const aliasId of aliases) {
    if (
      readRegistered(aliasId) === undefined &&
      getCacheData(DISPLAY_SET, aliasId) !== displaySet
    ) {
      setCacheData(DISPLAY_SET, aliasId, displaySet);
    }
  }
}

/**
 * The display sets that viewports mount, kept in the `DISPLAY_SET` module of
 * the metadata cache: `metaData.getTyped(MetadataModules.DISPLAY_SET, id)`
 * reads the same object. `viewport.setDisplaySets({ displaySetId })` and
 * `viewport.addDisplaySet(displaySetId)` load the descriptor added here
 * under that id; the viewport family and the fields of the descriptor
 * decide how (see `DisplaySetDescriptor`).
 *
 * A registration lives until it is removed, until `clear()`, or until the
 * metadata cache is cleared (`utilities.clearCacheData()`, which the DICOM
 * image loader's `init` also calls). `cache.purgeCache()` of
 * `@cornerstonejs/core` does not clear it.
 */
export const displaySetRegistry = {
  /**
   * Registers `descriptor` under `displaySetId`. The registry keeps the
   * object itself, not a copy, and does not change it; a second add under
   * the same id replaces the first. Throws when the descriptor has a
   * `displaySetId` that is not `displaySetId`.
   */
  add(displaySetId: string, descriptor: DisplaySetDescriptor): void {
    if (
      descriptor.displaySetId !== undefined &&
      descriptor.displaySetId !== displaySetId
    ) {
      throw new Error(
        `displaySetRegistry.add: the descriptor has the displaySetId ` +
          `"${descriptor.displaySetId}", which is not the id "${displaySetId}" ` +
          `that it is added under`
      );
    }

    writeDisplaySet(displaySetId, descriptor);
  },

  /**
   * The descriptor registered under the id, or undefined. An image id under
   * which `registerDisplaySetMetadata` stored a display set is not a display
   * set id: it gives undefined.
   */
  get(displaySetId: string): DisplaySetDescriptor | undefined {
    return readRegistered(displaySetId);
  },

  /**
   * All display sets registered with this image, frame alias, or volume.
   * Uses the sources at registration or last read of the display set.
   * After replacing frames in place without changing length, call add again.
   */
  findIds,

  /** Whether a descriptor is registered under the id. */
  has(displaySetId: string): boolean {
    return readRegistered(displaySetId) !== undefined;
  },

  /**
   * Removes the descriptor of the id and the image id aliases that it
   * wrote. An image id that another registered display set was stored under
   * too gives that one again. An id that is not a display set id removes
   * nothing.
   */
  remove(displaySetId: string): void {
    const displaySet = readRegistered(displaySetId);

    if (displaySet === undefined) {
      return;
    }

    clearAliases(displaySetId, displaySet);
    clearTypedCacheData(DISPLAY_SET, displaySetId);
    // The id can be an image id of another display set.
    resolveAlias(displaySetId);
  },

  /**
   * Removes every registered descriptor and its aliases. Entries of the
   * `DISPLAY_SET` module that were not written through the registry stay.
   */
  clear(): void {
    for (const displaySetId of [...registrations.keys()]) {
      displaySetRegistry.remove(displaySetId);
    }
  },
};
