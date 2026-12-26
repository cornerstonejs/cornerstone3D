import { viewportSupportsWaveform } from '../src/utilities/viewportCapabilities';
import { readContentMode } from '../src/internal/viewportContentMode';
import * as utilities from '../src/utilities';

const noop = () => undefined;

const viewportWithDisplaySets = {
  setDisplaySets: noop,
  addDisplaySet: noop,
  setDisplaySetAppearance: noop,
  setViewState: noop,
  getViewState: noop,
};

const legacyStackViewport = {
  setStack: noop,
  setProperties: noop,
  getCamera: noop,
  getImageData: noop,
};

const waveformViewport = {
  getWaveformData: noop,
  getImageData: noop,
};

const stackModeViewport = {
  ...viewportWithDisplaySets,
  getCurrentMode: () => 'stack',
};
const volumeModeViewport = {
  ...viewportWithDisplaySets,
  getCurrentMode: () => 'volume',
};
const volume3dModeViewport = {
  ...viewportWithDisplaySets,
  getCurrentMode: () => 'volume3d',
};
const ecgModeViewport = {
  ...viewportWithDisplaySets,
  getCurrentMode: () => 'ecg',
};
const emptyModeViewport = {
  ...viewportWithDisplaySets,
  getCurrentMode: () => 'empty',
};

describe('viewportCapabilities — Generic ("next") viewport guards (CS-5/CS-17)', () => {
  describe('readContentMode, the private reader of the library', () => {
    it('returns the content-true mode when the viewport can classify it', () => {
      expect(readContentMode(stackModeViewport)).toBe('stack');
      expect(readContentMode(volumeModeViewport)).toBe('volume');
      expect(readContentMode(volume3dModeViewport)).toBe('volume3d');
      expect(readContentMode(ecgModeViewport)).toBe('ecg');
      expect(readContentMode(emptyModeViewport)).toBe('empty');
    });

    it('returns undefined when the viewport cannot classify its content', () => {
      expect(readContentMode(legacyStackViewport)).toBeUndefined();
      expect(readContentMode(viewportWithDisplaySets)).toBeUndefined();
    });

    it('gives no mode for a legacy type string without getCurrentMode', () => {
      [
        'stack',
        'orthographic',
        'perspective',
        'volume3d',
        'video',
        'wholeSlide',
        'ecg',
      ].forEach((type) => {
        expect(
          readContentMode({ ...legacyStackViewport, type })
        ).toBeUndefined();
      });
    });

    it('does not give a mode for a next or unknown type without getCurrentMode', () => {
      ['planar', 'volume3d', 'video', 'custom', 'toString'].forEach((type) => {
        expect(
          readContentMode({ ...viewportWithDisplaySets, type })
        ).toBeUndefined();
      });
      expect(readContentMode({ type: 42 })).toBeUndefined();
      expect(readContentMode(null)).toBeUndefined();
    });

    it('lets getCurrentMode win over the type', () => {
      const legacyEcg = { type: 'ecg', getCurrentMode: () => 'empty' };
      const adapter = {
        ...viewportWithDisplaySets,
        type: 'planar',
        getCurrentMode: () => 'stack',
      };
      const emptyAdapter = {
        ...viewportWithDisplaySets,
        type: 'planar',
        getCurrentMode: () => 'empty',
      };
      const nextViewport = {
        ...viewportWithDisplaySets,
        type: 'planar',
        getCurrentMode: () => 'volume',
      };

      expect(readContentMode(legacyEcg)).toBe('empty');
      expect(readContentMode(adapter)).toBe('stack');
      expect(readContentMode(emptyAdapter)).toBe('empty');
      expect(readContentMode(nextViewport)).toBe('volume');
    });
  });

  describe('the public surface', () => {
    it('exports no reader of the content mode', () => {
      expect(utilities).not.toHaveProperty('getViewportContentMode');
      expect(utilities).not.toHaveProperty('viewportIsInStackMode');
      expect(utilities).not.toHaveProperty('viewportIsInVolumeMode');
    });
  });

  describe('viewportSupportsWaveform', () => {
    it('returns true when the viewport exposes getWaveformData and getImageData', () => {
      expect(viewportSupportsWaveform(waveformViewport)).toBe(true);
    });

    it('returns false when getWaveformData or getImageData is missing', () => {
      expect(viewportSupportsWaveform({ getWaveformData: noop })).toBe(false);
      expect(viewportSupportsWaveform({ getImageData: noop })).toBe(false);
      expect(viewportSupportsWaveform(viewportWithDisplaySets)).toBe(false);
      expect(viewportSupportsWaveform(legacyStackViewport)).toBe(false);
    });

    it('returns false for null, undefined, and non-objects', () => {
      expect(viewportSupportsWaveform(null)).toBe(false);
      expect(viewportSupportsWaveform(undefined)).toBe(false);
      expect(viewportSupportsWaveform('not-a-viewport')).toBe(false);
    });
  });
});
