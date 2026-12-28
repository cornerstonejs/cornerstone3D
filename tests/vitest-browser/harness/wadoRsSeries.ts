import {
  Enums,
  getWebWorkerManager,
  metaData,
  type Types,
} from '@cornerstonejs/core';
import {
  init as initDicomImageLoader,
  wadors,
} from '../../../packages/dicomImageLoader/src';
import { wait } from './wait';

// A series that the real WADO-RS loader fetches, parses and decodes. Each frame
// request waits until the test answers it, so the order of the deliveries is
// the one that the test says.

const ROWS = 32;
/** Millimetres from slice to slice, so a pixel of a pane lies in one slice. */
export const SLICE_SPACING = 4;
const BOUNDARY = 'frame-boundary';
const { MetadataModules } = Enums;

/** One frame request of the loader. */
export interface FrameRequest {
  slice: number;
  /** The phase of a 4D series, from 1. */
  phase: number;
  /** Whether the reduced rendition of the frame was asked for. */
  lossy: boolean;
}

export interface WadoRsSeries {
  imageIds: string[];
  /** The requests that the loader sent so far, in order. */
  sent: FrameRequest[];
  /** The requests that wait for an answer. */
  waiting: () => FrameRequest[];
  /** Answers the waiting requests that match, all of them by default. */
  answer: (
    matches?: (request: FrameRequest) => boolean,
    status?: 'ok' | 'error'
  ) => Promise<void>;
  /** Answers the requests as they come, until the loader sends no more. */
  finish: (status?: 'ok' | 'error') => Promise<void>;
  /** Answers every request at once from now on, or lets them wait again. */
  answerAtOnce: (atOnce: boolean) => void;
  unregister: () => Promise<void>;
}

/** The retrieve option that asks for the reduced rendition of a frame. */
export const LOSSY_RENDITION = {
  framesPath: '/lossy/',
  imageQualityStatus: Enums.ImageQualityStatus.LOSSY,
};

/** Longer than a worker takes to start and to decode on a busy machine. */
const DECODE_LIMIT_MS = 10000;

/** Lets what follows an answer run: the cache, the panes, the next requests. */
export const settle = () => wait(80);

function multipart(value: number): Blob {
  const pixels = new Int16Array(ROWS * ROWS).fill(value);

  return new Blob(
    [
      `--${BOUNDARY}\r\nContent-Type: application/octet-stream; transfer-syntax=1.2.840.10008.1.2.1\r\n\r\n`,
      pixels,
      `\r\n--${BOUNDARY}--`,
    ],
    {
      type: `multipart/related; type="application/octet-stream"; boundary=${BOUNDARY}`,
    }
  );
}

/**
 * @param phases - more than one makes a 4D series, whose image ids give all
 *   slices of a phase, then those of the next
 * @param attributes - the DICOMweb attributes of a slice, which the loader then
 *   gives the metadata from; without them the test gives the metadata itself
 * @param value - the grey of a slice, `lossyValue` the one of its reduced
 *   rendition
 */
