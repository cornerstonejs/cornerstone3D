import { fields, viewportText, controls } from './display-targets.ts';
import type { Rewrite } from './display-targets.ts';

import { lockNote, readNote } from './history.ts';

const manager =
  'use annotation.state to read and write data. Save a query with state.save and replace exactly that selection with state.restore';
const annotationAdded =
  'addAnnotation and addAnnotations publish the events. Remove a second notification';

export const annotationChanges = {
  'annotation.AnnotationGroup':
    'keep ordered annotation UID sets in your app. Change the eyes of members entering or leaving the visible sets in a batch with item.display.setVisible',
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
    'use Types.DisplaySnapshot for stored settings and annotation.setDefaultStyle for tool defaults',
  'annotation.config.style.getStyleProperty':
    'read the property from item.display.getStyle() or item.display.forViewport(viewport).getStyle()',
  'annotation.config.style.getDefaultToolStyles':
    'use annotation.getDefaultStyle() or pass the tool name',
  'annotation.config.style.setDefaultToolStyles':
    'use annotation.setDefaultStyle(style) or annotation.setDefaultStyle(toolName, style)',
  'annotation.config.style.setToolGroupToolStyles':
    'ToolGroup controls interactions. Choose annotation.setDefaultStyle(toolName, style) or context.forViewport(viewport).setDefaultStyle({ toolName }, style) for each intended viewport',
  'annotation.config.style.getToolGroupToolStyles':
    'read annotation.getDefaultStyle(toolName) or the defaults of a specific viewport. ToolGroup no longer owns styles',
  'annotation.visibility.isAnnotationVisible':
    readNote +
    ' Use annotation.get(uid)?.display.visible for a shared eye or view.inspect(target)?.wouldDraw for rendering',
  'annotation.visibility.setAnnotationVisibility':
    'after import use annotation.get(uid)?.display.setVisible(visible). Before import pass { visible } in the annotation options. Choose shared or per-viewport visibility explicitly',
  'annotation.locking.isAnnotationLocked':
    readNote + ' Use annotation.get(uid)?.isLocked for the effective user lock',
  'annotation.locking.setAnnotationLocked': lockNote,
  'annotation.config.style.setAnnotationStyles':
    'item.display.setStyle(style) merges properties. For replacement use batch(() => { item.display.resetStyle(); item.display.setStyle(style) }) on the live annotation',
  'annotation.config.style.getAnnotationToolStyles':
    'use annotation.get(uid)?.display.getStyle()',
  'annotation.config.style.setViewportToolStyles':
    'use context.forViewport(viewport).setDefaultStyle({ toolName }, style)',
  'annotation.config.style.getViewportToolStyles':
    'use context.forViewport(viewport).getDefaultStyle({ toolName })',
  'annotation.visibility.showAllAnnotations':
    'call item.display.setVisible(true) for each live annotation in a batch',
  'annotation.visibility.checkAndSetAnnotationVisibility':
    'read annotation.get(uid)?.display.visible',
  'annotation.locking.getAnnotationsLocked':
    'filter annotations by display.inspect({ annotationUID })?.locked',
  'annotation.locking.getAnnotationsLockedCount':
    'count annotations for which display.inspect({ annotationUID })?.locked is true',
  'annotation.locking.checkAndSetAnnotationLocked':
    'use display.inspect({ annotationUID })?.locked',
  'annotation.locking.unlockAllAnnotations':
    'use batch to call annotation.get(uid)?.unlock() for each intended annotation',
};

export const rewriteAnnotation: Rewrite = (path, args, use) => {
  const shared = path === 'annotation.config.style.setDefaultToolStyles';
  if (!shared && path !== 'annotation.config.style.setViewportToolStyles')
    return;
  if (args.length !== (shared ? 1 : 2)) return;
  const styles = fields(args.at(-1));
  if (!styles || Object.keys(styles).length !== 1) return;
  const [name] = Object.keys(styles);
  if (!name || name === '__proto__') return;
  const target = shared
    ? use('annotation')
    : controls(use, viewportText(args[0]));
  if (!target) return;
  const global = name === 'global';
  const tool = global ? "'*'" : JSON.stringify(name);
  const selector = shared
    ? global
      ? ''
      : tool + ', '
    : '{ toolName: ' + tool + ' }, ';
  return {
    text: target + '.setDefaultStyle(' + selector + styles[name].text() + ')',
    review:
      'setDefaultStyle merges properties. Check any old defaults that this call was meant to replace',
  };
};
