import ICRPolySeg from '@cornerstonejs/polyseg-wasm';
import launcher from "@cornerstonejs/polyseg-wasm/js";
export { default as wasm } from '@cornerstonejs/polyseg-wasm/wasm';
const load = () => import('@cornerstonejs/polyseg-wasm');
const bytes = require('@cornerstonejs/polyseg-wasm/wasm');
const instance = new ICRPolySeg();
