import { visitExample } from './visitExample';

/** Set the engine before navigation and verify the implementation the demo created. */
export async function visitTiledExample(
  ...args: Parameters<typeof visitExample>
) {
  const [page] = args;
  await page.addInitScript(() => {
    window.IS_TILED = true;
  });
  await visitExample(...args);
  await page.waitForFunction(() => {
    const core = window.cornerstone;
    return core
      ?.getRenderingEngines()
      .some((engine) => engine instanceof core.TiledRenderingEngine);
  });
}
