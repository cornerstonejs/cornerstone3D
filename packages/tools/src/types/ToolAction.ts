import type { Annotation } from './AnnotationTypes';
import type { InteractionEventType, KeyDownEventType } from './EventTypes';
import type { IToolBinding } from './ISetToolModeOptions';

/**
 * An action that may be defined at the tool configuration level
 *
 * Annotations can have actions that run a specific task (ex: showing a dropdown
 * containing a list of all predefined zoom levels - advanced magnifier glass).
 * Each action needs a mouse button or a key and any required modifier,
 * and an action runs if no other tool is using that binding
 * to draw an annotation because action has lower priority.
 *
 * Actions are defined in the following way in a annotation tool constructor:
 * ```
 * class MyAnnotationTool extends AnnotationTool {
 *   constructor(
 *     toolProps: PublicToolProps = {},
 *     defaultToolProps: ToolProps = {
 *       configuration: {
 *         actions: [
 *           {
 *             method: 'myAction',
 *             bindings: [
 *               {
 *                 mouseButton: MouseBindings.Secondary,
 *                 modifierKey: KeyboardBindings.Shift,
 *               }
 *             ]
 *           }
 *         ]
 *       }
 *     }
 *   ) {
 *     super(toolProps, defaultToolProps);
 *   }
 *
 *   public myAction(evt: EventTypes.InteractionEventType, annotation: MyAnnotation) {
 *     // action code
 *   }
 * }
 * ```
 * The "method" property may be a string or a javascript function. In case it is
 * a string a function with same name must exists in the tool class. In both ways
 * (string or function) the function is called in the tool's context (`this`)
 */
type ToolAction = {
  method:
    | string
    | ((evt: InteractionEventType, annotation: Annotation) => void)
    | ((
        element: HTMLDivElement,
        action: ToolAction,
        event: KeyDownEventType
      ) => void);
  bindings: (IToolBinding & { key?: string })[];
  /** Opt in to repeated keydowns while a key is held. */
  repeat?: boolean;
};

export type { ToolAction as default };
