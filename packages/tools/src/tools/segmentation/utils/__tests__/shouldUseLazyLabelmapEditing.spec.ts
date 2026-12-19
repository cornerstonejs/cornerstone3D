import { getConfig, setConfig } from '../../../../config';
import { shouldUseLazyLabelmapEditing } from '../shouldUseLazyLabelmapEditing';
describe('stroke planning', () => {
  const originalConfig = getConfig();
  afterEach(() => setConfig(originalConfig));
  it('applies pointer events in order unless overwrite decisions need the entire stroke', () => {
    setConfig({} as never);
    expect(shouldUseLazyLabelmapEditing()).toBe(false);
    setConfig({ segmentation: { overwriteMode: 'none' } } as never);
    expect(shouldUseLazyLabelmapEditing()).toBe(true);
  });
});
