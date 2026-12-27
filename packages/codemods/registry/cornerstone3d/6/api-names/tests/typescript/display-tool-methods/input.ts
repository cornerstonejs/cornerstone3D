import { AnnotationTool, BrushTool as Paint, ClickSegmentTool } from '@cornerstonejs/tools';
import * as tools from '@cornerstonejs/tools';
import { MarkerLabelmapTool } from '@cornerstonejs/ai';
const brush = new Paint();
brush.hasPreviewData();
new MarkerLabelmapTool().shouldResolvePreviewRequests();
const click = group.getToolInstance(ClickSegmentTool.toolName);
click?.cancelActiveOperation();
new tools.LivewireContourTool().cancelInProgress();
AnnotationTool.createAnnotationMemo(element, record, { deleting: true });
tools.LengthTool.createAnnotationMemo(element, record);
app.cancelActiveOperation();
new OtherBrush().hasPreviewData();
function other(Paint: new () => { hasPreviewData(): boolean }) { new Paint().hasPreviewData(); }
function check(tool: Paint) { return tool.hasPreviewData(); }
const unknown = group.getToolInstance(name);
unknown.shouldResolvePreviewRequests();
const livewire = new tools.LivewireContourTool();
const cancel = livewire['cancelInProgress'];
tools.LabelmapBaseTool.previewData?.preview;
Paint['previewData'] = next;
MarkerLabelmapTool.previewData;
app.previewData;
function shadow(Paint: { previewData: unknown }) { return Paint.previewData; }
