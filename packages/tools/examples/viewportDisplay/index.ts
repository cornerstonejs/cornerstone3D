import { setTitleAndDescription } from '../../../../utils/demo/helpers';
import { mountExample } from './example';
import { controls } from './controls';

setTitleAndDescription(
  'Compare two phases of one volume',
  'Draw a length on the left. Move the right pane to group 10 to see it there, or show measurements across phases. Paint with the brush and accept or discard the preview.'
);
const root = document.createElement('div');
root.innerHTML = controls;
document.getElementById('content').appendChild(root);
mountExample(root).then(({ dispose }) =>
  window.addEventListener('pagehide', dispose, { once: true })
);
