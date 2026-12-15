import wasm from '@cornerstonejs/polyseg-wasm/wasm?url';
import * as polySeg from '@cornerstonejs/polymorphic-segmentation';
const label = <span title="@icr/polyseg-wasm">PolySeg</span>;
const other = import('@icr/polyseg-wasm/debug');
const text = '@icr/polyseg-wasm';
function local(require) {
  return require('@icr/polyseg-wasm');
}
function require(path) {
  return path;
}
const custom = require('@icr/polyseg-wasm/js');
