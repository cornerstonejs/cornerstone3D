/**
 * A promise with an async executor, which rejects when the executor throws. A
 * plain `Promise` would stay pending: the image would never fail, and its request
 * would keep its place among those that run at a time.
 */
export default function promiseFrom<T>(
  executor: (
    resolve: (value: T | PromiseLike<T>) => void,
    reject: (reason: unknown) => void
  ) => Promise<void>
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    executor(resolve, reject).catch(reject);
  });
}
