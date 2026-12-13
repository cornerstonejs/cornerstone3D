import { annotation as notes } from '@cornerstonejs/tools';
import { state } from '@cornerstonejs/tools/annotation';
import type { Types } from '@cornerstonejs/core';
declare const viewport: Types.IViewport;
notes.state.getAnnotations({ toolName, FrameOfReferenceUID: 'frame' });
notes.state.removeAnnotations({ toolName: 'Length', FrameOfReferenceUID: 'frame' });
state.getNumberOfAnnotations({ toolName: name, FrameOfReferenceUID: viewport.getFrameOfReferenceUID() });
notes.state.addAnnotation(item);
notes.state.addAnnotation(item, viewport.element);
notes.state.getAnnotations(name, viewport.element);
notes.state.getAnnotations({ collectionId, toolName });
notes.state.removeAnnotations(name, groupKey);
notes.state.addAnnotation(item, frameOfReferenceUID);
notes.state.removeAnnotations( /* reason */ name, 'frame');
notes.state.addAnnotation(item, getFrameOfReferenceUID());
other.state.getAnnotations(name, 'frame');
function custom(notes) { notes.state.removeAnnotations(name, 'frame'); }
