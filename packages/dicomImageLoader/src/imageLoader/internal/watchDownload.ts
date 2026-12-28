/**
 * After this time without data from its server, a download no longer holds the
 * others back.
 */
const MAX_SILENCE_MS = 60000;

/** When each server sent data last, for any download. */
const lastData = new Map<string, number>();

/** Follows a download, see `watchDownload`. */
export interface DownloadWatch {
  /** The hooks before it are done, and the request goes to the server. */
  onSent: () => void;
  /** A part of the body arrived. */
  onData: () => void;
  /** Settles at the end of the download, or when it no longer counts. */
  endOrSilence: (end: Promise<unknown>) => Promise<void>;
}

/**
 * Tells how long a download counts in the limit of the retrieval pool. Nothing
 * ends one that a server never answers, or whose `beforeSend` never finishes. As
 * many of them as the limit allows would stop all others of their type.
 *
 * On a slow line a download can also wait for minutes without any fault. With
 * HTTP/1.1 the browser sends about six to a server at a time, and with HTTP/2
 * about a hundred share one connection. So the data of one download counts for
 * all that were sent to the same server.
 */
export default function watchDownload(url: string): DownloadWatch {
  // A relative URL has none here. It belongs to the server of the page.
  const server = /^\w+:\/\/[^/]+/.exec(url)?.[0];
  let start = performance.now();
  let isSent = false;

  return {
    onSent: () => {
      isSent = true;
      start = performance.now();
    },
    onData: () => {
      lastData.set(server, performance.now());
    },
    endOrSilence: (end) =>
      new Promise((resolve) => {
        let timer: ReturnType<typeof setTimeout>;
        const check = () => {
          // Nothing can arrive for a request that was not sent.
          const lastSign = Math.max(
            start,
            (isSent && lastData.get(server)) || 0
          );
          const timeLeft = lastSign + MAX_SILENCE_MS - performance.now();

          if (timeLeft > 0) {
            timer = setTimeout(check, timeLeft);
          } else {
            resolve();
          }
        };
        const finish = () => {
          clearTimeout(timer);
          resolve();
        };

        check();
        end.then(finish, finish);
      }),
  };
}
