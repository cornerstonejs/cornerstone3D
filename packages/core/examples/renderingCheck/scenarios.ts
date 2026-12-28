/**
 * The test data and the layouts of the rendering check. Every series is
 * public test data on the server of the examples. The sizes were measured on
 * that server: the number of instances with QIDO, the download from the size
 * of sampled frames (JPEG-LS lossless).
 */
export const WADO_RS_ROOT = 'https://d14fa38qiwhyfd.cloudfront.net/dicomweb';

/** The version of the scenarios: a report records it, so two reports compare. */
export const CHECK_VERSION = 2;

export type SeriesKey =
  | 'ct'
  | 'pt'
  | 'wholeBodyCt'
  | 'wholeBodyPt'
  | 'thinCt'
  | 'thinCtEverySecond';

export type SeriesSpec = {
  label: string;
  StudyInstanceUID: string;
  SeriesInstanceUID: string;
  modality: 'CT' | 'PT';
  /** The slices that the scenario loads. */
  slices: number;
  rows: number;
  columns: number;
  /**
   * Loads every n-th slice of the series by position, which keeps the
   * spacing even over the same length; all of them when absent.
   */
  sliceStep?: number;
  /** What a user downloads, in MB, measured on 18 Dec 2026. */
  downloadMB: number;
};

const PET_CT_STUDY =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.334240657131972136850343327463';
const WHOLE_BODY_STUDY =
  '1.3.6.1.4.1.14519.5.2.1.7009.2403.871108593056125491804754960339';
const THIN_CT_STUDY =
  '1.3.6.1.4.1.14519.5.2.1.99.1071.24993177073256607564948872275593';
const THIN_CT_SERIES =
  '1.3.6.1.4.1.14519.5.2.1.99.1071.13277129293167305892649949655853';

export const SERIES: Record<SeriesKey, SeriesSpec> = {
  ct: {
    label: 'CT of a PET/CT, 135 slices of 512 x 512',
    StudyInstanceUID: PET_CT_STUDY,
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.226151125820845824875394858561',
    modality: 'CT',
    slices: 135,
    rows: 512,
    columns: 512,
    downloadMB: 22,
  },
  pt: {
    label: 'PET of the same study, 135 slices of 128 x 128',
    StudyInstanceUID: PET_CT_STUDY,
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.879445243400782656317561081015',
    modality: 'PT',
    slices: 135,
    rows: 128,
    columns: 128,
    downloadMB: 1.6,
  },
  wholeBodyCt: {
    label: 'Whole-body CT, 311 slices of 512 x 512',
    StudyInstanceUID: WHOLE_BODY_STUDY,
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.367700692008930469189923116409',
    modality: 'CT',
    slices: 311,
    rows: 512,
    columns: 512,
    downloadMB: 49,
  },
  wholeBodyPt: {
    label: 'Whole-body PET, 311 slices of 128 x 128',
    StudyInstanceUID: WHOLE_BODY_STUDY,
    SeriesInstanceUID:
      '1.3.6.1.4.1.14519.5.2.1.7009.2403.780462962868572737240023906400',
    modality: 'PT',
    slices: 311,
    rows: 128,
    columns: 128,
    downloadMB: 3.6,
  },
  thinCt: {
    label: 'Thin-slice CT, 2464 slices of 512 x 512 (0.3 mm apart)',
    StudyInstanceUID: THIN_CT_STUDY,
    SeriesInstanceUID: THIN_CT_SERIES,
    modality: 'CT',
    slices: 2464,
    rows: 512,
    columns: 512,
    downloadMB: 396,
  },
  // Half of the memory of the whole series, which Safari on an iPhone did
  // not hold.
  thinCtEverySecond: {
    label:
      'Full-body CT, 1,232 slices of 512 x 512 (every second slice of the thin-slice CT, 0.6 mm apart)',
    StudyInstanceUID: THIN_CT_STUDY,
    SeriesInstanceUID: THIN_CT_SERIES,
    modality: 'CT',
    slices: 1232,
    rows: 512,
    columns: 512,
    sliceStep: 2,
    downloadMB: 199,
  },
};

/** A place of a DICOM SEG: a point in patient coordinates and its segment. */
export type SegPlace = {
  /** The segment's label in the file, or `background`. */
  label: string;
  /** The segment number at the point; 0 where no segment is. */
  segment: number;
  world: [number, number, number];
};

