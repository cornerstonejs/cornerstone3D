import { getOptions } from './options';
import promiseFrom from './promiseFrom';
import type { DownloadWatch } from './watchDownload';
import type {
  LoaderXhrRequestError,
  LoaderXhrRequestParams,
  LoaderXhrRequestPromise,
} from '../../types';
import { triggerEvent, eventTarget } from '@cornerstonejs/core';

function xhrRequest(
  url: string,
  imageId: string,
  defaultHeaders: Record<string, string> = {},
  params: LoaderXhrRequestParams = {},
  watch?: DownloadWatch
): LoaderXhrRequestPromise<ArrayBuffer> {
  const options = getOptions();

  const errorInterceptor = (xhr: XMLHttpRequest) => {
    if (typeof options.errorInterceptor === 'function') {
      const error = new Error('request failed') as LoaderXhrRequestError;

      error.request = xhr;
      error.response = xhr.response;
      error.status = xhr.status;
      options.errorInterceptor(error);
    }
  };

  const xhr = new XMLHttpRequest();

  // Make the request for the DICOM P10 SOP Instance
  const promise: LoaderXhrRequestPromise<ArrayBuffer> =
    promiseFrom<ArrayBuffer>(async (resolve, reject) => {
      options.open(xhr, url, defaultHeaders, params);
      const beforeSendHeaders = await options.beforeSend(
        xhr,
        imageId,
        defaultHeaders,
        params
      );

      xhr.responseType = 'arraybuffer';

      const headers = Object.assign({}, defaultHeaders, beforeSendHeaders);

      Object.keys(headers).forEach(function (key) {
        if (headers[key] === null) {
          return;
        }
        if (key === 'Accept' && url.indexOf('accept=') !== -1) {
          return;
        }
        xhr.setRequestHeader(key, headers[key]);
      });

      params.deferred = {
        resolve,
        reject,
      };
      params.url = url;
      params.imageId = imageId;

      // Event triggered when downloading an image starts
      xhr.onloadstart = function (event) {
        watch?.onSent();

        // Action
        if (options.onloadstart) {
          options.onloadstart(event, params);
        }

        // Event
        const eventData = {
          url,
          imageId,
        };

        triggerEvent(eventTarget, 'cornerstoneimageloadstart', eventData);
      };

      // Event triggered when downloading an image ends
      xhr.onloadend = function (event) {
        // A listener of the application can have kept the complete response from
        // the handler below.
        settle();

        // Action
        if (options.onloadend) {
          options.onloadend(event, params);
        }

        const eventData = {
          url,
          imageId,
        };

        // Event
        triggerEvent(eventTarget, 'cornerstoneimageloadend', eventData);
      };

      /**
       * Whether the default action ran for the present response. A request that
       * the application sends again gets another one.
       */
      let isSettled = false;

      // Default action
      // Each failure rejects before it calls the interceptor, which can throw.
      const settle = () => {
        // A response is complete in state 4. When the application aborts it after
        // that, the state is 0, and no event tells it.
        const isComplete = xhr.readyState === 4 || xhr.readyState === 0;

        // TODO: consider sending out progress messages here as we receive
        // the pixel data
        if (isComplete && !isSettled) {
          isSettled = true;
          // Status OK (200) and partial content (206) are both handled
          if (xhr.status === 200 || xhr.status === 206) {
            promiseFrom<ArrayBuffer>(async (processed) =>
              processed(options.beforeProcessing(xhr))
            )
              .then(resolve)
              .catch(() => {
                // request failed, reject the Promise
                reject(xhr);
                errorInterceptor(xhr);
              });
          } else {
            // request failed, reject the Promise
            reject(xhr);
            errorInterceptor(xhr);
          }
        }
      };

      // handle response data
      xhr.onreadystatechange = function (event) {
        if (xhr.readyState === 1) {
          isSettled = false;
        }
        try {
          // Action
          options.onreadystatechange?.(event, params);
        } finally {
          // Whatever the hook does, or the image load promise never settles.
          settle();
        }
      };

      // Event triggered when downloading an image progresses
      xhr.onprogress = function (oProgress) {
        watch?.onData();

        const loaded = oProgress.loaded; // evt.loaded the bytes browser receive

        let total: number;

        let percentComplete: number;

        if (oProgress.lengthComputable) {
          total = oProgress.total; // evt.total the total bytes seted by the header
          percentComplete = Math.round((loaded / total) * 100);
        }

        const eventData = {
          url,
          imageId,
          loaded,
          total,
          percentComplete,
        };

        triggerEvent(eventTarget, 'cornerstoneimageloadprogress', eventData);

        // Action
        if (options.onprogress) {
          options.onprogress(oProgress, params);
        }
      };
      xhr.onerror = function () {
        errorInterceptor(xhr);
        reject(xhr);
      };

      xhr.onabort = function () {
        errorInterceptor(xhr);
        reject(xhr);
      };
      xhr.send();
    });

  promise.xhr = xhr;

  return promise;
}

export default xhrRequest;
