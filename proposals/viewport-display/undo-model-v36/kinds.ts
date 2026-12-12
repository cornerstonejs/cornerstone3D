export type AnnotationKind = 'finding' | 'toolState';

export type ToolClass = { toolName: string; annotationKind?: AnnotationKind; isAnnotation?: boolean };

export type KindRules = { prompts: boolean; flags: boolean };

export type StoredRecord = {
  annotationUID: string;
  toolName: string;
  collectionId?: string;
  parentAnnotationUID?: string;
  data?: { segmentation?: { segmentationId: string; segmentIndex: number } };
  metadata?: { segmentationId?: string };
};

/**
 * The kind of a tool class, as section 2.9 of draft 37 reads it: the
 * class's static annotationKind, its own or the one it inherits from the
 * class it extends, else 'finding'.
 */
export function kindOfClass(ToolClass: ToolClass): AnnotationKind {
  return ToolClass.annotationKind ?? 'finding';
}

/**
 * A page of tools for rule A4 of draft 37: the registry of cornerstoneTools
 * as its code has it (addTool keeps the first class registered under a
 * name, and ToolGroup.addToolInstance registers a subclass of the parent
 * under the name when none is registered), the classes of the library, of
 * the AI package and of OHIF, the annotation store with the collection a
 * finding takes, the save of section 3.1, one tool group with its modes,
 * and OHIF's download form (step 22 of section 5.5). The rules are the two
 * parts of checker S that touch A4. prompts: the AI package declares its
 * three prompt tools as subclasses that declare 'toolState', BoxPrompt
 * included, and the controller's constructor registers them; without it the
 * package declares the two markers only, as draft 37 says, and registers
 * them where it makes its instances today, in
 * MarkerLabelmapTool._addToolInstances. flags: OHIF keeps its own flag on
 * LabelmapSlicePropagationTool and MarkerLabelmapTool, as on
 * PlanarFreehandContourSegmentationTool; without it the flag stays only on
 * the contour tool, as step 22 says.
 */
