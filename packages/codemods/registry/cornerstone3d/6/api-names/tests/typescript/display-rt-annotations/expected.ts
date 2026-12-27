import { adaptersRT as rt } from '@cornerstonejs/adapters';
rt.Cornerstone3D.RTSS.generateRTSSFromAnnotations(rows, { ...options, segmentation });
rt.Cornerstone3D.RTSS.generateRTSSFromAnnotations([a, b], { segmentation: mask });
rt.Cornerstone3D.RTSS.generateRTSSFromAnnotations(rows);
rt.Cornerstone3D.RTSS.generateRTSSFromAnnotations(rows, { segmentation: mask });
rt.Cornerstone3D.RTSS.generateRTSSFromAnnotations(rows, metadataProvider, DicomMetadataStore);
rt.Cornerstone3D.RTSS.generateRTSSFromAnnotations(mask, rows);
rt.Cornerstone3D.RTSS.generateRTSSFromAnnotations(getMask(), getRows(), options);
other.Cornerstone3D.RTSS.generateRTSSFromAnnotations(mask, rows, options);
function local(rt: { Cornerstone3D: { RTSS: { generateRTSSFromAnnotations(...args: unknown[]): void } } }) { rt.Cornerstone3D.RTSS.generateRTSSFromAnnotations(mask, [a]); }
