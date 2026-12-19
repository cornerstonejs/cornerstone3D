import { getConfig, getPolySeg, setConfig } from '../src/config';

describe('initializing the configured PolySeg add-on', () => {
  const original = getConfig();
  afterEach(() => setConfig(original));

  it('initializes each add-on once when a viewer changes implementations', () => {
    const first = { init: jest.fn() };
    const second = { init: jest.fn() };

    for (const polySeg of [first, first, second, first, second]) {
      setConfig({ addons: { polySeg } });
      expect(getPolySeg()).toBe(polySeg);
      expect(polySeg.init).toHaveBeenCalledTimes(1);
    }
  });

  it('can retry a failed initialization', () => {
    const init = jest.fn().mockImplementationOnce(() => {
      throw new Error('worker unavailable');
    });
    const polySeg = { init };
    setConfig({ addons: { polySeg } });

    expect(() => getPolySeg()).toThrow('worker unavailable');
    expect(getPolySeg()).toBe(polySeg);
    expect(init).toHaveBeenCalledTimes(2);
  });
});
