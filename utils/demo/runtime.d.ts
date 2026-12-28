/** Globals provided by the example runner and initDemo. */
interface Window {
  IS_PLAYWRIGHT?: boolean;
  IS_TILED?: boolean;
  PUBLIC_URL?: string;
  PUBLIC_LIB_URL?: string;
  cornerstone: typeof import('@cornerstonejs/core');
  cornerstoneTools: typeof import('@cornerstonejs/tools');
  renderingEngine?: import('@cornerstonejs/core').RenderingEngine;
}

interface ImportMeta {
  webpackContext(
    directory: string,
    options: { recursive: boolean; regExp: RegExp }
  ): { (path: string): unknown; keys(): string[] };
}
