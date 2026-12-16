import WSIViewport from '../src/RenderingEngine/WSIViewport';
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
