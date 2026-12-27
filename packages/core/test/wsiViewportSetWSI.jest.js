import WSIViewport from '../src/RenderingEngine/WSIViewport';
import { getConfiguration, setConfiguration } from '../src/init';
import * as WSIUtilities from '../src/utilities/WSIUtilities';

jest.mock('../src/utilities/WSIUtilities', () => ({
  getDicomMicroscopyViewer: jest.fn(),
  loadWSIData: jest.fn(),
  addWSIMiniNavigationOverlayCss: jest.fn(),
}));

describe('WSIViewport.setWSI', () => {
  it('keeps a map that the viewer attaches synchronously in render()', async () => {
    const mapElement = document.createElement('div');
    class VolumeImageViewer {
      render({ container }) {
        container.appendChild(mapElement);
      }
      deactivateDragPanInteraction() {}
      getMap() {
        return { on: () => {} };
      }
    }
    WSIUtilities.getDicomMicroscopyViewer.mockResolvedValue({
      viewer: { VolumeImageViewer },
    });
    WSIUtilities.loadWSIData.mockResolvedValue({ metadata: {} });

    const microscopyElement = document.createElement('div');
    // jsdom has no innerText
    Object.defineProperty(microscopyElement, 'innerText', {
      set(text) {
        this.textContent = text;
      },
    });
    const viewport = Object.assign(Object.create(WSIViewport.prototype), {
      microscopyElement,
      clearDisplaySets: () => {},
      resize: () => {},
    });

    await viewport.setWSI(['wsi:1'], {});

    expect(mapElement.parentElement).toBe(microscopyElement);
    expect(microscopyElement.textContent).toBe('');
  });
});

describe('WSIViewport loading text', () => {
  const original = getConfiguration();

  afterEach(() => {
    setConfiguration(original);
  });

  it('goes through the translate hook', () => {
    setConfiguration({
      ...original,
      translate: (key) => (key === 'wsi.loading' ? 'Wird geladen' : undefined),
    });
    // Never resolves, so the loading text stays.
    WSIUtilities.getDicomMicroscopyViewer.mockReturnValue(
      new Promise(() => {})
    );
    const microscopyElement = document.createElement('div');
    const viewport = Object.assign(Object.create(WSIViewport.prototype), {
      microscopyElement,
      clearDisplaySets: () => {},
    });

    viewport.setWSI(['wsi:1'], {});

    expect(microscopyElement.innerText).toBe('Wird geladen');
  });
});

describe('WSIViewport status text', () => {
  const original = getConfiguration();
  let language;

  beforeEach(() => {
    language = 'en';
    setConfiguration({
      ...original,
      translate: (key) =>
        language === 'en' ? undefined : `${language} ${key}`,
    });
  });

  afterEach(() => {
    setConfiguration(original);
  });

  function createViewport() {
    const element = document.createElement('div');
    element.appendChild(document.createElement('div'));
    const canvas = document.createElement('canvas');
    element.firstElementChild.appendChild(canvas);
    const viewport = new WSIViewport({
      id: 'wsi',
      element,
      canvas,
      renderingEngineId: 'engine',
      type: 'wholeSlide',
      defaultOptions: {},
    });
    const textOf = () =>
      element.querySelector('.DicomMicroscopyViewer').innerText;

    return { viewport, textOf };
  }

  it('follows a change of the language on the next render', async () => {
    const { viewport, textOf } = createViewport();
    expect(textOf()).toBe('Initial');
    language = 'de';
    viewport.customRenderViewportToCanvas();
    expect(textOf()).toBe('de wsi.initial');

    // A failed load leaves the loading text.
    WSIUtilities.getDicomMicroscopyViewer.mockRejectedValue(new Error('load'));
    await expect(viewport.setWSI(['wsi:1'], {})).rejects.toThrow('load');
    expect(textOf()).toBe('de wsi.loading');
    language = 'fr';
    viewport.customRenderViewportToCanvas();
    expect(textOf()).toBe('fr wsi.loading');
  });

  it('writes no text over a slide', async () => {
    class VolumeImageViewer {
      render() {}
      deactivateDragPanInteraction() {}
      getMap() {
        return { on: () => {}, updateSize: () => {} };
      }
    }
    WSIUtilities.getDicomMicroscopyViewer.mockResolvedValue({
      viewer: { VolumeImageViewer },
    });
    WSIUtilities.loadWSIData.mockResolvedValue({ metadata: {} });
    const { viewport, textOf } = createViewport();
    viewport.resize = () => {};
    await viewport.setWSI(['wsi:1'], {});
    expect(textOf()).toBe('');

    language = 'de';
    viewport.customRenderViewportToCanvas();
    expect(textOf()).toBe('');
  });
});

describe('WSIViewport coordinates', () => {
  it('converts world to index for a slide with a depth of 0', () => {
    const { getWSIImageDataMetadata } = jest.requireActual(
      '../src/utilities/WSIUtilities'
    );
    const viewport = Object.create(WSIViewport.prototype);
    viewport.metadata = getWSIImageDataMetadata({
      imageIds: ['wsi:1'],
      metadataDicomweb: [
        {
          NumberOfFrames: 1,
          TotalPixelMatrixColumns: 2000,
          TotalPixelMatrixRows: 1000,
          ImageOrientationSlide: [0, -1, 0, -1, 0, 0],
          ImagedVolumeWidth: 20,
          ImagedVolumeHeight: 10,
          ImagedVolumeDepth: 0,
        },
      ],
    });

    const index = viewport.worldToIndex(viewport.indexToWorld([1500, 400, 0]));

    expect(index[0]).toBeCloseTo(1500, 2);
    expect(index[1]).toBeCloseTo(400, 2);
  });
});
