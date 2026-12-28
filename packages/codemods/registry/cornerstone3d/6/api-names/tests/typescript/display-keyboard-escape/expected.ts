import { cancelActiveManipulations as stop } from '@cornerstonejs/tools';
viewer.addEventListener('keydown', event => {
  if (event.key === 'Escape') stop(viewport.element);
  if (event.key === 'x') custom();
});
