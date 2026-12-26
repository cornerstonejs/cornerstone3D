import { annotation as notes } from '@cornerstonejs/tools';
import { state } from '@cornerstonejs/tools/annotation';
import type { Types } from '@cornerstonejs/core';
declare const viewport: Types.IViewport;
notes.state.getAnnotations(toolName, 'frame');
notes.state.removeAnnotations('Length', 'frame');
state.getNumberOfAnnotations(name, viewport.getFrameOfReferenceUID());
notes.state.addAnnotation(item, 'frame');
notes.state.addAnnotation(item, viewport.element);
notes.state.getAnnotations(name, viewport.element);
notes.state.getAnnotations({ collectionId, toolName });
notes.state.removeAnnotations(name, groupKey);
notes.state.addAnnotation(item, frameOfReferenceUID);
notes.state.removeAnnotations( /* reason */ name, 'frame');
notes.state.addAnnotation(item, getFrameOfReferenceUID());
other.state.getAnnotations(name, 'frame');
function custom(notes) { notes.state.removeAnnotations(name, 'frame'); }
