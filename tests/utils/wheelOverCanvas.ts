import { test, type Locator } from '@playwright/test';

/** The caller positions the pointer. Mobile WebKit rejects Playwright wheel
 * input, so exercise the same DOM listener there with a wheel event. This
 * tests slice navigation separately from touch gesture recognition. */
export async function wheelOverCanvas(canvas: Locator, deltaY: number) {
  const { isMobile } = test.info().project.use;
  const browserName = canvas.page().context().browser()?.browserType().name();
  if (!isMobile || browserName !== 'webkit') {
    await canvas.page().mouse.wheel(0, deltaY);
    return;
  }
  await canvas.evaluate((node, delta) => {
    const box = node.getBoundingClientRect();
    node.dispatchEvent(
      new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        view: window,
        clientX: box.left + box.width / 2,
        clientY: box.top + box.height / 2,
        deltaY: delta,
      })
    );
  }, deltaY);
}
