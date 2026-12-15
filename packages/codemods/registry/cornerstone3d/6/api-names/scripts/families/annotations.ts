import { field, fields, viewOf } from './display-targets.ts';
import type { Rewrite } from './display-targets.ts';

import { lockNote, readNote } from './history.ts';

const manager =
  'use annotation.state to read and write data. Save a query with state.save and replace exactly that selection with state.restore';
const annotationAdded =
  'addAnnotation and addAnnotations publish the events. Remove a second notification';

export const annotationChanges = {
  'annotation.AnnotationGroup':
    'keep ordered annotation UID sets in your app. Change the eyes of members entering or leaving the visible sets with view.setVisible',
  'annotation.FrameOfReferenceSpecificAnnotationManager': manager,
  'annotation.state.getAnnotationManager': manager,
  'annotation.state.handleBackspace':
    'bind annotation.removeLastPoint(viewport) to a shortcut in the application',
  'annotation.handleBackspace':
    'use annotation.removeLastPoint(viewport) from your shortcut handler',
  'annotation.state.getNumberOfAnnotations':
    'use annotation.state.getAnnotations(query).length with an explicit selection',
  'annotation.state.resetAnnotationManager': manager,
  'annotation.state.setAnnotationManager': manager,
  'annotation.state.triggerAnnotationAddedForElement': annotationAdded,
  'annotation.state.triggerAnnotationAddedForFOR': annotationAdded,
  'Types.GroupSpecificAnnotations': manager,
  'Types.AnnotationState':
    'use Types.AnnotationSnapshot for saves and Types.Annotations for query results',
  'Types.AnnotationGroupSelector':
    'use Types.AnnotationQuery for reads and Types.AnnotationOptions for imports',
  'Types.IAnnotationManager': manager,
  'Types.AnnotationStyle.StyleConfig':
    'use Types.DisplaySnapshot for stored settings and display.setStyle for tool styles',
  'annotation.config.style.getStyleProperty':
    'read the property from view.getStyle(target) or display.getStyle(target)',
  'annotation.config.style.getDefaultToolStyles':
    "use display.getStyle({ toolName: '*' }) or name an individual tool",
  'annotation.config.style.setDefaultToolStyles':
    "use display.setStyle({ toolName: '*' }, style) and set individual tools separately",
  'annotation.config.style.setToolGroupToolStyles':
    'set each tool with display.setStyle({ toolName, toolGroupId }, style)',
  'annotation.config.style.getToolGroupToolStyles':
    'read a tool with display.getStyle({ toolName, toolGroupId })',
  'annotation.visibility.isAnnotationVisible':
    readNote +
    ' Use display.inspect({ annotationUID })?.eye for a shared eye or view.inspect(target)?.wouldDraw for rendering',
  'annotation.visibility.setAnnotationVisibility':
    'use display.setVisible({ annotationUID }, visible)',
  'annotation.locking.isAnnotationLocked':
    readNote + ' Use annotation.get(uid)?.isLocked for the effective user lock',
  'annotation.locking.setAnnotationLocked': lockNote,
  'annotation.config.style.setAnnotationStyles':
    'display.setStyle({ annotationUID }, style) merges properties. To replace a style, clear the old override with setStyle(target, null) first',
  'annotation.config.style.getAnnotationToolStyles':
    'use display.getStyle({ annotationUID })',
  'annotation.config.style.setViewportToolStyles':
    'set viewport styles on display.forViewport(viewport)',
  'annotation.config.style.getViewportToolStyles':
    'read viewport styles on display.forViewport(viewport)',
  'annotation.visibility.showAllAnnotations':
    'set the shared eye on the intended annotation targets with display.setVisible',
  'annotation.visibility.checkAndSetAnnotationVisibility':
    'read the shared eye on display.inspect({ annotationUID })',
  'annotation.locking.getAnnotationsLocked':
    'filter annotations by display.inspect({ annotationUID })?.locked',
  'annotation.locking.getAnnotationsLockedCount':
    'count annotations for which display.inspect({ annotationUID })?.locked is true',
  'annotation.locking.checkAndSetAnnotationLocked':
    'use display.inspect({ annotationUID })?.locked',
  'annotation.locking.unlockAllAnnotations':
    'use batch to call annotation.get(uid)?.unlock() for each intended annotation',
};

export const rewriteAnnotation: Rewrite = (path, args, display) => {
  if (!path.startsWith('annotation.') || args.length < 1 || args.length > 2)
    return;
  if (path.endsWith('ToolStyles') && path.includes('.set')) {
    const shared = path.endsWith('.setDefaultToolStyles');
    if (args.length !== (shared ? 1 : 2)) return;
    const styles = fields(args[args.length - 1]);
    if (!styles || Object.keys(styles).length !== 1) return;
    const [name] = Object.keys(styles);
    if (!name || name === '__proto__') return;
    let view = display;
    const tool =
      'toolName: ' + (name === 'global' ? "'*'" : JSON.stringify(name));
    let group = '';
    if (path.endsWith('.setViewportToolStyles')) {
      const local = viewOf(display, args[0]);
      if (!local) return;
      view = local;
    } else if (path.endsWith('.setToolGroupToolStyles'))
      group = ', ' + field('toolGroupId', args[0]);
    return {
      text:
        view +
        '.setStyle({ ' +
        tool +
        group +
        ' }, ' +
        styles[name].text() +
        ')',
      review:
        'setStyle merges the supplied properties. Pass null first if you need to discard prior overrides',
    };
  }
  const target = '{ ' + field('annotationUID', args[0]) + ' }';
  const value = args[1]?.text() ?? 'true';
  if (path === 'annotation.visibility.setAnnotationVisibility') {
    return { text: display + '.setVisible(' + target + ', ' + value + ')' };
  }
};
