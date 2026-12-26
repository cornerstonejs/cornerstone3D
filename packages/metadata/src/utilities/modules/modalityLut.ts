import type { ModuleTagEntry } from './index';

/** Modality LUT module tags. */
export const tags: ModuleTagEntry[] = [
  'RescaleIntercept',
  'RescaleSlope',
  'RescaleType',
  // Naturalized as `modalityLUTSequence`; when present it defines the modality
  // transformation instead of the rescale (C.11.1)
  'ModalityLUTSequence',
];