/** A DICOM SEG on the public server and the places that check it. */
export type DicomSegSpec = {
  /** The series whose slices the SEG labels. */
  series: SeriesKey;
  StudyInstanceUID: string;
  SeriesInstanceUID: string;
  SOPInstanceUID: string;
  /** What a user downloads, in MB (gzip), measured on 18 Dec 2026. */
  downloadMB: number;
  /** CT slices with the places whose segment the file gives. */
  slices: Array<{ through: string; z: number; places: SegPlace[] }>;
};

/**
 * The DICOM SEG of the thin-slice CT: TotalSegmentator's 108 segments as a
 * label map SEG, one frame of 512 x 512 for each CT slice, RLE.
 *
 * The places come from the file alone, decoded with pydicom rather than
 * Cornerstone, and placed with the frame's own position, orientation and
 * pixel spacing. The slices are the middle frames of the heart, the spleen
 * and the urinary bladder. On each slice, a place is the pixel of a segment
 * farthest from that segment's edge, for the four segments where it is
 * farthest (at least 8 pixels, about 8 mm), and one place is the pixel
 * without a segment that is farthest from any segment. They pair left and
 * right, and front and back, so that a flip, a wrong slice or a wrong
 * segment number of the import shows.
 */
export const THIN_CT_SEG: DicomSegSpec = {
  series: 'thinCt',
  StudyInstanceUID: SERIES.thinCt.StudyInstanceUID,
  SeriesInstanceUID:
    '1.2.826.0.1.3680043.10.511.3.87031968437079874720771706917838569',
  SOPInstanceUID:
    '1.2.826.0.1.3680043.10.511.3.68659616802955876214814031790775290',
  downloadMB: 3.4,
  slices: [
    {
      through: 'heart',
      z: 434.5,
      places: [
        {
          label: 'lung_upper_lobe_left',
          segment: 10,
          world: [102.69, 29.57, 434.5],
        },
        {
          label: 'lung_middle_lobe_right',
          segment: 13,
          world: [-75.07, -6.79, 434.5],
        },
        { label: 'heart', segment: 44, world: [59.26, -33.05, 434.5] },
        {
          label: 'lung_lower_lobe_right',
          segment: 14,
          world: [-56.89, 102.29, 434.5],
        },
        { label: 'background', segment: 0, world: [-171.02, -4.77, 434.5] },
      ],
    },
    {
      through: 'spleen',
      z: 296.8,
      places: [
        { label: 'liver', segment: 5, world: [-73.05, -63.35, 296.8] },
        { label: 'spleen', segment: 1, world: [135.01, 60.88, 296.8] },
        { label: 'stomach', segment: 6, world: [101.68, -69.41, 296.8] },
        {
          label: 'autochthon_right',
          segment: 80,
          world: [-5.38, 132.59, 296.8],
        },
        { label: 'background', segment: 0, world: [57.24, -11.84, 296.8] },
      ],
    },
    {
      through: 'urinary bladder',
      z: -34.1,
      places: [
        {
          label: 'gluteus_maximus_left',
          segment: 73,
          world: [158.24, 99.26, -34.1],
        },
        { label: 'hip_left', segment: 70, world: [111.78, 33.61, -34.1] },
        {
          label: 'gluteus_maximus_right',
          segment: 74,
          world: [-46.79, 127.54, -34.1],
        },
        { label: 'femur_right', segment: 69, world: [-69.01, 43.71, -34.1] },
        { label: 'background', segment: 0, world: [29.97, 18.46, -34.1] },
      ],
    },
  ],
};

/** How a layer looks: a CT window, a PET in grey, or a PET over a CT. */
export type Look = 'ct' | 'pet' | 'petOverCt';

export type PaneSpec = {
  id: string;
  label: string;
  orientation: 'axial' | 'sagittal' | 'coronal';
  /** The first layer is the source; a second one is drawn over it. */
  layers: Array<{ series: SeriesKey; look: Look }>;
  /** A maximum intensity projection through the whole volume. */
  mip?: boolean;
  /** CSS grid placement on a wide screen: row and column, from 1. */
  row: number;
  column: number;
  rowSpan?: number;
};

