import { state } from '../store/state';

/**
 * The mark of the Probe. Its annotation is one point with no plane of its
 * own, so it shows on the slice through that point in any orientation. The
 * mark is a static property of the class, so the tools built on the Probe
 * carry it too, and it has no public name.
 */
const anyOrientation = Symbol('anyOrientation');

type ToolClassStatics = {
  [anyOrientation]?: boolean;
  annotationKind?: string;
  viewportLocal?: boolean;
};

/** Marks a tool class, and with it the tools built on it. */
export function markAnyOrientation(ToolClass: object): void {
  (ToolClass as ToolClassStatics)[anyOrientation] = true;
}

/**
 * Whether the registered class of a tool carries the mark. A tool that is
 * not registered does not. Neither does a prompt that one viewport keeps for
 * itself (`viewportLocal` tool state, as the include and exclude markers of
 * `@cornerstonejs/ai`, which are built on the Probe): it is the input for
 * the slice where it was placed.
 */
export function isAnyOrientationTool(toolName: string | undefined): boolean {
  const ToolClass = toolName
    ? (state.tools[toolName]?.toolClass as unknown as
        | ToolClassStatics
        | undefined)
    : undefined;

  return Boolean(
    ToolClass?.[anyOrientation] &&
      !(ToolClass.viewportLocal && ToolClass.annotationKind === 'toolState')
  );
}
