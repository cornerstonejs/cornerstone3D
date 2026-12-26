/**
 * Makes a class of an application that overrides members of a viewport class
 * only to note that they were called, and calls the real one.
 *
 * @param ViewportClass - The class to extend.
 * @param names - The names of the members.
 * @returns the class, and `stepsOf`, which gives the names that a function
 *   called, in order, also while its promise waits
 */
export function recordOverridableSteps(ViewportClass, names) {
  const steps = [];
  const Recorded = class extends ViewportClass {};

  for (const name of names) {
    Recorded.prototype[name] = function (...args) {
      steps.push(name);

      return ViewportClass.prototype[name].apply(this, args);
    };
  }

  return {
    Recorded,
    async stepsOf(act) {
      steps.length = 0;
      await act();

      return steps.join(' ');
    },
  };
}