export type ScenarioSpec = {
  id: string;
  title: string;
  /** What a pass proves, in one sentence. */
  proves: string;
  series: SeriesKey[];
  rows: number;
  columns: number;
  panes: PaneSpec[];
  /** A synthetic labelmap on the grid of this series. */
  labelmap?: { series: SeriesKey; kind: 'ellipsoid' | 'petThreshold' };
  /** A DICOM SEG read with Cornerstone's adapters, checked at its places. */
  dicomSeg?: DicomSegSpec;
  /** The pane that the scripted scroll moves through. */
  scrollPane?: string;
  /** The pane that the scripted reformat turns to oblique planes. */
  reformatPane?: string;
  /** The MIP pane that the scripted rotation turns. */
  rotatePane?: string;
  /** Too heavy for a phone on mobile data: unticked there by default. */
  heavy?: boolean;
  /** Unticked everywhere: it runs only when the user ticks it or names it. */
  optIn?: boolean;
  /** The time after which the scenario counts as failed, in ms. */
  timeoutMs: number;
  /** Runs the draw self-test of the library instead of a layout. */
  selfTest?: boolean;
};

const ct = (series: SeriesKey = 'ct') => [{ series, look: 'ct' as Look }];
const pet = (series: SeriesKey = 'pt') => [{ series, look: 'pet' as Look }];
const fusion = (ctSeries: SeriesKey, ptSeries: SeriesKey) => [
  { series: ctSeries, look: 'ct' as Look },
  { series: ptSeries, look: 'petOverCt' as Look },
];

/** Three panes in a row, axial, sagittal and coronal, of one look. */
function mprRow(
  prefix: string,
  name: string,
  layers: PaneSpec['layers'],
  row: number
): PaneSpec[] {
  return (['axial', 'sagittal', 'coronal'] as const).map(
    (orientation, index) => ({
      id: `${prefix}_${orientation}`,
      label: `${name} ${orientation}`,
      orientation,
      layers,
      row,
      column: index + 1,
    })
  );
}

/**
 * The tests of the check page, from light to heavy: the download grows, and
 * so do the number of panes and layers. The thin-slice CT is the heaviest by
 * far and comes last.
 */
