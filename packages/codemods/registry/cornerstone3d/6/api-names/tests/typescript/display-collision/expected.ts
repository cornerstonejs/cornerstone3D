import { display as cornerstoneDisplay, annotation } from '@cornerstonejs/tools';

function hide(display) {
  cornerstoneDisplay.setVisible({ annotationUID: uid }, false);
}
