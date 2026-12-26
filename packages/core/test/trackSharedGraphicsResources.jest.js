import { describe, expect, it, jest } from '@jest/globals';
import trackSharedGraphicsResources from '../src/RenderingEngine/vtkClasses/trackSharedGraphicsResources';

/** The registry of a render window: the users of each core object. */
function renderWindow() {
  const users = new Map();
  let deleted = false;

  return {
    users,
    delete: () => {
      deleted = true;
    },
    isDeleted: () => deleted,
    registerGraphicsResourceUser: (coreObject, user) => {
      users.set(coreObject, (users.get(coreObject) ?? new Set()).add(user));
    },
    unregisterGraphicsResourceUser: (coreObject, user) => {
      if (deleted) {
        throw new Error('the window is gone');
      }

      users.get(coreObject)?.delete(user);
      if (!users.get(coreObject)?.size) {
        users.delete(coreObject);
      }
    },
  };
}

describe('trackSharedGraphicsResources', () => {
  const [red, green] = [{ name: 'red' }, { name: 'green' }];

  it('lets go of what a node used, at a change and with the node', () => {
    const superDelete = jest.fn();
    const node = { delete: superDelete };
    const other = { delete: jest.fn() };
    const window = renderWindow();
    const use = trackSharedGraphicsResources(node);

    trackSharedGraphicsResources(other)(window, 'colour', green);
    use(window, 'colour', red);
    use(window, 'colour', red);
    use(window, 'opacity', green);
    expect(window.users.get(red)).toEqual(new Set([node]));
    use(window, 'colour', green);
    expect(window.users.has(red)).toBe(false);
    use(window, 'opacity', undefined);
    // The other slot still draws with it.
    expect(window.users.get(green)).toEqual(new Set([node, other]));

    node.delete();
    expect(superDelete).toHaveBeenCalledTimes(1);
    expect(window.users.get(green)).toEqual(new Set([other]));
    other.delete();
    expect(window.users.size).toBe(0);
  });

  it('registers again in another window', () => {
    const node = { delete: jest.fn() };
    const [first, second] = [renderWindow(), renderWindow()];
    const use = trackSharedGraphicsResources(node);

    use(first, 'colour', red);
    use(second, 'colour', red);
    expect(first.users.size).toBe(0);
    expect(second.users.get(red)).toEqual(new Set([node]));
  });

  it('asks nothing of a window that went before the node', () => {
    const node = { delete: jest.fn() };
    const window = renderWindow();

    trackSharedGraphicsResources(node)(window, 'colour', red);
    window.delete();
    expect(() => node.delete()).not.toThrow();
  });
});
