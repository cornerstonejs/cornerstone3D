import type { Point3, ViewportFidelityState } from '../../../types';
import translate from '../../../utilities/translate';
import {
  type FidelityLine,
  formatReductionFactor,
  isReduced,
  lineHasData,
  lineKind,
} from './fidelityIndicatorState';

/** The fixed sentences of the details, by the last part of their key. */
const TEXTS = {
  fullDetail: 'Image is at full available detail.',
  noData: 'No image data in this viewport yet',
  loading: 'Image is still loading.',
  otherDataLoading: 'Other data is still loading.',
  waitingHelps: 'Waiting should improve the image.',
  waitingDoesNotHelp: 'Waiting will not improve the image.',
  missingFrames: 'Missing frame(s)',
  interaction: 'Detail is reduced while you interact.',
  interactionEnds: 'Full detail returns when interaction stops.',
  displaySpeed: 'Detail is reduced to keep the display fast.',
  lossyDecode: 'Image uses reduced decode quality.',
  deviceLimit: 'Image detail is reduced to fit the limits of this device.',
  memoryLimit: 'Image detail is reduced to fit the available memory.',
  temporarilyReduced: 'Image detail is temporarily reduced.',
  reduced: 'Image detail is reduced.',
};

function textOf(name: keyof typeof TEXTS): string {
  return translate(`fidelity.details.${name}`, TEXTS[name]);
}

/** The keys of the line labels that core gives. */
const DATA_LABEL_KEYS: Record<string, string> = {
  Image: 'fidelity.data.image',
  Labelmap: 'fidelity.data.labelmap',
};

function dataLabelOf({ label }: FidelityLine): string {
  const key = DATA_LABEL_KEYS[label];

  return key ? translate(key, label) : label;
}

/**
 * Clinician-facing hover details from the absolute fidelity record
 * (FIDELITY-UI-5). No GPU / texture / retrieval jargon.
 */
export function fidelityDetailsTextOf(
  state: ViewportFidelityState,
  lines?: FidelityLine[]
): string {
  if (!state.cause && !state.magnitude && !state.progressive) {
    if (state.shownState === 'done' || state.lossy === false) {
      return textOf('fullDetail');
    }

    return textOf('noData');
  }

  // A reduced texture keeps `cause` and `magnitude` at every zoom; the
  // verdict decides whether the reduction is visible.
  if (state.shownState === 'done' || state.lossy === false) {
    return textOf('fullDetail');
  }

  const parts: string[] = [];
  const multi =
    lines && lines.length > 1 ? lines.map(dataLabelOf).filter(Boolean) : [];

  if (multi.length > 1) {
    parts.push(multi.join(', '));
  }

  // Every issue shows, also when another cause decides the label.
  parts.push(
    ...(state.issues ?? []).map(({ code, message, values }) =>
      translate(`fidelity.issue.${code}`, message, values)
    )
  );

  switch (state.cause) {
    case 'incompleteLoad':
      parts.push(textOf('loading'));
      parts.push(...progressLines(state));
      parts.push(textOf('waitingHelps'));
      break;
    case 'missingFrames':
      parts.push(textOf('missingFrames'));
      parts.push(...progressLines(state));
      parts.push(textOf('waitingDoesNotHelp'));
      break;
    case 'performanceTarget':
      if (state.transient) {
        parts.push(textOf('interaction'));
        parts.push(...magnitudeLines(state.magnitude));
        parts.push(textOf('interactionEnds'));
      } else {
        parts.push(textOf('displaySpeed'));
        parts.push(textOf('waitingDoesNotHelp'));
      }
      break;
    case 'lossyDecode':
      parts.push(textOf('lossyDecode'));
      parts.push(...magnitudeLines(state.magnitude));
      parts.push(...waitLine(state.transient));
      break;
    case 'deviceTextureLimit':
      parts.push(textOf('deviceLimit'));
      parts.push(...magnitudeLines(state.magnitude));
      parts.push(textOf('waitingDoesNotHelp'));
      break;
    case 'displayIssue':
      parts.push(textOf('waitingDoesNotHelp'));
      break;
    case 'memoryBudget':
      parts.push(textOf('memoryLimit'));
      parts.push(...magnitudeLines(state.magnitude));
      parts.push(textOf('waitingDoesNotHelp'));
      break;
    default:
      if (state.transient) {
        parts.push(textOf('temporarilyReduced'));
        parts.push(...progressLines(state));
        parts.push(...magnitudeLines(state.magnitude));
        parts.push(textOf('waitingHelps'));
      } else if (state.magnitude && isReduced(state.magnitude)) {
        parts.push(textOf('reduced'));
        parts.push(...magnitudeLines(state.magnitude));
      } else if (state.progressive) {
        parts.push(...progressLines(state));
      } else {
        parts.push(textOf('fullDetail'));
      }
      break;
  }

  // A standing reduction shows first; say so when another part still loads.
  if (
    !state.transient &&
    lines?.some((line) => lineHasData(line) && lineKind(line) === 'loading')
  ) {
    parts.push(textOf('otherDataLoading'));
  }

  return parts.filter(Boolean).join('\n');
}

function progressLines(state: ViewportFidelityState): string[] {
  const fraction = state.progressive?.loadedFraction;

  if (fraction === undefined || !(fraction >= 0)) {
    return [];
  }

  const percent = Math.min(99, Math.floor(100 * fraction));

  return [
    translate('fidelity.details.progress', `${percent}% of data arrived.`, {
      percent,
    }),
  ];
}

function magnitudeLines(magnitude?: Point3): string[] {
  if (!magnitude || !isReduced(magnitude)) {
    return [];
  }

  const [x, y, z] = magnitude.map(formatAxis);

  return [
    translate(
      'fidelity.details.reduction',
      `Reduction: x/${x}, y/${y}, z/${z}`,
      { x, y, z }
    ),
  ];
}

function waitLine(transient?: boolean): string[] {
  if (transient) {
    return [textOf('waitingHelps')];
  }

  return [];
}

function formatAxis(value: number): string {
  if (!Number.isFinite(value) || value <= 0) {
    return '1';
  }

  return formatReductionFactor(value);
}
