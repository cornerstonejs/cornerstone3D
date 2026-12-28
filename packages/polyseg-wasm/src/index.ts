import createModule from './generated/ICRPolySeg.js';
import { checkedConversions } from './conversions';
import type { PolySegModule, PolySegOptions } from './types.js';

export type {
  Labelmap,
  PolyData,
  PolySegModule,
  PolySegOptions,
} from './types.js';

/** A single WebAssembly module. Reuse it across conversions in the same worker. */
export default class PolySeg {
  private module?: PolySegModule;

  get instance(): PolySegModule {
    if (!this.module) {
      throw new Error(
        'PolySeg is not initialized. Call await polySeg.initialize() first.'
      );
    }
    return this.module;
  }

  async initialize(options: PolySegOptions = {}): Promise<void> {
    const module = await createModule({
      locateFile(file, prefix) {
        return file.endsWith('.wasm')
          ? new URL('./generated/ICRPolySeg.wasm', import.meta.url).href
          : prefix + file;
      },
      ...options,
    });
    this.module = checkedConversions(module);
  }
}
