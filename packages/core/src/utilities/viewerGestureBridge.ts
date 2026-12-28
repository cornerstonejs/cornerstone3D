/**
 * A press or a wheel step on a viewport whose viewer moves its view by itself,
 * as the microscopy viewer does with its own wheel, pinch and box zoom.
 */
export type ViewerGesture = {
  element: HTMLDivElement;
  viewportId: string;
  renderingEngineId: string;
  event: WheelEvent | PointerEvent;
  /** The number of fingers on the viewport. Undefined for a mouse. */
  touches?: number;
};

type GestureTaker = (gesture: ViewerGesture) => boolean;

const takers = new Set<GestureTaker>();

/**
 * Internal link between a viewer that Core mounts and the input handling of
 * Tools: a gesture that a tool takes is not one of the viewer.
 *
 * @param taker - Tells whether it takes a gesture.
 * @returns A function that ends it.
 */
export function takeViewerGestures(taker: GestureTaker): () => void {
  takers.add(taker);

  return () => {
    takers.delete(taker);
  };
}

/** Whether something else takes a gesture that the viewer could take. */
export function isGestureTaken(gesture: ViewerGesture): boolean {
  return [...takers].some((taker) => taker(gesture));
}
