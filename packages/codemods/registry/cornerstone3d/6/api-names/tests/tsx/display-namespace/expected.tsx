import * as cst from '@cornerstonejs/tools';

cst.annotation.visibility['setAnnotationVisibility'](nextId(), getEye());
function reset(cst) {
  cst.annotation.visibility.setAnnotationVisibility(uid, false);
}
const Locked = () => <button disabled={cst.annotation.locking.isAnnotationLocked(annotationUID)} />;
