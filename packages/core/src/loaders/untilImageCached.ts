/**
 * Waits until the cache has stored the last image of a load.
 *
 * The cache stores an image when its load settles. An iterator, such as the
 * one of the WADO-RS loader, gives its last image a few microtasks before
 * that, and a volume reads its voxels from the cache. A volume that counted the
 * image at once would end its load while that frame reads nothing, or a copy
 * of a nearby frame.
 *
 * The cache registered its reaction to the load first, so it has stored the
 * image when this resolves. A load that does not settle by the next task, such
 * as the abandoned load of a reduced stage, is not waited for.
 *
 * @param load - the promise of the load, as `loadAndCacheImage` returns it
 */
export default function untilImageCached(
  load: PromiseLike<unknown>
): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 0);
    const settled = () => {
      clearTimeout(timer);
      resolve();
    };

    Promise.resolve(load).then(settled, settled);
  });
}
