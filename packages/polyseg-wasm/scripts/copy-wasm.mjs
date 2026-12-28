import { cp } from 'node:fs/promises';

// TypeScript emits the wrapper. Preserve Emscripten output byte for byte.
await cp(
  new URL('../src/generated/', import.meta.url),
  new URL('../dist/esm/generated/', import.meta.url),
  { recursive: true }
);
