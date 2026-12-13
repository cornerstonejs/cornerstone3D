import { display } from '@cornerstonejs/tools';

// Object inference gives each row optional properties for keys found only in
// other rows. This also has to work in applications without strictNullChecks.
const overrides = [
  { target: { segmentationId: 'A' }, visible: false },
  { target: { segmentationId: 'B', segmentIndex: 3 }, visible: false },
  { target: { annotationUID: 'length' }, visible: true },
];
display.update({ overrides });
display.setLocked(
  overrides.map((row) => row.target),
  true
);

// @ts-expect-error A target cannot name both a segmentation and an annotation.
display.setLocked({ segmentationId: 'A', annotationUID: 'length' }, true);
// @ts-expect-error A segment index requires a segmentation ID.
display.setVisible({ annotationUID: 'length', segmentIndex: 1 }, true);