export const SCENARIOS: ScenarioSpec[] = [
  {
    id: 'selfTest',
    title: 'Draw self-test',
    proves:
      'The GPU draws 16-bit and float images with the right grey levels. No download.',
    series: [],
    rows: 1,
    columns: 1,
    panes: [],
    selfTest: true,
    timeoutMs: 60000,
  },
  {
    id: 'ctMpr',
    title: 'MPR of a CT',
    proves:
      'Axial, sagittal and coronal planes of a regular CT draw, scroll and turn to oblique planes.',
    series: ['ct'],
    rows: 1,
    columns: 3,
    panes: mprRow('ct', 'CT', ct(), 1),
    scrollPane: 'ct_axial',
    reformatPane: 'ct_sagittal',
    timeoutMs: 180000,
  },
  {
    id: 'ctLabelmap',
    title: 'Labelmap on a CT',
    proves:
      'A labelmap of two segments draws over the CT in the three planes and follows an oblique plane.',
    series: ['ct'],
    rows: 1,
    columns: 3,
    panes: mprRow('seg', 'CT and labelmap', ct(), 1),
    labelmap: { series: 'ct', kind: 'ellipsoid' },
    scrollPane: 'seg_axial',
    reformatPane: 'seg_sagittal',
    timeoutMs: 180000,
  },
  {
    id: 'petMip',
    title: 'PET planes and MIP',
    proves:
      'A PET draws in three planes, and a maximum intensity projection of the whole volume draws and turns.',
    series: ['pt'],
    rows: 1,
    columns: 4,
    panes: [
      ...mprRow('pt', 'PET', pet(), 1),
      {
        id: 'pt_mip',
        label: 'PET MIP',
        orientation: 'coronal',
        layers: pet(),
        mip: true,
        row: 1,
        column: 4,
      },
    ],
    scrollPane: 'pt_axial',
    reformatPane: 'pt_sagittal',
    rotatePane: 'pt_mip',
    timeoutMs: 180000,
  },
  {
    id: 'petCtFusion',
    title: 'CT, PET and fusion in 2 x 2',
    proves:
      'A CT, a PET and the PET drawn over the CT in colour draw side by side; the fusion turns to oblique planes.',
    series: ['ct', 'pt'],
    rows: 2,
    columns: 2,
    panes: [
      {
        id: 'f_ct',
        label: 'CT axial',
        orientation: 'axial',
        layers: ct(),
        row: 1,
        column: 1,
      },
      {
        id: 'f_pt',
        label: 'PET axial',
        orientation: 'axial',
        layers: pet(),
        row: 1,
        column: 2,
      },
      {
        id: 'f_fusion_axial',
        label: 'Fusion axial',
        orientation: 'axial',
        layers: fusion('ct', 'pt'),
        row: 2,
        column: 1,
      },
      {
        id: 'f_fusion_coronal',
        label: 'Fusion coronal',
        orientation: 'coronal',
        layers: fusion('ct', 'pt'),
        row: 2,
        column: 2,
      },
    ],
    scrollPane: 'f_fusion_axial',
    reformatPane: 'f_fusion_coronal',
    timeoutMs: 180000,
  },
  {
    id: 'petCtRows',
    title: 'PET/CT in two rows with a MIP',
    proves:
      'Seven panes of a PET/CT hanging protocol draw at once: CT and PET in three planes and a PET MIP.',
    series: ['ct', 'pt'],
    rows: 2,
    columns: 4,
    panes: [
      ...mprRow('r_ct', 'CT', ct(), 1),
      ...mprRow('r_pt', 'PET', pet(), 2),
      {
        id: 'r_mip',
        label: 'PET MIP',
        orientation: 'coronal',
        layers: pet(),
        mip: true,
        row: 1,
        column: 4,
        rowSpan: 2,
      },
    ],
    scrollPane: 'r_ct_axial',
    reformatPane: 'r_ct_sagittal',
    rotatePane: 'r_mip',
    timeoutMs: 240000,
  },
  {
    id: 'tmtv',
    title: 'Whole-body TMTV layout',
    proves:
      'Ten panes of a whole-body PET/CT draw with a PET labelmap on every pane: CT, PET and fusion in three planes, and a MIP.',
    series: ['wholeBodyCt', 'wholeBodyPt'],
    rows: 3,
    columns: 4,
    panes: [
      ...mprRow('t_ct', 'CT', ct('wholeBodyCt'), 1),
      ...mprRow('t_pt', 'PET', pet('wholeBodyPt'), 2),
      ...mprRow('t_fusion', 'Fusion', fusion('wholeBodyCt', 'wholeBodyPt'), 3),
      {
        id: 't_mip',
        label: 'PET MIP',
        orientation: 'coronal',
        layers: pet('wholeBodyPt'),
        mip: true,
        row: 1,
        column: 4,
        rowSpan: 3,
      },
    ],
    labelmap: { series: 'wholeBodyPt', kind: 'petThreshold' },
    scrollPane: 't_fusion_axial',
    reformatPane: 't_fusion_sagittal',
    rotatePane: 't_mip',
    heavy: true,
    timeoutMs: 300000,
  },
  {
    id: 'thinCtMpr',
    title: 'MPR of a full-body CT, 1,232 slices',
    proves:
      'A full-body CT of 1,232 slices, about 650 MB in memory, draws in three planes, scrolls and turns to oblique planes.',
    series: ['thinCtEverySecond'],
    rows: 1,
    columns: 3,
    panes: mprRow('thin', 'Thin CT', ct('thinCtEverySecond'), 1),
    scrollPane: 'thin_axial',
    reformatPane: 'thin_sagittal',
    heavy: true,
    timeoutMs: 900000,
  },
  {
    id: 'thinCtSeg',
    title: 'DICOM SEG on the 2464-slice CT',
    proves:
      "A DICOM SEG of 108 segments, read by Cornerstone's adapters, draws over the CT in three planes, and on three CT slices each segment is where the file puts it.",
    series: ['thinCt'],
    rows: 1,
    columns: 3,
    panes: mprRow('seg_thin', 'Thin CT and SEG', ct('thinCt'), 1),
    dicomSeg: THIN_CT_SEG,
    scrollPane: 'seg_thin_axial',
    reformatPane: 'seg_thin_sagittal',
    heavy: true,
    optIn: true,
    timeoutMs: 1200000,
  },
];

