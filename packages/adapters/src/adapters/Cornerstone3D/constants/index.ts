export const NO_IMAGE_ID = 'none';

export const CS3D_DESIGNATOR = '99CS3D';

export const TEXT_ANNOTATION_POSITION = {
  schemeDesignator: CS3D_DESIGNATOR,
  meaning: 'Text Annotation Position',
  value: 'TextPosition',
};

export const CONTROL_POINTS_CODE = {
  schemeDesignator: CS3D_DESIGNATOR,
  meaning: 'Control Points',
  value: 'ControlPoints',
};

/**
 * The concept name of the TEXT item that adds support for contours with holes:
 * the vertex count of each ring of the closed path, outline first, negative
 * for a ring stored in reverse (for example "4 -4 4"). Readers that do not
 * know it read the path as one polygon whose area already excludes the holes.
 */
export const CONTOUR_RINGS_CODE = {
  schemeDesignator: CS3D_DESIGNATOR,
  meaning: 'Contour Ring Vertex Counts',
  value: 'ContourRings',
};

/**
 * The concept name of the optional TEXT item with each hole's control points
 * and spline type (JSON), for editing holes after import.
 */
export const HOLE_CONTROLS_CODE = {
  schemeDesignator: CS3D_DESIGNATOR,
  meaning: 'Contour Hole Editing Data',
  value: 'HoleControls',
};

export const SPLINE_TYPE_CODE = {
  schemeDesignator: CS3D_DESIGNATOR,
  meaning: 'Spline Type',
  value: 'SplineType',
};

/** The concept name of the HAS CONCEPT MOD item that holds the calibration type of a NUM unit. */
export const CALIBRATION_TYPE_CODE = {
  schemeDesignator: CS3D_DESIGNATOR,
  meaning: 'Pixel Spacing Calibration Type',
  value: 'CalibrationType',
};

/** The coding scheme entry of `99CS3D` for the Coding Scheme Identification Sequence. */
export const CS3D_CODING_SCHEME = {
  CodingSchemeDesignator: CS3D_DESIGNATOR,
  CodingSchemeName: 'Codes used for Cornerstone3D',
  CodingSchemeVersion: '0',
  CodingSchemeResponsibleOrganization:
    'https://github.com/cornerstonejs/cornerstone3D',
};

/** The NUM concept names of intensity values: the calibration does not change them. */
export const INTENSITY_METRICS = new Set([
  'Mean',
  'Standard Deviation',
  'Maximum',
  'Minimum',
]);

export const COMMENT_CODE = {
  schemeDesignator: 'DCM',
  meaning: 'Comment',
  value: '121106',
};

export const fileMetaInformationVersionArray1 = new Uint8Array(2);
fileMetaInformationVersionArray1[1] = 1;

export const fileMetaInformationVersionArray2 = new Uint8Array(2);
fileMetaInformationVersionArray2[1] = 2;

// UUID with 1.0.1 being type 1 (annotation) and version 0.1
export const ImplementationClassUidSRAnnotation =
  '2.25.2470123695996825859949881583571202391.1.0.1';

export const ImplementationClassRtssContours =
  '2.25.2470123695996825859949881583571202391.2.0.1';

export const ImplementationVersionName = {
  Value: ['cs3d-4.8.4'],
  vr: 'SH',
};

const fileMetaInformationVersionArray = new Uint8Array(2);
fileMetaInformationVersionArray[1] = 1;

export const metaSRAnnotation = {
  FileMetaInformationVersion: {
    Value: [fileMetaInformationVersionArray2.buffer],
    vr: 'OB',
  },
  //MediaStorageSOPClassUID
  //MediaStorageSOPInstanceUID: sopCommonModule.sopInstanceUID,
  TransferSyntaxUID: {
    Value: ['1.2.840.10008.1.2'],
    vr: 'UI',
  },
  ImplementationClassUID: {
    Value: [ImplementationClassUidSRAnnotation],
    vr: 'UI',
  },
  ImplementationVersionName: {
    Value: ['cs3d-4.8.4'],
    vr: 'SH',
  },
};

export const metaRTSSContour = {
  ...metaSRAnnotation,
  ImplementationClassUID: {
    Value: [ImplementationClassRtssContours],
    vr: 'UI',
  },
};
