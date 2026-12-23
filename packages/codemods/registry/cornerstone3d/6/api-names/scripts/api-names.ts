import { familiesCodemod } from './rules.ts';
import * as appearanceAndFraming from './families/appearance-and-framing.ts';
import * as dimensionGroups from './families/dimension-groups.ts';
import * as display from './families/display.ts';
import * as displaySets from './families/display-sets.ts';
import * as events from './families/events.ts';
import * as genericNames from './families/generic-names.ts';
import * as geometry from './families/geometry.ts';
import * as hiddenDrawPath from './families/hidden-draw-path.ts';
import * as loading from './families/loading.ts';
import * as polySeg from './families/polyseg.ts';
import * as renderModes from './families/render-modes.ts';
import * as removedMembers from './families/removed-members.ts';
import * as synchronizerNames from './families/synchronizer-names.ts';
import * as viewportClassNames from './families/viewport-class-names.ts';
import * as viewportMembers from './families/viewport-members.ts';

/**
 * Migrates Cornerstone3D API names from 5.x to 6.0, family
 * by family; each family is a file of `families/`.
 */
export default familiesCodemod([
  genericNames,
  polySeg,
  displaySets,
  hiddenDrawPath,
  appearanceAndFraming,
  events,
  renderModes,
  removedMembers,
  viewportMembers,
  viewportClassNames,
  synchronizerNames,
  dimensionGroups,
  geometry,
  display,
  loading,
]);
