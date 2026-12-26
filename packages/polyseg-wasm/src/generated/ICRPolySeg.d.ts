import type { NativePolySegModule, PolySegOptions } from '../types.js';

export default function createModule(
  options?: PolySegOptions
): Promise<NativePolySegModule>;
