/** Contour Geometric Type (3006,0042) of an RTSTRUCT. */
enum ContourType {
  /** A single point, such as an isocenter or another marker. */
  POINT = 'POINT',
  /** An open line on one plane. */
  OPEN_PLANAR = 'OPEN_PLANAR',
  /** An open line that leaves its plane, such as a catheter. */
  OPEN_NONPLANAR = 'OPEN_NONPLANAR',
  /** A region on one plane. The last point joins the first. */
  CLOSED_PLANAR = 'CLOSED_PLANAR',
  /** A boundary of a region with holes. All contours of the ROI have it. */
  CLOSEDPLANAR_XOR = 'CLOSEDPLANAR_XOR',
}

export default ContourType;
