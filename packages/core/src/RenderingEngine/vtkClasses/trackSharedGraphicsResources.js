/**
 * Registers the shared GL resources that an OpenGL mapper node draws with, such
 * as the texture of a colour function, and lets go of them with the node.
 *
 * The render window keeps such a resource by its core object (the function, the
 * scalars) while a node is registered as its user. The mappers of vtk.js count
 * what they use in a closure and release it at their `delete`. A node that
 * builds its buffers itself fills that closure with nothing, so it registers
 * here, and this releases the resources at its `delete` and when it moves to
 * another window. Call it in the constructor of the node, before vtk.js freezes
 * the public API.
 *
 * @param {object} publicAPI - the public API of the node, the user it registers
 * @returns {(renderWindow: object, slot: string, coreObject: object | null | undefined) => void}
 *   Notes that `slot` of the node now draws with the resource of `coreObject`,
 *   in place of the one before. No core object frees the slot.
 */
export default function trackSharedGraphicsResources(publicAPI) {
  const coreObjectOfSlot = new Map();
  let owner;

  const release = (coreObject) => {
    // One core object can serve two slots. A deleted window freed everything.
    if (
      coreObject &&
      ![...coreObjectOfSlot.values()].includes(coreObject) &&
      !owner.isDeleted?.()
    ) {
      owner.unregisterGraphicsResourceUser(coreObject, publicAPI);
    }
  };
  const releaseAll = () => {
    const coreObjects = new Set(coreObjectOfSlot.values());

    coreObjectOfSlot.clear();
    coreObjects.forEach(release);
  };
  const superDelete = publicAPI.delete;

  publicAPI.delete = (...args) => {
    releaseAll();

    return superDelete?.(...args);
  };

  return (renderWindow, slot, coreObject) => {
    if (owner !== renderWindow) {
      releaseAll();
      owner = renderWindow;
    }

    const previous = coreObjectOfSlot.get(slot);

    if (previous === coreObject) {
      return;
    }

    if (coreObject) {
      coreObjectOfSlot.set(slot, coreObject);
      owner.registerGraphicsResourceUser(coreObject, publicAPI);
    } else {
      coreObjectOfSlot.delete(slot);
    }

    release(previous);
  };
}
