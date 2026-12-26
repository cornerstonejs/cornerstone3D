import type { ActorEntry, ImageActor } from './IActor';

/**
 * Stack input callback type, used to perform operations on the image data
 * after it has been loaded.
 */
type StackInputCallback = (params: {
  /** vtk image actor */
  imageActor: ImageActor;
  /** unique image Id in the cache */
  imageId: string;
}) => unknown;

/**
 * StackInput that can be used to add an image actor  to a viewport. It includes
 * mandatory `imageId` but other options such as `visibility` and `callback`
 * can also be provided
 */
interface IStackInput {
  /** imageId of the image in the cache */
  imageId: string;
  /**
   * The display set id of the image on a planar or a video viewport, which
   * `removeDisplaySet` takes. Without it the image goes under its
   * `representationUID`, else its image id.
   */
  displaySetId?: string;
  /** The data represented by the overlay, for example a segmentation. */
  reference?: ActorEntry['reference'];
  /** Identifier of this overlay within a segmentation. */
  representationUID?: string;
  /**
   * The image of the source that this layer belongs to, such as the slice of a
   * labelmap image. A planar viewport that shows another image by the time it
   * would mount the layer leaves it out.
   */
  sourceImageId?: string;
  /** Ignore the overlay when reporting image fidelity. */
  excludeFromFidelity?: boolean;
  // actorUID of the imageActor being added
  actorUID?: string;
  /** Visibility of the image actor - by default it is true */
  visibility?: boolean;
  /** Callback to be called when the image is added to the viewport */
  callback?: StackInputCallback;
  /** other metadata that is needed for the image */
  [key: string]: unknown;
}

export type { IStackInput, StackInputCallback };
