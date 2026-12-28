import { setTitleAndDescription } from '../../../../utils/demo/helpers';
import { mountExample } from './example';
import { controls } from './controls';

setTitleAndDescription(
  'Compare two phases of one volume',
  'Draw a length on the left. Move the right pane to group 10 to see it there, or share measurements across phases. Paint with the brush, click Reject, then Undo. Refine the restored preview and click Accept.'
);
const root = document.createElement('div');
root.innerHTML = controls;
document.getElementById('content').appendChild(root);
mountExample(root).then(({ dispose }) =>
  window.addEventListener('pagehide', dispose, { once: true })
);
