import * as cst from '@cornerstonejs/tools';

cst.display.setVisible({ annotationUID: nextId() }, getEye());
function reset(cst) {
  cst.annotation.visibility.setAnnotationVisibility(uid, false);
}
const Locked = () => <button disabled={(cst.display.inspect({ annotationUID })?.locked ?? false)} />;
