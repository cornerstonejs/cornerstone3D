import { BrushTool, Enums, utilities as helpers, annotation as notes } from '@cornerstonejs/tools';
import { state as store } from '@cornerstonejs/tools/annotation';
import { contourSegmentation as ops } from '@cornerstonejs/tools/utilities';
const brush = new BrushTool();
brush.acceptPreview(element);
brush.rejectPreview(element);
const added = Enums.Events.ANNOTATION_ADDED;
store.addChildAnnotation(record, cut);
notes.state.clearParentAnnotation(cut);
helpers.contourSegmentation.createPolylineHole(viewport, record, cut);
ops.getContourHolesData(viewport, record);
function unrelated(ops, notes, brush, Enums) {
  brush.acceptPreview(element);
  notes.state.clearParentAnnotation(cut);
  ops.getContourHolesData(viewport, record);
  return Enums.Events.ANNOTATION_ADDED;
}