/**
 * The scenes of the device check (`/debug`) on the whole-body PET/CT of the
 * TMTV test, which the check page does not list: the CT, the PET and their
 * fusion in three planes, and the PET with a MIP.
 */
export const DEVICE_CHECK_SCENARIOS: ScenarioSpec[] = [
  {
    id: 'wholeBodyCtMpr',
    title: 'MPR of a whole-body CT',
    proves:
      'Axial, sagittal and coronal planes of a whole-body CT of 311 slices draw, scroll and turn to oblique planes.',
    series: ['wholeBodyCt'],
    rows: 1,
    columns: 3,
    panes: mprRow('wb_ct', 'CT', ct('wholeBodyCt'), 1),
    scrollPane: 'wb_ct_axial',
    reformatPane: 'wb_ct_sagittal',
    timeoutMs: 180000,
  },
  {
    id: 'wholeBodyPetMpr',
    title: 'MPR of a whole-body PET',
    proves:
      'Axial, sagittal and coronal planes of a whole-body PET of 311 slices draw, scroll and turn to oblique planes.',
    series: ['wholeBodyPt'],
    rows: 1,
    columns: 3,
    panes: mprRow('wb_pt', 'PET', pet('wholeBodyPt'), 1),
    scrollPane: 'wb_pt_axial',
    reformatPane: 'wb_pt_sagittal',
    timeoutMs: 180000,
  },
  {
    id: 'wholeBodyPetMip',
    title: 'Whole-body PET planes and MIP',
    proves:
      'A whole-body PET draws in three planes, and a maximum intensity projection of the whole volume draws and turns.',
    series: ['wholeBodyPt'],
    rows: 1,
    columns: 4,
    panes: [
      ...mprRow('wb_ptmip', 'PET', pet('wholeBodyPt'), 1),
      {
        id: 'wb_ptmip_mip',
        label: 'PET MIP',
        orientation: 'coronal',
        layers: pet('wholeBodyPt'),
        mip: true,
        row: 1,
        column: 4,
      },
    ],
    scrollPane: 'wb_ptmip_axial',
    reformatPane: 'wb_ptmip_sagittal',
    rotatePane: 'wb_ptmip_mip',
    timeoutMs: 180000,
  },
  {
    id: 'wholeBodyFusionMpr',
    title: 'Fusion MPR of a whole-body PET/CT',
    proves:
      'The whole-body PET drawn in colour over its CT draws in three planes, scrolls and turns to oblique planes.',
    series: ['wholeBodyCt', 'wholeBodyPt'],
    rows: 1,
    columns: 3,
    panes: mprRow(
      'wb_fusion',
      'Fusion',
      fusion('wholeBodyCt', 'wholeBodyPt'),
      1
    ),
    scrollPane: 'wb_fusion_axial',
    reformatPane: 'wb_fusion_sagittal',
    timeoutMs: 180000,
  },
];

/**
 * Every scenario: the check page's, then the device check's own. A report
 * numbers its tests, and the folders of their pictures, in this order.
 */
export const ALL_SCENARIOS: ScenarioSpec[] = [
  ...SCENARIOS,
  ...DEVICE_CHECK_SCENARIOS,
];

/** The scenario of an id, or undefined. */
export function getScenario(id: string): ScenarioSpec | undefined {
  return ALL_SCENARIOS.find((scenario) => scenario.id === id);
}

/** The download of a scenario in MB: each series once, and its SEG. */
export function downloadOf(scenario: ScenarioSpec): number {
  return scenario.series.reduce(
    (total, key) => total + SERIES[key].downloadMB,
    scenario.dicomSeg?.downloadMB ?? 0
  );
}

/**
 * The memory of the voxels of a scenario in MB, at 2 bytes a voxel for a CT
 * and 4 for a PET (scaled to SUV), and 1 for the labelmap of a SEG.
 */
export function voxelMemoryOf(scenario: ScenarioSpec): number {
  const voxels = (key: SeriesKey) =>
    SERIES[key].slices * SERIES[key].rows * SERIES[key].columns;
  const seg = scenario.dicomSeg ? voxels(scenario.dicomSeg.series) : 0;

  return Math.round(
    scenario.series.reduce(
      (total, key) =>
        total + (voxels(key) * (SERIES[key].modality === 'PT' ? 4 : 2)) / 1e6,
      seg / 1e6
    )
  );
}
