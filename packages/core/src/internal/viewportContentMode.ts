/**
 * How a viewport draws what it shows, for the library itself. An application
 * says what a viewport shows and where, and the library decides how: a
 * planar viewport draws the images of a display set as they are or cuts its
 * slices from their volume, and moves to the volume by itself when it turns.
 * The application reads the plane (`getViewReference`), the content
 * (`getDisplaySets`), the family (`viewport.type`) and the render plan
 * (`getRenderPlan`); none of the names here is in the declarations or the
 * exports of the package.
 *
 * - `stack`: a planar display set drawn from its images
 * - `volume`: a planar display set cut from its volume
 * - `volume3d`: a 3D viewport that renders a volume
 * - `geometry3d`: a 3D viewport whose source is a surface
 * - `video`, `wholeSlide`, `ecg`: the content of those families
 * - `empty`: nothing is mounted
 * - `unknown`: a family that does not say
 */
export type ViewportContentMode =
  | 'stack'
  | 'volume'
  | 'volume3d'
  | 'geometry3d'
  | 'video'
  | 'wholeSlide'
  | 'ecg'
  | 'empty'
  | 'unknown';

/**
 * The name of the member of every viewport that gives its content mode. The
 * viewports name the member through this constant, which is a `string` and
 * not a literal type, so that TypeScript leaves the member out of the
 * declarations: at run time it is `getCurrentMode`, which the tools package
 * and the tests read, and an application has no declaration of it.
 */
export const CONTENT_MODE_MEMBER: string = 'getCurrentMode';

type ContentModeReader = (displaySetId?: string) => ViewportContentMode;

/**
 * The content mode of a viewport, or of one of its display sets on a planar
 * viewport, or undefined for an object that is no viewport of this library.
 *
 * @param viewport - The viewport.
 * @param displaySetId - A display set of a planar viewport; the source when
 * not given.
 * @returns The content mode.
 */
export function readContentMode(
  viewport: unknown,
  displaySetId?: string
): ViewportContentMode | undefined {
  const reader = (viewport as Record<string, unknown> | undefined)?.[
    CONTENT_MODE_MEMBER
  ];

  return typeof reader === 'function'
    ? (reader as ContentModeReader).call(viewport, displaySetId)
    : undefined;
}
