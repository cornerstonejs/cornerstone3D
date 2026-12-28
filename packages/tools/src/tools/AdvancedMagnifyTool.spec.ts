import AdvancedMagnifyTool from './AdvancedMagnifyTool';
import { MouseBindings } from '../enums';

describe('AdvancedMagnifyTool configuration', () => {
  it('uses the configured zoom factor list', () => {
    const tool = new AdvancedMagnifyTool({
      configuration: { magnifyingGlass: { zoomFactorList: [2, 4] } },
    });

    expect(tool.configuration.magnifyingGlass.zoomFactorList).toEqual([2, 4]);
  });

  it('uses a configured zoom factor list set later with setConfiguration', () => {
    const tool = new AdvancedMagnifyTool();

    tool.setConfiguration({
      magnifyingGlass: { zoomFactorList: [5, 4.5, 4] },
    });

    expect(tool.configuration.magnifyingGlass.zoomFactorList).toEqual([
      5, 4.5, 4,
    ]);
  });

  it('uses a configured binding without the default modifier key', () => {
    const tool = new AdvancedMagnifyTool({
      configuration: {
        actions: {
          showZoomFactorsList: {
            bindings: [{ mouseButton: MouseBindings.Secondary }],
          },
        },
      },
    });

    expect(tool.configuration.actions.showZoomFactorsList).toEqual({
      method: 'showZoomFactorsList',
      bindings: [{ mouseButton: MouseBindings.Secondary }],
    });
  });

  it('keeps the lists of two tool instances apart', () => {
    const zoomFactorList = [2, 4];
    const configured = new AdvancedMagnifyTool({
      configuration: { magnifyingGlass: { zoomFactorList } },
    });
    const standard = new AdvancedMagnifyTool();

    configured.setConfiguration({ magnifyingGlass: { zoomFactorList: [] } });

    expect(configured.configuration.magnifyingGlass.zoomFactorList).toEqual([]);
    expect(standard.configuration.magnifyingGlass.zoomFactorList).toEqual([
      1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5,
    ]);
    expect(zoomFactorList).toEqual([2, 4]);
  });

  // Guard: passes before and after the change.
  it('keeps the default zoom factor list and binding without a configuration', () => {
    const tool = new AdvancedMagnifyTool();

    expect(tool.configuration.magnifyingGlass.zoomFactorList).toEqual([
      1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5,
    ]);
    expect(tool.configuration.actions.showZoomFactorsList.bindings).toEqual([
      expect.objectContaining({
        mouseButton: MouseBindings.Secondary,
        modifierKey: expect.anything(),
      }),
    ]);
  });
});
