import type { Point3, ViewportFidelityState } from '../../../types';
import {
  type FidelityLine,
  formatReductionFactor,
  isReduced,
  lineHasData,
  lineKind,
} from './fidelityIndicatorState';

/**
 * Clinician-facing hover details from the absolute fidelity record
 * (FIDELITY-UI-5). No GPU / texture / retrieval jargon.
 */
export function fidelityDetailsTextOf(
  state: ViewportFidelityState,
  lines?: FidelityLine[]
): string {
  if (state.shownState === 'unavailable') {
    return (state.issues ?? []).map(({ message }) => message).join('\n');
  }

  if (!state.cause && !state.magnitude && !state.progressive) {
    if (state.shownState === 'done' || state.lossy === false) {
      return 'Image is at full available detail.';
    }

    return 'No image data in this viewport yet';
  }

  // A reduced texture keeps `cause` and `magnitude` at every zoom; the
  // verdict decides whether the reduction is visible.
  if (state.shownState === 'done' || state.lossy === false) {
    return 'Image is at full available detail.';
  }

  const parts: string[] = [];
  const multi =
    lines && lines.length > 1
      ? lines.map((line) => line.label).filter(Boolean)
      : [];

  if (multi.length > 1) {
    parts.push(multi.join(', '));
  }

  // Every issue shows, also when another cause decides the label.
  parts.push(...(state.issues ?? []).map((issue) => issue.message));

  switch (state.cause) {
    case 'incompleteLoad':
      parts.push('Image is still loading.');
      parts.push(...progressLines(state));
      parts.push('Waiting should improve the image.');
      break;
    case 'missingFrames':
      parts.push('Missing frame(s)');
      parts.push(...progressLines(state));
      parts.push('Waiting will not improve the image.');
      break;
    case 'performanceTarget':
      if (state.transient) {
        parts.push('Detail is reduced while you interact.');
        parts.push(...magnitudeLines(state.magnitude));
        parts.push('Full detail returns when interaction stops.');
      } else {
        parts.push('Detail is reduced to keep the display fast.');
        parts.push('Waiting will not improve the image.');
      }
      break;
    case 'lossyDecode':
      parts.push('Image uses reduced decode quality.');
      parts.push(...magnitudeLines(state.magnitude));
      parts.push(...waitLine(state.transient));
      break;
    case 'deviceTextureLimit':
      parts.push('Image detail is reduced to fit the limits of this device.');
      parts.push(...magnitudeLines(state.magnitude));
      parts.push('Waiting will not improve the image.');
      break;
    case 'displayIssue':
      parts.push('Waiting will not improve the image.');
      break;
    case 'memoryBudget':
      parts.push('Image detail is reduced to fit the available memory.');
      parts.push(...magnitudeLines(state.magnitude));
      parts.push('Waiting will not improve the image.');
      break;
    default:
      if (state.transient) {
        parts.push('Image detail is temporarily reduced.');
        parts.push(...progressLines(state));
        parts.push(...magnitudeLines(state.magnitude));
        parts.push('Waiting should improve the image.');
      } else if (state.magnitude && isReduced(state.magnitude)) {
        parts.push('Image detail is reduced.');
        parts.push(...magnitudeLines(state.magnitude));
      } else if (state.progressive) {
        parts.push(...progressLines(state));
      } else {
        parts.push('Image is at full available detail.');
      }
      break;
  }

  // A standing reduction shows first; say so when another part still loads.
  if (
    !state.transient &&
    lines?.some((line) => lineHasData(line) && lineKind(line) === 'loading')
  ) {
    parts.push('Other data is still loading.');
  }

  return parts.filter(Boolean).join('\n');
}

function progressLines(state: ViewportFidelityState): string[] {
  const fraction = state.progressive?.loadedFraction;

  if (fraction === undefined || !(fraction >= 0)) {
    return [];
  }

  const percent = Math.min(99, Math.floor(100 * fraction));

  return [`${percent}% of data arrived.`];
}

function magnitudeLines(magnitude?: Point3): string[] {
  if (!magnitude || !isReduced(magnitude)) {
    return [];
  }

  return [
    `Reduction: x/${formatAxis(magnitude[0])}, y/${formatAxis(magnitude[1])}, z/${formatAxis(magnitude[2])}`,
  ];
}

function waitLine(transient?: boolean): string[] {
  if (transient) {
    return ['Waiting should improve the image.'];
  }

  return [];
}

function formatAxis(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return '1';
  }

  return formatReductionFactor(value);
}
