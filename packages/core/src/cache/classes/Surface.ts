import type { SurfaceData, Point3, RGB } from '../../types';

type SurfaceProps = SurfaceData;

/**
 * Surface class for storing surface data
 * Each Surface represents a single segment in a 3D volume.
 */
export class Surface {
  readonly id: string;
  readonly frameOfReferenceUID: string;
  private _color: RGB = [200, 0, 0]; // default color
  private _points: SurfaceData['points'];
  private _polys: SurfaceData['polys'];
  private _segmentIndex: number;
  private _centroid: Point3;
  private _visible: boolean;

  /**
   * Creates an instance of Surface.
   * @param {SurfaceProps} props - The properties to initialize the Surface with.
   */
  constructor(props: SurfaceProps) {
    this.id = props.id;
    this._points = props.points;
    this._polys = props.polys;
    this._color = props.color ?? this._color;
    this.frameOfReferenceUID = props.frameOfReferenceUID;
    this._segmentIndex = props.segmentIndex;
    this._updateCentroid();
    this._visible = true;
  }

  /** Use the actual storage for transferred data. Preserve the historic
   * four-byte estimate for regular JS arrays. */
  get sizeInBytes(): number {
    const { points, polys } = this;
    return (
      (Array.isArray(points) ? points.length * 4 : points.byteLength) +
      (Array.isArray(polys) ? polys.length * 4 : polys.byteLength)
    );
  }

  /**
   * Updates the centroid of the surface.
   * @private
   */
  private _updateCentroid(): void {
    const numberOfPoints = this._points.length / 3;
    let sumX = 0,
      sumY = 0,
      sumZ = 0;

    for (let i = 0; i < this._points.length; i += 3) {
      sumX += this._points[i];
      sumY += this._points[i + 1];
      sumZ += this._points[i + 2];
    }

    this._centroid = [
      sumX / numberOfPoints,
      sumY / numberOfPoints,
      sumZ / numberOfPoints,
    ];
  }

  /**
   * Gets the color of the surface.
   * @returns {RGB} The color of the surface.
   */
  get color(): RGB {
    return this._color;
  }

  /**
   * Sets the color of the surface.
   * @param {RGB} color - The new color for the surface.
   */
  set color(color: RGB) {
    this._color = color;
  }

  /**
   * Gets the points of the surface.
   * @returns The points of the surface.
   */
  get points(): SurfaceData['points'] {
    return this._points;
  }

  /**
   * Sets the points of the surface and updates the centroid.
   * @param points - The new points for the surface.
   */
  set points(points: SurfaceData['points']) {
    this._points = points;
    this._updateCentroid();
  }

  /**
   * Gets the polygons of the surface.
   * @returns The polygons of the surface.
   */
  get polys(): SurfaceData['polys'] {
    return this._polys;
  }

  /**
   * Sets the polygons of the surface.
   * @param polys - The new polygons for the surface.
   */
  set polys(polys: SurfaceData['polys']) {
    this._polys = polys;
  }

  /**
   * Gets the segment index of the surface.
   * @returns {number} The segment index of the surface.
   */
  get segmentIndex(): number {
    return this._segmentIndex;
  }

  /**
   * Gets the visibility of the surface.
   */
  get visible(): boolean {
    return this._visible;
  }

  /**
   * Sets the visibility of the surface.
   * @param {boolean} visible - The new visibility for the surface.
   */
  set visible(visible: boolean) {
    this._visible = visible;
  }

  /**
   * Gets the centroid of the surface.
   * @returns {Point3} The centroid of the surface.
   */
  get centroid(): Point3 {
    return this._centroid;
  }

  /**
   * Gets a flat array of all points.
   * @returns A flat array of all points.
   */
  get flatPointsArray(): SurfaceData['points'] {
    return this._points;
  }

  /**
   * Gets the total number of points in the surface.
   * @returns {number} The total number of points.
   */
  get totalNumberOfPoints(): number {
    return this._points.length / 3;
  }
}
