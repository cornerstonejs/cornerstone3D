import { AsyncDicomReader } from '@dcmjs-org/legacy';
import { DeflatedReadBufferStream } from '@dcmjs-org/core';
import { MetadataModules, TransferSyntaxes } from '../../enums';
import { addAddProvider, addTypedProvider } from '../../metaData';
import { MetaDataIterator, NaturalTagListener } from '../dicomStream';
import { baseImageIdQueryFilter } from './imageIdsProviders';

const NATURAL_BASE_IMAGE_ID_FILTER_PRIORITY = 60_000;
const NATURALIZED_ADD_HANDLER_PRIORITY = 30_000;

type Part10Input =
  | ArrayBuffer
  | Uint8Array
  | (() => ArrayBuffer | Uint8Array | Promise<ArrayBuffer | Uint8Array>);

function toArrayBuffer(part10Value: ArrayBuffer | Uint8Array): ArrayBuffer {
  if (part10Value instanceof ArrayBuffer) {
    return part10Value;
  }
  return part10Value.buffer.slice(
    part10Value.byteOffset,
    part10Value.byteOffset + part10Value.byteLength
  );
}

async function resolvePart10Input(part10: Part10Input): Promise<ArrayBuffer> {
  const resolvedValue = typeof part10 === 'function' ? await part10() : part10;
  if (
    !(resolvedValue instanceof ArrayBuffer) &&
    !(resolvedValue instanceof Uint8Array)
  ) {
    throw new Error('part10 must resolve to ArrayBuffer or Uint8Array');
  }
  return toArrayBuffer(resolvedValue);
}

/**
 * Converts DICOMweb JSON-style metadata into a NATURALIZED object
 * using the standard metadata iterator/listener pipeline.
 */
export function naturalizeDicomwebMetadata(metadata: Record<string, unknown>) {
  const iterator = new MetaDataIterator(metadata);
  const listener = NaturalTagListener.createMetadataListener();
  listener.startObject();
  iterator.syncIterator(listener);
  return listener.pop();
}

/** The parts of dcmjs's `AsyncDicomReader` used here; dcmjs has no types. */
type Part10Reader = {
  stream: { addBuffer(buffer: ArrayBuffer): void; setComplete(): void };
  syntax: string | string[];
  dict: Record<string, unknown>;
  readMeta(options?: unknown): Promise<unknown>;
  readFile(options: { listener: unknown }): Promise<unknown>;
};

const DicomReader: new () => Part10Reader = AsyncDicomReader;

/**
 * Reads a Part 10 file like `AsyncDicomReader`, and inflates the data set of
 * Deflated Explicit VR Little Endian, which that reader reads as raw tags.
 * Only the data set is deflated, never the file meta information, so the
 * rest of the file is inflated once, right after the meta is read, and the
 * data set is read from the inflated bytes. The meta, the transfer syntax
 * and the listener stay as they are.
 */
class InflatingDicomReader extends DicomReader {
  async readMeta(options?: unknown) {
    const meta = await super.readMeta(options);

    if (this.syntax === TransferSyntaxes.DEFLATED_EXPLICIT_VR_LITTLE_ENDIAN) {
      try {
        this.stream = new DeflatedReadBufferStream(this.stream);
      } catch (error) {
        // pako throws a string for corrupt data, and a truncated stream
        // inflates to nothing.
        throw new Error(
          `The deflated data set of this Part 10 file does not inflate, so the file is truncated or corrupt (${error instanceof Error ? error.message : String(error)})`
        );
      }
    }

    return meta;
  }
}

/**
 * Naturalizes a Part10 payload into a DICOM dictionary-like object.
 *
 * Supports direct binary input or a lazy resolver function and preserves
 * transfer syntax information on the returned naturalized object. A
 * deflated data set (Deflated Explicit VR Little Endian) is inflated; one
 * that does not inflate rejects, so nothing is cached for it.
 */
export async function naturalizePart10Buffer(part10: Part10Input) {
  const arrayBuffer = await resolvePart10Input(part10);
  const reader = new InflatingDicomReader();
  const listener = NaturalTagListener.createMetadataListener();

  reader.stream.addBuffer(arrayBuffer);
  reader.stream.setComplete();
  await reader.readFile({ listener });

  const naturalized = reader.dict;
  const transferSyntaxUid = reader.syntax;
  if (transferSyntaxUid) {
    naturalized.TransferSyntaxUID = Array.isArray(transferSyntaxUid)
      ? transferSyntaxUid[0]
      : transferSyntaxUid;
  }

  return naturalized;
}

/**
 * Add-path NATURALIZED provider that handles sync `{ dicomwebJson }` and async
 * `{ part10Buffer }` ingestion.
 */
function naturalizedAddProvider(next, query: string, data, options) {
  const dicomwebJson = options?.dicomwebJson ?? options?.metadata;
  if (dicomwebJson && typeof dicomwebJson === 'object') {
    return naturalizeDicomwebMetadata(dicomwebJson as Record<string, unknown>);
  }

  const part10Buffer = options?.part10Buffer ?? options?.part10;
  if (part10Buffer) {
    return naturalizePart10Buffer(part10Buffer as Part10Input);
  }

  return next(query, data, options);
}

/**
 * Registers NATURALIZED-related handlers for read and add paths:
 * - base-image-id query normalization filter
 * - sync/async ingestion through add-path providers
 */
export function registerNaturalizedHandlers() {
  addTypedProvider(MetadataModules.NATURALIZED, baseImageIdQueryFilter, {
    priority: NATURAL_BASE_IMAGE_ID_FILTER_PRIORITY,
  });
  addAddProvider(MetadataModules.NATURALIZED, baseImageIdQueryFilter, {
    priority: NATURAL_BASE_IMAGE_ID_FILTER_PRIORITY,
  });
  addAddProvider(MetadataModules.NATURALIZED, naturalizedAddProvider, {
    priority: NATURALIZED_ADD_HANDLER_PRIORITY,
  });
}
