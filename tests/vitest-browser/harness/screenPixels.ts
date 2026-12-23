// The pixels of an element as the screen shows them, with every layer and
// filter over it. A canvas read would miss both.

import { page } from 'vitest/browser';

/** Gives the `[red, green, blue]` at a point of the element, in CSS pixels. */
export async function readScreen(
  element: HTMLElement
): Promise<(x: number, y: number) => [number, number, number]> {
  const base64 = (await page.screenshot({
    element,
    save: false,
  })) as unknown as string;
  const image = new Image();

  image.src = `data:image/png;base64,${base64}`;
  await image.decode();

  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d') as CanvasRenderingContext2D;

  canvas.width = image.width;
  canvas.height = image.height;
  context.drawImage(image, 0, 0);

  const scale = image.width / element.getBoundingClientRect().width;

  return (x, y) => {
    const [red, green, blue] = context.getImageData(
      Math.round(x * scale),
      Math.round(y * scale),
      1,
      1
    ).data;

    return [red, green, blue];
  };
}