export function registerWadoRsSeries({
  name,
  slices,
  phases = 1,
  frameOfReferenceUID = `${name}-frame`,
  attributes,
  value,
  lossyValue = value,
}: {
  name: string;
  slices: number;
  phases?: number;
  frameOfReferenceUID?: string;
  attributes?: (
    slice: number
  ) => Record<string, { vr: string; Value?: unknown[] }>;
  value: (slice: number, phase: number) => number;
  lossyValue?: (slice: number, phase: number) => number;
}): WadoRsSeries {
  const root = `https://pacs.invalid/${name}`;
  const imageIds = Array.from(
    { length: slices * phases },
    (_, instance) => `wadors:${root}/instances/${instance}/frames/1`
  );
  const sent: FrameRequest[] = [];
  const held = new Map<FrameRequest, (status: 'ok' | 'error') => void>();
  const urls: string[] = [];
  let atOnce = false;

  // The answers on their way: requests that did not end, and frames in a
  // worker. The first decode waits until its worker has started.
  let underway = 0;
  const workers = getWebWorkerManager();
  const executeTask = workers.executeTask;

  workers.executeTask = (...args: Parameters<typeof executeTask>) => {
    underway++;

    return executeTask.apply(workers, args).finally(() => underway--);
  };

  async function settleAnswers() {
    const limit = performance.now() + DECODE_LIMIT_MS;

    do {
      await settle();
    } while (underway > 0 && performance.now() < limit);
  }

  function requestOf(url: string): FrameRequest {
    const instance = Number(url.split('/instances/')[1].split('/')[0]);

    return {
      slice: instance % slices,
      phase: Math.floor(instance / slices) + 1,
      lossy: url.includes('/lossy/'),
    };
  }

  function respond(xhr: XMLHttpRequest, request: FrameRequest, status: string) {
    const url = URL.createObjectURL(
      multipart(
        (request.lossy ? lossyValue : value)(request.slice, request.phase)
      )
    );

    if (status === 'error') {
      // The request of a url that is gone ends with a network error.
      URL.revokeObjectURL(url);
    } else {
      urls.push(url);
    }
    xhr.open('get', url, true);
    xhr.responseType = 'arraybuffer';
    underway++;
    xhr.addEventListener('loadend', () => underway--, { once: true });
  }

  const requests = new WeakMap<XMLHttpRequest, FrameRequest>();

  initDicomImageLoader({
    maxWebWorkers: 2,
    open: (xhr: XMLHttpRequest, url: string) => {
      const request = requestOf(url);

      sent.push(request);
      requests.set(xhr, request);
      xhr.open('get', 'about:blank', true);
    },
    beforeSend: async (xhr: XMLHttpRequest) => {
      const request = requests.get(xhr);
      const status = atOnce
        ? 'ok'
        : await new Promise<'ok' | 'error'>((resolve) =>
            held.set(request, resolve)
          );

      respond(xhr, request, status);
      return {};
    },
  });
  wadors.register();

  const provider = (type: string, imageId: unknown) => {
    if (typeof imageId !== 'string' || !imageId.startsWith(`wadors:${root}/`)) {
      return;
    }

    const { slice, phase } = requestOf(imageId);

    return {
      ...(phases > 1 && { TemporalPositionIdentifier: phase }),
      [MetadataModules.IMAGE_PLANE]: {
        frameOfReferenceUID,
        rows: ROWS,
        columns: ROWS,
        rowCosines: [1, 0, 0] as Types.Point3,
        columnCosines: [0, 1, 0] as Types.Point3,
        imageOrientationPatient: [1, 0, 0, 0, 1, 0],
        imagePositionPatient: [0, 0, slice * SLICE_SPACING] as Types.Point3,
        pixelSpacing: [1, 1],
        rowPixelSpacing: 1,
        columnPixelSpacing: 1,
        sliceThickness: SLICE_SPACING,
      },
      [MetadataModules.IMAGE_PIXEL]: {
        rows: ROWS,
        columns: ROWS,
        bitsAllocated: 16,
        bitsStored: 16,
        highBit: 15,
        samplesPerPixel: 1,
        pixelRepresentation: 1,
        photometricInterpretation: 'MONOCHROME2',
      },
      [MetadataModules.GENERAL_SERIES]: {
        modality: 'MR',
        seriesInstanceUID: name,
      },
      [MetadataModules.MODALITY_LUT]: { rescaleSlope: 1, rescaleIntercept: 0 },
      [MetadataModules.VOI_LUT]: { windowCenter: [128], windowWidth: [256] },
    }[type];
  };

  if (attributes) {
    imageIds.forEach((imageId, instance) =>
      wadors.metaDataManager.add(imageId, {
        '00080060': { vr: 'CS', Value: ['MR'] },
        '00280002': { vr: 'US', Value: [1] },
        '00280004': { vr: 'CS', Value: ['MONOCHROME2'] },
        '00280010': { vr: 'US', Value: [ROWS] },
        '00280011': { vr: 'US', Value: [ROWS] },
        '00280100': { vr: 'US', Value: [16] },
        '00280101': { vr: 'US', Value: [16] },
        '00280102': { vr: 'US', Value: [15] },
        '00280103': { vr: 'US', Value: [1] },
        ...attributes(instance % slices),
      } as Parameters<typeof wadors.metaDataManager.add>[1])
    );
  } else {
    metaData.addProvider(provider, 20000);
  }

  async function answer(
    matches: (request: FrameRequest) => boolean = () => true,
    status: 'ok' | 'error' = 'ok'
  ) {
    for (const [request, resolve] of [...held]) {
      if (matches(request)) {
        held.delete(request);
        resolve(status);
      }
    }
    await settleAnswers();
  }

  return {
    imageIds,
    sent,
    waiting: () => [...held.keys()],
    answer,
    finish: async (status = 'ok') => {
      for (let quiet = 0; quiet < 3; ) {
        quiet = held.size ? 0 : quiet + 1;
        await answer(undefined, status);
      }
    },
    answerAtOnce: (next) => {
      atOnce = next;
    },
    unregister: async () => {
      // The loader still decodes the last answers.
      atOnce = true;
      await answer();
      workers.executeTask = executeTask;
      metaData.removeProvider(provider);
      urls.forEach((url) => URL.revokeObjectURL(url));
    },
  };
}
