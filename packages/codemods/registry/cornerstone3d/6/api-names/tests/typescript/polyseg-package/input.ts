import ICRPolySeg from '@icr/polyseg-wasm';
import launcher from "@icr/polyseg-wasm/js";
export { default as wasm } from '@icr/polyseg-wasm/wasm';
const load = () => import('@icr/polyseg-wasm');
const bytes = require('@icr/polyseg-wasm/wasm');
const instance = new ICRPolySeg();
