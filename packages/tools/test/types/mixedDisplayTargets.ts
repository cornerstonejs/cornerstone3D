import { display, setReadOnly } from '@cornerstonejs/tools';

// Object inference gives each row optional properties for keys found only in
// other rows. This also has to work in applications without strictNullChecks.
const targets = [
  { segmentationId: 'A' },
  { segmentationId: 'B', segmentIndex: 3 },
  { annotationUID: 'length' },
];
targets.forEach((target) => display.inspect(target));
// @ts-expect-error A target cannot name both a segmentation and an annotation.
setReadOnly({ segmentationId: 'A', annotationUID: 'length' }, true);
// @ts-expect-error A segment index requires a segmentation ID.
display.inspect({ annotationUID: 'length', segmentIndex: 1 });
