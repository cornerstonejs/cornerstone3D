import { annotation as a } from '@cornerstonejs/tools';
const forUID = '1.2.3';
const count = a.state.getAnnotations({ toolName: 'Length', FrameOfReferenceUID: forUID }).length;
const all = a.state.getAnnotations({ collectionId }).length;
const current = a.state.getAnnotations('Length', viewport.element);
