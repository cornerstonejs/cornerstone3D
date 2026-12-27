import { describe, it, expect, afterEach, jest } from '@jest/globals';
import { getConfiguration, setConfiguration } from '../src/init';
import translate from '../src/utilities/translate';
import { fidelityDetailsTextOf } from '../src/RenderingEngine/helpers/fidelityIndicator/fidelityDetailsText';
import { buildViewportFidelityState } from '../src/RenderingEngine/helpers/fidelityIndicator/buildViewportFidelityState';
import { voiLUTFunctionIssueOf } from '../src/RenderingEngine/helpers/fidelityIndicator/fidelityIssues';
import ImageQualityStatus from '../src/enums/ImageQualityStatus';

const original = getConfiguration();

function useHook(hook) {
  setConfiguration({ ...original, translate: hook });
}

afterEach(() => {
  setConfiguration(original);
});

describe('translate', () => {
  it('gives the English text without a hook', () => {
    expect(translate('wsi.loading', 'Loading')).toBe('Loading');
  });

  it('gives the key, the English text and the values to the hook', () => {
    const hook = jest.fn(() => 'Zoomfaktor 1,5');
    useHook(hook);

    expect(
      translate('magnify.zoomFactor', 'Zoom factor 1.5', { zoomFactor: '1.5' })
    ).toBe('Zoomfaktor 1,5');
    expect(hook).toHaveBeenCalledWith('magnify.zoomFactor', 'Zoom factor 1.5', {
      zoomFactor: '1.5',
    });
  });

  it.each([undefined, null, '', '  ', {}])(
    'gives the English text when the hook gives %p',
    (result) => {
      useHook(() => result);

      expect(translate('wsi.loading', 'Loading')).toBe('Loading');
    }
  );

  it('gives the English text when the hook throws', () => {
    useHook(() => {
      throw new Error('no such key');
    });

    expect(translate('wsi.loading', 'Loading')).toBe('Loading');
  });
});

describe('translated fidelity details (FIDELITY-UI-5)', () => {
  it('translates each sentence, with its variable parts', () => {
    const german = {
      'fidelity.details.loading': () => 'Das Bild wird geladen.',
      'fidelity.details.progress': ({ percent }) => `${percent} % geladen.`,
      'fidelity.details.reduction': ({ x, y, z }) =>
        `Reduktion: ${x}/${y}/${z}`,
    };
    useHook((key, defaultText, values) => german[key]?.(values));

    expect(
      fidelityDetailsTextOf({
        cause: 'incompleteLoad',
        transient: true,
        progressive: { loadedFraction: 0.9 },
      }).split('\n')
    ).toEqual([
      'Das Bild wird geladen.',
      '90 % geladen.',
      'Waiting should improve the image.',
    ]);
    expect(
      fidelityDetailsTextOf({
        cause: 'memoryBudget',
        transient: false,
        magnitude: [1, 2, 4],
      })
    ).toContain('Reduktion: 1/2/4');
  });

  it('translates a display issue by its code, and keeps the state in English', () => {
    useHook((key, defaultText, values) =>
      key === 'fidelity.issue.unknownVOILUTFunction'
        ? `Unbekannte VOI-LUT-Funktion ${values.value}`
        : undefined
    );
    const line = {
      label: 'Image',
      imageQualityStatus: ImageQualityStatus.FULL_RESOLUTION,
      reductionFactors: [1, 1, 1],
      fullResolution: true,
      sampleDistanceLod: 1,
      issues: [voiLUTFunctionIssueOf('CUBIC')],
    };
    const state = buildViewportFidelityState([line]);

    expect(state.issues[0].message).toContain('unknown VOI LUT function');
    expect(fidelityDetailsTextOf(state, [line])).toContain(
      'Unbekannte VOI-LUT-Funktion CUBIC'
    );
  });
});