export function createToolPage(rules: KindRules) {
  class BaseTool {
    static toolName = 'Base';
  }

  class AnnotationTool extends BaseTool {}

  class ProbeTool extends AnnotationTool {
    static toolName = 'Probe';
    static annotationKind = 'finding';
  }

  class RectangleROITool extends AnnotationTool {
    static toolName = 'RectangleROI';
    static annotationKind = 'finding';
  }

  class LengthTool extends AnnotationTool {
    static toolName = 'Length';
    static annotationKind = 'finding';
  }

  class PlanarFreehandROITool extends AnnotationTool {
    static toolName = 'PlanarFreehandROI';
    static annotationKind = 'finding';
  }

  class PlanarFreehandContourSegmentationTool extends PlanarFreehandROITool {
    static toolName = 'PlanarFreehandContourSegmentationTool';
  }

  class CrosshairsTool extends AnnotationTool {
    static toolName = 'Crosshairs';
    static annotationKind = 'toolState';
  }

  class WindowLevelTool extends BaseTool {
    static toolName = 'WindowLevel';
  }

  class PanTool extends BaseTool {
    static toolName = 'Pan';
  }

  class LabelmapBaseTool extends BaseTool {}

  class BrushTool extends LabelmapBaseTool {
    static toolName = 'Brush';
  }

  class LabelmapSlicePropagationTool extends LabelmapBaseTool {
    static toolName = 'LabelmapSlicePropagation';
  }

  class MarkerLabelmapTool extends LabelmapBaseTool {
    static toolName = 'MarkerLabelmap';
  }

  class DICOMSRDisplayTool extends AnnotationTool {
    static toolName = 'DICOMSRDisplay';
  }

  class MarkerIncludeTool extends ProbeTool {
    static toolName = 'MarkerInclude';
    static annotationKind = 'toolState';
  }

  class MarkerExcludeTool extends ProbeTool {
    static toolName = 'MarkerExclude';
    static annotationKind = 'toolState';
  }

  class BoxPromptTool extends RectangleROITool {
    static toolName = 'BoxPrompt';
    static annotationKind = 'toolState';
  }

  const classes = {
    ProbeTool,
    RectangleROITool,
    LengthTool,
    PlanarFreehandROITool,
    PlanarFreehandContourSegmentationTool,
    CrosshairsTool,
    WindowLevelTool,
    PanTool,
    BrushTool,
    LabelmapSlicePropagationTool,
    MarkerLabelmapTool,
    DICOMSRDisplayTool,
  } as Record<string, ToolClass>;

  const tools = new Map<string, ToolClass>();
  const annotations: StoredRecord[] = [];
  const modelsLoaded: string[] = [];
  const markerClasses = [MarkerIncludeTool, MarkerExcludeTool] as ToolClass[];
  const promptClasses = (rules.prompts ? [MarkerIncludeTool, MarkerExcludeTool, BoxPromptTool] : markerClasses) as ToolClass[];

  (PlanarFreehandContourSegmentationTool as ToolClass).isAnnotation = false;

  if (rules.flags) {
    (LabelmapSlicePropagationTool as ToolClass).isAnnotation = false;
    (MarkerLabelmapTool as ToolClass).isAnnotation = false;
  }

  /**
   * cornerstoneTools.addTool: the first class registered under a name stays
   * (addTool.ts).
   */
  function addTool(ToolClass: ToolClass): void {
    if (!tools.has(ToolClass.toolName)) {
      tools.set(ToolClass.toolName, ToolClass);
    }
  }

  /**
   * The kind of a record, from the class registered for its tool name, and
   * 'finding' when no class of that name is registered (A4).
   */
  function kindOf(toolName: string): AnnotationKind {
    const ToolClass = tools.get(toolName);

    return ToolClass ? kindOfClass(ToolClass) : 'finding';
  }

  /**
   * A tool group with its tools' modes and configurations. A mode change
   * runs the tool's hook, as ToolGroup.setToolMode does: an AI tool turned
   * on initializes its model once it has a source viewport
   * (MarkerLabelmapTool and LabelmapSlicePropagationTool, onSetToolEnabled
   * and onSetToolActive, then _init and initModel).
   */
  function createToolGroup() {
    const modes = new Map<string, string>();
    const configurations = new Map<string, Record<string, unknown>>();

    /**
     * toolGroup.addTool(toolName, configuration).
     */
    function add(toolName: string, configuration: Record<string, unknown> = {}): void {
      modes.set(toolName, 'Disabled');
      configurations.set(toolName, { ...configuration });
    }

    /**
     * toolGroup.addToolInstance(toolName, parentClassName, configuration),
     * as ToolGroup.ts has it.
     */
    function addToolInstance(toolName: string, parentClassName: string, configuration: Record<string, unknown> = {}): void {
      if (!tools.has(toolName)) {
        const ParentClass = tools.get(parentClassName) as unknown as typeof BaseTool;

        class ToolInstance extends ParentClass {}

        (ToolInstance as unknown as ToolClass).toolName = toolName;
        tools.set(toolName, ToolInstance as unknown as ToolClass);
      }

      add(toolName, configuration);
    }

    /**
     * toolGroup.setToolMode, with the AI tools' hooks.
     */
    function setMode(toolName: string, mode: string): void {
      modes.set(toolName, mode);

      const turnedOn = mode === 'Enabled' || mode === 'Active';
      const isAi = toolName === MarkerLabelmapTool.toolName || toolName === LabelmapSlicePropagationTool.toolName;

      if (turnedOn && isAi && configurations.get(toolName).sourceViewportId && !modelsLoaded.includes(toolName)) {
        if (toolName === MarkerLabelmapTool.toolName) {
          newController();
          addMarkerInstances();
        }

        modelsLoaded.push(toolName);
      }
    }

    /**
     * OHIF's setViewportForToolConfiguration, which the AI buttons run when
     * the viewports are ready and when the active viewport changes.
     */
    function setSourceViewport(toolName: string, viewportId: string): void {
      configurations.set(toolName, { ...configurations.get(toolName), sourceViewportId: viewportId });
    }

    /**
     * MarkerLabelmapTool._addToolInstances in 6.0: the package registers
     * its marker classes and adds them to the tool group.
     */
    function addMarkerInstances(): void {
      markerClasses.forEach((ToolClass) => {
        addTool(ToolClass);
        addToolInstance(ToolClass.toolName, ProbeTool.toolName);
      });
    }

    return { modes, add, addToolInstance, setMode, setSourceViewport, toolNames: () => [...modes.keys()] };
  }

  /**
   * new ONNXSegmentationController(...). With prompts its constructor
   * registers the package's prompt classes, so a later addToolInstance of
   * one of their names finds the subclass.
   */
  function newController(): void {
    if (rules.prompts) {
      promptClasses.forEach(addTool);
    }
  }

  /**
   * annotation.state.addAnnotation(record, { viewportId }): a finding takes
   * the viewport's edit collection, 'default' here, and a record of tool
   * state and a hole take none (sections 2.9 and 3.1).
   */
  function addAnnotation(record: StoredRecord): void {
    const isFinding = kindOf(record.toolName) === 'finding' && record.parentAnnotationUID === undefined;

    annotations.push(isFinding ? { ...record, collectionId: 'default' } : { ...record });
  }

  /**
   * The save of section 3.1 of draft 37: the records that carry a
   * collectionId or name a parent, and belong to no segmentation.
   */
  function save(): StoredRecord[] {
    return annotations.filter(
      ({ collectionId, parentAnnotationUID, data, metadata }) =>
        (collectionId !== undefined || parentAnnotationUID !== undefined) && !data?.segmentation && !metadata?.segmentationId
    );
  }

  /**
   * OHIF's download form (CornerstoneViewportDownloadForm.tsx) as step 22 of
   * draft 37 has it: the form keeps the modes of the active viewport's tool
   * group, switches on or off every tool whose class OHIF does not flag and
   * whose kind is 'finding', and puts the modes back when it closes.
   */
  function openDownloadForm(toolGroup: ReturnType<typeof createToolGroup>) {
    const kept = new Map(toolGroup.modes);

    /**
     * handleToggleAnnotations(show).
     */
    function toggle(show: boolean): void {
      toolGroup.toolNames().forEach((toolName) => {
        const ToolClass = tools.get(toolName);

        if (ToolClass.isAnnotation !== false && kindOfClass(ToolClass) === 'finding') {
          toolGroup.setMode(toolName, show ? 'Enabled' : 'Disabled');
        }
      });
    }

    /**
     * The form's cleanup, which sets each tool's mode back.
     */
    function close(): void {
      kept.forEach((mode, toolName) => toolGroup.setMode(toolName, mode));
    }

    toggle(true);

    return { toggle, close };
  }

  return { classes, addTool, kindOf, createToolGroup, newController, addAnnotation, save, openDownloadForm, modelsLoaded };
}
