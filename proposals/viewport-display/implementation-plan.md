# Viewport display: collections and scope — the implementation plan

> **6.0 update** — Read the [current design](design.md) and [implementation and verification plan](verification.md) first. The original draft below is retained for its workflow analysis and test cases. Its public names, lock ownership rules, in-place preview storage and schedule have been superseded.

Cornerstone3D 6.0 and OHIF. Written on 10 December 2026. It replaces the three drafts in `plan/drafts/`: a reader of this plan needs none of them.

- **Read at.** Cornerstone3D `feat/slice-first-step-1` at `ebf87e893` (the main checkout holds one uncommitted edit of yours, `packages/tools/examples/mprFromStack/index.ts`, which no package touches). OHIF `feat/cornerstone3d-6` at `db5a0c3e53`, clean. OHIF's link worktree `~/dev/cornerstone3D-ohif-link` at `323a2a0f7`, with its ten `package.json` set by hand. The model of the lock, undo and scope rules is `undo-model-v36` (`~/cs6-api-backup/overlays/vdp/undo-model-v36`; 326 sequences, 1,287 checks, all passing): `undo-model-v32` with one undo list and the decisions of 11 December on undo and names (D4 to D9, as far as the model holds them; all yours except D8, which follows from your rule R83 and was not asked), and the lock rules of that evening and night (R84, as section 13.3 lists them), behind its switches `LOCKS37C` and `LOCKS37D`. With `LOCKS37D=0` it prints version 35's output (1,260 of 1,260), and with `LOCKS37C=0` too, version 34's (1,212 of 1,212).
- **Built from.** The proposal (sections 8.1 to 9, the two test tables, Appendices A and B); the twelve maps in `plan/maps/`, and for the SR and PMAP round the thirteenth (`ohif-sr-pmap.md`) through its design (`plan/sr-round/design.md`); the three drafts; the record of the last build (`unified-api-plan-state.md`, `record/GROUND_RULES.md`, `record/OHIF.md`); and the code, read where the drafts disagreed (Appendix D).
- **Nothing has started.** No worktree, no task, no kit script. Section 15 says what runs first when you say go.
- **Repaired after four reviews** (coverage, dependencies, feasibility, owner fit). Appendix E says what changed; `implementation-plan.before-repair.md` is the version they read.
- **Updated on 11 December 2026 after your walk through the cuts** and an independent check of every cut against released 5.x. Your rule: no cut may make 6.0 worse than 5.x (R83). Five cut items came back as packages, Q4 and Q5 are settled, and five cut points keep the part that 5.x already does. Appendix F lists each change; `implementation-plan.before-cuts-walk.md` is the version before, and `cut-decisions.md` holds the decisions.
- **Updated again on the afternoon of 11 December 2026, for your decisions on undo and names** (D4 to D9 of `cut-decisions.md`; D8, the restore that moves the pane its step names, follows from your rule R83 and was not asked): one undo list for the page behind the undo call of 5.x, a lock the user makes as an undo step, a removed read that empties the list, a restore that moves the pane its step names, and every name final before the build. Appendix G lists each change; `implementation-plan.before-undo-round.md` is the version before.
- **Updated a third time on the evening of 11 December 2026**, for your answers to Q6 to Q9 and on the lock, the round that replaces OHIF's SR and PMAP viewports with ordinary panes (`sr-round/design.md`), the check of what a 3D viewport draws (`workflow8-result.json`), and your answers after those three checks (Q10, S20 to S26). Appendix H lists each change; `implementation-plan.before-third-update.md` is the version before.
- **Updated a fourth time on the night of 11 December 2026**, for the final lock rules on the model (`undo-model-v36`), the run of the Probe's label on OHIF master (`workflow11-result.json`), and the answers recorded after them: S27 settled by that run, S29 by your "No regression from 5 which means no for sr", S28 by the same words, S30 with no question, and one new question, S31. Appendix I lists each change; `implementation-plan.before-fourth-update.md` is the version before.

## The plan in two pages

**What gets built, in what order.** A package is one coding agent's session; a wave is one session of each of three agents, about three hours. OHIF builds against one built Cornerstone commit, the *link*, which only moves forward. Each milestone ends with both repositories green and something a person can see.

- **M0, ground truth** (waves 1 to 8): agent scripts, today's numbers, a ledger giving every test, bug and removal one owner, tests that decide which fixes are needed, five one-session experiments.
- **M1, fixes that stand alone** (7 to 17): undo stops throwing; MPR cuts leave the annotation store; a 4D view keeps following its volume; a Probe reads its value on every image of a stack, as released 5.x does; OHIF's dialogs and cine work, and OHIF adds an SR's shapes once.
- **M2, a thin slice** (14 to 20): measurements go through `display` (collections, a viewport map, scope, the eye, `getShown`, `explain`). In OHIF a CT measurement stays on the CT, and a 3D SR point names no series.
- **M3, measurements on collections** (17 to 32): the store by UID, one gate for every write, locks that refuse, one undo list for the page behind the undo call of 5.x, and a lock the user makes as an undo step; OHIF's Undo and Redo stay the calls of 5.x.
- **M4, segmentation data, one home for contours** (21 to 36).
- **M5, segmentations and contours drawn through `display`** (22 to 46): OHIF's segmentation panel and its jump to a measurement move onto it; an SR opens in an ordinary pane, and the three SR specs that fail today pass again, with master's values.
- **M6, labelmap writes, segment steps, jobs, copies** (31 to 49).
- **M7, drawings, keys, previews** (48 to 64): OHIF opens a SEG and a PMAP in an ordinary pane.
- **M8, the old segmentation display calls removed, docs, release check** (removal in 60 to 65).

**What blocks what.**
- The longest chain is 25 sessions: slice, store, contour import, the switch of drawing to `display`, OHIF's segmentation panel and SEG open, removal, docs.
- When a library package removes something OHIF calls, the OHIF package that fixes it runs next; no two such breaks wait at once.
- The slice is never rewritten, but until M5 a pane drawn from its images can list a measurement it does not draw, so OHIF's jump to a measurement waits for M5.

**How big.** 192 packages: 154 in Cornerstone, 38 in OHIF (one OHIF agent at a time). Three agents: 65 waves, eight days nonstop, four to five weeks with rate-limit stops. Two agents: 97 waves, six to eight weeks. Throughput bounds the build; the single link makes the last waves a chain.

**What is cut** (no agreed row, and nothing that 5.x has, R83): a derived labelmap per image grid (you want one conversion, as in 5.x); a renderer for a segmentation's own contours; the full rule for a tool switch during a drag; two narrow fixes on code that gets deleted; OHIF's SR display in one batch; the overlay menu's remove with no segmentation id; a toast for every refusal reason; the PMAP options of the data overlay menu and the arrows' step to a 3D point (two optional parts of the SR map). **Back in 6.0 after your walk of 11 December:** a collection level of annotation style (AN7); annotations on images with no frame of reference, so OHIF's X-ray and ultrasound SR measurements are drawn again, as in 5.x (AN8); a dimension group of its own for a stack of a 4D series (DY6) and for a 3D viewport (DY11); the RTSTRUCT export of contours that name no image (CO10).

**Your decisions**, each yes or no. Nothing starts before Q1.

1. **Q1. Go?** The orchestrator makes the agents' working copies and moves the link to `ebf87e893`; then the first package, K1, records today's numbers. Recommended: yes (Q2 to Q10 are settled).
2. **Q2. Settled 11 December, by you: build on `feat/slice-first-step-1` at `ebf87e893`.** It is ahead of beta: 60 commits after `1b3b2247e` (the code of 6.0.0-beta.2), while beta adds only two merges of this branch and four version bumps. One branch per repository; nothing pushed.
3. **Q3. Settled 11 December, by you: every name is final before the build, and there is no names gate.** Your words: "I don't want to start and rename again, just we need to finalize all the names first". The names are the proposal's, with your five renames (section 12.2). The names this plan adds were not part of Q3; you made them final as Q10.
4. **Q4. Settled 11 December by your no-regression rule (R83): the 4D Labelmap per viewport stays in 6.0.** Moving it would break a jump with `setViewReference`, which in 5.x keeps image, mask and brush on one dimension group.
5. **Q5. Settled 11 December by your no-regression rule (R83): the grow-cut tools stay gated jobs in 6.0.** Cutting them would leave a segment painted at a new index unlisted and unlockable, where 5.x lists it.
6. **Q6. Settled 11 December, by you: a measurement is drawn only on the plane it was drawn on.** `keepViewPlane` goes in as the proposal has it (DY1). A run showed that 5.10.0 to 5.29.5 and the 6.0 branch draw a Length, and five other tools, in a pane of another orientation on the slice through its first click (upstream PR #2893); DY1 closes it in 6.0, and 5.x gets no fix for now (your words: "lets fix it in 6.x for now"). The plan contacts nobody.
7. **Q7. Settled 11 December: only `utilities.segmentation.thresholdSegmentationByRange` is deleted.** Your answer was "yes if we are sure they won't cause regression", and only this one is sure: it writes nothing or throws in 5.x, and nothing calls it; the guide names `thresholdVolumeByRange`. The other six stay public (section 12.4).
8. **Q8. Settled 11 December, by you: the three failing SR specs are fixed in this build.** Ticket #110 is no longer parked. OHIF stores a 3D SR point with its frame of reference and no series, so scope places it (OH35), and a Probe reads its value on any image of a stack (EF3, a released 5.x fix); FX28 is not needed for the navigation. The Probe's label after the jump reads as on master, `(151, 173, 5) 291` (S27, settled by a run).
9. **Q9. Settled 11 December, by you: OHIF's SR and PMAP viewports give way to ordinary panes in 6.0** (OH34 to OH37; OH9, OH22, OH26 and OH27 change). Cornerstone gets no new name; its one change is EF3.
10. **Q10. Settled 11 December, by you: the six public names this plan adds are final as written.** Asked "Are these six new names fine as they are?", your answer: "yes, next question". `collections.cancel({ viewportId })`; `segmentation.hasPreview()`; `utilities.getViewportDimensionGroup(...)`; polySeg's `convertPolylinesToSurface` (CO4); `Memo.segments`; `ctrlKey`, `shiftKey`, `altKey`, `metaKey` and `repeat` on the key events, with `ToolAction.repeat` (section 13.1).

**Later, at named waves:** six edge cases of the undo decisions whose recommended answers are taken and that you can still change (S13, S14, S16 to S19; S12 and S15 are settled by your "yes lock is a action"); one new question from the final lock rules: a lock call on an annotation UID that is not there changes nothing in the model, where 5.x puts the UID on its lock list, and until you say yes to the model's rule, 6.0 keeps 5.x's entry (S31, by W28, before HS12; for a segment that is not there 5.x throws, so the model's warning stays either way); a 4D study for OHIF (19), how a job notices its segmentation changed (33), the 3D texture of a hidden labelmap (36), changed pictures (each milestone), pushing (after 65). The rest is settled, by your answers of the evening and night of 11 December or by what `cut-decisions.md` records as following from them: the two cases of a lock at a sign-off (S21 by your "no", S20 by the same principle), the three 5.x pictures that the two 3D drawing defaults would remove and with them the defaults (S22 to S24, S10), the SR round's two questions (S25, S26), and its four differences from 5.x: the Probe's label, which 6.0 shows as 5.x does, by a run on master (S27); the row click while the only pane shows an SR, by your "No regression from 5 which means no for sr" (S29), and Ctrl+Z after Untrack All or a Save, by the same words (S28), both as 5.x; the PMAP pane's own tool group, taken with no question since it loses nothing (S30). Until each open one is answered, its package does what section 13.2 says. If K7 reports in wave 1 that a report locked under `disableEditing` cannot keep 5.x's Ctrl+Z, that case comes to you too: the load half, Ctrl+Z right after Yes, by W24, before OH9 starts (W25), and the removal half, Ctrl+Z after Untrack All or a Save, before OH26 starts (W43). Seven cut points of agreed rows reach you only if triggered, and none of them can take a part that 5.x already does (R83). Seven rule changes of this plan, S28's case and S31's default run on the model in wave 1, before anything rests on them.

**Your six comments:** beta: settled, Q2; SR and PMAP: both open in ordinary panes (Q9, settled); `copyAnnotations` stays where it is (your "yes"); the group key is removed in 6.0, not deprecated (8.1 decision 7; custom managers go, and OHIF has none); there is no `collections` undo: undo is `DefaultHistoryMemo.undo()`, as in 5.x, over one list for the page (your "yes"); "today or after 6.0": every change is written "5.x: … 6.0: …" (section 12.3).


---

## 1. How to read the rest

**Ids of this plan.** A package is what one agent finishes and verifies alone in one session. Its id is a short prefix and a number, kept from the orchestration draft wherever that draft had it:

| Prefix | Area | Prefix | Area |
|---|---|---|---|
| K | the kit, the ledgers, the model | DY | dimension groups and planes |
| T | tests written first | LW | the labelmap writer, segment writes, jobs |
| SP | spikes (new) | PV | previews and the AI |
| EF | early fixes | IX | keys, mouse, view moves |
| HS | history | CL | unload and copies |
| GT, CU | the gate; the contour utilities | WP | the write-path tables |
| AN | the annotation store | UT | the undo event |
| SG | segmentation state | DC | docs and release |
| CO | contours | OH | OHIF |
| DP | display, scope, position | MP | the model's sequences, ported apart from a feature too big to carry them (new) |

Other ids:
- **M0 to M8**: milestones. **W1 to W65**: waves. **L0 to L8**: the named moves of OHIF's link (section 8.1); a move "on demand" between them is called the second or third move of its L.
- **Step 0**: what the orchestrator does before W1, without an agent: the working copies and L0 (section 15).
- **Q1 to Q10**: your decisions before the build. **S1 to S31**: your decisions at a named stage. **R1 to R91**: decisions this plan took, which you can reverse (section 13). **D4 to D9**: the decisions of 11 December on undo and names, numbered as in the last section of `cut-decisions.md` (Appendix G); all are yours except D8, which follows from your rule R83 and was not asked.
- **CP0 to CP10**: cut points during the build (section 11.3). CP0 adds a package rather than cutting one; CP2 is retired (its work, DY6, is back in 6.0: R79 reversed).
- **C1 to C98**: the bugs of the proposal's Appendix A.
- **Map items** keep their map's ids (ANNO, CONT, DIME, DISP, HIST, INTE, SEGM, TEST). Two pairs of maps number from 1 with one prefix, so four are renamed: **GA-n** is gate-annotations' GATE-n, **GL-n** is gate-labelmaps' GATE-n, **OS-n** is ohif-segmentation's OHIF-n, and **OM-n** is ohif-measurements' OHIF-n.
- **8.1, 8.2, 8.3**: the proposal's agreed, proposed and still-open rows. **§n**: a section of the proposal. **Sequence n**: row n of the proposal's Appendix B, a sequence of the undo model; 495 to 515 are in the model and not yet in the proposal: 495 to 506 came with version 34, 507 to 511 with version 35, and 512 to 515 with version 36.
- **M106, M107, M108** and **FX25**, **FX27**, **FX28**, **O13b**: entries and lanes of the last build's records (OHIF's migration log, `record/lanes/`). **#99** and **#110**: your Vikunja tickets for OHIF's lane O13 and for FX28, blocked at your word on 1 December; #110 is no longer parked, since the build fixes its three SR specs (Q8), and FX28 itself is not needed.

**Short paths.** In Cornerstone: `t/` tools src, `c/` core src, `m/` metadata src, `ps/` polymorphic-segmentation src, `ai/` ai src, `li/` labelmap-interpolation src, `ad/` adapters src. In OHIF: `cs/` = `extensions/cornerstone/src`, `SS` the segmentation service, `CVS` the viewport service, `cmd` = `cs/commandsModule.ts`, `IMS` = `cs/initMeasurementService.ts`, `dseg`, `drt`, `tmtv`, `dyn` the SEG, RT, TMTV and dynamic-volume extensions; `sr/` = `extensions/cornerstone-dicom-sr/src`, `pm/` = `extensions/cornerstone-dicom-pmap/src`, `HSR` = `sr/utils/hydrateStructuredReport.ts` (the SR map's short paths).

**Sizes.** S is under 250 written lines, M is 250 to 600, L is 600 to 1,000. Written lines are added and changed lines, tests and ported sequences included; lines only deleted do not count. A package that reaches 1,000 written lines stops at a coherent point, and the orchestrator splits off the rest.

## 2. The milestones

Milestones are outcome groups. They overlap in time: a package starts as soon as its needs are merged, and a milestone ends when its last package merges and its gate (section 7.3) is green in both repositories. The waves below are those of the order in section 6.1.

### M0. Ground truth (W1 to W8; 21 packages, 3 of them in the OHIF lane)

- **Packages:** K1 to K8, T1 to T6, SP1 to SP5, OH1, OH2.
- **A Cornerstone user can:** nothing new. The code is unchanged except for new tests.
- **An OHIF user can:** nothing new. OHIF runs on Cornerstone `ebf87e893`.
- **What a person can see:** `kit/BASE.md` with the whole check of both repositories (green, or each red named) and the base's open items of yours (section 8.5); the two ledgers; which readings of "today" held when their pins ran; five spike reports with their numbers; the report of this plan's rule changes run on a copy of the model.
- **Link:** L0, from `323a2a0f7` to `ebf87e893`, moved by the orchestrator in step 0, before W1.

### M1. Fixes that stand alone (W7 to W17; 22 packages, 5 in the OHIF lane)

- **Packages:** EF1 to EF3, HS1, HS4, HS8, GT1, AN1, CO1 to CO4, DY3, DY5, DP1, DP2, PV12; OH3 to OH6, OH34.
- **A Cornerstone user can:**
  - undo after an empty undo group or a change of the history's size, and keep redo (C12, C13, C86);
  - undo a labelmap stroke and get back only the voxels still as the stroke left them;
  - scroll an MPR view over contours with nothing written to the annotation store, and click the eraser on a cut with nothing removed (C35 too: a cut follows its contours);
  - rely on the eraser and the brush's lazy hover to leave a locked segment on a private layer alone (C10's two paths); remove a segmentation and get one event (C20);
  - keep a viewport following its 4D volume after a labelmap mount, an undo or a rotation (C38); play a cine on a viewport's own dimension group (C41);
  - ask `utilities.getViewportDimensionGroup` which group a viewport shows of a series;
  - copy a contour segment with no viewport (C34, C49); run Remove holes and Convert holes one slice at a time (C72 to C74);
  - count on the eraser and the hit test to skip tool state, such as a crosshair line (C9); save threshold records as plain data (C7);
  - run the AI's island cleanup without losing painted voxels (C77, C87);
  - read a Probe's value on any image of a stack, as released 5.x does from 5.29.2 (EF3, the port of `ad00cdf38`); and read the index of a Probe that names no image, such as a loaded 3D SR point, as 5.x shows it: the image's place in the order a volume of the pane's images would take, the same number in a pane drawn from its images and in the MPR panes (EF3, S27).
- **An OHIF user can:** close a label dialog with Cancel or Esc and get no stray calibration line (C43); use "Discard previously tracked" (C42); clear measurements when one annotation is missing and still undo the clear in one step (C44); load an RTSTRUCT that keeps its frame of reference, and see a failed SEG or RT load reported; export an SR whose annotations are found by UID; see a loaded SR Length keep its image's plane; see the cine button show play after a clip stops (C95); add instances to a shown stack with no error (C93); load two SRs at once, or an SR again after Untrack, and see each of its shapes once (OH34).
- **Link:** L1, a check-only move to the head of W13 after the M1 library gate; OH4, OH5, OH6 and OH34, and M2's OH35, run on it. OHIF's check passes on it.

### M2. The thin slice: measurements through `display` (W14 to W20; 12 packages, 3 in the OHIF lane)

- **Packages:** AN2, DY1, DY2, DP3, DP4, DP6, DP7, DP9, DP13; OH7, OH19, OH35.
- **A Cornerstone user can:**
  - give a viewport its record with `display.setViewport(viewportId, { collections, scope })`, set page defaults with `display.setDefaults`, and read either back with `display.getViewport`;
  - put a measurement in a collection, `addAnnotation(annotation, { collectionId, viewportId })`; a new drawing goes to the collection its viewport edits;
  - hide a collection in one viewport: its measurements are not drawn, hovered or picked there;
  - hide or show one measurement in one viewport, or for the page, with `display.setVisible`;
  - list what a viewport shows with `display.getShown(viewportId).measurement` and `display.getViewportIdsWith(uid)`, and ask why with `display.explain(viewportId, uid)`;
  - see a PT Length stay off the CT by default, and come back with `scope: { measurement: 'frameOfReference' }`; see a Length drawn on dimension group 5 stay off group 6;
  - draw a Length that keeps the plane of its view, so it no longer shows on the sagittal slice through its first click, as 5.10.0 to 5.29.5 draw it (a run of 11 December; Q6), and still shows on a series turned by a hundredth of a degree;
  - draw on a 4D view at group 20 and get an image of group 20 (C37).
- **An OHIF user can:** draw a measurement on the CT and see it only on panes that show the CT series; see it on CT and PT in TMTV, whose protocol sets the scope; see the 4D mode keep today's view on every dimension group; see a loaded 3D SR point, which now names no series, in a pane drawn from its volume of any series of its frame of reference, and jump to it from a pane drawn from its images, which lands on the nearest image (OH35).
- **Link:** L2, to the head of W18. OH19 and OH7 run on it.
- **Limits a person sees at this head:**
  - in a pane drawn from its images, `getShown` and `explain(...).shown` can list a measurement that today's image check does not draw there, until DP10 (M5) wires the one position check. This is why the proposal ships its steps 6, 7 and 8 together; OHIF's jump to a measurement (OH22) waits for DP10;
  - a page-level hide still wins over a viewport's `visible: true` until DP12 (M5); no OHIF user meets it, since OHIF hides measurements for the page only;
  - a 3D SR point is reached in a pane drawn from its images but drawn there only from DP10, at L5's first move, when the three SR specs of OHIF's M107 pass again (Q8; section 8.5).
- **Not there yet:** locks that refuse a write, with `CHANGE_REFUSED`, and locks that hold Ctrl+Z (M3); segmentations through `display` (M5).

### M3. Measurements on collections (W17 to W32; 28 packages, 5 in the OHIF lane)

- **Packages:** AN3 to AN8, GT2 to GT8, HS2, HS3, HS5, HS6, HS7, HS11, HS12, CL1, CL3, DY4; OH9, OH10, OH12, OH14, OH33.
- **A Cornerstone user can:**
  - read an annotation by UID in constant time from one store, with the same speed at 10,000 and at 100,000 records; the annotation manager API is gone (8.1 decision 7);
  - add many with `annotation.state.addAnnotations` and get one `ANNOTATIONS_ADDED`; get one `ANNOTATION_ADDED` per add; accept interpolated contours with `{ viewportId }`;
  - lock an annotation, a segment or a collection (`collections.setLocked`), and see every annotation and contour write refused: the call returns `false` and fires one `CHANGE_REFUSED`, whose reason is `'locked'` for an item and `'collectionLocked'` for a read; ask first with `collections.canChange`; a contour is locked through its segment (labelmap writes follow in M6);
  - undo and redo with `DefaultHistoryMemo.undo()` and `redo()`, as in 5.x, over one list for the page, whichever pane is active, a group as one step; read `DefaultHistoryMemo.canUndo` and `canRedo`, which now say what Ctrl+Z and Ctrl+Y would do; get `UNDO_STATE_CHANGED` after a step, a direct push, undo or redo, or a lock; a step of an item that code locked waits, with one `CHANGE_REFUSED` that names the item, also on a direct call (D4, D5);
  - lock or unlock a segment, a measurement or a whole read with `{ recordHistory: true }`, and take it back with Ctrl+Z as one step whose undo is the opposite (HS12, D6); see an app's lock, set with no `recordHistory`, win over those steps: it takes over a lock the user set, and it ends the list's older lock steps on that lock, so a lock step older than the app's last call on that lock changes nothing, whether Ctrl+Z or Ctrl+Y reaches it (R84); see a lock call on a segment that is not there change nothing and warn, where 5.x throws, and an app's lock call on an annotation UID that is not there put the UID on the lock list, as 5.x does, unless your answer to S31 takes the model's rule (R84);
  - drag a handle and get one step at the end; rename after a drag and undo only the drag; get a step for every edit made with a library tool;
  - unload a read with `collections.remove`, even a locked one, which also empties the undo list, as `removeAll` does (D7); list a read with `collections.getContents`;
  - copy measurements into another collection with `annotation.state.copyAnnotations`;
  - set the start and end of a StartEnd threshold ROI with `setStartEndSlice`, as one step;
  - read the statistics of a 4D measurement at the dimension group shown;
  - give a collection one annotation style in every viewport with `annotation.config.style.setCollectionStyles(collectionId, style)`, a level between the annotation level and the viewport level (AN7);
  - add an annotation on an image with no frame of reference and see it drawn in a viewport that holds that image, as 5.x draws it; an add with neither a frame of reference nor an image throws (bad input; AN8).
- **An OHIF user can:** load an SR with one event per measurement, and right after Yes take back its loaded measurements one at a time with Ctrl+Z, as in 5.x (R91); see a 4D measurement report the statistics of its own dimension group; see a locked measurement's row refuse Rename, Delete and Change Color, with the lock shown; use Undo and Redo as in 5.x, over the whole page, and see the undo of a delete from the measurement panel bring a pane back to the measurement: the active pane when it can show it, else the first pane of its frame of reference (R88); lock or unlock a segment or a measurement in the panel and take it back with Ctrl+Z (OH33); click a locked measurement's eye, or rename a measurement, and see no lock call and no held Ctrl+Z, since OHIF writes a measurement's lock back only when it differs from the library's (OH33); leave a mode and find every measurement unloaded, locked ones included.
- **Link:** L3, to the head of W24: OH9 first (it closes the store's break and DY4's statistics key), then OH12. OH14 and OH10 need CL1 and GT5 (W28), so they run on L4 after OH8: M3's OHIF head needs M4's first break closed. OH33 runs on L4's second move, to the head of W29, which holds HS12.
- **Limits a person sees at this head:** a derived contour of a locked segment or collection is not drawn until CO8 (M4; R11); in a pane drawn from its images, `getShown` can list a measurement the pane does not draw, until DP10 (M5); a page-level hide still wins over `visible: true` until DP12 (M5).

### M4. Segmentation data and one home for contours (W21 to W36; 15 packages, 2 in the OHIF lane)

- **Packages:** SG1 to SG7, CO5 to CO8, LW1, LW6; OH8, OH11.
- **A Cornerstone user can:**
  - give each segment one colour, `segment.color`, the same in every viewport; find each segment by its `segmentUID`; give a segmentation a `collectionId`; read its `sourceRepresentation`;
  - add a segmentation and get `false`, with one `CHANGE_REFUSED`, when its collection is locked;
  - store a labelmap as layers only (the four top-level fields are accepted and not stored);
  - set `blendMode` in the labelmap style and get one `SEGMENTATION_STYLE_MODIFIED`; see inactive segmentations drawn by default;
  - keep a viewport's active segmentation when another is added (`setActiveSegmentation` returns a boolean; `SEGMENTATION_MODIFIED` names the viewport);
  - convert from the source representation; remove a segment from both representations (C22, C67); replace the source representation only when no segment is locked;
  - import contour sets inside `addSegmentations`, with no viewport on the page; find each contour segment's contours through an index computed from the contours; keep one frame of reference per contour segmentation;
  - draw a labelmap or a surface as contours with nothing added to the store (derived contours are a cache per plane);
  - rename or recolour a segment only when no lock refuses it (`updateSegmentations` returns a boolean); read the active segment index from the segmentation.
- **An OHIF user can:** change a segment's colour and see it in every pane; export a SEG or an RTSTRUCT whose colours come from the data; export an RTSTRUCT whose contours keep their images; see the active segment in the panel, the CSV report and the logical operations read from the segmentation; see an SR measurement on an X-ray or ultrasound image drawn again, as in 5.x (AN8, which L4 carries).
- **Link:** L4, to the head of W28 for OH8 (which closes the input and colour break, and lands OHIF's side of SG7 first), then its second move, to the head of W29, for OH33 (M3), and its third, to the head of W35, for OH11 (which closes the active-index break).
- **Limits a person sees at this head:** in a pane drawn from its images, `getShown` can list a measurement the pane does not draw, and a page-level hide still wins over `visible: true`, until DP10 and DP12 (M5); an RTSTRUCT whose contours name no image cannot be exported, by a library app or by OHIF's save and download, until CO10 (W41), which reaches OHIF with L5's third move; 5.x and the base export it (section 8.2).

### M5. Segmentations and contours drawn through `display` (W22 to W46; 24 packages, 10 in the OHIF lane)

- **Packages:** DP5, DP8, DP10, DP11, DP12, SG8 to SG13, CO9, CO10, DY6; OH17, OH18, OH20 to OH26, OH36.
- **A Cornerstone user can:**
  - list a viewport's labelmaps, contours and surfaces with `getShown`, and ask why one is missing with `explain` (`'representation'`, `'hidden'`, `'inactive'`);
  - hide one segment in one viewport with `display.setSegmentVisible`, and pick how a viewport draws a segmentation with `display.setRepresentation`;
  - rely on one display filter for every kind, in drawing, hover, pick, the eraser and the hit test, with one position check that answers the same whether a viewport is drawn from images or from its volume;
  - see a hidden labelmap unmounted (S11); see a 2D pane draw a surface as its cut, whether it is drawn from its images or from its volume (S24); see a 3D viewport draw surfaces when nothing is set (S10), draw contour data and surface data as a Labelmap when its record sets `representation: Labelmap`, as 5.x and the branch do (S22), and draw no contour lines (S23);
  - see contours and their MPR cuts follow scope;
  - find `setAnnotationVisibility` and `isAnnotationVisible` removed, and `getAnnotationNearPoint` return only what the viewport shows;
  - draw and grab a StartEnd ROI on every slice of its range;
  - see a stack of a 4D series report its dimension group, so a Length drawn on one group of a single-slice cine stays on that group, as in 5.x (DY6);
  - export an RTSTRUCT of contours that name no image: at import each such contour takes the closest image on its plane among the segmentation's `referencedImageIds`, and the export takes its study from them, as 5.x exports such a set (CO10).
- **An OHIF user can:** see the segmentation panel list each pane's segmentations from `display`; toggle the eye for the active pane; jump to a measurement and land in a pane that shows it; change the layout or download an image and keep what was hidden (C97, C98); load a SEG or an RTSTRUCT that shows only where a pane lists it, and joins the page at Yes; load an SR that is a locked collection of its own when `disableEditing` is set (C45); download an RTSTRUCT whose contours name no image, as in 5.x (OH11 passes the referenced images; CO10 at L5's third move); see a loaded 3D SR point in a pane drawn from its images and reach it from its row, so the three SR specs of M107 pass again, with master's label `(151, 173, 5) 291` (OH35 with DP10 and EF3; Q8; S27); end a reading with Untrack All, a Save or a second report in simplified mode and see a loaded report's measurements removed, a locked one too, and the report load again, as in 5.x (OH26; R90), and, after Untrack All or a Save, bring them back with Ctrl+Z, a locked report's still locked, as in 5.x (OH26; S28); open a measurement SR in an ordinary pane, with its shapes dashed as a view-only collection over the series, a loaded SEG under them, window/level on the left button, and the arrows, badge and question as in 5.x (OH36); click a measurement's row while the only pane shows an SR, or a SEG before Yes, and see the pane keep it and move to the measurement's image, as in 5.x (OH22, OH36; S29).
- **Link:** L5, to the head of W36 for OH17 and OH18; its second move, to the head of W37, for OH20, OH24, OH25, OH23, OH26 and OH22; its third move, to the head of W41, with OH21 first after DP12, then OH36. Between W36 and OH25 (W41), OHIF shows every SEG in every pane of its frame of reference; the specs that show it are `fixme` with exact assertions, named in the break ledger (section 8.2), and only milestone heads go to people.
- **Limits a person sees at this head:** after Remove from Viewport or a delete, a SEG or an RTSTRUCT stays on OHIF's page list until OH28 (W58), so a pane mounted later shows it again, where 5.x keeps it out (section 8.2).

### M6. Labelmap writes, segment steps, jobs and copies (W31 to W49; 18 packages, 3 in the OHIF lane)

- **Packages:** LW2 to LW5, LW7 to LW9, HS9, HS10, CU1, CU2, CL2, WP1, DY7, DY8; OH13, OH15, OH16.
- **A Cornerstone user can:**
  - paint with the brush, the scissors, Paint Fill, the thresholds and the contour fill through one writer that asks the locks voxel by voxel and records one step; undo Paint Fill and the thresholds;
  - run interpolation, ClickSegment and the grow-cut tools as jobs that write nothing, and say `'changedWhileRunning'`, when their segmentation changed meanwhile;
  - remove a segment or a segmentation only when no lock refuses it (both return a boolean); undo a segment's removal and get back that segment, known by its `segmentUID`;
  - undo a contour stroke as one step; pass `recordHistory` to the contour utilities;
  - copy a segment with `segmentation.copySegment`;
  - see each viewport draw its own dimension group of a 4D Labelmap (DY7, DY8; Q4 settled).
- **An OHIF user can:** undo a segment delete and get the right segment back; undo the contour panel's commands, Copy, Interpolate, and TMTV's Start slice and End slice.
- **Link:** L6, to the head of W44 for OH13; its second move, to the head of W47, for OH15 and OH16.
- **Limits a person sees at this head:** the SEG removal gap of the M5 head is still open (section 8.2).

### M7. Drawings, keys and previews (W48 to W64; 41 packages, 6 in the OHIF lane)

- **Packages:** IX1 to IX11, PV1 to PV11, PV13, UT1, DP14, MP1 to MP7, DY9 to DY11; OH27 to OH31, OH37.
- **A Cornerstone user can:**
  - press Ctrl+Z during a drag and see nothing happen, then get the drag as one step; take back a spline or livewire node with Ctrl+Z; draw a Cobb angle as one step; remove a click-move-click drawing with Esc;
  - remove an annotation, or move its view, and see its drawing end; click a view and pause the cine that moves it;
  - land on one of a volume view's own slices after every move; press keys whose bindings match their modifiers;
  - paint brush drags into one preview with its own steps: Enter accepts it as one step whose undo reopens it, Esc drops it, leaving a slice settles it; Labelmap Assist predictions and Marker Guided markers are steps of the preview, and N is one step;
  - call `collections.cancel`, `segmentation.acceptPreview`, `rejectPreview` and `hasPreview`; get `UNDO_STATE_CHANGED` for every trigger;
  - add a scope key of the app's own with `display.addScopeKey`;
  - paint, run a job on, and convert the dimension group a viewport shows of a 4D Labelmap (DY9, DY10);
  - give a 3D viewport, such as a MIP, a dimension group of its own while the other panes follow the volume (DY11).
- **An OHIF user can:** open a SEG or an RTSTRUCT in an ordinary pane, read-only until Yes, with the two special viewport components gone (the module names `dicom-seg` and `dicom-rt` and the SEG and RT panes' tool groups stay, R83) and the 3D four-up fixed (M108); open a PMAP in an ordinary pane over its series, in `rainbow_2` with its opacity mapping and window 50/100, with its loading text and its notice once (OH37); remove a SEG from a viewport and drop its unsaved preview; use Enter, Esc and N within the active pane's reach; take back a spline node with Backspace, from any pane; click a control and keep the keys for the viewer (C94); see one toast, updated in place, for each of OH31's three reasons (`'changedWhileRunning'`, `'maskPending'`, `'previewShown'`) and for every `'noTarget'`; use Undo and Redo buttons that read one event only, `UNDO_STATE_CHANGED`.
- **Link:** L7, to the head of W54 for OH29 and OH27; its second move, to the head of W56, for OH30 and OH28; its third, to the head of W57, for OH31 and OH37.

### M8. The old segmentation display API removed; docs; the release check (W33 to W65; 11 packages, 1 in the OHIF lane)

- **Packages:** SG14 to SG18, WP2, DC1 to DC4, OH32. DC1 and SG14 to SG16 run as soon as they can (W33 to W40), so the tail holds only the removal, the docs and the release check.
- **A Cornerstone user can:** find the 5.x calls gone (the add and remove of representations, colour tables per viewport, the visibility calls, the representation events and their readers), each with its replacement in the guide; read the guide and the concept pages; run every example on `display`.
- **An OHIF user can:** run OHIF on 6.0 with no removed name left, and the whole check green, or each red named against `BASE.md`.
- **Link:** L8, to the head of W61, the final heads.

## 3. The early slice, and why nothing in it is written twice

The risk-first draft put a walking skeleton first: measurements through collections and scope, shown in OHIF, before the store by UID. The test this plan applies: keep it early only if none of its code is thrown away.

**It passes, with four changes.**

1. **The display layer reads annotations only through public calls that the store keeps.** `getShown` and the filter read `getAnnotations(toolName, element)`, the object form `getAnnotations({ toolName, FrameOfReferenceUID })` that AN2 adds, `getAllAnnotations()`, and `getAnnotation(uid)` for `explain(viewportId, uid)` and `getViewportIdsWith(uid)`. The store by UID (AN3) keeps all four, with an index per frame of reference and tool (ANNO-5) and a constant-time read by UID, so the display code does not change when the manager goes. The skeleton's own text already pointed this way; this plan makes it a rule of DP7's brief.
2. **No stub for the dimension group.** The risk-first draft let scope read "the group a viewport shows of a series" from the source volume until the core reader existed. Here the reader (DY3, DIME-8) lands in M1, before the places (DP6). DIME-8 needs only its test rows (the dimension-groups map), not DIME-5.
3. **One store for the page-level eye.** `display.setVisible('*', uid, …)` writes the hidden set that `annotationVisibility.ts` already keeps (`globalHiddenAnnotationUIDsSet`). The 5.x pair and `display` read and write one set until DP12 removes the pair. Nothing is rewired later.
4. **The collection of a new drawing is set at the add.** The resolution order of ANNO-6 (the option, the record's own, the pen of `viewportId`, else `'default'`) moves into the call-site sweep (AN2), behind one module of resolver slots that GT1 makes; DP3 fills the display slots, SG1 the segmentation slot, and AN2 and HS2 only read them. The store keeps the call; AN4 adds only the store's index by collection. Without this, a drawing in a viewport whose map omits `'default'` would vanish.

**Parts of the risk-first skeleton left out, because they would be rewritten:**
- **INT-00**, the Esc, Enter and drop calls built over today's internals (looping over each labelmap tool's accept, as OHIF does). Their bodies would be replaced by the preview store. Esc and Enter arrive with IX11 and PV2 instead (R70).
- **The old `config` input of `addSegmentations`, read with a warning until the removal.** That is a shim. SG1 breaks the input, and OH8 closes the break in the same link move (R71).
- **The record lifetime of risk-first P7** (kept only across a disable and enable in one task). The proposal's rule (§5.4 item 15, the 8.2 row on a viewport enabled again) compares the data at the first `setDisplaySets`, and the preview places need that same comparison, so DP4 builds it once (R23).

**Parts that stay for later, by design, and what that costs until they land.** The position check (DP5, wired by DP10), the contour branch of the filter (DP10), and the render-loop sweep that removes `isAnnotationVisible` (DP12). The slice puts the shown test in front of today's position logic, so the filter can only hide what today shows. But `getShown` and `explain(...).shown` do not ask today's image check. So from DP7 (W17) to DP10 (W36), in a pane drawn from its images, they can list a measurement that the pane does not draw: the proposal's first reason for shipping its steps 6, 7 and 8 together. This plan does not patch it with a copy of today's check that DP10 would throw away. It names the limit at the M2, M3 and M4 heads, and holds OHIF's navigation, which takes a pane only when `explain(...).shown` is true (OH22), until DP10 has merged.

## 4. What blocks what

### 4.1 The edges

One row per package: the packages it needs merged first, then its other edges. Three kinds of edge:
- a need: the package uses the other's code or behaviour;
- `merge after X`: no code need, but the package merges after X so that OHIF's link can be taken between them, or so that its break is the last (section 4.2);
- `OHIF first: X`: an OHIF package that must land in OHIF before this library package reaches the link.

OHIF packages also name the link move they run on (section 8.1). Shared files (section 4.4) only forbid two packages in one wave; they are not edges. The orchestrator reruns the schedule check from this table (`plan/scratch/sched/packages10.txt` holds the same edges, one package per line, with the hot files of section 4.4; `sim7.py` runs it, and `sim6.py` gives the same order. `packages10.txt` is `packages9.txt` with HS12 at size L, which moves nothing).

| Package | Milestone | Needs merged first | Other edges, and the link of an OHIF package | Wave |
|---|---|---|---|---|
| K1 | M0 | none |  | W1 |
| K2 | M0 | none |  | W1 |
| K8 | M0 | none |  | W6 |
| K7 | M0 | none |  | W1 |
| K3 | M0 | K1 |  | W2 |
| K4 | M0 | K1 |  | W2 |
| K5 | M0 | K1 |  | W3 |
| K6 | M0 | K3, K2 |  | W3 |
| T1 | M0 | K3, K2 |  | W5 |
| T2 | M0 | K3, K2 |  | W4 |
| T3 | M0 | K3, K2 |  | W3 |
| T4 | M0 | K1, K2 |  | W2 |
| T5 | M0 | K1, K2 |  | W4 |
| T6 | M0 | K1, K2 |  | W6 |
| SP1 | M0 | K3, T2 |  | W7 |
| SP2 | M0 | K3 |  | W5 |
| SP3 | M0 | K3 |  | W5 |
| SP4 | M0 | K3 |  | W4 |
| SP5 | M0 | K1 | OHIF lane, on L0 (`ebf87e893`) | W8 |
| OH1 | M0 | K1, K2 | OHIF lane, on L0 (`ebf87e893`) | W6 |
| OH2 | M0 | K1, K2 | OHIF lane, on L0 (`ebf87e893`) | W7 |
| EF1 | M1 | T4 |  | W10 |
| EF2 | M1 | T2 |  | W11 |
| EF3 | M1 | K1 |  | W13 |
| HS1 | M1 | K1 |  | W11 |
| HS4 | M1 | K1, K6 |  | W9 |
| HS8 | M1 | EF2, SP2 |  | W12 |
| GT1 | M1 | K1 |  | W9 |
| AN1 | M1 | K1 |  | W7 |
| CO1 | M1 | T3 |  | W11 |
| CO2 | M1 | T3 |  | W12 |
| CO3 | M1 | T3 |  | W8 |
| CO4 | M1 | CO1 |  | W12 |
| DY3 | M1 | T5 |  | W10 |
| DY5 | M1 | T4 |  | W8 |
| DP1 | M1 | K1 |  | W9 |
| DP2 | M1 | K1 |  | W10 |
| PV12 | M1 | AN1, T2 |  | W13 |
| OH3 | M1 | OH1 | OHIF lane, on L0 (`ebf87e893`) | W13 |
| OH4 | M1 | OH2 | OHIF lane, on L1 (head of W13) | W15 |
| OH5 | M1 | OH2 | OHIF lane, on L1 (head of W13) | W14 |
| OH6 | M1 | OH2 | OHIF lane, on L1 (head of W13) | W17 |
| OH34 | M1 | K1, K2, OH2 | OHIF lane, on L1 (head of W13) | W16 |
| AN2 | M2 | AN1, CO3, DY5, HS4, K4, K5, GT1 |  | W14 |
| DY1 | M2 | AN2, T4 |  | W15 |
| DY2 | M2 | DY1, DY3, T5, EF1 |  | W16 |
| DP3 | M2 | DP2, GT1 |  | W14 |
| DP4 | M2 | DP3, K7 |  | W16 |
| DP6 | M2 | DP1, DP2, DY3, T5 |  | W15 |
| DP7 | M2 | DP3, DP6, AN1, AN2, SP4, DY2 |  | W17 |
| DP9 | M2 | DP7, GT1 |  | W18 |
| DP13 | M2 | DP7, DP4 |  | W18 |
| OH7 | M2 | OH2 | OHIF lane, on L2 (head of W18) | W20 |
| OH19 | M2 | DP3, DP6, DP7, DP9, DP13 | OHIF lane, on L2 (head of W18) | W19 |
| OH35 | M2 | OH5, OH34 | OHIF lane, on L1 (head of W13) | W18 |
| AN3 | M3 | AN2, K6, T1, SP3 | merge after DP9, DP13; OHIF first: OH5, OH34; a break: merges only while no other break waits | W19 |
| AN4 | M3 | AN3 |  | W20 |
| AN5 | M3 | AN4 | a break, closed with AN3's | W24 |
| AN6 | M3 | AN3, CO1, GT2, DP4 | OHIF first: OH5 | W26 |
| AN7 | M3 | AN2, AN4 |  | W21 |
| AN8 | M3 | AN4, AN5, DP1, DP6, DP7 |  | W27 |
| GT2 | M3 | GT1, AN2 |  | W20 |
| GT3 | M3 | GT1, T1 |  | W17 |
| GT4 | M3 | GT1, AN4, K7 |  | W22 |
| GT5 | M3 | GT4, AN1, SG1 |  | W28 |
| HS2 | M3 | HS1, GT1, K7 |  | W19 |
| HS3 | M3 | HS2 |  | W21 |
| HS5 | M3 | HS3 | OHIF first: OH4 | W22 |
| HS6 | M3 | HS5, DY5, AN3 |  | W23 |
| HS7 | M3 | HS4, HS6 |  | W24 |
| HS11 | M3 | HS5, GT4 |  | W25 |
| HS12 | M3 | HS3, GT3, GT5, AN6 |  | W29 |
| GT6 | M3 | GT4, AN5 |  | W26 |
| GT7 | M3 | GT4, EF1 |  | W23 |
| GT8 | M3 | GT4, HS5 |  | W24 |
| CL1 | M3 | AN5, SG1, GT1, HS3 |  | W28 |
| CL3 | M3 | AN5, GT4, HS3 |  | W25 |
| DY4 | M3 | DY2, HS5 | a break, closed with the store's | W23 |
| OH9 | M3 | AN3, AN4, AN5, DY4, OH5 | OHIF lane, on L3 (head of W24) | W25 |
| OH10 | M3 | GT5, AN1, OH7 | OHIF lane, on L4 (head of W28) | W31 |
| OH12 | M3 | HS3, HS5, HS6, GT4, AN5, OH4, OH9 | OHIF lane, on L3 (head of W24) | W26 |
| OH14 | M3 | CL1, OH9 | OHIF lane, on L4 (head of W28) | W30 |
| OH33 | M3 | HS12 | OHIF lane, on L4, second move (head of W29) | W32 |
| SG1 | M4 | T2, GT1 | a break: merges only while no other break waits for its OHIF fix | W27 |
| SG2 | M4 | SG1 | merge after SG3 | W29 |
| SG3 | M4 | SG1 | a break, closed with SG1's | W28 |
| SG4 | M4 | SG1, EF2, GT1 |  | W30 |
| SG5 | M4 | SG2 | OHIF first: OH3 | W30 |
| SG6 | M4 | SG5, EF2 |  | W32 |
| SG7 | M4 | SG1, GT1, DP4 | OHIF first: OH8 | W33 |
| CO5 | M4 | AN3, AN1, GT3, CO3 |  | W31 |
| CO6 | M4 | CO5, AN4, CO1 |  | W32 |
| CO7 | M4 | CO6, CO2 | OHIF first: OH3 | W34 |
| CO8 | M4 | CO7, CO4, SG4 |  | W35 |
| LW1 | M4 | EF2, HS8, GT1, SP2, K7 |  | W21 |
| LW6 | M4 | LW1, SG2 | a break | W35 |
| OH8 | M4 | SG1, SG3, OH3 | OHIF lane, on L4 (head of W28) | W29 |
| OH11 | M4 | CO2, LW6, OH8, CO6 | OHIF lane, on L4, third move (head of W35) | W36 |
| DP5 | M5 | DP1, DY1, EF1, T4 |  | W22 |
| SG8 | M5 | SG4, SG6, SG7, DP7, DP9, DP4 |  | W34 |
| DP8 | M5 | DP7, DP9, SG1, SG6, SG7, SG8 |  | W35 |
| SG9 | M5 | SG3, SG8, DP7, DP8 |  | W36 |
| DY6 | M5 | DY3, DY4, DP1, T5 |  | W27 |
| DP10 | M5 | DP5, DP7, DP8, DY1, DP13, CO8, DY6 | OHIF first: OH34 | W36 |
| SG10 | M5 | SG9, DP10 |  | W37 |
| SG11 | M5 | SG10 |  | W38 |
| SG12 | M5 | SG10, DP4 |  | W38 |
| SG13 | M5 | SG3, SG5, SG11 |  | W39 |
| CO9 | M5 | DP10, DP6, DP4, CO8 |  | W37 |
| CO10 | M5 | CO6, CO7 |  | W41 |
| DP11 | M5 | DP10, GT6, GT8 |  | W42 |
| DP12 | M5 | DP4, DP10, AN6, GT2 | a break | W41 |
| OH17 | M5 | DP8, SG8, SG9, OH8 | OHIF lane, on L5 (head of W36) | W37 |
| OH18 | M5 | OH17, SG7, DP4 | OHIF lane, on L5 (head of W36) | W38 |
| OH20 | M5 | SG9, SG10, SG6, DP10, CO9, OH18, OH19 | OHIF lane, on L5, second move (head of W37) | W39 |
| OH21 | M5 | DP12, OH22 | OHIF lane, on L5, third move (head of W41) | W45 |
| OH22 | M5 | DP9, DP13, DP10, OH19, OH35, EF3 | OHIF lane, on L5, second move (head of W37) | W44 |
| OH23 | M5 | OH20, DP4 | OHIF lane, on L5, second move (head of W37) | W42 |
| OH24 | M5 | SG10, OH20 | OHIF lane, on L5, second move (head of W37) | W40 |
| OH25 | M5 | OH24, GT5, DP3 | OHIF lane, on L5, second move (head of W37) | W41 |
| OH26 | M5 | OH20, OH14, OH9, GT5, CL1, HS12 | OHIF lane, on L5, second move (head of W37) | W43 |
| OH36 | M5 | OH25, OH26, OH34, OH35 | OHIF lane, on L5, third move (head of W41) | W46 |
| LW2 | M6 | LW1 | OHIF first: OH10 | W33 |
| LW3 | M6 | LW1 |  | W46 |
| LW4 | M6 | LW2, HS10, GT4 |  | W44 |
| LW5 | M6 | GT4, SG4 |  | W31 |
| LW7 | M6 | LW1, LW5, HS2 |  | W34 |
| LW8 | M6 | LW7 |  | W47 |
| LW9 | M6 | LW7 | OHIF first: OH10 | W47 |
| HS9 | M6 | HS8, SG2, LW5 |  | W44 |
| HS10 | M6 | HS2, HS5, CO5, AN5 |  | W43 |
| CU1 | M6 | HS10, GT4, CO5, SG2, CO2 |  | W45 |
| CU2 | M6 | HS10, GT4, CO3, CO5 |  | W46 |
| CL2 | M6 | LW6, HS9, CO2, HS3 |  | W45 |
| WP1 | M6 | GT4, LW1 |  | W48 |
| DY7 | M6 | DY3 |  | W42 |
| DY8 | M6 | DY7, EF2, SG10 |  | W43 |
| OH13 | M6 | HS9, LW5, SG2, OH12 | OHIF lane, on L6 (head of W44) | W47 |
| OH15 | M6 | CU1, CU2, CL2, LW8, HS11 | OHIF lane, on L6, second move (head of W47) | W48 |
| OH16 | M6 | GT8, LW3, GT7, HS11 | OHIF lane, on L6, second move (head of W47) | W49 |
| IX1 | M7 | T6 |  | W48 |
| IX2 | M7 | IX1 |  | W51 |
| IX3 | M7 | T6 |  | W50 |
| IX4 | M7 | IX1, HS3 |  | W49 |
| IX5 | M7 | IX4, HS5 |  | W50 |
| IX6 | M7 | IX5, IX2, HS4, HS11 |  | W53 |
| IX7 | M7 | IX5, IX2, HS3, HS4 |  | W54 |
| IX8 | M7 | IX5, DP4, IX3 |  | W51 |
| IX9 | M7 | IX5, AN3 |  | W56 |
| IX10 | M7 | IX1, DY5 |  | W55 |
| IX11 | M7 | IX5, LW7, PV3, CO5 |  | W53 |
| PV1 | M7 | K3, SP1, K8 |  | W49 |
| PV2 | M7 | LW1, PV1 |  | W50 |
| PV3 | M7 | LW2, PV2 |  | W51 |
| PV4 | M7 | PV2, HS2, HS8, DY5 |  | W54 |
| PV5 | M7 | PV3, HS2 |  | W52 |
| PV6 | M7 | PV2, IX8, IX1, DY3 |  | W52 |
| PV7 | M7 | PV6 |  | W55 |
| PV8 | M7 | PV3, HS8 |  | W52 |
| PV9 | M7 | PV5, PV6, PV8, IX1, PV12 |  | W53 |
| PV10 | M7 | PV9 |  | W54 |
| PV11 | M7 | PV4, PV7, PV10 |  | W56 |
| PV13 | M7 | LW5, PV4, PV8, HS9 |  | W59 |
| UT1 | M7 | HS3, GT5, IX1, IX4, IX6, IX10, PV5, PV6, DP4, GT1, HS12 |  | W57 |
| DP14 | M7 | DP6, DP7 |  | W58 |
| DY9 | M7 | DY8, LW2, PV3 |  | W57 |
| DY10 | M7 | DY9, LW8, LW9 |  | W58 |
| DY11 | M7 | DY3 |  | W59 |
| MP1 | M7 | PV4 |  | W61 |
| MP2 | M7 | PV5 |  | W61 |
| MP3 | M7 | PV6 |  | W62 |
| MP4 | M7 | PV13 |  | W63 |
| MP5 | M7 | PV7, PV11 |  | W63 |
| MP6 | M7 | PV10 |  | W63 |
| MP7 | M7 | IX2, IX10 |  | W64 |
| OH27 | M7 | IX11, OH24, OH25, SP5 | OHIF lane, on L7 (head of W54) | W56 |
| OH28 | M7 | OH27, IX11 | OHIF lane, on L7, second move (head of W56) | W58 |
| OH29 | M7 | IX2, IX4, IX6, IX7, IX11, OH12 | OHIF lane, on L7 (head of W54) | W55 |
| OH30 | M7 | PV2, PV3, PV4, PV5, PV6, PV7, PV8, PV9, PV10, PV11, IX11, OH29 | OHIF lane, on L7, second move (head of W56) | W57 |
| OH31 | M7 | UT1, IX9, OH30, IX6, IX7 | OHIF lane, on L7, third move (head of W57) | W59 |
| OH37 | M7 | OH27, OH36 | OHIF lane, on L7, third move (head of W57) | W60 |
| SG14 | M8 | SG11, SG12 |  | W39 |
| DC1 | M8 | K5, AN2, AN3, AN5, SG1, SG3, CO5 |  | W33 |
| SG15 | M8 | SG11, DC1 |  | W40 |
| SG16 | M8 | SG11, DC1 |  | W40 |
| SG17 | M8 | SG12, SG13, SG14, SG15, SG16, LW4, DP10 | merge after OH31; OHIF first: OH17, OH18, OH20, OH23, OH24, OH25, OH27, OH28; a break, the last | W60 |
| SG18 | M8 | SG17 | a break, closed with SG17's | W61 |
| WP2 | M8 | GT6, GT7, GT8, CU1, CU2, LW2, LW3, LW4, LW8, LW9, HS11, DP10, CL2, CL3, PV8, DY10 |  | W64 |
| DC2 | M8 | GT8, DP12, CL1 |  | W60 |
| DC3 | M8 | SG18, PV11, IX11, DP14, DY10, K8, AN7, AN8, DY6, DY11, CO10, HS12 |  | W62 |
| OH32 | M8 | SG17, SG18, OH31, OH26, OH21, OH23, OH13, OH15, OH16, OH10, OH11, DY10, OH33, OH34, OH35, OH36, OH37 | OHIF lane, on L8 (head of W61) | W62 |
| DC4 | M8 | DC3, DC2, WP2, OH32, MP1, MP2, MP3, MP4, MP5, MP6, MP7 |  | W65 |

**Where this plan's edges differ from the drafts**, each settled from a map or the code (Appendix C has the rest):
- DY3 (the dimension group reader, DIME-8) needs only its test rows. The dimension-groups map says so (DIME-8 needs DIME-1 row (a)); the orchestration draft had it after DIME-5. This lets scope's places (DP6) use the real reader.
- DP7 needs AN2 (it reads through the object form of `getAnnotations` and the record's `collectionId`) and DY2 (so a 4D item names the image of its own group), not AN5. The `ANNOTATIONS_ADDED` trigger is added to `display/triggers.ts` by AN5 itself, one line.
- DP4 goes before AN6 on `annotationVisibility.ts` (the orchestration draft had the opposite order); either order works, and the slice needs DP4 first.
- SG10 needs DP10, so labelmaps mount from `getShown` only after the filter is switched.
- SG8 runs before DP8: SEGM-11's rules are SG8's, and DP8's segmentation lists and `explain`'s segmentation reasons read them through DP7's and DP9's resolver slots, so nothing is stubbed and rewritten (the display map's DISP-12 needs SEGM-11).
- HS4 needs K6, which writes the rows that decide HS4's work (the late writers of `BidirectionalTool` and the freehand loops) as pins of today, in M0.
- OH22, OHIF's navigation through `explain`, needs DP10 (section 3).
- OH29 needs IX4, IX6, IX7, IX11 and OH12, and OH31 needs IX6 and IX7: OHIF's Backspace takes back a node only once the library does (the interaction map's INTE-17 and the OHIF map's OM-17).
- SG17 merges after OH31, so the removal is the last library break, and every OHIF package but OH32 runs on a link before it.
- UT1 needs HS3 and GT5, which wire the lock triggers of `UNDO_STATE_CHANGED`; IX6, whose spline its sequence 504 undoes node by node; and HS12, whose lock and unlock with `recordHistory` are triggers it fires, and whose case of a spline locked while it is drawn, sequence 507 of the model, it ports (it needs IX4 and IX6 too, which HS12 at W29 does not have).
- WP2, DC3 and OH32 need DY10, so the last link holds DY7 to DY10 (Q4 is settled: they stay in 6.0).
- From the walk through the cuts (11 December): DP10 needs DY6, because once the position check is wired, a Length on a stack of a 4D series stays on its dimension group only if the stack reports its group (T5's row of section 7.1). OH11 needs CO6, whose `referencedImageIds` it passes for an RTSTRUCT (CONT-17's third part). LW9 lands after OH10 (OHIF first), whose listener shows every `'noTarget'`, so OHIF's ClickSegment keeps its toast. DC3 needs the five packages that came back (AN7, AN8, DY6, DY11, CO10), so its guide check sees their entries and DC4 comes after them.
- From the decisions on undo (11 December, afternoon): HS3 no longer needs DP3, since no viewport limits what Ctrl+Z undoes and the router reads no viewport's record (D4); OH25 no longer needs OH12, since OHIF's undo stays `DefaultHistoryMemo.undo()`, which reaches a SEG's steps whatever their collection (R56 retired). OH12 needs HS6, whose restore moves the pane a step names (D8). HS12, the lock as a step, needs HS3 (the hooks), GT3 and AN6 (the annotation and segment lock calls as they stand by then) and GT5 (`collections.setLocked`, after SG1's `segmentUID`); OH33 needs HS12 and runs on the link that holds it. DC3 needs HS12, and OH32 needs OH33.
- From the evening of 11 December (Q8, Q9; the SR design's section 8): EF3 needs only K1 and runs in M1, so the Probe's value reaches OHIF with L1. OH34 lands in OHIF before AN3 and DP10 reach the link (OHIF first): AN3 brings the throw on a stored UID that two SR loads at once would meet, and DP10 the 3D point on a stack image that `DICOMSRDisplayTool.renderPoint` would throw for. OH35 needs OH5 (the same file, `HSR`) and OH34. OH36 needs OH25 and OH26, whose pane maps and reads it extends, and OH34 and OH35; OH37 needs OH27, whose open step it joins, and OH36, whose clean-up does its Esc. OH27 gets no edge to OH36, since it would lengthen the critical chain from 25 to 26 sessions; OH36 lands first (W46 against W56), and if it runs late OH27 brings the clean-up itself. OH22 needs OH35 and EF3, since its jump now verifies the three SR specs that M107 named. OH26 needs HS12, since by R90 it records a user's lock and its removal as one step. OH32 needs OH34 to OH37.
- From the night of 11 December (the final lock rules, `undo-model-v36`, and the run of the Probe's label): OH33's write-back fix lands no later than HS12's rule that every lock call of code ends the list's older lock steps on that lock (rule 5 of R84). OH33 is the first OHIF package on the first link that holds HS12 (L4's second move, the head of W29), and its two halves, the Lock as a step and the write-back only on a difference, land in one commit, so no OHIF head runs the Lock as a step with stock OHIF's write-back. With that write-back every eye click would take the user's measurement lock over and end the user's lock steps on it (sequence 514's last two checks). EF3's label rule (S27) needs nothing new either: `sortImageIdsAndGetSpacing` is in core. No edge changes.

### 4.2 Between the two repositories

OHIF's jest, build and Playwright resolve `@cornerstonejs/*` through the link worktree's built `dist/esm`. So an OHIF package can only use Cornerstone code that the link holds, and the link holds one commit of the linear branch at a time.

**Hard breaks.** A library package that removes or changes something OHIF calls breaks OHIF's build or behaviour until an OHIF package fixes it. The rules:
1. The link moves only forward, only to a commit that passed its wave gate, and only between OHIF packages.
2. When the link passes a hard break, the OHIF package that closes it is the next OHIF package.
3. **Break windows never overlap.** A package that causes a hard break merges only when no other break is waiting for its OHIF fix. The schedule check found why: in an earlier order, the store's break (AN3, closed by OH9 after AN5) and the segmentation input break (SG1, closed by OH8 after SG3) were open at once, each OHIF fix needed a link past the other's break, and the OHIF lane stalled.
4. Some fixes land in OHIF before their break reaches the link ("OHIF first" in 4.1). The link never passes such a package before its OHIF-first fix has landed.
5. **Every row has a search pattern.** OHIF's tsc does not check its JS files, its build does not fail on a missing member, and its jest mocks `@cornerstonejs/ai` and `labelmap-interpolation` for the commands module. So a removed or changed field, option or signature is found by text, not by the compiler: each row of `plan/break-ledger.md` (K8) holds an exact search pattern and its known OHIF sites, and the OHIF package that closes the row lists those sites in its acceptance.

| Library package | What OHIF uses that changes (known sites) | OHIF fix | Kind | Link |
|---|---|---|---|---|
| EF3 | a Probe on any image of a stack shows its value, as released 5.x does from 5.29.2, where the branch shows none past the first image (OHIF's `Probe.spec.ts` probes image 0, so no spec notices); a Probe that names no image, a loaded 3D SR point, shows the index 5.x shows, the image's place in the order a volume of the pane's images would take (S27) | none: OHIF's `Probe` mapping only reads the statistics, and `Scoord3dProbe` keeps master's values | behaviour | L1 |
| DP13 | measurements keep to their own series by default | OH19 (TMTV and the 4D mode set their scope) | behaviour | L2 |
| DY1 | a drawn Length keeps its plane, so some MPR pictures change | none; the guide names the change, and candidate baselines go to you (S6) | behaviour | L2 |
| HS3 (HS12 adds the option) | a lock set in OHIF's panel, by the measurement Lock (`toggleLockMeasurement`, then `setAnnotationLocked` at `IMS:455`) or the segment lock icon (`toggleSegmentLockCommand`, then `SS._setSegmentLockedStatus`), is no step, so Ctrl+Z stops at a step of the locked item, with no toast, until the user unlocks, where 5.x undoes through every lock (section 8.2) | OH33 passes `recordHistory` | behaviour | L3; closed on L4's second move |
| HS12 | every lock call of code, with no `recordHistory`, ends the list's older lock steps on that lock (R84). OHIF's `MEASUREMENT_UPDATED` write-back (`IMS:455`) calls `setAnnotationLocked(uid, isLocked)` with no `recordHistory` after every update, so with the Lock as a step every eye click or rename would take the user's lock over and end the user's lock steps on it, and Ctrl+Z would be held at the measurement's older steps (sequence 514's last two checks) | OH33, in the same commit as its Lock with `recordHistory`: the write-back calls the lock only when OHIF's `isLocked` differs from the library's, then with `recordHistory`, so the eye, a rename and a recolour call no lock | behaviour | L4's second move; OH33 is the first OHIF package on it |
| AN3 with AN4 and AN5 | `getAnnotationManager` (three source files); one `ANNOTATION_ADDED` per viewport for an add with no element; an add of a UID already stored throws (R7), which OHIF's SR display path meets when two SR loads run at once or a load follows Untrack (today it adds each display item twice) | OH5 first (two of the three uses); OH34 first (one `_load` per display set, and a display item's UID `${instance.SOPInstanceUID}.${TrackingUniqueIdentifier}`); OH9 closes | hard | L3 |
| AN2, AN5 | `acceptAutogeneratedInterpolations(element, {})` on every `ANNOTATION_INTERPOLATION_PROCESS_COMPLETED` (`cs/utils/setUpAnnotationEventHandlers.ts:9`): AN2 adds `{ viewportId }` and keeps the element form; AN5 removes it | OH9 passes `{ viewportId: evt.detail.viewportId }` | hard (at run time) | L3 |
| AN6 | `isLocked` in a record literal typed `Types.Annotation` (`cornerstone-dicom-sr/src/utils/addSRAnnotation.ts:105-108`), and in the record at `IMS:510` | OH5 first (the typed literal); OH9 (`IMS`, before AN6 reaches the link) | type | L4 |
| DY4 | a 4D volume's statistics keys gain the dimension group, and OHIF's measurement mappings list every key as a row | OH9: the mappings report the key of the item's own group (R76) | behaviour | L3 |
| HS5 | the arrow's step waits for its label prompt | OH4 first | behaviour | L3 |
| SG1, SG3 | the `config` input of `addSegmentations`; colour tables and `addColorLUT` | OH8 | hard | L4 |
| SG5 | the four top-level labelmap fields are no longer stored | OH3 first | hard | L4, third move |
| SG6 | inactive segmentations drawn by default | none; named in the guide | behaviour | L4, third move |
| SG7 | the active flag leaves the representation entries (`SS:1778` reads `csRepresentation.active`, and OHIF's panel, navigation, auto tab switch and logical operations read OHIF's copy of it); `SEGMENTATION_MODIFIED` names the viewport in place of `SEGMENTATION_REPRESENTATION_MODIFIED`, and `SS:2110-2118` forwards no `viewportId`, so `setUpSelectedSegmentationsForViewportHandler` stops hearing a new active segmentation | OH8 first: the service's representation reads `getActiveSegmentation(viewportId)`, and the service forwards the event's `viewportId` | hard | L4, third move |
| CO7 | `addSegmentations` throws for a contour set with no frame of reference | OH3 first | hard | L4, third move |
| LW2 | the brush fires `'noTarget'` in place of `ERROR_EVENT`, whose toast OHIF shows (`cs/init.tsx:321-336`) | OH10 first: a `CHANGE_REFUSED` listener shows every `'noTarget'`, whichever tool fired it, with the brush's message of 5.x (R81) | behaviour | L4, third move |
| LW6 | `segment.active`, read in five places (`SS:887`, `SS:1073`, `cs/utils/generateSegmentationCSVReport.ts:70`, `dseg/components/LogicalContourOperationsOptions.tsx:117`, `platform/ui-next/src/components/SegmentationTable/SegmentationSegments.tsx:46`) and passed by five inputs | OH11 | hard | L4, third move |
| AN8 | an SR measurement on an image with no frame of reference, added with no element (`hydrateStructuredReport.ts:187-198` takes `FrameOfReferenceUID` from an instance that has none), is filed by its image and drawn again, as in 5.x. Two OHIF adds reach it: the SR hydration's at `IMS:534`, which OH9 (W25) turns into `addAnnotations([annotation], { collectionId })` (step 2), and the SR display path's `addAnnotation` (`addSRAnnotation.ts:142`, R50); AN8's test covers both | none: both adds stay as OH9 and R50 leave them | behaviour | L4 |
| DY6 | a single-slice cine, which OHIF keeps a stack (`OHIFCornerstoneViewport.tsx:81-83`), reports the dimension group of its image, so a Length drawn there stays on its group, as in 5.x, and names that group | none | behaviour | L4 |
| SG9, SG10 | drawing and mounting follow `getShown`; a SEG in `'default'` shows in every pane of its frame of reference | OH17, OH18, OH20, OH24, OH25 (the SEG gets its own collection and the pane maps) | behaviour, inside M5 | L5 |
| DP10 | the position check draws a 3D SR point on the nearest image of a stack, where OHIF's `DICOMSRDisplayTool.renderPoint` calls `worldToImageCoords(null, …)` for a point with no image and throws, which stops the pane's SVG layer | OH34 first: `renderPoint` draws a point with no image with its arrow tail a fixed distance away on the canvas | behaviour | L5 |
| DP12 | `setAnnotationVisibility`, `isAnnotationVisible` removed (five source files) | OH21 | hard | L5, third move |
| CO10 | an RTSTRUCT whose contours name no image (OHIF reads `ContourImageSequence` as optional, `loadRTStruct.js:270`) can be saved and downloaded again, as in 5.x; from CO7 (L4's third move) until this move it cannot (section 8.2) | OH11 passes the referenced display set's image ids as `referencedImageIds` (CONT-17's third part) | behaviour | L5, third move |
| LW9 | OHIF's ClickSegment extends `GrowCutBaseTool`, which LW9 gates before it starts; with no active segmentation it fires `'noTarget'` where 5.x threw and ClickSegment turned the throw into the `ERROR_EVENT` that OHIF shows | OH10 first: its listener shows every `'noTarget'`, so a ClickSegment press with no segmentation keeps its toast | behaviour | L6, second move |
| IX2 | tool key bindings match their modifiers | OH29 | behaviour | L7 |
| SG17, SG18 | the 5.x segmentation display API (the SEG and RT viewports call it) | OH17, OH18, OH20, OH23 to OH25, OH27, OH28 first; OH32 closes | hard | L8 |

**The two orders that kept OHIF's undo whole retired on 11 December** (the history map's risks 5 and 6; R55 and R56): with one undo list there is no routing by collection, so Labelmap steps name their collection from the start, for the collection lock only, and OHIF's undo stays `DefaultHistoryMemo.undo()`, which reaches every step whatever its collection, so nothing in OHIF waits for its undo to move.

### 4.3 The critical chain

With unlimited agents, the longest chain is 25 sessions:

K1 → K3 → K6 → HS4 → AN2 → DY1 → DY2 → DP7 → DP9 → AN3 → AN4 → CO6 → CO7 → CO8 → DP10 → SG10 → OH20 → OH24 → OH25 → OH27 → OH28 → SG17 → SG18 → DC3 → DC4.

(K3 → T3 → CO3 → AN2 is as long as K3 → K6 → HS4 → AN2.) The library alone has a chain of 22: K1 → K3 → T3 → CO3 → AN2 → DY1 → DY2 → DP7 → DP9 → AN3 → AN4 → CO6 → CO7 → CO8 → DP10 → SG10 → SG12 → SG14 → SG17 → SG18 → DC3 → DC4.

**Soft edges.** Five edges of the chain are an order of files or of merges, not a need for code: CO3 → AN2 (the contours map allows a rebase onto AN2), AN2 → DY1 (one agent could do both), DY1 → DY2 (shared files), DP9 → AN3 (a merge-after edge, so L2 is taken between them), and OH27 and OH28 → SG17 (OHIF first). When a package of the chain's first half runs long, the orchestrator rebases its successor rather than waiting.

**The tail.** With three agents the build takes 65 waves, one above the floor for 192 sessions over three agents (64): DC4, the release check, runs alone in the last wave, MP7 and WP2 share W64, and the other 189 sessions fill the 63 waves before them with no idle slot. The removal is a chain, OH31 (W59) → SG17 (W60) → SG18 (W61) → OH32 and DC3 (W62), and beside it the last ports and WP2 fill W61 to W64, so throughput sets the end: DC4 (W65) waits for MP7 and WP2. A package of the removal chain that runs long moves the end once the two waves of slack before DC4 are used; a port or WP2 that runs long moves it sooner. Before it, the preview and drawing chain fills the agents from W48: PV1 → PV2 → PV3 → PV5 and PV6 → PV9 → PV10 → PV11, beside IX1 → IX4 → IX5 → IX6 and IX7 → OH29 → OH30 → OH31.

The orchestrator keeps four chains at the head of the queue:
1. **The slice and the store** (W14 to W25): DP7 → DP9 and DP13 → L2 → AN3 → AN4 → AN5 → L3 → OH9.
2. **The segmentation chain** (W27 to W41): SG1 → SG3 → SG2 → SG5 → SG6 → SG7 → SG8 → DP8 → SG9 with DP10 → SG10 → SG11, SG12 → SG13, with CO5 to CO8 beside it; SG14 to SG16 and DC1 as soon as they are ready, so the tail holds only the removal.
3. **OHIF's segmentation chain** (W36 to W45): OH11 → OH17 → OH18 → OH20 → OH24 → OH25, then OH23, OH26, OH22, OH21; OH36, the SR in an ordinary pane, follows at W46.
4. **The drawings, keys and previews** (W48 to W59), above, ending in OHIF's OH29 → OH30 → OH31 and the removal.

### 4.4 The busiest files, and the order of their editors

No two packages of one wave edit the same file of this table; the schedule check enforces it from the hot-file tags of `packages10.txt` (the same tags as `packages9.txt`). Appends to `init.ts`, `Events.ts`, `EventTypes.ts`, the index files, `3-api-map.md`, `v6-test-parity.tsv` and `v6-open-issues.md` are merged with `union.py` and do not count.

| File | Editors, in wave order |
|---|---|
| `t/tools/base/AnnotationTool.ts` | DY5 W8, AN2 W14, DY1 W15, GT2 W20, HS3 W21, HS5 W22, HS6 W23, HS7 W24, GT5 W28, CO5 W31, DP12 W41, IX5 W50, IX9 W56 |
| `t/stateManagement/annotation/annotationState.ts` | CO3 W8, AN2 W14, AN3 W19, AN4 W20, HS3 W21, GT4 W22, AN5 W24, AN8 W27, CO5 W31, IX9 W56 |
| `SegmentationStateManager.ts` | SG1 W27, SG3 W28, SG2 W29, SG5 W30, CO5 W31, SG6 W32, SG7 W33, CO7 W34, LW6 W35, SG10 W37, DY10 W58, SG17 W60, SG18 W61 |
| `removeSegment.ts`, `removeSegmentation.ts` | EF2 W11, HS3 W21, CL1 W28, SG4 W30, LW5 W31, LW7 W34, SG12 W38, HS9 W44, PV13 W59 |
| `createLabelmapMemo.ts` | HS8 W12, LW7 W34, HS9 W44, PV8 W52, DY9 W57 |
| `LabelmapBaseTool.ts`, `BrushTool.ts`, `BrushStrategy.ts` | EF2 W11, CO5 W31, LW2 W33, SG9 W36, SG12 W38, LW4 W44, PV3 W51, DY9 W57 |
| `labelmapEditTransaction.ts`, `privateLabelmap.ts` | EF2 W11, HS8 W12, LW1 W21 |
| `contourCuts.ts` | CO1 W11, CO4 W12, CO8 W35, CO9 W37 |
| `ContourSegmentationBaseTool.ts` | GT2 W20, GT5 W28, CO6 W32, DP10 W36, CO9 W37, SG12 W38 |
| contour utilities (`logicalOperators.ts`, `copyAnnotation.ts`, `mergeMultipleAnnotations.ts`, `sharedOperations.ts`) | CO2 W12, AN6 W26, SG2 W29, CO5 W31, LW6 W35, SG12 W38, CU1 W45 |
| `addSegmentations.ts`, `normalizeSegmentationInput.ts` | SG1 W27, CO5 W31, CO6 W32, CO7 W34, LW6 W35 |
| `ai/ONNXSegmentationController.ts` | AN1 W7, PV12 W13, AN2 W14, PV3 W51, PV9 W53, PV10 W54, PV11 W56 |
| `PlanarViewport.ts` | DP5 W22, DY6 W27, DP11 W42, IX3 W50, IX8 W51 |
| `planarViewReference.ts`, `PlanarViewReferenceController.ts`, `planarDimensionGroup.ts` | DY3 W10, DY1 W15, DY2 W16, DY4 W23, DY6 W27, DY8 W43 |
| the dispatchers (`mouseDown.ts`, `touchStart.ts`, the activate twins) | GT2 W20, GT5 W28, DP12 W41, IX1 W48, IX4 W49 |
| `filterAnnotationsWithinSlice.ts` | DY1 W15, DP5 W22, AN6 W26, DP10 W36 |
| `filterAnnotationsForDisplay.ts` | DP13 W18, AN6 W26, DP10 W36 |
| `filterToolsWithAnnotationsForElement.ts` | DP13 W18, DP10 W36 |
| `annotationVisibility.ts` | DP4 W16, AN6 W26, DP12 W41 |
| the StartEnd and threshold tools | EF1 W10, DY2 W16, HS5 W22, DY4 W23, GT8 W24, DP11 W42 |
| `BaseTool.ts` | HS3 W21, HS5 W22, DY4 W23 |
| `KeyImageTool.ts`, `ArrowAnnotateTool.ts`, `LabelTool.ts` | AN2 W14, DY1 W15, HS5 W22, HS11 W25, AN6 W26, GT5 W28, IX4 W49 |
| `SplineROITool.ts` | HS4 W9, DY4 W23, AN5 W24, HS11 W25, AN6 W26, IX6 W53 |
| `LivewireContourTool.ts` | HS4 W9, HS3 W21, DY4 W23, AN5 W24, IX7 W54 |
| `planarFreehandROITool/drawLoop.ts` | HS4 W9, AN5 W24 |
| `c/utilities/historyMemo/index.ts` | HS1 W11 (HS10 no longer edits it, since Q7 keeps `replaceCurrentMemo`) |
| the lock calls and the router (`annotationLocking.ts`, `segmentLocking.ts`, `collections/collectionLocking.ts`, `collections/history.ts`) | GT1 W9, GT3 W17, HS2 W19, AN6 W26, HS12 W29 |
| `labelmapLayerStore.ts`, `volumeLabelmapPlan.ts` | SG5 W30, SG6 W32, SG10 W37, DY7 W42, DY8 W43, DY9 W57 |
| `AnnotationDisplayTool.ts` | AN1 W7, DY1 W15, DY2 W16, AN3 W19, AN6 W26 |
| `styleHelpers.ts`, `SegmentationStyle.ts` | EF2 W11, SG3 W28, SG6 W32, SG12 W38 |
| `contourHandler/handleContourSegmentation.ts` | GT4 W22, AN6 W26, CO7 W34 |
| the active segmentation files (`activeSegmentation.ts`, `getActiveSegmentation.ts`, `setActiveSegmentation.ts`) | SG7 W33, SG9 W36 |
| the resolver slot module (`t/stateManagement/collections/resolvers.ts`) | GT1 W9, DP3 W14, SG1 W27 |
| the 11 `hydrate` tools and `annotationHydration.ts` | EF3 W13, AN2 W14, DY1 W15, DY2 W16, HS3 W21, GT7 W23, AN6 W26, IX5 W50 |
| the 15 tool files of the statistics key | EF3 W13, HS3 W21, DY4 W23, AN6 W26, IX5 W50 |
| the 22 files with annotation record literals (`isLocked: `, `isVisible: `, `isSelected: `) | AN6 W26 alone in its wave; the tags above keep their other editors out of W26: the tool files' (AN1, AN2, AN3, AN5, DY1, DY2, DY4, EF3, GT7, HS3, HS4, HS5, HS11, IX4, IX5, IX6) and the contour files' (GT4, CO2, CO5, CO7, CO8, CU1, SG12) |
| OHIF `commandsModule.ts`, `SegmentationService.ts`, `initMeasurementService.ts`, `CornerstoneViewportService.ts` | the OHIF lane is single, so its packages never overlap |
| the link worktree | the orchestrator only |

## 5. The packages

Each row names the map items the package holds, the files it owns, what it needs (section 4.1 in words), how it is verified, its size, and its public API. "Sequences" are the model's (Appendix B lists each package's). Every package also runs the lane check of section 7.3 and keeps the done rule of section 6.6. A public name goes into its namespace's one barrel file (section 12) and into the export snapshot in the same commit.

### 5.1 The kit, the ledgers and the model

Step 0 is not a package: before W1 the orchestrator makes the working copies and moves the link (section 15). Agents never run git writes, installs in the link, or link moves.

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| K1 | TEST-1 | `plan/kit/`: `GROUND_RULES.md` (from `record/GROUND_RULES.md`, every `/tmp` path replaced); `fullcheck.sh` with PATH on nvm's Node v24.15.0 and on the kit's pnpm shim (`exec npx -y pnpm@12.8.1 "$@"`); `bump-link.sh <commit>` (run by the orchestrator only); `ohif-check.sh`; `ohif-lane.playwright.config.ts` (the repository's config spread, `baseURL` on 3360, a `webServer` that runs `rsbuild dev --config ../../rsbuild.config.ts` from `platform/app` with both `.bin` folders on PATH, `OHIF_PORT=3360`, `TEST_ENV=true` and `APP_CONFIG=config/e2e.js`, no pnpm); `karma-one.sh`; `union.py`; `merge3.py`; `ports.md`, `BASE.md`, `LINK.md`, `ORCHESTRATOR.md` | none (step 0 made the working copies and moved the link) | `fullcheck.sh` on `ebf87e893` in a clean worktree and `ohif-check.sh` on `db5a0c3e53` with the moved link exit 0, or each red is named with its cause in `BASE.md`. `BASE.md` also lists your open items that the base carries (section 8.5). A change planted in the OHIF lane shows on 3360 and not on 3335 (the served-code probe of the memory notes). The examples' type-error base is taken again on a clean head (374 errors today, 6 of them from your uncommitted `mprFromStack` edit). | M (the scripts, then about an hour of checks) | no |
| K2 | TEST-2, the two test tables | `plan/ledger-tests.tsv` | none | Each of the 194 rows of "Tests to write first", the two rows the walk through the cuts added and the SR round's row (section 7.1) and the 75 rows of "Tests that hold the promises" has exactly one owning package, one harness and one mode: a pin of today for a row that decides work, a failing 6.0 assertion only for a row that decides nothing. A script drafts the rows from the maps' test columns; the session checks them and lists the orphans. Each package gets a reserved range of `v6-open-issues.md` rows (from row 408) and of OHIF M numbers (from M109). | M | no |
| K8 | TEST-2, the rest of the ledger | `plan/ledger-items.tsv`, `plan/break-ledger.md` | none | Each of the 326 sequences of Appendix B (those of `undo-model-v36`), and each sequence K7 adds in `plan/model-v37`, each Appendix A bug, each of the 99 items of §5.4 and each removal of §5.1 to §5.3 has one owner and one harness. The preview sequences are sorted by whether their expected result rests on an 8.1 row or only on 8.2 rows (the table that keeps CP1 and CP10 apart). Each row that a cut retires is marked with its cut and its restated expectation (section 11.4). Each row of the break ledger holds an exact search pattern and its known OHIF sites (section 4.2, rule 5). | M | no |
| K7 | no map item; the rule that new rules are attacked on the model before they are handed over | `plan/model-v37/`, a copy of `undo-model-v36` (`~/cs6-api-backup/overlays/vdp/undo-model-v36`: version 32 with one undo list and the decisions D4 to D9, as far as the model holds them, behind its switch `UNDO37B`, and the final lock rules of R84 behind its switches `LOCKS37C` and `LOCKS37D`; 326 sequences, 1,287 checks, all passing) | none | K7 starts from the final model and does not run its lock rules again, apart from S31's default below: version 36 holds them, run and attacked (S12 (a), S13 (a), S14 (a), S20 (b), S21 (b), the rule that every lock call of code ends the list's older lock steps on that lock, the missing item, OHIF's write-back of OH33; sequences 507 to 515, with 81, 126, 149, 504 and 511 restated; section 7.2), and its search of every order of up to six lock calls, edits, Ctrl+Z and Ctrl+Y on a measurement, a segment and a read (`SEARCH37D=1`, 137,256 orders each) finds no order with a problem. It switches on in the copy this plan's rule changes that version 36 does not hold: R20 (the minimal tool-switch fix; sequence 159 and the E half of 158 restated), R23 (the record's lifetime), R47 (the active segmentation with its eye off), R85 (`undoIf` skips the hooks; `BaseTool.undo()` pushes no pending step), R87 (a preview step goes first only when it is newer; the v33 note on sequence 484 restated), R88 (OHIF's step names the active pane only when that pane can show the measurement) and R89's segment half (no add step for a segment that OHIF adds locked; R89's write-back half is version 36's sequence 514); each where the model holds the rule, and a rule the model does not hold is listed as such. Sequence 263 is restated for one list: OHIF's Backspace in reader A's pane takes back a node of reader B's spline, and deletes nothing while a drawing is in progress anywhere on the page, as Ctrl+Z does (D4 with the agreed row 6044, "OHIF's Backspace does what Ctrl+Z does"). S28's case is worked out on the copy before OH26 starts: how OHIF records the removal of a locked report's measurements at Untrack All or a Save under `panelMeasurement.disableEditing`, so that Ctrl+Z brings them back, still locked, as 5.x does, with no press held. `cut-decisions.md` suggests that OHIF, whose lock and step these are, records the unlock and the lock again with `recordHistory` inside its group; the redo of that group is checked too, since a group's redo waits under a lock that code set (rule 15 of R84). It becomes a sequence of the copy, owned by OH26, and a case that cannot match 5.x goes to you before W43. The same check covers the load half that the SR design names for such a report (R91's exception: under `disableEditing`, Ctrl+Z right after Yes takes back the user's Length where 5.x removes a loaded measurement): `cut-decisions.md` kept that exception on the evening with the SR design's question 4 (settled by R83, not asked); its working rule of the night says that a difference the SR design names is not accepted unless you say so, so K7 tries 5.x's behaviour there too and reports what holds, and a case that cannot match 5.x goes to you by W24, before OH9 starts (W25). S31's default goes on the copy behind a switch of its own: option (b), under which an app's call that locks an annotation UID that is not there puts the UID on the lock list, as 5.x does, as a lock that holds no step, so an undone delete comes back locked and nothing is held, and an app's unlock of that UID lifts the entry. Every check that (b) changes is restated under that switch (515's checks of an app's call on a UID, and the reason that the name of 504's restated check gives), 515's segment checks stay, since 5.x throws for a segment that is not there, and the search of lock orders runs again with the switch on; a case where (b) cannot match 5.x goes to you with S31. With that switch off, the copy keeps version 36's rule (a), the one the orchestrator turns back to if you say yes to it (section 13.2). Two more checks of version 36 change under the copy's switches: 507's redo check also asserts that the spline that Ctrl+Z removed while the list locked it comes back locked by the list, as the model already does and as 5.x keeps a UID's lock (rule 4 of R84); and 509's sixth check, which version 36 still ends with "(not decided)", is renamed for rule 15, option (a), with its values unchanged. With its own switches off, the copy prints version 36's output byte for byte. All checks run; each check that changes is listed with its reason. A check that breaks for any other reason goes to the orchestrator before a package that rests on that rule starts. From then on the gates run this copy (section 7.2). | M | no |
| K3 | TEST-3; the layered-labelmap page of GL-1 (one fixture, not two) | `packages/tools/test/utils/page.js` and a smoke test; `labelmapModel/__tests__/labelmapPage.ts`; `packages/labelmap-interpolation/jest.config.js` | K1 | The smoke test builds the page, adds a Length, paints one voxel on each layer, removes everything, and leaves no listener. A labelmap-interpolation test runs from the root `npx jest`. | M | no |
| K4 | TEST-4, TEST-5 | `packages/tools/test/removedNames.jest.js`; `packages/tools/test/exportSurface.jest.js`, which snapshots the index of every published package (core, tools, ai, polymorphic-segmentation, labelmap-interpolation, metadata, adapters, and the rest) into stored lists; `kit/examples-tsconfig.sh`, which writes the examples' tsconfig inside the worktree it runs in, with relative paths (the one in `plan/scratch/` names the main checkout) | K1 | The guard fails on a planted removed name. Adding an export to any published package fails until its list is written again. A type error planted in one lane's example shows in that lane's error set and in no other. | M | no |
| K5 | TEST-6 | `migration-guides/6x/6-display-layer.md` (one heading per area), one section per area in `3-api-map.md`, one row each in `index.md`, `4-upgrade-step-by-step.md` and `5-from-a-6-beta.md`; five empty codemod families (annotations, segmentations, contours, display, history) under `codemods/registry/cornerstone3d/6/api-names/scripts/families/`, registered in `api-names.ts` | K1 | `codemods validate` passes, and the docs build. It writes no public name. | S | no |
| K6 | TEST-7; the CI counts of TEST-8; C75 as a row of `v6-open-issues.md`; the rows of "Tests to write first" that decide HS4 (`BidirectionalTool`'s axis swap and the freehand loops writing after `doneEditMemo`; the draw loop pushing before it builds the outline; the spline's completed event at the next render), as pins of today | the rows TEST-2 leaves without an owner (new tools jest and karma files); `packages/tools/test/annotationScale.jest.js` (counts, not timings) | K3, K2 | The pins pass on the base. The count guard fails on a planted per-viewport loop. | M | no |

### 5.2 Tests written first

Each test package writes the rows that decide work as pins of today's behaviour, in jest and in karma alike, named after the row and the package that will change it; the implementing package turns the pin into the 6.0 assertion in the commit that changes the behaviour. A 6.0 assertion that uses a 6.0 name fails on the base whatever today does, so `test.failing` is kept only for rows that decide nothing (karma's `pending()` runs nothing). Section 7.1 says which rows decide work.

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| T1 | ANNO-1, GA-1 | `packages/tools/test/annotationStore.jest.js`, `writeGateFirst.jest.js`; a karma case in `EraserTool_test.js`; a new gesture karma file | K3, K2 | Each row that decides work pins today's behaviour and passes on the base; a pin that fails goes to the orchestrator, and the brief of the package it decides changes. | L | no |
| T2 | the pins of GL-1; SEGM-1 | `t/stateManagement/segmentation/__tests__/labelmapWritesToday.spec.ts`, `ai/aiWritesToday.test.ts`, `packages/tools/test/segmentationStateV6.jest.js`, karma `segmentationDisplayV6_test.js` | K3, K2 | As T1. The pins pass on `ebf87e893`: C10's four paths, Paint Fill's raw index on a private layer, interpolation of a segment on a private layer, the stale segmentation of a layer-move step, C20, C22, C24, C67, C83, C87. | L | no |
| T3 | CONT-1 | `packages/tools/test/contourHome.jest.js`, `contourImportCost.jest.js` | K3, K2 | As T1. The report times the import of 10,000 contours of 200 points through today's add (R32). | M | no |
| T4 | DISP-1, DIME-2, with their four shared rows written once | karma `displayPositionNext_test.js`, `viewPlaneOfItemsNext_test.js`, `dimensionGroupReadersNext_test.js`; jest `displayPosition.jest.js` | K1, K2 | As T1 | L | no |
| T5 | DISP-2, DIME-1 | jest `displayScope.jest.js`; karma `displayScopeNext_test.js`; core `test/helpers/dynamicVolumeViewport.js` (the 20-group harness moved out of `planarViewportDimensionGroup.jest.js`); `planarDimensionGroupReaders.jest.js`; one case in `updatePlaneRestriction.jest.js` | K1, K2 | As T1 | L | no |
| T6 | INTE-1 | `utils/test/testUtilsKeyboardEvents.ts`, `packages/tools/test/interaction*_test.js` | K1, K2 | The rows pin today. The harness sends keys with modifiers and `repeat`, wheel turns, pointer cancels and blurs, and drives the 400 ms and 300 ms timers with jasmine's clock. | M | no |

### 5.3 Spikes

A spike is one session. It answers one question with a number in `plan/spikes/<id>.md`, and merges no code; its code stays in its lane folder. When one session is not enough, it stops and reports what it found, and a second session needs your word. Spikes hold no map item, except SP3, which holds TEST-8's base timings; each spike's question comes from the item named in its row (GL-14 for SP1, GL-3 and HIST-8 for SP2, ANNO-5 for SP3, DISP-11 for SP4, OS-12 for SP5).

| Id | Question | The number it brings back | What the answer changes | Needs |
|---|---|---|---|---|
| SP1 | Can one preview place (strokes, eraser strokes, a prediction) compose incrementally on real voxel managers with two layers, keep the value under each covered voxel, drop exactly, and accept by the newest step, at the event rate of a brush drag? | the compose time per pointer event for a brush of radius 10 voxels on a 512 × 512 slice with two layers, against a budget of 4 ms (a quarter of a 60 Hz frame); memory per covered voxel | Over 4 ms: PV1 splits in two, and CP1 is proposed at once. PV1 may start from the prototype. (Which preview sequences rest on agreed rows is K8's table.) | K3, T2 |
| SP2 | What do the writer's per-voxel checks cost: the read through the layer map, the lock and the memo, on a 512 × 512 × 300 threshold with `overwrite`, a ClickSegment flood and an AI mask; and the voxel check of HIST-8 on the undo of that threshold? A sparse set, or one bit per voxel, for skipped voxels? The spike prototypes the writer's checks; the preview's kept value is SP1's question. | the threshold against today (target at most 1.5 times); its undo (target at most 2 times) | Above target: LW1 gets a bulk path per run while no lock, no preview and one layer apply, and HS8 keeps a sparse set. | K3 |
| SP3 | The six numbers of the proposal's §6.2 on the base. Can a store keyed by UID, with an array per frame of reference and tool, keep `getAnnotations(toolName, element)` an array read and removal constant? | ms per row of §6.2; ms per lookup at 10,000 and 100,000 | The base numbers go into `BASE.md`. (OHIF's unload time is measured by OH2, in the OHIF lane.) | K3 |
| SP4 | How many registry writes and `DISPLAY_SETS_CHANGED` events does one scroll of a labelmap pane fire on each of the three mount paths? On one harness, at 10,000 measurements and four viewports: today's draw and hover per viewport, `getShown` as a plain scan with places cached, and `getShown` with the filtered draw | writes per scroll; ms per viewport for each of the three | The trigger rules DP7 must keep, and its budget: `getShown` at most 0.5 ms per viewport, and `getShown` with the filtered draw no slower than today's draw on the same harness. A miss is CP0, which you decide. | K3 |
| SP5 | On today's link, does OHIF's 3D four-up mount after a SEG with the fix of M108, and does a pane leave and rejoin its sync groups across a change of its display sets? | the lines of the M108 fix; the sync-group cases that fail | Sizes OH27. A no makes CP9 (keep the two SEG and RT viewports through the beta) the recommendation. The M108 fix is kept for OH27 when it is under 100 lines. | K1 (OHIF lane, L0, the lane's Playwright config) |

### 5.4 Early fixes

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| EF1 | ANNO-9, DISP-4 (C7) | the record writes of the three threshold tools; `t/types/AnnotationTypes.ts:21`; `t/utilities/AnnotationMultiSlice.ts`, `moveAnnotationToViewPlane.ts` | T4 | `structuredClone` of each threshold record succeeds. T4's `setSingle` row flips. Karma `RectangleROIStartEnd_test.js`, `CircleROIStartEnd_test.js` and `annotationMultiSliceNext_test.js` stay green. | S | type only: `AnnotationMetadata.enabledElement` removed |
| EF2 | GL-2 (C10 for the erase and the lazy hover); SEGM-2 (C20, C21, C23, C27 with Surface to Contour kept, R33; C29; the mount half of C38; the `setStyle` branch for a type alone) | `setValue.ts`, `labelmapEditTransaction.ts` (182-191), `BrushStrategy.ts` (271-279), `labelmapSegmentBindings.ts`; `removeSegmentation.ts`, `segmentationState.ts`; `t/init.ts` (the destroy order); `utils/test/testUtils.js`, `styleHelpers.ts`; `ps/canComputeRequestedRepresentation.ts`, `ps/Surface/updateSurfaceData.ts`; `planarVolumeLabelmap.ts` | T2 | T2's erase and hover rows flip, and so do its C20, C21, C23, C27 and C29 rows. Karma `surfaceContourNext_test.js` passes. | M | behaviour: `state.destroy` fires `SEGMENTATION_REMOVED` once per segmentation; `canComputeRequestedRepresentation` answers `false` for a pair with no path |
| EF3 | A Probe reads its value on any image of a stack: the port of 5.x `ad00cdf38` (#2968, in released 5.x from 5.29.2), by R83, since the branch shows no value on a stack image other than the first and every Probe there loses its text; the SR design's only Cornerstone change (Q8); no map owned it. And the Probe's label for an annotation that names no image, as 5.x shows it (S27, settled by a run on 11 December, R83): OHIF master on Cornerstone 5.18.3 reads `(151, 173, 5) 291` after the jump to the prostate report's first 3D point, the same voxel as the 6.0 pane's place 13, because the two count the same 19 images in opposite directions | `t/tools/annotation/ProbeTool.ts` (`_calculateCachedStats`: about 8 lines for the value, read with the image's own index, kept before the third index becomes the image's place in the stack; and about 10 for the label: on an image target, for an annotation that names no image, the third index is the image's place in the order a volume of the pane's images would take, `sortImageIdsAndGetSpacing(viewport.getImageIds()).sortedImageIds.indexOf(imageId)`, the existing core utility; `getCurrentImageIdIndex()` stays when the annotation names an image or the images cannot be sorted; `ProbeTool.ts` is one of the hydrate tools and of the statistics-key tools, section 4.4); `packages/tools/test/ProbeTool_test.js` (the karma test of the 5.x commit, and the label's test) | K1 | The 5.x karma test passes; on the base it fails (run in the SR round: no value at images 13 and 11 of the prostate study's 3D SR points). The label's test, on a stack whose images run against the volume's order, as the prostate report's t2_tse_sag does: a point that names no image reads the same index in the pane drawn from its images and in the MPR panes drawn from its volume, the volume's count, as 5.x reads it; a Probe drawn on an image keeps the pane's own place, as on 5.x. OHIF's `Scoord3dProbe` keeps master's values, `[151, 173, 5]` and 291, and the second point reads `(166, 197, 7) 291`, in the pane and in the MPR panes, as on master; both show from L5's first move, with OH35 and DP10 | S | no name; behaviour, as 5.x from 5.29.2, and the label of a Probe that names no image, as 5.x |

### 5.5 History

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| HS1 | HIST-1, HIST-2 (8.2); R1, R2, R3, R4, R85; core's side of D5: `canUndo` and `canRedo` ask the library's `beforeCanMove` first, `undo()` and `redo()` ask `beforeMove` first and apply nothing when it made the move itself, so a held step fires its one `CHANGE_REFUSED` on a direct call too, and core fires `UNDO_STATE_CHANGED` (R1); the count of 5.x's `undo(items = 1)` and `redo(items = 1)` stays: it makes up to that many presses, each through the hook, and stops at the first press that moves nothing (by R83, since 5.x undoes that many steps); `isGroupOpen` and an `afterGroupEnds` hook (S18); stage 1 of TEST-11; its own rows of "Tests to write first" (C12, C13, C86, and the cancelled drawing that decides HS5), written first as pins | `c/utilities/historyMemo/index.ts`, `c/types/index.ts`, `c/utilities/index.ts` (internal exports), `packages/core/test/utilities/historyMemo.jest.js` | K1 | Sequences 18 and 19, and the rows of C12, C13, C14 and C86. With no hook set, core behaves as in 5.x; with a stub hook, `canUndo` and `canRedo` answer what the hook says, and a move that the hook made applies nothing. With a stub hook that makes each move, `undo(3)` asks it three times and `redo(2)` twice, and a press the hook holds ends the count. `undoIf` pops exactly the step its condition names, or answers `false`, with a hook set (R85). `undo()` answers `true` after a press that moved and `false` after one that a lock held or that found nothing (S17 (b)). One list needs no redo end across histories, so that clause and its test go. The kit's jest harness runs `run.ts` with `historyMemo.proposed.ts` mapped to the library's class, and every check of the model passes (1,287 of 1,287 in version 36; section 7.2). | L | `HistoryMemo.undoStep`, `redoStep`, `Memo.canRestore`; `undoIf` answers whether it undid the step and skips the hooks (R2, R85); core fires `UNDO_STATE_CHANGED` for a direct push, undo, redo or size change; `undo()` and `redo()` return `true` when a step, a node or a preview step moved, and `false` otherwise, with a count `true` when any press moved (S17 (b), the answer taken; 5.x returns nothing, and no 5.x caller reads it), and keep their count, each item a press through the hook; internal `beforeMove`, `beforeCanMove`, `afterGroupEnds`, `isGroupOpen`, `takeOrder`, `getLastPushOrder`, `getActiveStep` (R3) |
| HS2 | HIST-3, as one list for the page (D4: 8.1's history per collection goes; 8.2: reach and holds); the library's side of D5: the router serves a direct call; R86, R87; stage 2a of TEST-11 | `t/stateManagement/collections/history.ts` and its spec; it keeps the model's `createCollections(environment)`, with the environment of version 36 (`oneList`, `directMoves`, `lockedReason` and `removeEmptiesList` on, and `stepLocks`, the locks a step reads, which HS12 fills with the locks that code set) | HS1, GT1, K7 | Jest on a stub page: sequences 1 to 9, 14, 15 and 17, as version 34 of the model restates them for one list. On a direct `DefaultHistoryMemo.undo()` or `redo()` the router makes the whole move itself, with no pane: it ends an open group, lets a held button, a drawing or a preview take the key, checks the locks from each memo's own `collectionId` and `changes` (R86), and fires one `CHANGE_REFUSED` that names the item, or the read when a collection lock holds the step, and no pane; its `beforeCanMove` answers what Ctrl+Z or Ctrl+Y would do. A preview step goes first only when it is newer than the list's next step, held or not (R87; by R83, since 5.x undid the newest step first). The router returns the model's 15 functions (among them `lastDirectMove`, which reports what a direct press did; core's `undo()` and `redo()` answer `true` or `false` from the hook's move, S17 (b)); `canChange` and `guard` call GT1's gate; `remove` and `removeAll` empty the one list (D7), which CL1 reuses. The model runs with the library's router, and every check passes. | M | internal; the proposal's seven `collections` undo calls are not published (D5): the router keeps them as internal functions, among the model's 15, and `collections` exports none of them |
| HS3 | HIST-4; the library's hooks set on `DefaultHistoryMemo` at `init()` (D5); the lock triggers of `UNDO_STATE_CHANGED` (history risk 7; a viewport's record is no trigger any more, D4); R85's `BaseTool` half | `BaseTool.ts`; `AnnotationTool.ts` (the groups); `t/init.ts`, `t/enums/Events.ts`, `t/types/EventTypes.ts`, `t/index.ts`, `collections/undoTriggers.ts`; `annotationState.ts` (the unload line); `removeSegmentation.ts`, `clearSegmentValue.ts`, `moveSegmentToPrivateLabelmap.ts`; `LengthTool.ts`, `UltrasoundPleuraBLineTool.ts`, `LivewireContourTool.ts` (the undo branch of Escape goes); the examples `toolHistory` and `toolHistoryGrouping`; a karma helper that presses Ctrl+Z and Ctrl+Y on the page | HS2 | Karma: the z, y and Escape rows; `removeAllAnnotations` empties the one list; a locked Length's step is held through `DefaultHistoryMemo.undo()`. Two parts of the same rules are checked where what they rest on is built: the `CHANGE_REFUSED` that names the held item by GT4's sequence 20, once the event is in `Events` (W22), and `canUndo` while a button is held by UT1's sequence 504, after the held-button module (IX1). Sequence 24. `UNDO_STATE_CHANGED` fires once after `ANNOTATION_LOCK_CHANGE` and after a segment lock's `SEGMENTATION_MODIFIED`. A source test: inside the library only the router pushes onto `DefaultHistoryMemo`. The guide says that `DefaultHistoryMemo.undo()` and `redo()` act as Ctrl+Z and Ctrl+Y, and that code that rolls back its own step calls `undoIf` (R85; by R83, an app's own pop from code stays a plain pop, as in 5.x). | M | `Events.UNDO_STATE_CHANGED`; `DefaultHistoryMemo.undo()`, `redo()`, `canUndo`, `canRedo`, `push`, `startGroupRecording` and `endGroupRecording` keep the names of 5.x and gain the library's rules through the hooks (D5); `BaseTool.undo()` and `redo()` keep the signature of 5.x and push no pending step first (R85); the tools' z and y actions removed |
| HS4 | HIST-5 | `BidirectionalTool.ts`, `planarFreehandROITool/drawLoop.ts`, `closedContourEditLoop.ts`, `openContourEditLoop.ts`, `openContourEndEditLoop.ts`, `CobbAngleTool.ts`, `LivewireContourTool.ts`, `SculptorTool.ts`, `SplineROITool.ts` | K1, K6 (the rows that decide it) | Jest spies: a step ends after the gesture's last write and its events. K6's pins of the late writers flip. | M | behaviour: a spline's `ANNOTATION_COMPLETED` fires at completion |
| HS5 | HIST-6 (8.1: every edit records a step; 8.2: the cancel and arrow rows) | `AnnotationTool.ts`, `BaseTool.ts`, `store/cancelActiveManipulations.ts`, `AnnotationEraserTool.ts`, `helpers/removeSegmentAnnotations.ts`, the two StartEnd tools, `DragProbeTool.ts`, `ArrowAnnotateTool.ts`, `KeyImageTool.ts`, `LabelTool.ts` | HS3; OHIF first: OH4 | Karma with real gestures: a cancelled drawing, `LengthTool.cancel`, the arrow's Escape, the eraser's order, StartEnd, DragProbe; C6; sequence 21, and the one-step-per-drag half of sequence 99 (IX9 ports the whole). The edit step keeps the restore of 5.x, read at undo time, with no comparison of data, so a hover or a render write never holds a step (CP6's note; HS7 adds the named parts): a drag, a hover and a render, then Ctrl+Z, moves the drag back | L | protected API: `createMemo` pushes nothing and `doneEditMemo` pushes; the arrow opens no group |
| HS6 | HIST-15 (8.1: a contour's delete brings back its holes; 8.2: C48); D8 (R49 retired) | `AnnotationTool.ts` (the create and delete branches, the navigation), `removeSegmentAnnotations.ts` | HS5, DY5, AN3 | The C48 and C17 rows. A restore moves the viewport its step names, as in 5.x: the viewport of the tool's gesture, or the pane an app's step names (OHIF's, R88), when that viewport can go there, and never a 3D view; a step whose viewport has left the page, or that names none, moves no view (sequences 381 and 506). The two holds on the move are checked by the packages that build what they read: no view moves while a drawing is in progress, since the drawing takes every Ctrl+Z (IX4, sequences 110 and 444), and the `'previewShown'` hold while the move would leave the user's preview (PV7). Its presence check covers create and delete steps only; an edit step keeps the restore of 5.x, read at undo time, with no comparison of data (CP6's note). | M | behaviour (§5.4 items 47 and 50) |
| HS7 | HIST-7 (8.1: named parts) | `AnnotationTool.ts` (the edit branch and the text box), `t/tools/base/annotationStepParts.ts` | HS4, HS6 | Sequences 35, 43 to 45, 51, 52, 55 and 62 | L | behaviour (§5.4 items 56 and 62) |
| HS8 | HIST-8 (8.1: voxel by voxel); steps re-read their segmentation by id (gate-labelmaps finding 4) | `createLabelmapMemo.ts` and its spec, `labelmapEditTransaction.ts`, `privateLabelmap.ts` and its spec | EF2, SP2 | Sequences 34, 36 and 38 to 41; C19; a rename between a layer move and its undo; the undo of a 512 × 512 × 300 threshold timed before and after, against SP2's target | L | behaviour |
| HS9 | HIST-9 (8.1: `segmentUID` and the check once per step); R5 | `createLabelmapMemo.ts`, `utilities/segmentation/segmentStepCheck.ts`, `clearSegmentValue.ts`, `moveSegmentToPrivateLabelmap.ts`, `removeSegment.ts` | HS8, SG2, LW5 | Sequences 37, 42, 72 and 73; the promise rows on OHIF's segment delete. Labelmap steps name their segmentation's collection, which the undo hook reads for a collection lock (R55 retired). | L | `Memo.segments`, a declared list that the library checks |
| HS10 | HIST-10 (8.2: a stroke is one step, pushed by the merge); CONT-11 (C46; the merge leaves tool state alone); the library stops calling `replaceCurrentMemo`, which stays public (Q7) | `applyContourStroke.ts`, `utilities/contourSegmentation/contourChangeStep.ts`, `contourSegmentationCompleted.ts` | HS2, HS5, CO5, AN5 | Sequences 71 and 109; the degenerate stroke; C46 | L | nothing in the library swaps a step; `HistoryMemo.replaceCurrentMemo` stays public, as in 5.x (Q7: an app can still call it) |
| HS11 | HIST-12; GA-8's asks for `KeyImageTool.setPoint` and the pleura deletes | `SplineROITool.ts`, `LabelTool.ts`, `KeyImageTool.ts`, `UltrasoundDirectionalTool.ts`, `ETDRSGridTool.ts`, `UltrasoundPleuraBLineTool.ts` | HS5, GT4 | Karma per tool: an edit, then Ctrl+Z and Ctrl+Y. C2: four matches give four steps. A locked key image refuses `setPoint`. | M | behaviour (§5.4 item 57); `setPoint` and the two deletes return `false` when refused |
| HS12 | The lock as a step (D6; no map owned it); R84, the seventeen lock rules of the final model `undo-model-v36` (section 13.3) | `annotationLocking.ts` and `segmentLocking.ts` (the `{ recordHistory }` option, and the missing item: a segment that does not exist or whose segmentation was removed changes nothing and warns, and an app's call on a UID not in the store puts it on the lock list, as in 5.x, unless your answer to S31 takes the model's rule; a lock is kept while its item is out of the store), `collections/collectionLocking.ts` and `collections/index.ts` (the option of `setLocked`; a collection has no missing case, since its lock is kept for an id that holds no items), a new `collections/lockStep.ts` (the step; whether code or the undo list set each lock last; the count of lock calls of code on each lock, which each lock step stores), the step check of `collections/{gate,history}.ts` (only a lock that code set holds a step, read through the router's `stepLocks`; the gate for writes reads every lock), a jest | HS3, GT3, GT5, AN6 | Tests written first, from the model, red until the code lands: sequences 495 to 503, 508 to 513 and 515 (91 checks) as jest on K3's page; 507 is UT1's and 514 OH33's. A Length, a Liver stroke, then a lock of Liver, of the Length or of the read with `recordHistory`: three Ctrl+Z unlock it, take back the stroke and remove the Length, three Ctrl+Y go forward to the lock, and nothing is refused (495 to 497). An app's lock with no `recordHistory` is no step: Ctrl+Z, and a direct `DefaultHistoryMemo.undo()`, are held with one `CHANGE_REFUSED` `{ reason: 'locked' }`, and `canUndo` says no until the app unlocks (498). A lock step whose item is gone, or whose lock an app changed since, changes nothing, then and from then on (499, 501); any lock call of code on that lock since does the same, even one that changes nothing (rule 5). A lock step ends redo, as every push does (500; S15 (a), settled by your "yes lock is a action"). A lock call with `recordHistory` that finds the lock already so changes nothing, fires nothing and keeps the redo (502; S13 (a), the answer taken, which you can still change). A user's unlock undone over a stroke, and a voxel written with no step that the lock covers again (503). A recorded unlock of an app's lock, undone: the lock that Ctrl+Z puts back is the app's again and holds the steps under it until the app unlocks with no `recordHistory`; the user's own unlock is new work, which Ctrl+Z takes back first (508; S20 (b), taken by the same principle as S21). A lock inside an app's group, undone and redone whole; on an app's lock the group's redo waits until the app unlocks (509; version 35's open case, option (a), rule 15). The user's lock of a read that an app then signs off with no `recordHistory`: the app's call takes the lock over, the user's lock step changes nothing, a segment's lock step inside the read still unlocks the segment (S14 (a)), and the read's steps wait until the app unlocks (510; S21 (b), your "no"). A reopen with `recordHistory` undone, and the app signing off again: the app's call ends the reopen's step, and the next Ctrl+Y waits at the read's newer step (511; option (b) of version 35's open case, rule 17). Ctrl+Y cannot lift an app's new sign-off, and Ctrl+Z cannot bring back a lock the app has lifted, and goes on after it (512, 513; rule 5: every lock call of code on an item that is there ends the list's older lock steps on that lock, which follows from S21's decision and is how `cut-decisions.md` records it). A lock call on a segment that is not there changes nothing, records nothing, ends no redo and warns, with or without `recordHistory`, where 5.x throws (515), and so does a call with `recordHistory` on a UID that is not there (5.x has no `recordHistory`). On an app's call, with no `recordHistory`, on an annotation UID that is not there, HS12 builds S31's option (b), 5.x's lock-list entry, as K7 puts it on the model with the checks that (b) changes restated, until you say yes to the model's rule (a); if you do, by W28, the orchestrator switches (b) off in the next copy of the model before HS12 starts, and the call changes nothing, records nothing, ends no redo and warns, as 515 has it in version 36. A lock set before its item leaves the store is kept, and applies again when the item comes back (rule 4; 507's redo check, which UT1 ports). Guide lines: a lock the user makes is a step and ends redo; a 5.x app whose own lock button passes nothing gets the hold of an app's lock until it passes `recordHistory`; an app must not call a lock with no `recordHistory` on every update, because each such call takes the user's lock over and ends the user's lock steps on it (rule 14); an app whose Reopen must keep older steps reachable unlocks with no `recordHistory` (rule 16); a lock call on a missing segment, or one with `recordHistory` on a missing UID, changes nothing and warns, and an app's call on a missing UID keeps 5.x's lock-list entry unless your answer to S31 takes the model's rule. If HS12 reaches 1,000 written lines, the ports of 512, 513 and 515 split off by the rule of section 1 | L | `{ recordHistory }` on `annotation.locking.setAnnotationLocked(annotationUID, locked, { recordHistory })`, `segmentation.segmentLocking.setSegmentIndexLocked(segmentationId, segmentIndex, locked, { recordHistory })` and `collections.setLocked(collectionId, locked, { recordHistory })` (D6); behaviour: a lock call on a segment that is not there changes nothing and warns (5.x throws); an app's call on an annotation UID that is not there keeps 5.x's lock-list entry, unless your answer to S31 takes the model's rule |

### 5.6 The gate and the contour utilities

The gate's calls are built in GT1 and published in GT5, once every user path for annotations asks them (R65). `CHANGE_REFUSED` enters `Events` with GT4, the first package that fires it.

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| GT1 | GA-2 (8.1: `false` and one event; 8.2: the nine reasons, with `'locked'` in place of `'itemLocked'`, D9); R64's slot module | `t/stateManagement/collections/{gate,collectionLocking,types}.ts` and their jest; `collections/resolvers.ts`, the one module of resolver slots (`getCollectionMode`, `getPen`, the segmentation resolver), which DP3 and SG1 fill and every other package only reads; until a slot is filled, `getCollectionMode` answers `'edit'` | K1 | Jest per reason and per entry kind. `canChange` of a UID not in the store answers `true` (OHIF's unmapped records). | M | internal until GT5 |
| GT2 | GA-3, without the render-loop lines (DP12 takes them) | `store/filterToolsWithMoveableHandles.ts`, `store/filterMoveableAnnotationTools.ts`, `mouseDown.ts`, `touchStart.ts`, `AnnotationTool.ts` (hover and style), `SculptorTool.ts`, `config/getState.ts`, `ContourSegmentationBaseTool.ts` (style), `storeToolFilters.jest.js` | GT1, AN2 | T1's rows on a hole of a locked segment and on `unlockAllAnnotations`. It keeps reading `annotation.isLocked` until AN6 removes the field. | M | behaviour: `getState` answers Locked for a collection lock and a segment lock |
| GT3 | GA-4 (8.1: a contour is locked through its segment) | `annotationLocking.ts`, `segmentLocking.ts`, `addContourSegmentationAnnotation.ts` and its spec, the locking block of `annotationStateManagement.jest.js` | GT1, T1 | T1's contour-lock rows flip. | M | behaviour of the five locking functions for contours and holes |
| GT4 | GA-5 (8.2: public functions ask, internal ones do not); R9, R11; the skeleton of the annotation write-path table | `annotationState.ts`, `contourHandler/handleContourSegmentation.ts`, `segmentationRemovedEventListener.ts`, `removeContourFromElement.ts`, `writeGateAnnotations.jest.js`, `Events.ts` | GT1, AN4, K7 | Sequences 10 and 20 (20 as version 34 of the model restates it: the held step's event names the item and no pane); T1's remove row | M | `addAnnotation` returns the UID or `false`; the remove functions return booleans; `Events.CHANGE_REFUSED`, whose reason for a locked item is `'locked'` (D9) |
| GT5 | GA-6; publishes the gate (R65); the collection-lock trigger of `UNDO_STATE_CHANGED` | `mouseDownActivate.ts`, `touchStartActivate.ts`, `AnnotationTool.ts` (one hook), `ContourSegmentationBaseTool.ts`, the double clicks of `ArrowAnnotateTool.ts` and `KeyImageTool.ts`; `collections/index.ts`, `collections/undoTriggers.ts` (one line) | GT4, AN1, SG1 | The contour tool's throw becomes one `'noTarget'`. A Length whose pen collection is locked adds nothing and fires one `'collectionLocked'`. `COLLECTION_LOCK_CHANGE` is followed by one `UNDO_STATE_CHANGED`. | M | `collections.canChange`, `setLocked`, `isLocked`; `Events.COLLECTION_LOCK_CHANGE` |
| GT6 | GA-7; GA-9 (C31) | `AnnotationEraserTool.ts`, `EraserTool_test.js`; `InterpolationManager.ts`, `deleteRelatedAnnotations.ts`, `contours/interpolation/{interpolate,getInterpolationData,getInterpolationDataCollection}.ts`, `acceptAutogeneratedInterpolations.ts` | GT4, AN5 | Sequences 11 and 47; T1's eraser and interpolation rows | M | `acceptAutogeneratedInterpolations` returns `false` when refused |
| GT7 | GA-8, without `setPoint` and the pleura deletes; R10 (Q7: `updateContourPolyline` stays public and asks the locks) | `setAnnotationLabel.ts`, `AnnotationMultiSlice.ts`, `moveAnnotationToViewPlane.ts`, `smoothAnnotation.ts`, `contours/updateContourPolyline.ts`, `ContourBaseTool.ts`, `SegmentBidirectionalTool.ts` (`hydrate`) | GT4, EF1 | The rename row. The public `utilities.contours.updateContourPolyline` on a locked contour changes nothing and returns `false`; the contour tools' own redraw calls the internal path, so a locked spline still redraws, and fires nothing (public functions ask, internal ones do not, R9). | M | these return `false` when refused; `utilities.contours.updateContourPolyline` stays public, as in 5.x, and asks the locks, as the proposal says (Q7) |
| GT8 | GA-11 (8.1: `setStartEndSlice`) | the two StartEnd tools, `t/utilities/setStartEndSlice.ts`, its export | GT4, HS5 | Sequences 54 and 61; the promise row on Start slice and End slice; C57 | M | `setStartEndSlice(annotationUID, { start?, end? }, { viewportId? })` |
| CU1 | GA-10 and HIST-11 (8.1: `recordHistory`) for the stroke and operator utilities | `utilities/contourSegmentation/{contourSegmentationOperation,mergeMultipleAnnotations,sharedOperations,convertContourSegmentation,logicalOperators,copyAnnotation}.ts` | HS10, GT4, CO5, SG2, CO2 | Sequences 12, 48 and 96; the operators' promise rows | L | `recordHistory`; `false` when refused |
| CU2 | GA-10 and HIST-11 for Smooth, Decimate, Remove holes, Remove islands, Remove complete and Convert holes | `stateManagement/segmentation/utilities/{smoothContours,decimateContours,removeContourHoles,removeContourIslands,removeCompleteContourAnnotation,convertContourHoles}.ts` | HS10, GT4, CO3, CO5 | Sequences 63, 80 and 94; the holes promise row | L | as CU1 |

### 5.7 The annotation store

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| AN1 | ANNO-2 (8.1: the kind comes from the class); ANNO-3 (8.2: `BoxPromptTool`) | `AnnotationDisplayTool.ts` (the static), the 11 tool-state tools, `DragProbeTool.ts`, `LabelmapEditWithContour.ts`, `stateManagement/annotation/annotationKind.ts`, `AnnotationEraserTool.ts`, `getAnnotationNearPoint.ts`, `t/types`; `ai/ONNXSegmentationController.ts` (the constructor only), `ai/promptTools.ts`, `ai/MarkerLabelmapTool.ts`, `ai/index.ts`, the SAMClientSide example | K1 | Jest with the cases of the model's `kinds.ts`; sequence 491; T1's rows on the eraser near a crosshair line and on DragProbe | M | `static annotationKind`, `AnnotationKind`; `MarkerIncludeTool`, `MarkerExcludeTool`, `BoxPromptTool` in `@cornerstonejs/ai` |
| AN2 | ANNO-4, the call-site sweep (C5); the add-time half of ANNO-6: a finding's collection resolved at the add from the option, the record's own, the pen of `viewportId`, else `'default'`, read from GT1's slots (R64) | `annotationState.ts`; the 47 caller files under `t/`; `ai/ONNXSegmentationController.ts:633`; `segmentContourAction.ts` (deleted), and its two example callers (`segmentBidirectionalTool`, `segmentBidirectionalToolStack`, one line each); 8 test files | AN1, CO3, DY5, HS4, K4, K5, GT1 | tsc; the hydrate row; the karma suites named in ANNO-4; the resolution order as jest | L | `addAnnotation(annotation, { collectionId?, viewportId? })` and `acceptAutogeneratedInterpolations({ viewportId } or { FrameOfReferenceUID }, …)` (the element forms of both stay until AN5); `getAnnotations({ toolName?, FrameOfReferenceUID? })`; `hydrate` returns the record; `Annotation.collectionId`; `segmentContourAction` removed |
| AN3 | ANNO-5 (8.1 decision 7; C1); R7 | `annotationStore.ts`; `annotationState.ts`; the deleted manager files (`resetAnnotationManager.ts`, `IAnnotationManager.ts`, `AnnotationGroupSelector.ts`); `t/types/{AnnotationTypes,index}.ts`; `stateManagement/annotation/index.ts`, `stateManagement/index.js`; `t/init.ts` (destroy); `AnnotationDisplayTool.ts` (calibration); the manager's tests | AN2, K6, T1, SP3; merges after DP9 and DP13, once L2 is taken; OHIF first: OH5 | T1's store rows. 1,000 lookups and removals take the same time at 10,000 and at 100,000 records. K6's counts against the base. `build:esm`, which sees the plain-JS barrel that tsc does not. | L | the manager API removed (`setAnnotationManager`, `getAnnotationManager`, `resetAnnotationManager`, `FrameOfReferenceSpecificAnnotationManager`, `IAnnotationManager` with `getGroupKey`, `AnnotationGroupSelector`, `AnnotationState`, `GroupSpecificAnnotations`, `saveAnnotations`, `restoreAnnotations`). This breaks OHIF; OH9 closes it. |
| AN4 | ANNO-6, the store's half: the index by collection, the object forms with `collectionId`, a child that takes its parent's collection | `annotationStore.ts`, `annotationState.ts`, `AnnotationTypes.ts` | AN3 | Jest for each row of §3.1's table; tool state has no collection | M | the object forms of `getNumberOfAnnotations` and `removeAnnotations` with `collectionId` |
| AN5 | ANNO-7; ANNO-13, with its three examples moved to collections | `annotationState.ts`, `helpers/state.ts`, `Events.ts`, `EventTypes.ts`, `eventContracts.browser.test.ts`; `AnnotationGroup.ts` (deleted), `stateManagement/annotation/index.ts`, the examples `stackRange`, `videoGroup` and `videoRange`, the `annotationGroups` docs page; one line in `display/triggers.ts`; the completed triggers' callers that feed the contour merge (`planarFreehandROITool/drawLoop.ts`, `SplineROITool.ts`, `LivewireContourTool.ts`) | AN4 | T1's event rows; one `ANNOTATIONS_ADDED` per call; vitest of `eventContracts` | M | `addAnnotations` and `ANNOTATIONS_ADDED`; one `ANNOTATION_ADDED` per add; the `ANNOTATION_REMOVED` detail `{ annotation }`; `ANNOTATION_COMPLETED.viewportId`, an optional last argument of the two completed triggers, which the three contour drawing tools pass and the others pass when their next owner touches them (until then the merge keeps today's lookup, CONT-11); removed: `AnnotationGroup`, the two element and frame-of-reference triggers, the element and string forms of `addAnnotation`, `getNumberOfAnnotations`, `removeAnnotations` and `acceptAutogeneratedInterpolations` |
| AN6 | ANNO-8 (C3) | `AnnotationTypes.ts`, `annotationLocking.ts`, `annotationVisibility.ts`, `annotationSelection.ts`, `annotationStore.ts`, `utilities/planar/{filterAnnotationsForDisplay,filterAnnotationsWithinSlice}.ts`, the two grab filters, `SculptorTool.ts`, the 22 source files with record literals (among them `handleContourSegmentation.ts`, `AnnotationDisplayTool.ts`, the contour segmentation utilities and polySeg's clipped-surface add), 12 test files | AN3, CO1, GT2, DP4; OHIF first: OH5 | T1's row on a hidden, locked, removed and undone annotation. The C3 "BUG:" tests flip. A source check: no `.isLocked`, `.isVisible` or `.isSelected` is read on an annotation. | M | the three fields and the two `checkAndSet*` functions removed |
| AN7 | ANNO-10 (8.2: a collection level of style), in the plain form you agreed on 11 December; R61 reversed | `stateManagement/annotation/config/ToolStyle.ts` (the level, read through the record's `collectionId`), a jest, the concept page `concepts/cornerstone-tools/annotation/config.md` | AN2, AN4 (ANNO-6's two halves) | A jest of the order: annotation, collection, viewport, tool group, default. A hole takes its parent's collection's style. Tool state has no collection level. | S | `annotation.config.style.setCollectionStyles(collectionId, style)`: one `AnnotationStyle` per collection, applied in every viewport. It replaces the proposal's `setCollectionToolStyles` and its style per tool. The tool group level stays. |
| AN8 | ANNO-12 (8.2; C4) and rule 9's half of DISP-10, for images with no frame of reference; R8 reversed | `annotationStore.ts`, `annotationState.ts`: an annotation that names an image and no frame of reference is filed by its image id; in a viewport of such images, `getAnnotations(toolName, element)` also returns the annotations whose image a display set of the viewport holds; an add with neither a frame of reference nor an image throws. `display/places.ts`, `display/scopeMatch.ts`: a viewport's made-up frame of reference is matched by the data (rule 9). The made-up name stays as it is (`noFrameOfReference-<count>-<SHA-256>`, one name for the viewport's set of images). Karma `noFrameOfReferenceNext_test.js`; jest | AN4, AN5, DP1, DP6, DP7 | T1's rows flip: OHIF's exact call, an add with no element and `FrameOfReferenceUID: undefined`, is read back by a pane drawn from its image and drawn, as 5.x's stack viewport draws it. AN8 asserts it for both of OHIF's adds: `addAnnotation(annotation)`, which the SR display path keeps (`addSRAnnotation.ts:142`, R50), and `addAnnotations([annotation], { collectionId })`, which OH9 writes for the SR hydration at `IMS:534` (step 2; AN5's call); each is read back by a viewport of its image and drawn. An annotation drawn in one viewport of a slide with no frame of reference shows in a second viewport of that slide (proposal rows 6574 and 6575). An add with neither a frame of reference nor an image throws. `noFrameOfReferenceNext_test.js` keeps one made-up name for a viewport of several such images. At the next link move, OHIF's SR measurement on such an image is drawn. | M | no new name; what `getAnnotations(toolName, element)` returns changes; an add with neither a frame of reference nor an image throws (§5.4 item 5) |

### 5.8 Segmentation state

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| SG1 | SEGM-3 (8.1: colour as data, `segmentUID`; 8.2: `sourceRepresentation`) and its codemod rule that lifts the `config` of `addSegmentations`; `addSegmentations` asks the gate for its target collection and returns `true`, or `false` with one `CHANGE_REFUSED` (§2.4 row; 8.1: a refused change returns `false`) | `t/types/SegmentationStateTypes.ts`, `helpers/normalizeSegmentationInput.ts`, `addSegmentations.ts`, `SegmentationStateManager.ts` (the add and the index from collection to segmentations), the segmentation slot of GT1's resolver module, 16 examples, about 10 tests, the segmentations family | T2, GT1; merges only while no other break waits for its OHIF fix | Jest per field; the colours of a contour set become segment colours (C36); an add into a locked collection changes nothing, returns `false` and fires one event | M | `collectionId`, `sourceRepresentation`, `segmentUID`, `Segment.color`; the flat input with no `config`; `addSegmentations` returns a boolean. This breaks OHIF; OH8 closes it. |
| SG2 | SEGM-5 | `SegmentationStateManager.ts` (`updateSegmentation`), `updateSegmentations.ts`, `helpers/upsertSegment.ts`, `logicalOperators.ts`, `segmentIndex.ts` | SG1; merges after SG3 | Sequences 30 to 32 (ported by CL2) as jest of the update rule | M | an update that names another id at an index already taken throws |
| SG3 | SEGM-4 (C26) and its codemod rule for `colorLUTOrIndex` | `helpers/segmentColorCache.ts`, `config/segmentationColor.ts`, `SegmentationStateManager.ts` (the colour-table state), the four colour-table files, `internalAddSegmentationRepresentation.ts`, `labelmapActorStyle.ts`, `surfaceDisplay.ts`, `SegmentationIntersectionTool.ts`, `compositions/preview.ts`, `ps/Surface/createAndCacheSurfacesFromRaw.ts` (colour) | SG1 | T2's colour rows flip. One segment has one RGB in two viewports; after 20 adds the state holds no colour table. `getSegmentIndexColor` still answers `null` for a viewport with no entry, so the brush's hidden guard (`LabelmapBaseTool.ts:528-535`) holds until SG9 replaces it. | M | `getSegmentIndexColor` returns a copy, the same for every viewport with an entry; the colour-table state removed; `colorLUTOrIndex` ignored with one warning |
| SG4 | SEGM-7; SEGM-8 (C22, C67; 8.2: `removeSegment` removes from both); R25, R57; `addRepresentationData` asks the gate for every segment when it replaces the source representation (§2.4 row) | `ps/canComputeRequestedRepresentation.ts`, the three polySeg strategy files (the source), `internalAddRepresentationData.ts`, `removeSegment.ts` | SG1, EF2, GT1 | Conversions start from the source. A labelmap source with contours loses both. A surface source does not throw. A replaced source with a locked segment changes nothing and returns `false`. | M | behaviour; `addRepresentationData` returns a boolean |
| SG5 | SEGM-6 | the 20 files of the map item: the manager, `volumeLabelmapPlan.ts`, the three grow-cut runners, `labelmapLayerStore.ts`, the polySeg readers, the converters, the two convert helpers | SG2; OHIF first: OH3 | tsc over every package; the stored type has no top-level fields | L | the four stored fields and `sourceRepresentationName` removed; the two helpers lose `viewportId` |
| SG6 | SEGM-9 (8.2: the default is on; `blendMode` and `useSliceRendering` in the style) | `SegmentationStyle.ts`, `styleHelpers.ts`, `LabelmapTypes.ts`, `labelmapConfig.ts`, `Events.ts`, `EventTypes.ts`, `t/init.ts`, `segmentationStyleModifiedListener.ts`, `volumeLabelmapPlan.ts`, `resolveLabelmapRenderPlan.ts`, `createLabelmapRenderPlan.ts`, the render-plan types, `imageChangeEventListener.ts`, `onLabelmapSegmentationDataModified.ts`, `internalAddSegmentationRepresentation.ts`, the manager (296-299) | SG5, EF2 | Jest: one event per style write. Karma: a change of the blend mode remounts, and no other style change does. | L | `SEGMENTATION_STYLE_MODIFIED`, `LabelmapStyle.blendMode`, `useSliceRendering`; `renderInactiveSegmentations` on by default |
| SG7 | SEGM-10; R47 | `SegmentationStateManager.ts` (614-636, 741-800), `activeSegmentation.ts`, `setActiveSegmentation.ts`, `getActiveSegmentation.ts`, `events/triggerSegmentationModified.ts`, `EventTypes.ts`; it subscribes to DP4's lifetime hook | SG1, GT1, DP4; OHIF first: OH8 | A pick survives another add, falls back when its segmentation goes, and stays while hidden; a refused pick fires one event; sequence 345 | M | `setActiveSegmentation` returns a boolean; `SEGMENTATION_MODIFIED` carries `viewportId`; the representation entries lose `active`. This breaks OHIF unless OH8 has landed (section 4.2). |
| SG8 | SEGM-11; R28 (S10, settled with S22 to S24) | `seg/display/segmentationShownRules.ts`, its registration in `t/init.ts` into DP7's and DP9's resolver slots | SG4, SG6, SG7, DP7, DP9, DP4 | The promise rows on `setSegmentVisible` and `setRepresentation`; the built-in rule as a table; `explain` answers `'representation'`, `'hidden'` and `'inactive'` in the 8.2 order. The table holds the two defaults as your answers of 11 December settle them (S10, S22 to S24): a 3D viewport draws surfaces only when nothing is set (P1); `representation: Labelmap` in a 3D viewport draws contour data and surface data as a Labelmap through the add-on, as 5.x and the branch do (S22); a 3D viewport never draws contour lines, and contour data shows there as a surface (S23); a 2D pane draws a surface as its cut, whether it draws from its images or from its volume, with SG11 (S24); surface data drawn as Contour through the add-on stays (S24) | M | uses DP4's setters |
| SG9 | SEGM-12 (C30); R24, R58; the brush's "not shown here" check moves from the colour reader's `null` to `getShown`; SEGM-10's default active segmentation switches to `getShown` | `SegmentationRenderingEngine.ts`, the display registry, `seg/display/segmentationDisplaySubscriber.ts`, `labelmapDisplay.ts`, `labelmapActorStyle.ts`, `surfaceDisplay.ts` and `contourDisplay.ts` (their signatures), `syncStackLabelmapActors.ts` (the style calls), `getSVGStyleForSegment.ts`, `renderingPipelineChangedListener.ts`, `segmentationModifiedEventListener.ts`, the four 5.x call files (they become writers of the record); `LabelmapBaseTool.ts` (the brush's check); the active segmentation files (the default) | SG3, SG8, DP7, DP8; one window with DP10 and SG10 | T2's C30 row. A segmentation hidden in one of two viewports stays drawn in the other. The brush paints nothing in a viewport that does not show the segmentation. Two tests from the walk through the cuts: a pane that joins its tool group after its RTSTRUCT is listed still draws the contours (the freehand contour tool is added on `TOOLGROUP_VIEWPORT_ADDED` too); a pane with no tool group that lists a contour segmentation still draws its Labelmaps (on the branch, `_addPlanarFreeHandToolIfAbsent` throws there and stops the pane's whole segmentation render). | L | behaviour; the 5.x calls write the record until SG17 |
| SG10 | SEGM-13; R26 (your decision S11) | the manager (402, 431-482), `labelmapDisplay.ts`, `labelmapRenderPlan/*.ts`, `syncStackLabelmapActors.ts`, the three listeners, `isSegmentationOverlayCompatible.ts` and its spec (both deleted), `internalAddSegmentationRepresentation.ts`, the 3D release of `volumeTextureStore` | SG9, DP10 | Karma on all three mount paths, and the swap when the switch is off. The mounts are counted in OHIF's MPR with three SEGs (at OH20). T5's single-slice cine row stays green: a Labelmap over all three images is drawn on each group. | L | behaviour: a hidden labelmap is unmounted |
| SG11 | SEGM-14 (C28); SEGM-16 (8.2: the loupe) | `segmentationEventManager.ts`, `surfaceDisplay.ts`, `surfaceSliceProps.ts`, `surfaceDisplaySet.ts`, `surfaceActor.ts`, `addOrUpdateSurfaceToElement.ts`, their specs; `AdvancedMagnifyTool.ts` | SG10 | The C28 row. A 2D pane shows a surface's cut on its slice, whether it draws from its images or from its volume (S24, settled); the whole unclipped mesh of 5.x's `StackViewport` does not come back. The loupe follows its source. | M | behaviour |
| SG12 | SEGM-15 | `overwritePolicy.ts`, `LabelmapBaseTool.ts` (`createSegmentEditableLookup`), `SegmentationIntersectionTool.ts`, `utilsForWorker.ts`, `ContourSegmentationBaseTool.ts`, `segmentIndex.ts`, `removeSegment.ts`, `removeSegmentation.ts`, `getContourCutsState.ts`, `getSegmentIndexAtWorldPoint.ts`, `styleHelpers.ts`, `copyAnnotation.ts`, `logicalOperators.ts` | SG10, DP4 | `overwriteMode: 'visible'` in two viewports. No 5.x reader is left in `t/` outside `seg/`. | M | no |
| SG13 | SEGM-17 | `ps/Surface/{updateSurfaceData,createAndCacheSurfacesFromRaw,surfaceComputationStrategies}.ts`, `ps/types/PolySegConversionOptions.ts`, 4 polySeg tests | SG3, SG5, SG11 | polySeg jest; karma `next3DSurfaceRepresentation_test.js` | M | internal options |
| SG14 | SEGM-19 | 30 karma files, `nextLabelmapScenes.js`, 3 vitest files, the jest specs of the 5.x readers | SG11, SG12 | Jest, karma and vitest green, and no 5.x name left in the tests | L | no |
| SG15 | SEGM-22 | the 67 tools example files (`mprFromStack` stays out: your edit) | SG11, DC1 | The example build; the Playwright specs that open them; the examples' error set | L | no |
| SG16 | SEGM-23 | the 19 example files of polySeg, adapters, core, ai and labelmap-interpolation | SG11, DC1 | The example build | M | no |
| SG17 | SEGM-20; the rewrite of SEGM-24's concept pages `state.md` and `contour.md`, and of the four core concept pages that call a removed name (`concepts/cornerstone-core/volumeRenderSequences.md`, `generic-viewport/api.md`, `migration.md`, `data-bindings-and-loading.md`) | `addSegmentationRepresentationsToViewport.ts`, `internalAddSegmentationRepresentation.ts`, `removeSegmentationRepresentations.ts`, the manager, the types, the export files, the six pages | SG12 to SG16, LW4, DP10; OHIF first: OH17, OH18, OH20, OH23, OH24, OH25, OH27, OH28; merge after OH31 (the last library break) | tsc; the guard over `packages/*/examples` and `packages/docs/docs` | L | the removals of SEGM-20. This breaks OHIF; OH32 closes it. |
| SG18 | SEGM-21; the rewrite of `config.md` and `tutorials/basic-segmentation-tools.md` | the events, `t/init.ts`, the triggers, the visibility and colour config files, the readers, the export files, the two pages | SG17 | As SG17; `check-api-map.mjs` lists each name with its replacement | L | the removals of SEGM-21 |

### 5.9 Contours

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| CO1 | CONT-7 (8.1 decision 5; 8.2: cuts are caches); R29, R34 | `contourCuts.ts`; `contourCutRenderer.ts`; `AnnotationRenderingEngine.ts` (one call inside `drawSvg`, since `clearUntouched` wipes any other pass); `t/config.ts` (the add-on gains an internal function); in polySeg, an internal function that returns the clipped polylines and adds nothing, beside `createAndAddContourSegmentationsFromClippedSurfaces`, which keeps adding derived contours until CO8; `contourCuts.spec.ts`; karma `contourCutsMprNext_test.js` | T3 | T3's cut rows flip. 50 scrolls leave the store as it was. The 22 karma cases pass on drawn polylines. An eraser click on a cut removes nothing. Its `KARMA_GREP` also runs `surfaceContourNext_test.js`, which the derived path keeps green. | L | none: the polylines function is internal to the add-on; `createAndAddContourSegmentationsFromClippedSurfaces` keeps its name (Q7) |
| CO2 | CONT-2; CONT-12 (8.2); CONT-13 (8.1: copies; C34, C49) | `c/types/ContourData.ts`, `c/cache/classes/{Contour,ContourSet}.ts`; `polylineSetOps.ts`, `areViewReferencesEqual.ts`, `getViewReferenceFromAnnotation.ts`; `copyAnnotation.ts` | T3 | Core jest; the operators keep places apart; T3's C49 and C34 rows | M | `ContourData.referencedImageId` |
| CO3 | CONT-3 (C72, C73, C74) | `annotationState.ts` (`clearParentAnnotation`), `convertContourHoles.ts`, `removeContourHoles.ts`, `extractSegmentPolylines.ts` | T3 | T3's rows; the geometry of sequence 94 | M | behaviour |
| CO4 | CONT-8 (C35) | `contourCuts.ts`, `ps/Surface/convertContourToSurface.ts`, `ps/index.ts`, `t/config.ts` | CO1 | The C35 row. A cut caches no geometry. | M | polySeg's `convertPolylinesToSurface` (Q10) |
| CO5 | CONT-4 (8.2: the index is computed); R30 | `utilities/contourSegmentation/contourSegmentIndex.ts` (with a reader-option slot that IX11 fills); `annotationStore.ts`, `annotationState.ts`; `SegmentationStateManager.ts` (the view attached again after each clone); `normalizeSegmentationInput.ts`, `getUniqueSegmentIndices.ts`; the 12 caller files; `addPolylinesToSegmentation.ts`, `copyAnnotation.ts`, `convertContourHoles.ts`; `t/init.ts`; `eventListeners/annotations/*`; `utilities/contourSegmentation/index.ts`; karma `videoNextTools_test.js` | AN3, AN1, GT3, CO3 | Sequences 48, 71 and 109 through the index. The view survives an unrelated update. | L | two helpers removed (`addContourSegmentationAnnotation`, `removeContourSegmentationAnnotation`); `annotationUIDsMap` read-only |
| CO6 | CONT-5 (8.2; 8.3: the frame of reference is optional); CONT-15 | `t/types/ContourTypes.ts`, `normalizeSegmentationInput.ts`, `contourSegmentIndex.ts`, the add-time resolver, a listener module beside the index, `ContourSegmentationBaseTool.ts`, `PlanarFreehandContourSegmentationTool.ts` | CO5, AN4, CO1 | The frame of reference comes from the name, from the images, or from the first contour. An add of another frame of reference throws. One data-modified event per write. | M | `ContourSegmentationData.frameOfReferenceUID` and `referencedImageIds` |
| CO7 | CONT-6 (8.2: the import inside `addSegmentations`; 8.3: its cost); R31, R32 | `helpers/importContourSets.ts`; `addSegmentations.ts`; the manager (the event order); `contourDisplay.ts`; deleted: `handleContourSegmentation.ts`, `contourHandler/utils.ts`, `removeContourFromElement.ts`; karma `contourPlaneOfPointsNext_test.js`; the three contour examples | CO6, CO2; OHIF first: OH3 | An RTSTRUCT imports with no viewport on the page. The add throws without a frame of reference. `SEGMENTATION_ADDED` listeners see the contours. The import is timed again against T3's number. | L | `addSegmentations` imports contour sets, and throws for bad input |
| CO8 | CONT-10 (8.1 decision 6); R25, R33; the second half of R34 | `ps/Contour/contourComputationStrategies.ts`, `ps/utilities/clipAndCacheSurfacesForViewport.ts`, `ps/canComputeRequestedRepresentation.ts`, `updateContoursOnCameraModified.ts` (deleted), polySeg's `createAndAddContourSegmentationsFromClippedSurfaces.ts` (it keeps its name, Q7, and takes the proposal's return: the polylines, with no annotation added), `contourCuts.ts`, `contourDisplay.ts`, `t/config.ts`, karma `surfaceContourNext_test.js`, the PolySeg example | CO7, CO4, SG4 | Nothing is added to the store, in stack or volume. A second plane gets its own contours. | L | `computeContourData` and `clipAndCacheSurfacesForViewport` take a plane; `createAndAddContourSegmentationsFromClippedSurfaces` keeps its name and returns the polylines, adding no annotation, as the proposal's §9 step 8 says (Q7) |
| CO9 | the part of CONT-14 that DP10 and SG9 do not take (R58); CONT-9 (8.1) | `contourCuts.ts`, `contourCutRenderer.ts`, `getContourCutsState.ts`, the render fan-out in `ContourSegmentationBaseTool.ts` | DP10, DP6, DP4, CO8 | The tables of §4.3 and §4.26, in karma. "A segment hidden in one viewport draws no cut there" sits in the part that CP7 cannot take (`contourCutRenderer` honours the style's visibility), not in CONT-9's | L | `getContourCutsState` answers `'complete'` where a segmentation is not drawn as contours |
| CO10 | CONT-17, widened on 11 December to four parts (R80 and R31's second half reversed). The import part is here, not in CO7: CO7 is on the critical chain and already L, and one package then holds the whole promise in one test. OHIF's part is OH11's; the guide line is this package's | `helpers/importContourSets.ts` (a contour with no image takes the closest image on its plane among the segmentation's `referencedImageIds`, when the app gave them); `ad/adapters/Cornerstone3D/RTStruct/RTSS.ts` (the study comes from the first contour that names an image, else from `referencedImageIds`; a contour that still has no image is written with no `ContourImageSequence`); `t/utilities/contours/AnnotationToPointData.ts` (no throw for a contour with no image); an adapters jest and a tools jest; the guide line: an app that imports contours with no images passes `referencedImageIds` to keep its export | CO6, CO7 | A set imported with `referencedImageIds` and contours that name no image exports an RTSTRUCT with the study of those images and a `ContourImageSequence` for each contour, as 5.x writes after a first draw; a contour still with no image exports with none, and nothing throws; contours that name images export as in 5.x. At the next link move, after OH11, OHIF saves and downloads an RTSTRUCT whose contours name no image. | M | no new name: `ContourSegmentationData.referencedImageIds` (CO6) also gives imported contours their images |

### 5.10 Display, scope and position

All public names of `display` are bound in `t/stateManagement/display/index.ts`.

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| DP1 | DISP-5 (8.2: the index) | `m/displayset/displaySetImageIndex.ts`, `displaySetRegistry.ts`, `m/displayset/index.ts`; core's `displaySetAccess.ts`, the import in `VideoViewport.ts`, `c/index.ts` | K1 | The metadata test of the index. OHIF's `viewportMounts.test.ts:144` stays green. Segmentation layers (`reference.kind === 'segmentation'`) are skipped, so a mount cannot trigger another. | M | internal exports |
| DP2 | DISP-6 (8.1: the scope rows); stage 2b of TEST-11 | `t/stateManagement/display/scope.ts`, a port of the model's `scope.ts` that keeps `createScope(rules)`, and its jest | K1 | Sequences 493 and 494, and the grammar half of 470 to 475. `scope.ts` exports `createScope`, `SURFACE_MESSAGE`, `GRAMMAR_MESSAGE` and `keysOfValue`, and `createScope` takes the model's rules object; the model runs with the library's grammar. | M | types only |
| DP3 | DISP-7 (8.1: the record; the `'edit'` map rules) | `display/{records,collectionsMap,store,index}.ts`, `t/index.ts`, `t/init.ts`, `t/types/`; it fills the two display slots of GT1's resolver module, `getCollectionMode` and `getPen` | DP2, GT1 | Sequences 470 to 475 through the public calls; the promise rows on the map and on `getViewport`; `getState()` twice with no change returns one object. `setViewport`, `setDefaults` and `getViewport` keep scope in one `createScope` instance, with no second store. | L | `display.setViewport`, `setDefaults`, `getViewport`, `store` |
| DP4 | DISP-8 (8.1: the setters); DISP-20 (R23); the one shared "what this viewport shows" comparison, which IX8 extends to the slice; R66 | `display/overrides.ts`, `records.ts`; `annotationVisibility.ts` (display's `'*'` level is its hidden set); `MagnifyTool.ts`; `removeEnabledElement.ts`; a lifetime hook that SG7 subscribes to | DP3, K7 | The promise rows on `setVisible` (its `isVisible` half), `setSegmentVisible` and the eye restore. A disable, then an enable with the same data, keeps the record; other data resets it. | M | `display.setVisible`, `isVisible`, `setSegmentVisible`, `setRepresentation` |
| DP6 | DISP-10, without rule 9's half for images with no frame of reference, which AN8 adds (R8 reversed) | `display/places.ts`, `display/scopeMatch.ts` | DP1, DP2, DY3, T5 | The tables of §2.5, as jest | L | no |
| DP7 | DISP-11; R35, R36, R63 | `display/{shown,triggers}.ts`, `store.ts`, `destroyToolGroup.ts`, `addEnabledElement.ts`, `removeEnabledElement.ts`, `t/init.ts` | DP3, DP6, AN1, AN2, SP4, DY2 | T5's rows on `destroyToolGroup` and on a CT next to a 4D PET. A bench at 10,000 and 100,000 measurements within SP4's budget. A CI count: zero recomputes per scroll of a labelmap pane. A source check: `display/` reads annotations only through `getAnnotations`, `getAllAnnotations` and `getAnnotation`. | L | `display.getShown` (its measurement list), `getViewportIdsWith`; `destroyToolGroup` fires `TOOLGROUP_VIEWPORT_REMOVED` |
| DP9 | DISP-13 for measurements (the frame of reference, collection, scope, `visible` and tool checks) | `display/explain.ts` | DP7, GT1 | The measurement rows of §4.18 | M | `display.explain`, whose answer names the two sides of a failing check `value` and `viewportValue` (D9: `value` in place of `itemValue`) |
| DP13 | DISP-15, the findings half (R68): `isShownHere` for findings, in front of today's position logic; contours of a segmentation pass as today | `display/isShownHere.ts`; `filterAnnotationsForDisplay.ts` (the call; the mode branch stays until DP10); `filterToolsWithAnnotationsForElement.ts` (the pick and hover callers only); `filterAnnotationsForDisplayEquivalence.jest.js`, `planarAndBounds.jest.js`, `storeToolFilters.jest.js` (given tool groups) | DP7, DP4 | A PT Length is hidden on the CT by default and shown with `'frameOfReference'`; DragProbe's record passes as tool state; the hover costs one Set lookup per record | M | `filterAnnotationsForDisplay` applies collections, scope and the eye to measurements |
| DP5 | DISP-9 (8.2: own image; the tolerance), built and not wired | `display/position.ts`; the two planar filters stop writing into items (C8); `PlanarViewport.ts` (one internal reader); `c/utilities/index.ts` | DP1, DY1, EF1, T4 | T4's position rows at the level of the function; each answer the same drawn from images and drawn from the volume | L | no (internal) |
| DP8 | DISP-12; DISP-13's segmentation reasons, read from SG8's rules | `display/shown.ts`, `places.ts`, `explain.ts` | DP7, DP9, SG1, SG6, SG7, SG8 | The §4.26 case; the hydrateseg row; §4.18's segmentation rows | M | the `labelmap`, `contour` and `surface` lists of `getShown` |
| DP10 | DISP-15, the rest (C32): the position check wired, the contour branch, `filterOptions` removed; DISP-13's `position`; the `ContourSegmentationBaseTool` override removed (R58) | `filterAnnotationsForDisplay.ts`, `filterAnnotationsWithinSlice.ts`, `display/isShownHere.ts`, `filterToolsWithAnnotationsForElement.ts`, `ContourSegmentationBaseTool.ts`, `PlanarFreehandROITool.ts`, `display/explain.ts`, the four filter test files | DP5, DP7, DP8, DY1, DP13, CO8, DY6; one window with SG9 and SG10 | T5's rows flip; T5's single-slice cine row stays green (a Length on group 1 is not drawn on groups 2 and 3). §4.19 becomes a test. The whole tools jest and karma green. | L | `filterOptions` removed; the override removed |
| DP11 | DISP-16, DISP-18, DISP-19 | `getAnnotationNearPoint.ts`, `AnnotationEraserTool.ts`, `EraserTool_test.js`; the two StartEnd tools; `c/types/IViewport.ts`, `PlanarViewport.ts`, five core test files | DP10, GT6, GT8 | The near-point row; the StartEnd row; no `asNearbyProjection` left | M | `asNearbyProjection` and `imageURI` removed; the near-point call returns only findings that are shown |
| DP12 | DISP-17; GA-3's render-loop lines; ANNO-14 (8.1) | the 19 render-loop tools, `AnnotationTool.ts`, `ContourBaseTool.ts`, `mouseDown.ts`, `touchStart.ts`, the grab filters, `SculptorTool.ts`, `annotationVisibility.ts`, `stateManagement/annotation/index.ts`, the tests, the examples `annotationVisibility` and `annotationSelectionAndLocking`, the concept page `concepts/cornerstone-tools/annotation/visibility.md` | DP4, DP10, AN6, GT2 | T5's visibility rows. No `isAnnotationVisible` is left in `packages/*/src`, the examples or the docs. | L | `setAnnotationVisibility` and `isAnnotationVisible` removed. This breaks OHIF; OH21 closes it. |
| DP14 | DISP-14 (8.1: `addScopeKey`) | `display/scopeKeys.ts`, `scopeMatch.ts`, a hunk of `triggers.ts` | DP6, DP7 | The promise row on two cines of 25 and 30 dimension groups | M | `display.addScopeKey`, `removeScopeKey` |

### 5.11 Dimension groups

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| DY1 | DIME-3 and DIME-4 (the same work as DISP-3, dropped: R60); Q6 (settled: a measurement is drawn only on the plane it was drawn on); R40 (Q7: `forceInPlaneVectors` stays), R42, R43 | `c/types/IViewport.ts`, `planarViewReference.ts`, `updatePlaneRestriction.ts` (its doc rule rewritten); `AnnotationDisplayTool.ts`, `AnnotationTool.ts` (`hydrateBase`), the 11 `hydrate` tools, `LabelTool.ts`, `ETDRSGridTool.ts`, `UltrasoundPleuraBLineTool.ts`, `SegmentBidirectionalTool.ts`, `annotationHydration.ts`; `filterAnnotationsWithinSlice.ts` (the one plane angle) | AN2, T4 | T4's plane rows; `ecgViewportReference.jest.js`; a Length still shows on a series turned by 0.01 degree. The case of the run of 11 December (Q6), which 5.10.0 to 5.29.5 and the branch get wrong since upstream PR #2893: a Length drawn on axial is not drawn in a sagittal or a coronal pane through its first point, and neither are a Bidirectional, an Angle, an EllipticalROI, a CircleROI and an ArrowAnnotate, the other tools of that run | L | `ViewReferenceSpecifier.keepViewPlane`, which wins over `forceInPlaneVectors`; `forceInPlaneVectors` stays (Q7) |
| DY2 | DIME-5 (C37, and the four readers it misses) | `planarViewReference.ts`, `PlanarViewReferenceController.ts` (455-503), `planarImageEvents.ts`; `AnnotationDisplayTool.ts`, `annotationHydration.ts`, `imageSliceSyncCallback.ts`, the three threshold tools | DY1, DY3, T5, EF1 | The group-20 rows of T4 and T5; sequence 293; one NEW_IMAGE reads at most three image planes | M | behaviour |
| DY3 | DIME-8 (8.1 decision 8); R41 | `PlanarViewReferenceController.ts` (246-266), `planarDimensionGroup.ts`, `c/utilities/getViewportDimensionGroup.ts`, `c/utilities/index.ts` | T5 | T5's row (a); sequence 292 | M | `utilities.getViewportDimensionGroup` |
| DY4 | DIME-6 (C40); R37 | the three core slice paths, `getVolumeViewReferenceId.ts`, `planarViewReference.ts`, `BaseTool.ts`, `magnifyLoupe.ts`, the 15 tool files | DY2, HS5 | Two viewports at groups 1 and 20 keep two statistics keys. Its rewrite of the Probe's `_calculateCachedStats` keeps EF3's image index and EF3's label for a Probe that names no image (S27), and EF3's karma tests stay green | M | behaviour: `getImageData` reads the group shown; a 4D volume's statistics keys carry the group; `utilities.getVolumeViewReferenceId` takes an optional group. OHIF's mappings follow in OH9. |
| DY5 | DIME-7 (C38: the restore and the resets); DIME-9 (C41) | `AnnotationTool.ts` (the restore at :791), `setViewportCamera.ts`, `CrosshairsTool.ts:463`, `TrackballRotateTool.ts:151`, `VolumeCroppingControlTool.ts:475`, `OrientationControllerTool.ts:748`; `playClip.ts`, `playClip.spec.ts` | T4 | T4's rows (e) and (f); sequence 272; `playClip.spec.ts` | S | no |
| DY6 | DIME-10 (R79 reversed on 11 December): a stack of a 4D series reports the dimension group of the image on display | `PlanarViewport.ts` (`getShownDimensionGroup` reads the group from the metadata index for a binding drawn from images), `planarViewReference.ts` (`getPlanarDimensionGroupReferenceContext`), `planarDimensionGroup.ts`; `VIEWPORT_DIMENSION_GROUP_CHANGED` fires when a scroll crosses into another group | DY3, DY4, DP1, T5 | T5's single-slice cine row (section 7.1), kept green through DP10 and SG10: on a three-group cine shown as a stack, a Length on group 1 is not drawn on groups 2 and 3, and a Labelmap over all three images is drawn on each. Jest: a stack of a 2-group series reports the group of each image and fires once per crossing. Karma `planarViewReferenceStackOrder_test.js`, `planarViewReferenceVolumeOnStack_test.js` and the stack labelmap matching tests stay green (the dimension-groups map's risk 9: the group test turns on for every stack of a 4D series, and the stack labelmap matching asks it) | M | no; behaviour: a reference of such a stack carries `dimensionGroupNumber`, and DY3's reader answers for it |
| DY7 | DIME-12 (8.1; Q4); R38 | `dynamicLabelmapVolume.ts`, `labelmapLayerStore.ts`, `labelmapModel/index.ts`, the spec, karma `dynamicLabelmapPerViewportNext_test.js` | DY3 | The 10 spec cases, rewritten | M | no |
| DY8 | DIME-13 (Q4); R39 | `volumeLabelmapImageMapper.ts`, `volumeLabelmapPlan.ts`, `volumeLabelmapSliceData.ts`, `dynamicVolumeDimensionGroupChangedListener.ts`, `getUniqueSegmentIndices.ts`; core `planarDimensionGroup.ts` and `volumeRenderStrategy.ts` (the group map, about 40 lines) | DY7, EF2, SG10 | Two viewports draw two groups, on the GPU and on the CPU | L | no |
| DY9 | DIME-14 (Q4) | `getStrategyData.ts`, `LabelmapBaseTool.getEditData`, `ensureSegmentationVolume.ts`, `ensureImageVolume.ts`, `labelmapLayerStore.ts` and its 10 readers, `triggerSegmentationDataModified.ts`, `createLabelmapMemo.ts` | DY8, LW2, PV3 | The brush paints the viewport's group | L | no |
| DY10 | DIME-15 (Q4) | `getOrCreateSegmentationVolume.ts` and its readers, `runGrowCut.ts`, the manager (1060-1072), `ps/Surface/convertLabelmapToSurface.ts`, `utilsForWorker.ts`, `li/utilities/interpolateLabelmap.ts` | DY9, LW8, LW9 | Jest at group 20 | M | `getOrCreateSegmentationVolume(id, { dimensionGroupNumber })` |
| DY11 | DIME-11 (R62 reversed on 11 December): a 3D viewport holds a dimension group of its own, so §4.15's MIP can stay on group 20 while the other panes follow the volume, and rule 11 applies in 3D | `c/RenderingEngine/Viewports/Volume3D/viewport3D.ts` (`dimensionGroupNumber` in its view state, kept by `setViewReference`; its view reference read through `getShownDimensionGroupNumber`), `viewport3DTypes.ts`, `VtkVolume3DRenderPath.ts` (sets `rendering.dimensionGroupNumber` and provisions again, as the planar path does). No copy of the volume: a 4D volume holds every group's voxels, and the viewport owns the texture of the group it shows | DY3 | Jest: a 3D viewport at group 20 draws and references group 20, while the volume and the other panes stay on theirs. `volumeDimensionGroupStrategy.jest.js` and the 3D karma tests stay green | M | no; behaviour: `setViewReference` on a 3D viewport keeps a group of its own |

### 5.12 The labelmap writer, segment writes and jobs

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| LW1 | GL-3 (8.2: one writer, R12); R16; its steps name their segmentation's collection from the start, which the undo hook reads for a collection lock (R55 retired) | `labelmapModel/labelmapWriter.ts`, `segmentationChangeCount.ts`, `labelmapModel/index.ts`, `labelmapEditTransaction.ts` (exports), `labelmapWriter.spec.ts`; an internal export for the ai and labelmap-interpolation packages | EF2, HS8, GT1, SP2, K7 | Jest on K3's page: a refused write changes nothing; locked voxels are skipped through the layer map; the segments written over are listed; the move to a private layer is in the step; the count moves once per commit | L | internal |
| LW2 | GL-4 | `BrushStrategy.ts`, `setValue.ts`, `handleUseSegmentCenterIndex.ts`, `labelmapOverlap.ts`, `crossLayerErase.ts`, `LabelmapBaseTool.ts`, `BrushTool.ts` (the pre-mouse-down and the hover), the three scissors tools, a karma brush test | LW1; OHIF first: OH10 | The row on a locked segment's brush; `'noTarget'`; sequence 13. The two other brush messages of 5.x, `LabelmapBaseTool`'s (an unsupported render mode) and `getStrategyData`'s, stay `ERROR_EVENT`s, so OHIF's toast for each stays; one turned into a `'noTarget'` is shown by OH10's listener | L | behaviour: `'noTarget'` replaces the brush's `ERROR_EVENT`; a custom composition writes through the writer |
| LW3 | GL-5 (8.1: Paint Fill records a step); GL-6; R17 (Q7: `thresholdSegmentationByRange` deleted) | `PaintFillTool.ts`, karma `paintFillNext_test.js`; `thresholdVolumeByRange.ts`, `rectangleROIThresholdVolumeByRange.ts`, `thresholdSegmentationByRange.ts` (deleted, Q7), `utilities/segmentation/index.ts` | LW1 | The Paint Fill and threshold rows; a 512 × 512 × 300 `overwrite` threshold timed against SP2's target | L | `recordHistory` and boolean returns; `utilities.segmentation.thresholdSegmentationByRange` removed (Q7; it writes nothing or throws in 5.x, and the guide names `thresholdVolumeByRange`) |
| LW4 | GL-7 | `LabelmapBaseTool.ts` (the static fill), `LabelmapEditWithContour.ts`, karma `contourFillNext_test.js` | LW2, HS10, GT4 | The contour-fill half of the C10 row; `representationData.Contour` is never set | M | behaviour |
| LW5 | GL-8, as the gate, the boolean returns and the count (R57) | `removeSegment.ts`, `removeSegmentation.ts`, `clearSegmentValue.ts`, `moveSegmentToPrivateLabelmap.ts` | GT4, SG4 | The rows on removing a locked segment; sequence 23 | M | `removeSegment` and `removeSegmentation` return booleans |
| LW6 | GL-9; R14 | `updateSegmentations.ts`, the manager (`updateSegmentation`), `segmentIndex.ts`, `getActiveSegmentIndex.ts`, `SegmentationStateTypes.ts`, `normalizeSegmentationInput.ts`, `labelmapImageReferenceResolver.ts`, `logicalOperators.ts` (one line) | LW1, SG2 | The `setActiveSegmentIndex` row; the brush still paints a new index | M | `updateSegmentations` returns a boolean; `Segment.active` replaced by `Segmentation.activeSegmentIndex`. This breaks OHIF; OH11 closes it. |
| LW7 | GL-10 (8.1: jobs; 8.2: the change count); how a job notices that its segmentation changed is your decision (S9) | `labelmapModel/labelmapJobs.ts` and its spec, `segmentationChangeCount.ts`, `createLabelmapMemo.ts` (two lines), `removeSegment.ts` (one line) | LW1, LW5, HS2 | Sequences 115 and 453 (115 rests on core's `isGroupOpen` and `afterGroupEnds`, S18), and 134 as the model has it: with the recommended answer to S9, a job whose count has not moved also compares a fingerprint of what its segmentation holds, so an app's raw voxel write drops it | M | no |
| LW8 | GL-11 (C66); GL-12 (C76) | `li/utilities/interpolateLabelmap.ts` and its test; `ClickSegmentTool.ts`, `runFloodFillSegmentation.ts`, `commitSliceMasksToLabelmap.ts`, karma `adaptiveRegionNext_test.js` | LW7 | Sequences 78, 92, 93, 98, 98a, 107, 112 and 117; a large flood timed | L | `interpolate({ recordHistory })` resolves to a boolean |
| LW9 | GL-13 (Q5, settled 11 December: in 6.0) | `GrowCutBaseTool.ts`, a jest with a stub | LW7; OHIF first: OH10 | The grow-cut rows. With no active segmentation, `GrowCutBaseTool` fires `'noTarget'` and does not start (the proposal's reason for a segmentation tool with nothing to work on), where 5.x threw; ClickSegment, which extends it, does the same. In OHIF, a ClickSegment press with no segmentation still shows a toast (OH10's listener; checked at the next link move) | M | behaviour: ClickSegment and the grow-cut tools fire `'noTarget'` with no active segmentation |

### 5.13 Previews and the AI

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| PV1 | GL-14 | `stateManagement/segmentation/preview/{previewStore,previewCover,previewPlace}.ts` and their specs | K3, SP1, K8 (its table of the preview sequences) | Sequences 172, 189 and 190 | L | no |
| PV2 | GL-15 (8.1: Enter is one step) | `preview/acceptPreview.ts` and its spec, `stateManagement/segmentation/index.ts` | LW1, PV1 | Sequences 81, 126, 164, 187, 218, 225 and 226 | L | `segmentation.acceptPreview` |
| PV3 | GL-16 (C16, C25, C60, C62, C64, C78, C79, C85, C89); R20 (the minimal fix of INTE-16), R21, R59 | `BrushTool.ts`, `LabelmapBaseTool.ts`, `BrushStrategy.ts`, `compositions/{preview,erase}.ts` (Esc's reject no longer calls `undoIf`), `StrategyCallbacks.ts`, `LazyBrushEditController.ts`, `lazyBrushPreview.ts`, `rejectPreview.spec.ts`, the karma brush test; in the ai package, `ai/MarkerLabelmapTool.ts` (its `shouldResolvePreviewRequests` override calls the removed `hasPreviewData`, so the package would not compile) and the controller's write of `this.tool._previewData` (`ai/ONNXSegmentationController.ts`, line 1395 on the branch), which would throw once `previewData` is gone | LW2, PV2 | Sequences 81a, 85, 86, 88, 103 and 159 (restated by K7) | L | `segmentation.rejectPreview`, `hasPreview`; removed: `LabelmapBaseTool.previewData`, `hasPreviewData`, `shouldResolvePreviewRequests`, the brush's `i` and `e` keys; `BrushTool.interpolate`, `BrushStrategy`'s `interpolate` and `StrategyCallbacks.Interpolate` stay (Q7: an app's own brush composition with an interpolate step is still called) |
| PV4 | GL-17; its decided-voxel record, and the check in PV1's compose that reads it, are never cut (CP10, R83) | `preview/acceptStep.ts` | PV2, HS2, HS8, DY5 | Its own jest of the accept step's undo and redo, with an erase over an older preview step of another view that stays erased at Enter (sequence 146's erase variant); its 15 sequences are ported by MP1 | L | no |
| PV5 | GL-18, with one list (D4): Ctrl+Z reaches every preview step on the page, a marker change included, newest first, and the router orders them against the list (R87) | `preview/previewMoves.ts`, one registration in `t/init.ts` | PV3, HS2 | Its own jest of `getPreviewMove` and the redo rules; its 22 sequences are ported by MP2, with the values of version 34 | M | no |
| PV6 | GL-19 | `preview/previewPlaces.ts`, `t/init.ts` | PV2, IX8, IX1, DY3 | Its own jest of the leave and the settle; its 15 sequences are ported by MP3 | L | no |
| PV7 | GL-20; its synchronizer hold, of a view that a synchronizer moves along, is never cut (CP10, R83) | `preview/previewHold.ts`, the exported slice test | PV6 | Its own jest of the hold; its 12 sequences are ported by MP5 | M | the slice test that OHIF's segment-row click reads |
| PV8 | GL-21 | `labelmapWriter.ts`, `createLabelmapMemo.ts` (the restore), `previewStore.ts` | PV3, HS8 | Sequences 75, 84, 163, 167 and 169 (167 as version 34 restates it for one list) | L | no |
| PV9 | GL-22 (C69, C80) | `ai/ONNXSegmentationController.ts`, `ai/LabelmapSlicePropagationTool.ts`, an ai test with a fake session | PV5, PV6, PV8, IX1, PV12 | Sequences 53, 74 and 97 (53 and 74 as version 34 restates them); the Labelmap Assist rows | L | behaviour |
| PV10 | GL-23 (C68, C82, C91); its slim core, the marker mask as the mask of its place in the preview store, is never cut (CP4, R83) | `ai/ONNXSegmentationController.ts`, `ai/MarkerLabelmapTool.ts`, the tests | PV9 | The marker rows with a fake session; its 12 sequences are ported by MP6 | L | `MarkerLabelmapTool.clearMarkers` records one step |
| PV11 | GL-24 (C81) | `ai/ONNXSegmentationController.ts`, `ai/MarkerLabelmapTool.ts`, the tests | PV4, PV7, PV10 | The N rows with a fake session; its 9 sequences are ported by MP5 | M | behaviour |
| PV12 | GL-25 (C77, C87) | `islandRemoval.ts`, `ai/ONNXSegmentationController.ts` (`createLabelmap`), the tests | AN1, T2 | The hole-fill rows; sequence 155 | M | a new option of `IslandRemoval` |
| PV13 | GL-26 (C83) | `previewStore.ts`, `preview/segmentPreviewStep.ts`, `removeSegment.ts`, `removeSegmentation.ts` | LW5, PV4, PV8, HS9 | Its own jest of a delete with a preview; its 14 sequences are ported by MP4 | M | no |

**The ports of large features.** Nine features carry more model sequences than one session can port beside the feature: 400 to 900 lines of the model's checks each, and a karma or jest port is at least as long. Their sequences go into seven port packages (R82). A port package touches test files only, ports its sequences as tests of the merged feature (section 7.2), and can run beside any chain; a sequence that fails becomes a fix package of its feature. The feature package keeps its own jest of its rule.

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| MP1 | the 15 sequences of PV4 (GL-17) | new jest and karma files beside `preview/acceptStep.ts`'s spec and under `packages/tools/test/` | PV4 | Each sequence passes with the model's expected values, named with its check text | L | no |
| MP2 | the 22 sequences of PV5 (GL-18) | as MP1, beside `previewMoves.ts` | PV5 | As MP1 | L | no |
| MP3 | the 15 sequences of PV6 (GL-19) | as MP1, beside `previewPlaces.ts` | PV6 | As MP1 | L | no |
| MP4 | the 14 sequences of PV13 (GL-26) | as MP1, beside `segmentPreviewStep.ts` | PV13 | As MP1 | L | no |
| MP5 | the 12 sequences of PV7 (GL-20) and the 9 of PV11 (GL-24) | as MP1; the ai tests with a fake session | PV7, PV11 | As MP1 | L | no |
| MP6 | the 12 sequences of PV10 (GL-23) | the ai tests with a fake session | PV10 | As MP1 | M | no |
| MP7 | the 8 sequences of IX2 (INTE-3, INTE-4) and the 11 of IX10 (INTE-13, INTE-14) | karma files on T6's harness | IX2, IX10 | As MP1 | L | no |

### 5.14 Keys, mouse and view moves

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| IX1 | INTE-2 (8.1: nothing moves while a button is held); the `touchcancel` fix | `t/eventListeners/window/heldInput.ts`, `t/init.ts`, `mouseDownListener.ts`, `touchStartListener.ts`, the four dispatchers (one line each), `keyDown.ts` | T6 | T6's rows; sequences 46, 60, 76, 91, 98c, 119, 141 and 143 | L | behaviour |
| IX2 | INTE-3; INTE-4 without the brush (R59); R19 | the window module, `mouseDownListener.ts`, `touchStartListener.ts`, `getActiveToolForMouseEvent.ts`, `getActiveToolForTouchEvent.ts`, `getToolsWithActionsForMouseEvent.ts`; `keyDownListener.ts`, `keyDown.ts`, `getToolsWithActionsForKeyboardEvents.ts`, `EventTypes.ts`, `ToolAction.ts`; core's `attachFidelityIndicator.ts` and a core jest | IX1 | The C90 row; the key rows; its 8 sequences are ported by MP7 | L | five fields on the key event details; `ToolAction.repeat`; bindings that match their modifiers |
| IX3 | INTE-5 (8.1: snapping) | `planarSliceBasis.ts`, `PlanarViewport.ts` (`setViewState`), `CrosshairsTool.ts`, `TrackballRotateTool.ts`, 5 crosshairs karma files, core slice tests | T6 | Sequences 344, 380, 410 and 411; a slow crosshairs drag across a 5 mm series still moves | L | behaviour (§5.4 item 95) |
| IX4 | INTE-6; `holdDrawing` for the prompts of the arrow, KeyImage and Label tools | `t/stateManagement/drawings/`, `store/state.ts`, `cancelActiveManipulations.ts`, `mouseDownActivate.ts`, `mouseMove.ts`, `mouseDown.ts` (scissors), `touchStartActivate.ts`, `ArrowAnnotateTool.ts`, `KeyImageTool.ts`, `LabelTool.ts` | IX1, HS3 | Sequences 58, 110, 131, 232, 234, 281, 284, 340, 444 and 447 (110 and 444 as version 34 restates them: a drawing takes every Ctrl+Z and Ctrl+Y on the page, D4) | L | the drawings module; `store.state.isMultiPartToolActive` stays, and the three input handlers keep reading it (Q7) |
| IX5 | INTE-7 (C59) | `AnnotationTool.ts` (`abortDrawing`), `AngleTool.ts`, `CobbAngleTool.ts` | IX4, HS5 | Sequences 209, 210 and 420 to 422 | M | a protected `abortDrawing`; a Cobb angle is one step |
| IX6 | INTE-8 (C56, C84, C92); never cut (CP5, R83) | `SplineROITool.ts` | IX5, IX2, HS4, HS11 | Sequences 56 and 100. With 6 nodes, Ctrl+Z, OHIF's Undo button and a direct `DefaultHistoryMemo.undo()` each leave 5 nodes and drawing goes on from the 5th, as in 5.x; Ctrl+Y puts the 6th back | M | behaviour |
| IX7 | INTE-9 (C96) | `LivewireContourTool.ts`, `LiveWirePath.ts` | IX5, IX2, HS3, HS4 | Sequences 57, 59 and 346. The tool's own Escape acts only in the viewport of its contour (S19 (a), the answer taken, which you can still change) | M | behaviour |
| IX8 | INTE-10 | `c/utilities/viewMoveHook.ts` (internal), `BaseViewport.ts`, `PlanarViewport.ts`, `t/stateManagement/drawings/viewMoves.ts`, `t/init.ts`; it extends DP4's comparison to the slice | IX5, DP4, IX3 | Sequences 116, 144, 176, 233, 290, 301, 442 and 485 | L | an internal hook |
| IX9 | INTE-11 (C65, C70); R22 | `annotationState.ts` (one call), `AnnotationTool.ts` (the static memo), `heldInput.ts` | IX5, AN3 | Sequences 79, 90, 95, 99 (all its halves, now that IX1 and HS5 are in), 113, 114, 139 and 157 | M | behaviour |
| IX10 | INTE-13, INTE-14 | `store/SynchronizerManager/getViewportsMovedWith.ts`, `Synchronizer.ts`, the two creators, `playClip.ts`, the cine state, the window module, `WindowLevelTool.ts`, `PanTool.ts`, `ZoomTool.ts` | IX1, DY5 | Its own jest of a click's pause and the moved-with rule; its 11 sequences are ported by MP7 | M | behaviour: a click pauses a clip and fires `CLIP_STOPPED` |
| IX11 | INTE-15, with a `{ collectionId }` form (R18): Esc keeps the reach of the collections the pane edits, while Ctrl+Z and OHIF's Backspace take back a node of any drawing on the page (D4); INTE-12, as a reader option of CO5's index (R22) | `t/stateManagement/drawings/escape.ts`, `t/index.ts`, `collections/index.ts`, `contourSegmentIndex.ts` (the option) | IX5, LW7, PV3, CO5 | Sequences 98b, 140, 174, 175, 188, 206 to 208 and 452 | M | `collections.cancel({ viewportId })` or `({ collectionId })` |

### 5.15 Unload, copies, the write-path tables, the undo event

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| CL1 | the unload API (R53; no map owned it); ANNO-15 (8.1: save and restore); D7: `collections.remove(collectionId)` empties the page's undo list, as `removeAll` does | `t/stateManagement/collections/unload.ts`, `collections/index.ts`, `annotationStore.ts` (unload), the internal path of `removeSegmentation.ts`, `Events.ts`, `EventTypes.ts`, the store's docs page, a jest | AN5, SG1, GT1, HS3 | Sequences 16, 26, 49 and 505 (16 passes again with D7); a locked collection unloads; after `collections.remove('reader-b')`, `canUndo` says no, Ctrl+Z does nothing, reader A's Length stays, and new work is undone as before (505). What the removal leaves of the other readers' preview steps (S16 (a), the answer taken, which you can still change: they stay, and Ctrl+Z still reaches them) is checked with the preview store, by MP4's port of sequence 97c; at W28 preview strokes are still steps of the list, which the removal empties. The guide line: an app that replaces its 5.x unload loop (`removeAnnotation`, `removeSegmentation`, which keep the undo list) with `collections.remove` now empties all undo | M | `collections.remove`, `removeAll`, `getContents`, `getCollectionIds`; `COLLECTION_REMOVED` |
| CL2 | `segmentation.copySegment` (8.1; no map owned it) | `t/stateManagement/segmentation/copySegment.ts`, `segmentation/index.ts` | LW6, HS9, CO2, HS3 | Sequences 28 to 33; the copy promise rows | L | `segmentation.copySegment` |
| CL3 | ANNO-11 (8.1) | `stateManagement/annotation/copyAnnotations.ts`, the annotation index | AN5, GT4, HS3 | Sequences 27 and 50; the copy promise row | M | `annotation.state.copyAnnotations` |
| WP1 | the skeletons of GA-12 and GL-27 | `writeGateLabelmaps.jest.js`, `labelmapWriterSource.jest.js` (GT4 wrote the annotation skeleton) | GT4, LW1 | The skeletons run with the rows that exist, among them `addSegmentations` (a locked target collection) and `addRepresentationData` (a replaced source with a locked segment). From here on, each package that changes a write path adds its row. | S | no |
| WP2 | GA-12 and GL-27, closed, with the `'view'` column | the three table files | GT6, GT7, GT8, CU1, CU2, LW2, LW3, LW4, LW8, LW9, HS11, CL2, CL3, PV8, DP10, DY10 | Promise rows 1 to 5; the source test of the writer with a reason for each allowed file | L | no |
| UT1 | the agreed row on `UNDO_STATE_CHANGED`, as one test (HS3 and GT5 wire the lock triggers, and core fires it for a direct push, undo or redo, R1); sequence 504 (D5) | a new tools jest or karma file | HS3, GT5, IX1, IX4, IX6, IX10, PV5, PV6, DP4, GT1, HS12 | Each trigger of the row fires the event once: a push, an undo or a redo, direct ones included; a preview step made, taken back, put back, accepted or dropped; a drawing started or ended, and its nodes; a settle; a lock or an unlock, with or without `recordHistory`. A viewport's record is no trigger any more (D4). Sequence 504: `collections` has none of the seven undo calls; an app's own step pushed on `DefaultHistoryMemo` is held under its read's lock; a direct redo held under an app's lock fires one refusal, on a drag's redo of a Length that is there, as version 36 restates it (a lock call on a Length that Ctrl+Z took back holds no step, under either answer to S31; R84); `canUndo` answers through the hook during a spline, with only a preview stroke, and while a button is held; OHIF's Undo button turns off at an app's lock with no `recordHistory`. Sequence 507, a spline locked while it is drawn, undone and redone through, as `undo-model-v36` has it (with HS12, IX4 and IX6) | M | no |

### 5.16 Docs and release

Each package writes the guide rows, API-map rows and codemod steps of its own names (the done rule, section 6.6). These four write only what is left.

| Id | Holds | Owns | Needs | Verified by | Size | Public API |
|---|---|---|---|---|---|---|
| DC1 | TEST-14 | `v6-ohif-codemod-dry-run.md`; the families' fixtures | K5, AN2, AN3, AN5, SG1, SG3, CO5 | The measure's own checks: no syntax error made, no wrong rewrite, no new type error away from a reported site. Each miss becomes a fixture of its family. | S | no |
| DC2 | TEST-13; DISP-21's concept page | the concept pages under `concepts/cornerstone-tools/`: collections and the gate, display and scope | GT8, DP12, CL1 | The docs build; every name used is in the export list | M | no |
| DC3 | ANNO-16, CONT-16, GL-28, INTE-20, SEGM-24's guide rows, and the §5.4 items no package wrote | `migration-guides/6x/*`, the tools concept pages, `check-api-map.mjs` | SG18, PV11, IX11, DP14, K8, DY10, the five packages that came back on 11 December (AN7, AN8, DY6, DY11, CO10), HS12 (the lock step and its guide lines), and the rest | `check-api-map.mjs`; each of the 99 items of §5.4 has one guide entry, written as "5.x: … 6.0: …"; an item that a cut leaves says "unchanged in 6.0, as in 5.x" (item 83, and the per-grid part of 39: one conversion, on the grid of the first viewport that asks) | L | no |
| DC4 | TEST-15 | the 6x pages; the list in `removedNames.jest.js` | DC3, DC2, WP2, OH32, MP1 to MP7 | The whole check and the OHIF check on both final heads: green, or every red named against `BASE.md`; the PR texts drafted with `OHIF_REF:` and not pushed | M | no |

### 5.17 OHIF

The "Link" column names the move that holds the package's library needs (section 8.1). All OHIF packages run in the one OHIF lane.

| Id | Holds (§5.5 step) | Owns | Needs | Verified by | Size | OHIF API |
|---|---|---|---|---|---|---|
| OH1 | OS-1; part of TEST-12 | new `cs/**/*.pins.test.ts`; Playwright `SEGOpenDropsPreview.spec.ts` and `LayoutChangeKeepsHiddenSegment.spec.ts` (as `fixme`) | K1, K2; L0 | The pins pass on today's code. Its pin of §8.3 step 12 ("the loader picks one display set per frame of reference") is restated: the pick feeds OHIF's record and the tracked series, and no `volumeId` is written; OH35 flips it | M | no |
| OH2 | OM-1; part of TEST-12; the OHIF half of SP3's question | `IMS.test.ts`, `callInputDialog.test.tsx`; extended `MeasurementService.test.js`, `hydrateStructuredReport.test.ts`, `CornerstoneViewportService.test.ts`, `onModeEnterExit.test.ts`, `CinePlayer.test.ts` | K1, K2; L0 | As OH1. The unload of 10,000 measurements through OHIF's `MEASUREMENT_REMOVED` listeners is timed into `BASE.md`; above 1 s, the fix of `useMeasurementTracking` goes into OH14. | M | no |
| OH3 | OS-2, OS-3 (steps 6, 10, 17) | `SS` (the two builders, `addOrUpdateSegmentation`, `getLabelmapVolume`), `drt/loadRTStruct.js`, `segmentationExportUtils.ts`, `setUpSegmentationEventHandlers.ts`, `cmd` (the CSV report), `dseg/commandsModule.ts` (the export fallback), `tmtv/commandsModule.ts` (the threshold's volume) | OH1; L0 | The RT hydration specs; the exports read the primary layer | S | `addOrUpdateSegmentation` rejects a refused add |
| OH4 | OM-2 (C42, C43, C44; HIST-13's dialog half) | `callInputDialog.tsx`, `promptLabelAnnotation.js`, `cmd` (1912-1951), `CalibrationLineTool.ts`, `IMS` (376-422, 441-447), `TrackedMeasurementsContext.tsx:154`; a row of `v6-open-issues.md` for MicroscopyPanel | OH2; L1 | The dialog jest; Playwright `MeasurementPanel` and `ArrowAnnotate` | M | the two dialog helpers resolve `undefined` on close |
| OH5 | OM-3, OM-4 (steps 1, 3, 14); OHIF first for AN6 | `getFilteredCornerstoneToolState.ts` and its test, `tmtv/commandsModule.ts` (313-331), `hydrateStructuredReport.ts:218` and its test; `cornerstone-dicom-sr/src/utils/addSRAnnotation.ts` (the `isLocked` of a record literal typed `Types.Annotation`) | OH2; L1 | `getAnnotationManager` is left only in `IMS`; the SR specs; the tsc error set of `addSRAnnotation.ts` is unchanged when AN6 reaches the link | S | no |
| OH6 | OM-5 (= INTE-18), OM-6 (= INTE-19) | `CinePlayer.tsx`, `initCineService.ts` or `CineService.ts`, `PanelGenerateImage.tsx`; `CornerstoneCacheService.ts`, `CVS` (940-960, 1610-1680), `OHIFCornerstoneViewport.tsx` (259-267) | OH2; L1 | The C95 and C93 pins flip (sequence 480 needs the library's click pause and is OH31's) | S | no |
| OH34 | SR pins first, then one add per display item, and a point with no image drawn (OSP-1 and OSP-2 of the SR map; Q9) | `sr/getSopClassHandlerModule.ts` (197-283, 291-399) and its test; `sr/utils/addSRAnnotation.ts` (95-142); `sr/components/OHIFCornerstoneSRMeasurementViewport.tsx` (178-203); `sr/tools/DICOMSRDisplayTool.ts` (`renderPoint`, 222-273); `sr/index.tsx` (mode exit); new `sr/**/*.pins.test.ts`, `pm/**/*.pins.test.ts` and a jest config for `pm/`; new `tests/SROpenInOrdinaryPane.spec.ts` (as `fixme`) | K1, K2, OH2; L1. OHIF first for AN3 (L3) and DP10 (L5) | Jest pins of today, written first, each named with the package that turns it into the 6.0 assertion (section 7.1): the open's record, the stored copy dashed by its collection and not beaten by a tool group style, reopen after Yes, two loads at once, a load after Untrack, a report opened again after a reset, the 3D point's metadata, the PMAP route, mount, loading text and notice; green pins: the arrows (2D by image, 3D no move), No's ignore list, Enter and an outside click, text SRs, window/level on the left button of the SR pane. The fix: `_load` keeps one promise per display set while it runs; one `DISPLAY_SETS_ADDED` subscription per display set, dropped at mode exit; a display item's UID is `${instance.SOPInstanceUID}.${TrackingUniqueIdentifier}`; inside `addSRAnnotation`, after `measurement.viewReference` is set, only the add of a UID already stored is skipped, and `_checkIfCanAddMeasurementsToDisplaySet` still fills every field of the measurement; the SR pane's two load effects become one; `renderPoint` draws a point with no image with its arrow tail a fixed distance away on the canvas. Two loads give 2 items for 2 measurements (4 today, run); in simplified mode with prompts, SR1 loaded, SR2 opened, SR1 opened again: measurement 0's series shows, and Yes loads with image ids; a 3D point's item on a stack image draws an arrow and throws nothing (today it throws); `SRHydration`, `ScoordRectangle`, `SRHydrationThenReload`; the rows of the table below that name OH34 | M | no |
| OH7 | OM-7, the service half | `MeasurementService.ts` and its test | OH2; L2. It uses only an OHIF name. | The service with a question that refuses; `source.remove` asks nothing | M | `MeasurementService.setCanChange` |
| OH19 | OS-9 without the removal of the hydrateseg entries (R74); the mode-entry `display.setDefaults({ collections: { default: 'edit' } })` of OS-8 | the protocol types (`HangingProtocol.ts`, `Viewport.ts`), new `cs/utils/applyProtocolDisplay.ts` registered in `cs/init.tsx` (on `PROTOCOL_CHANGED` and `PROTOCOL_RESTORED`), the `ptCT` and `default4D` protocols, `SS.onModeEnter` | L2 (DP3, DP6, DP7, DP9, DP13) | Sequences 470 to 475 through OHIF's protocols; `TMTVAlignment`, `TMTVCameraSyncPosition`; an OHIF jest of the `default4D` protocol's display (its scope with `dimensionGroup`). The 4D mode by hand is the orchestrator's step at M2's gate (S7). | M | `Protocol.display`, `ViewportOptions.display` |
| OH35 | 3D points placed by scope (OSP-3; your idea at Q8; §5.5 step 12 restated): the loader's no-image branch writes the SR's frame of reference, a plane restriction from all the point's points (`updatePlaneRestriction`), the focal point and OHIF's own key `displaySetInstanceUID`, and no `volumeId`, `viewPlaneNormal` or `viewUp`; `getReferencedDisplaySet` stays the one chooser and feeds the returned series and OHIF's key; `getSOPInstanceAttributes` reads the key before its cache-order fallback; the display item of a 3D measurement takes the restriction from all its points | `HSR` (141-169, 343-421) and its 6.0 test (flipped: the point names no volume and keeps its frame of reference, focal point, restriction and OHIF's key); `addSRAnnotation.ts` (84-90); `cs/utils/measurementServiceMappings/utils/getSOPInstanceAttributes.js`; `tests/Scoord3dProbe.spec.ts` keeps its expected values (only its jump picture is re-baselined, S6); new `tests/SR3DPointAcrossSeries.spec.ts` | OH5 (the same file, line 218), OH34; L1, before L2 | OH34's three point pins flip. Before DP10: a point is drawn in MPR of any series of its frame of reference, and the jump from a pane drawn from images lands on the nearest image. From L5's first move, with EF3 on the link: `Scoord3dProbe` (both tests) and `SRHydrationArrowNavigation` (both tests) pass with master's values: the first point reads `(151, 173, 5) 291` and the second `(166, 197, 7) 291`, in the pane drawn from its images and in the MPR panes, as on OHIF master with Cornerstone 5.18.3 (run on 11 December), since EF3 reads the index of a point that names no image as 5.x's volume counts it (S27, settled by that run); M107 leaves `BASE.md`. The jump picture is listed for S6: 6.0 lands on the nearest image (instance 14, 1.69 mm from the point), where 5.x remounts the pane as a volume and shows the plane through the point. On master the first point's row also gains a second line, `S: 3`, after the jump (run; the spec does not check it): OH35 compares 6.0's row with it and names any difference in its report. A Length drawn on an MPR view names no image, so the SR stores it as two 3D points: one test saves such a Length in an SR, loads it and pins where it is drawn, and a fault it shows goes to you (S25, settled: nothing new is designed for it). A loaded point keeps the Probe's look, a circle with its pixel position and value (S26, settled). If it runs long past L2, the M2 head names a gap (section 8.2); the rows of the table below that name OH35 | M | no: a loaded point's metadata names no volume |
| OH22 | OM-13, the measurement half (step 20); a row click while the only pane shows an SR, or a SEG before Yes, as in 5.x (S29) | `CVS` (664-900) and its test; `cmd` (253-320) | OH19, OH35, EF3; L5, second move (DP9, DP13, DP10): until DP10, a pane drawn from its images can answer `shown` for a measurement it does not draw (section 3) | The jump pin; `JumpToMeasurementMPR`. With OH35 and EF3, the three SR specs of M107 (`Scoord3dProbe`'s first test and `SRHydrationArrowNavigation` twice) pass with master's values (S27) and leave the base's named failures (Q8); OH22 verifies them with its jump. S29, settled by your "No regression from 5 which means no for sr": when the only pane on screen shows an SR, or a SEG before Yes, a row click keeps the SR or the SEG in that pane and moves the pane to the measurement's image, as 5.x moves its SR viewport and its SEG viewport. The SR design's fallback, which put the measurement's series into that pane in place of the SR or the SEG, is dropped; the design's text on it is rewritten for OH22's brief before W44. Jump pins in a 1x1 layout: with an SR pane, and with a SEG pane before Yes, a row click leaves the SR or the SEG in the pane and shows the measurement's image | M | `findNavigationCompatibleViewportId` takes the UID |
| OH9 | OM-9 (step 2); the accept of interpolated contours by viewport; R76, the 4D statistics mapping; R91, a create step for each loaded SR measurement, as in 5.x | `IMS` (474-541, the `isLocked` of the record at 510 included) and its test; `cs/utils/setUpAnnotationEventHandlers.ts:9` (`{ viewportId: evt.detail.viewportId }`); the measurement mappings (they report the statistics key of the item's own dimension group) | OH5; L3 (AN3, AN4, AN5, DY4); it closes the store's break and DY4's | The SR specs; one `MEASUREMENT_ADDED` per loaded measurement; interpolated contours are accepted; a 4D Length viewed at two dimension groups shows one row. Its `RAW_MEASUREMENT_ADDED` listener keeps today's create step for each loaded measurement, unless `panelMeasurement.disableEditing` is set (R91): a Length drawn in one pane, a report of three measurements loaded with Yes in another, then Ctrl+Z removes the third loaded measurement and Ctrl+Y brings it back, as in 5.x; under `disableEditing` the load records no step, a difference from 5.x that `cut-decisions.md` kept on the evening with the SR design's question 4 (settled by R83, not asked); its working rule of the night says a difference the SR design names is not accepted unless you say so, so K7 tries 5.x's behaviour there in W1, with S28's case, and OH9 builds what K7 reports, or, if it cannot match 5.x, what you answer by W24 (R91) | M | no |
| OH12 | OM-11, part a: the undo commands stay `DefaultHistoryMemo.undo()` and `redo()`, as in 5.x (D5); the hook reads `DefaultHistoryMemo.canUndo` and `canRedo` on `UNDO_STATE_CHANGED`, with the old triggers kept until OH31; a delete step only on `true`; the tracking step and OHIF's groups on `DefaultHistoryMemo`, as in 5.x, each group ended in a `finally`; `triggerCreateAnnotationMemo` names a pane (D8; R88, by R83) | `cmd` (2008-2013, 2376-2400), `useUndoRedoState.ts`, `IMS` | OH4, OH9; L3 (HS3, HS5, HS6, GT4, AN5) | `UndoRedoMeasurements` (7 tests). Sequence 506's panel case through OHIF: a Length deleted in the measurement panel, then Ctrl+Z, brings the active pane back to it; with a prior of another frame of reference active, the first pane of the measurement's frame of reference moves, as in 5.x; with no pane of that frame of reference, the step is recorded and moves no view | S | `triggerCreateAnnotationMemo` keeps its `FrameOfReferenceUID` and names the active pane's element when that pane is planar and shows the measurement's frame of reference, else the first planar pane that does (R88) |
| OH14 | OM-14 (step 8: mode exit) | `cs/index.tsx` (180-212), `IMS` (the listeners) | OH9; L4 (CL1) | The mode-exit pin; five entries and exits leave no listener; OH2's unload time met, or `useMeasurementTracking` fixed here | S | no |
| OH33 | The user's lock in OHIF as an undo step (D6; R89; no map owned it), with OHIF's write-back of a measurement's lock fixed (rule 14 of R84; sequence 514). The segment lock icon (`toggleSegmentLockCommand`, then `SS.toggleSegmentLocked`, which passes `recordHistory` down through `_setSegmentLockedStatus`) and the measurement Lock (`toggleLockMeasurement`) pass `recordHistory` (D6 and your "yes lock is a action", which settle S12). OHIF's record of a measurement follows `ANNOTATION_LOCK_CHANGE`: for each UID added or removed it sets `isLocked` with `notYetUpdatedAtSource: false`, so nothing stale is written back. The `MEASUREMENT_UPDATED` write-back (`IMS:455`), which runs after every update (the Lock, the eye, a rename, a recolour), calls `setAnnotationLocked` only when OHIF's `isLocked` differs from the library's `isAnnotationLocked(uid)`, and then with `recordHistory`: with the record following the library's lock, only the Lock makes them differ, so the Lock is a step and the eye, a rename and a recolour call no lock. Stock OHIF calls it with no `recordHistory` after every update, and under HS12's rule that every lock call of code ends the list's older lock steps on that lock, each eye click would take the user's lock over and end the user's lock steps on it (514's last two checks). Both halves land in one commit, and OH33 is the first OHIF package on the first link that holds HS12 (section 4.1). Nothing else passes `recordHistory`: the SEG and SR loads, `setSegmentLocked`, `addSegment`'s `isLocked`, every restore | `cmd` (`toggleLockMeasurement`, `toggleSegmentLockCommand`), `SS` (`toggleSegmentLocked`, `_setSegmentLockedStatus`), `IMS` (the lock line of the write-back at 455, and a listener on `ANNOTATION_LOCK_CHANGE`), their tests | L4, second move (HS12) | Tests written first, from the model's sequences 495 and 496 told in OHIF: a Length, a Liver stroke, then a lock from the segment row's icon, and three Ctrl+Z take back the lock, the stroke and the Length in order; the same with the measurement's Lock. Sequence 514 as OHIF jest: a Length drawn and dragged, its Lock (a step), two clicks on its eye and a rename (refused, since OHIF asks `canChange` first): no lock call, nothing refused or warned; then Ctrl+Z walks back the lock, the drag and the Length with nothing held; after Ctrl+Z unlocked it, a rename and a click on its eye do not lock it again; Ctrl+Y goes forward to the list's lock, and an eye click then calls no lock. 514's last two checks, which run stock OHIF's write-back to show why the fix is needed, are ported as a test that the eye's write-back makes no lock call. A SEG loaded with `disableEditing` locks its segments and records no step | S | no |
| OH10 | OM-10 and OS-5 (one `canChange` prop); OM-7's registration; OM-8 (the kind reader, `CalibrationLineTool`'s kind, three flags dropped; R75); R51; OHIF first for LW2 and LW9: a `CHANGE_REFUSED` listener that shows every `'noTarget'`, whichever tool fired it, with the brush's message of 5.x (R81) (steps 8, 13, 22) | `DataRow.tsx`, `MeasurementTable.tsx`, `SegmentationSegments.tsx`, `useMeasurements.ts`, `useViewportSegmentations.ts`, `cmd` (699-724, 865-904), `CornerstoneViewportDownloadForm.tsx` (251-258), `CalibrationLineTool.ts`, `initCornerstoneTools.js`, `PanelSegmentation.tsx`, `IMS` (registration), `cs/init.tsx` (the listener, beside the `ERROR_EVENT` one), the data-row docs page | OH7; L4 (GT5, AN1) | The locked-row pins; `LabelMapSegLocking`, `ContourSegLocking`; sequence 492; a brush press with no segmentation shows the toast of 5.x once; a `'noTarget'` from any tool, ClickSegment's among them, shows one toast | M | `DataRow.canChange`; `CalibrationLineTool.annotationKind` |
| OH8 | OS-4 without the `collectionId` of a SEG or RTSTRUCT (OH25 sets it, with the pane maps) and without the active index: the flat input, colours in `segments`, no `addColorLUT`, colours in the exports (steps 7, 18); OHIF first for SG7: the service's representation reads `active` from `getActiveSegmentation(viewportId)`, and the service forwards the `viewportId` of `SEGMENTATION_MODIFIED` (`SS:2110-2118`), which `setUpSelectedSegmentationsForViewportHandler` reads | `SS`, `assembleSegmentationDataForSEG.ts`, `dseg/commandsModule.ts`, `cmd` (the two colour commands), `createSegmentationForViewport.ts`, the inputs of `tmtv` and `dyn`, `updateSegmentationsChartDisplaySet.ts` | OH3; L4 (SG1, SG3); it closes their break | OHIF jest and the build green again; the colour specs; SEG save; picking a contour tool keeps the selected segmentation | L | `setSegmentColor` and `getSegmentColor` lose `viewportId`; OHIF's `SEGMENTATION_MODIFIED` carries `viewportId` |
| OH11 | OS-17 (step 5, made required by R31); CONT-17's third part: the RT builder passes the referenced display set's image ids as the segmentation's `referencedImageIds`; OS-4's active segment index | `drt/loadRTStruct.js`, `SS` (the RT builder, `getActiveSegment`, `createSegmentIndexMemo`), the five inputs that pass `active`, `cs/utils/generateSegmentationCSVReport.ts`, `dseg/components/LogicalContourOperationsOptions.tsx`, `platform/ui-next/src/components/SegmentationTable/SegmentationSegments.tsx` | OH8; L4, third move (CO2, CO6, LW6); it closes LW6's break | Each contour that the RTSTRUCT ties to an image carries its image id; the segmentation carries the referenced images as `referencedImageIds`; the active index is read from the segmentation in all five readers: the CSV's Active row, the logical operations' segment A and the panel's scroll among them | M | no |
| OH17 | OS-6 (step 7: the readers) | `SS` (the readers), the 10 caller files | OH8; L5 (DP8, SG8, SG9) | The panel hook jest; the segmentation panel specs | L | two readers replace three (`getPanelSegmentations`, `getDrawnSegmentations`; names by OHIF's own review) |
| OH18 | OS-7 without the event forwarding, which OH8 did: the eye and the active segmentation pick | `SS`, `cmd` (1774-1805), `segmentationHandlers.ts` | OH17; L5 (SG7, DP4) | The eye promise row | M | the toggles lose `type` |
| OH20 | OS-8, the rest (the adds, the page list, the mount; the synchronizer goes); OS-9's removal of the hydrateseg entries from the 13 protocol files; OM-13's contour half | `SS`, `CVS` (the overlay add and the mount), the four callers, `SyncGroupService.ts`, `cs/utils/pageReads.ts`, the 13 protocol files, `SS` (2157-2190); the RT viewport's remove with no segmentation id (`drt/viewports/OHIFCornerstoneRTViewport.tsx:172`), which the eye of this package cannot serve | OH18, OH19; L5, second move (SG9, SG10, SG6, DP10, CO9) | The hydrateseg row holds with no synchronizer; `ManuallyDrawnSegmentation`, `SEGHydrationThenMPR`, `SegAcrossViewportTypes`, `SEGHydrationFrom3DFourUp`, `TMTVRendering`, `DataOverlayMenu`; the labelmap mounts counted in OHIF's MPR with three SEGs. Every 3D pane gets `representation: Surface` at mount, a step that is required, not optional (S10): with it a SEG and a Labelmap show their surface in every 3D layout, as in 5.x, and an RTSTRUCT becomes visible in "3D only", "3D main" and "3D primary", where 5.x and the branch show nothing of it (the check of 11 December); without it no SEG, Labelmap or RTSTRUCT would be drawn in any 3D pane | L | `addSegmentationRepresentation` and the `hydrateseg` sync group type removed |
| OH21 | OM-12 (steps 21, 13) | `getIsVisible.ts`, `IMS` (456-458; OH33 changed the lock line at 455), `CustomSegmentStatisticsHeader.tsx`, `SRPointTool.ts`, `ContextMenuController.tsx` | OH22; L5, third move (DP12); it closes DP12's break | No `isAnnotationVisible` left in OHIF; the context menu specs | S | no |
| OH24 | OS-10 (C97) | `SS` (`getPresentation`); `CVS` (store, restore, clear); the presentation store; `getViewportPresentations.ts`; `Presentation.ts`; `OHIFCornerstoneViewport.tsx` (one line); `updateStoredSegmentationPresentation` (`cmd` 590-629), which calls two of the store methods this package deletes, goes with its calls (`cmd` 378, the unhydrate branch of `removeDisplaySetLayer` in `extensions/default/src/commandsModule.ts`, `setUpSegmentationEventHandlers.ts:80`, `drt/getCommandsModule.ts:20`); the SEG viewport (`dseg/viewports/OHIFCornerstoneSEGViewport.tsx`: its three clears at 136, 217 and 231, and its call at 210) | OH20; L5, second move (SG10) | The C97 pins; sequence 485; Remove from Viewport and a delete still set `isHydrated = false`, as in 5.x; the SEG viewport mounts with no removed call | L | the store loses three methods; `clearSegmentationRepresentations` and `updateStoredSegmentationPresentation` removed |
| OH25 | OS-11 (the pane maps and the Yes); OS-4's `collectionId` of a SEG or RTSTRUCT, set with the pane maps (R56 retired: nothing waits for OHIF's undo); its module takes one more rule later, the SR's, which OH36 writes | `cs/utils/segmentationPaneMaps.ts`, `cmd` (355-427, 2252), `cs/init.tsx`, the `SS` builders, `hydrationUtils.ts` (deleted) | OH24; L5, second move (GT5, DP3) | The Yes half of sequence 291; the map promise row; the SEG specs marked `fixme` at L5 pass again (section 8.2) | L | `loadSegmentationDisplaySetsForViewport` loses an argument |
| OH23 | OS-14 (C98). A note for its brief, not decided: OHIF hides measurements in a downloaded image by disabling every tool whose class has `isAnnotation !== false` (`CornerstoneViewportDownloadForm.tsx:249-258`), and keeps RT contours only through `PlanarFreehandContourSegmentationTool.isAnnotation = false` (`initCornerstoneTools.js:62`); hiding measurements through `display` instead would stop contours depending on a tool's mode | `CornerstoneViewportDownloadForm.tsx`, `removeViewportSegmentationRepresentations.ts` (deleted), `setUpAnnotationEventHandlers.ts` | OH20; L5, second move (DP4) | The C98 pin | S | no |
| OH26 | OM-15 (step 4, which brings 13 and 22); R52; the end of a reading of the SR design (its 2.6, by R83), with Ctrl+Z after it as in 5.x (S28); R90 | `hydrateStructuredReport.ts` (235-250), `TrackedMeasurementsContext.tsx` (170-184, and the clear and discard actions), `PanelStudyBrowserTracking.tsx` (Untrack Series), the memo lines of the clear and remove listeners in `IMS`, `cmd`'s two group commands (R90) | OH20, OH14, OH9, HS12; L5, second move (GT5, CL1, HS12) | The C45 pin; sequences 5, 9, 16 and 23 as OHIF tests, and the sequence K7 writes for S28. Before OHIF's tracking removals and OHIF's clear, OHIF unlocks the reads it locked, and locks again a read that still holds items; the reset of the SR's flags stays as in 5.x, and "leave an SR alone while its collection holds items" goes; the loader unlocks its read before it adds, and its page-list add uses OH20's helper. S28, which follows from your answer to S29, "No regression from 5 which means no for sr", as `cut-decisions.md` records it (not asked): every removed measurement gets its step, a locked report's too, so Ctrl+Z after Untrack All or a Save brings back the user's own measurements and the report's, the report's still locked, as 5.x does. How OHIF records the unlock and the lock again so that this undo is not held is worked out by K7 on the model first (section 5.1; `cut-decisions.md` suggests both with `recordHistory` inside OHIF's group, since this lock and this step are OHIF's own), and OH26 builds what K7 reports; a case that cannot match 5.x goes to you before OH26 starts. The SR design's answer, no step for a locked report's measurements, is dropped. Pins: under `disableEditing`, Save then Yes shows the saved Length; in simplified mode with prompts and `disableEditing`, a second report removes the first one's measurements, and the next Save writes one report; Untrack All removes a locked report's measurements and rows; after Untrack All the report loads again in simplified mode, and in standard mode its badge shows again; after Untrack Series of one of two series the other series' measurements stay locked and the report loads again; after Untrack All, the report loaded again, then Ctrl+Z, the undo is not held; under `disableEditing`, Untrack All, then Ctrl+Z brings back the report's measurements, still locked, and the user's own, with no press held, and the same after a Save. R90: a Length the user locked from its row, then a Save: the Length is removed with the others, one Ctrl+Z brings it back locked, and the saved report loaded again shows it once, as in 5.x. The rows of the table below that name OH26 | M | no |
| OH36 | A measurement SR opens in an ordinary pane (Q9, first half; OSP-4 to OSP-7 of the SR map, as the SR design changed them by R83 and Q7). The open of the design's 2.2: today's mount of measurement 0's series, a pane drawn from its images, in `SRToolGroup`; two collections for each SR, the stored copy (its id `srDisplaySet.instance.SOPInstanceUID`, dashed by `annotation.config.style.setCollectionStyles(storedId, { lineDash: '4,4' })`, shown only in a pane whose first display set is that SR) and the read (OH26); the SR rule in OH25's pane-map module: a pane whose first display set is a measurement SR names that SR's stored copy and every collection the page lists, all as `'view'`; `DICOMSRDisplayTool`'s two changes (no tool group style spread after `getStyle`, no filter by `dicomSRModule`'s pane list, which stays for the green mark only); `SRToolGroup`'s dashed style out of `sr/init.ts`. Esc first: `OHIFCornerstoneViewport`, in its clean-up and before it releases the element, does Esc for its pane when the pane's new first display set is an SR, a SEG, an RTSTRUCT or a PMAP, with today's `rejectPreview` and `cancelActiveManipulations` on the pane's own element until OH29, then with OHIF's Esc and the pane's viewport id. What stays, by R83 and Q7: `DICOMSRDisplayTool`, `SRPointTool`, `SRToolGroup` with its key, the `dicom-sr` module as the switch for text SRs, `createReferencedImageDisplaySet` and `srProtocol`. OHIF's migration page | `sr/components/OHIFCornerstoneSRMeasurementViewport.tsx`, `sr/utils/addSRAnnotation.ts`, `sr/getSopClassHandlerModule.ts` (the style call), `sr/tools/DICOMSRDisplayTool.ts`, `sr/init.ts`; OH25's `cs/utils/segmentationPaneMaps.ts`; `cs/Viewport/OHIFCornerstoneViewport.tsx` (the clean-up); the docs page | OH25, OH26, OH34, OH35; L5, third move (AN7 since L3, DP7 and DP13 since L2, DP10 since L5's first move) | OH34's open, style and reopen pins flip; `SROpenInOrdinaryPane` turns on; `ScoordRectangle` keeps `4,4`; with Length picked, a left drag in the SR pane changes the window and the Length button is off, as in 5.x; a SEG loaded with Yes, then the SR opened on its series: the SEG shows under the dashed shapes and the panel lists it; a preview stroke and a spline in progress in a pane, then an SR opened there: both dropped, with no step; `SRHydration`, `ScoordRectangle` and `Scoord3dProbe` pictures re-baselined only where they change, each listed (S6); with only the SR pane open, a row click keeps the SR in the pane and moves the pane to the measurement's image, as 5.x moves its SR viewport (S29, with OH22's jump); the rows of the table below that name OH36 | M | no |
| OH13 | OM-16 (= HIST-14; step 9's segment steps); no add step for a segment that OHIF adds locked (R89) | `SS` (960-1123) and its test | OH12; L6 (HS9, LW5, SG2) | Sequence 37 through OHIF; OHIF's segment-step rows; `UndoRedoSegmentation`; a segment added with `isLocked: true` records no add step, since that step would sit under an app's lock and stop the page's undo there, where 5.x records none (R83) | M | `removeSegment` returns a boolean; `addSegment` records a step, except for a segment added locked |
| OH15 | OS-15 without its toast (step 19: the panel) | `cmd` (the contour commands 2462-2610; interpolate 529-535), `PanelSegmentation.tsx` (the copy button) | L6, second move (CU1, CU2, CL2, LW8, HS11) | The copy pin; sequence 63 through OHIF; the contour specs | M | no |
| OH16 | OS-16 (steps 18, 19: TMTV, the segment bidirectional, the ultrasound deletes) | `tmtv/commandsModule.ts`, `cmd` (451-528), `usAnnotation/getCommandsModule.ts` | L6, second move (GT8, LW3, GT7, HS11) | The TMTV specs; Start, End, then one Ctrl+Z | M | no |
| OH27 | OS-12 (M108); the SEG map's "PMAP keeps its viewport" goes (OH37) | deleted: the SEG and RT viewport components. Kept by R83 and Q7: the module names `dicom-seg` and `dicom-rt`, with the ordinary viewport as their component (the one exception to the ground rule "no aliases", section 6.6: a module name a site's mode may list stays as an entry that renders the ordinary viewport), the SEG and RT panes' tool groups and `cornerstone.overlayViewportTools`, since 5.x puts window/level on the left button there. Changed: `OHIFCornerstoneViewport.tsx` (the open, written so that OH37's PMAP case can join), `CVS._setVolumeViewport`, 4 modes, 2 docs pages | OH24, OH25, SP5; L7 (IX11) | Sequence 445, as version 34 restates it (Ctrl+Z in the SEG's pane undoes the newest step of the page, D4); the open half of sequence 291 (OH30 owns it); the 20 hydration specs re-baselined with each picture listed (S6); the 3D four-up after a SEG. In longitudinal and usAnnotation its SEG open changes the pane's component, and OH36's clean-up does its Esc there; OH36 lands first (W46), and if it runs late, OH27 brings the clean-up itself. A site's mode that lists `dicom-seg` or `dicom-rt` still opens a study | L | none removed |
| OH28 | OS-13; R48. Its removal half for SEG and RTSTRUCT reads is never cut (CP9, R83): Remove from Viewport (the unhydrate branch of `removeDisplaySetLayer`, `extensions/default/src/commandsModule.ts:203-210`) and the `SEGMENTATION_REMOVED` handler (`setUpSegmentationEventHandlers.ts:78-83`) take the read off the page list with the remove of OH20's `pageReads` helper | `cmd` (1891-1900), `extensions/default/src/commandsModule.ts`, `setUpSegmentationEventHandlers.ts`, `drt/getCommandsModule.ts`, the toolbars, `CVS` (the overlay paths) | OH27; L7, second move (IX11) | The removal specs; `SEGHydrationDeleteAndReload`; a new spec: Yes, MPR, Remove from Viewport, then 1x1, and no pane shows the SEG, as in 5.x | M | the `unhydrate` option of `removeDisplaySetLayer` and the dead command `hydrateRTSDisplaySet` removed (OH24 removed `updateStoredSegmentationPresentation`) |
| OH29 | OM-17 (= INTE-17) | `cmd` (1986-1991, 2146-2154), `hotkeyBindings.ts`, `allowNativeKeysPlugin.js`, `ViewportGrid.tsx`, `OHIFCornerstoneViewport.tsx` (331) | OH12; L7 (IX2, IX4, IX6, IX7, IX11); it follows IX2's behaviour change | The C94 pin; the key and focus specs; sequences 177, 263 (as K7 restates it for one list), 286, 348, 400 and 441; Backspace takes back a node of any drawing on the page and deletes nothing while a drawing is in progress, as Ctrl+Z does (D4 with the agreed row 6044), and with no drawing in progress deletes the selected measurements that the pane edits (S19 (a), the answer taken, which you can still change). From here the clean-up that OH36 wrote does OHIF's Esc with the pane's viewport id | M | no |
| OH30 | OM-18 | `cmd` (1731-1766, 2014-2176) | OH29; L7, second move (PV2 to PV11, IX11) | The preview specs; sequences 153, 197, 291, 360, 361, 446 and 481 | M | no |
| OH31 | OM-19 with three reasons (R54), added to OH10's listener; OM-11, part b (the old triggers and `cancelMeasurement` go, and the buttons read on `UNDO_STATE_CHANGED` alone, D4) | `cs/init.tsx` (the listener), `IMS`, `useUndoRedoState.ts`, i18n | OH30; L7, third move (UT1, IX9, IX6, IX7) | One toast per reason, updated in place; `'noTarget'` keeps OH10's toast; sequences 265, 449 and 480 | S | no |
| OH37 | A PMAP opens in an ordinary pane (Q9, second half; OSP-8 and the PMAP half of OSP-7 of the SR map): the PMAP entries of basic (so longitudinal too), basic-test-mode and usAnnotation name `cornerstone.viewport`; the module `dicom-pmap` stays, with the ordinary viewport as its component (Q7: a site's mode that lists it still opens a study; by R83 and Q7 this is the one exception to the ground rule "no aliases", section 6.6); the PMAP case of OH27's open step: Esc first, then `[referenced series, PMAP]` with `viewportType: 'volume'` and today's options (`rainbow_2` with its opacity mapping, the window 50/100), out of the sync groups while the PMAP is first and back in after; "Loading Parametric Map..." until `SEGMENTATION_LOADING_COMPLETE` names this PMAP; the notice once per open; `missingReferenceDisplaySetHandler` when the referenced series is missing; `OHIFCornerstonePMAPViewport.tsx` deleted. The pane keeps its own tool group, so in MPR it keeps its crosshairs, where 5.x's PMAP viewport dropped to the default group (S30, taken with no question, as `cut-decisions.md` records it: nothing is lost) | `cs/Viewport/OHIFCornerstoneViewport.tsx` (OH27's open step); `pm/index.tsx`; `pm/viewports/OHIFCornerstonePMAPViewport.tsx` (deleted); 3 mode files | OH27, OH36 (its clean-up does the Esc where the component changes); L7, third move | OH34's PMAP pins flip; in longitudinal the PMAP pane is the ordinary viewport and draws a tracked Length solid; a mode that lists `dicom-pmap` opens a study; the pane leaves its sync groups while the PMAP is first and joins them after; `CornerstoneCacheService.test.ts` stays green; by hand on a PMAP study, since none is in the test data; the rows of the table below that name OH37. If CP9 is taken (section 11.3), OH27's open step is never built: OH37 then builds the PMAP open itself (Esc first, the mount, the sync groups, the loading bar, the missing-series handler), grows to about M and needs OH36 only; CP9's moment (W55) comes before OH37 starts, so its brief is written with the answer known | S | no: `dicom-pmap` stays |
| OH32 | OS-18, OM-20 | any file the check finds; OHIF's migration page; rows of `v6-open-issues.md` | every other OH package, OH34 to OH37 among them; L8 (SG17, SG18, DY10) | tsc, jest and Playwright against `BASE.md`; a search for every removed name, field and option with the break ledger's patterns; the modules `dicom-sr`, `dicom-pmap`, `dicom-seg` and `dicom-rt` still resolve, since the SR round removes no name | S | no |

**What the SR and PMAP round keeps from 5.x.** Each row is an acceptance line of the package it names, with the test that proves it, as section 6 of `sr-round/design.md` gives them ("5.x" there is OHIF master on Cornerstone 5.29.5), with the rows that the night of 11 December changed. The four differences from 5.x that the design named are settled (S27 to S30, section 13.2): the Probe's label is 5.x's, by a run on master (S27); Ctrl+Z after Untrack All or a Save and the row click with only an SR or SEG pane open are as in 5.x (S28, S29); the PMAP pane keeps its own tool group, which loses nothing (S30). The design's two questions, S25 and S26, are settled by your "nothing new, just no regression".

| What a user gets in 5.x | How 6.0 keeps it | The test | Package |
|---|---|---|---|
| A double click, a drop, a URL or a Save puts the SR's shapes on their series | the grid keeps `[SR]`; the SR module mounts measurement 0's series | `SRHydration`, `ScoordRectangle`, `Scoord3dProbe`; new `SROpenInOrdinaryPane` (MPR layout) | OH36 |
| The shapes before Yes: lines and polylines dashed `4,4`, measurement 0 green, the SR's own text | the stored copy, its collection style, `DICOMSRDisplayTool` in `SRToolGroup`, the green mark kept | `ScoordRectangle` test 1; OH34's pins (a collection style not beaten by a tool group style) | OH34, OH36 |
| Ellipses and circles solid green, points as undashed arrows | the tool's code, unchanged against 5.x | OH34's pin of the SVG of `run-2dsr-dump.json` | OH34 |
| An SR that OHIF cannot load still draws its shapes, with the alert badge | the display path does not depend on loadability; the tool stays | jest of the display path with an unmapped tool type | OH36 |
| The badge, its three icons and tooltips | the grid keeps the SR first | `SRHydration` (badge before Yes, none after); jest of `ModalityLoadBadge` | OH36 |
| The arrows step the measurements with wrap-around (2D: image 57 to 58; 3D: no move), or the segments of a segmentation the pane shows | code unchanged against 5.x; it reads the grid | OH34's arrow pins; `SROpenInOrdinaryPane` | OH34, OH36 |
| The question; Enter for Yes, outside for No; no second question after No; none while tracking in standard mode, in simplified or none mode, or with `disableConfirmationPrompts` | the tracking context and machine, unchanged against 5.x | `promptHydrationDialog.test.ts` (6 SR tests); OH34's pins | OH34 |
| Yes loads, tracks, and the pane shows the series at the last measurement's image | today's Yes, plus the read and the page list | `SRHydration`, `ScoordRectangle` test 2, `SRHydrationThenReload` | OH26, OH36 |
| In the SR pane nothing can be drawn or changed; window/level on the left button whatever tool is picked elsewhere, also in usAnnotation; pan, zoom and scroll work; the drawing buttons are off while it is active | `SRToolGroup` kept; no pen in the record; the tool's null hit test | OH34's green pin of the left button; OH36's jest; usAnnotation by hand | OH36 |
| A loaded SEG and the user's own Labelmaps show under the SR's shapes in the SR pane, and the segmentation panel lists them there | the SR rule names the page's list `'view'` | OH36's pin | OH36 |
| Reopened after Yes: the dashed copy, arrows, no badge, no question; the loaded measurements not drawn there | the two collections; `SRToolGroup` has none of the read's tools | a new pin in OH36 from `run-2dsr-reopen.json`; `SRHydrationThenReload` (the count stays) | OH36 |
| A report opened again after a clear shows its series and loads with its images | only the add of a stored item is skipped | OH34's pin | OH34 |
| Untrack All, Save and a second report in simplified mode remove a loaded report's measurements, locked or not; the report loads again, and its badge shows again | OH26's unlock, the reset as in 5.x, the loader's unlock | OH26's pins | OH26 |
| Ctrl+Z after Untrack All or a Save brings back the user's own measurements and the report's, the report's still locked under `disableEditing` | a step for every removed measurement, with the read's unlock and lock again recorded as K7 works it out on the model (S28) | OH26's pins; the sequence K7 writes for S28 | OH26, K7 |
| A click on a shape does nothing | the tool's null hit test; no record | OH34's pin | OH34 |
| A row click goes to the measurement, also when only SR panes are open: the pane keeps the SR and moves to the measurement's image; a SEG viewport before Yes keeps the SEG and moves | the pane keeps its SR, or its SEG before Yes, and moves to the measurement's image, as 5.x does; the SR design's fallback, which put the measurement's series there in place of the SR, is dropped (S29) | jump pins in OH22 and OH36 with a 1x1 SR pane and a 1x1 SEG pane before Yes | OH22, OH36 |
| Several series: the pane shows measurement 0's series, and the arrows stay on it | the same open | jest of the open | OH36 |
| Measurements on display sets that arrive later | the `DISPLAY_SETS_ADDED` subscription, made once | `getSopClassHandlerModule.test.ts` | OH34 |
| 3D points after Yes in every volume pane of the frame of reference, and the jump to them | scope with no series; the jump without a `volumeId` | `Scoord3dProbe` twice, `SRHydrationArrowNavigation` twice; new `SR3DPointAcrossSeries` (MPR of t2_tse_sag, then of t2_tse_tra) | OH35 |
| A loaded point shows the Probe's index and value: `(151, 173, 5) 291` and `(166, 197, 7) 291` after the jump (run on OHIF master with Cornerstone 5.18.3, 11 December) | scope, DP10 and EF3; for a Probe that names no image, EF3 writes the image's place in the order a volume of the pane's images would take, so the pane and the MPR panes read 5.x's numbers (S27) | `Scoord3dProbe` with master's `[151, 173, 5]` and 291, unchanged; the second point in the pane and in MPR; EF3's karma test of the label | OH35, EF3 |
| A Probe on any image of a stack shows its index and value (released 5.x from 5.29.2) | EF3, the port of `ad00cdf38` | the port's karma test `ProbeTool_test.js`; `Scoord3dProbe`; `SRHydrationArrowNavigation` (the text is visible) | EF3 |
| A loaded Length of two 3D points shows on every plane that contains its line (read, not run) | nothing new is built; today's behaviour stays (S25, settled) | one test that saves such a Length in an SR, loads it and pins where it is drawn; a fault it shows goes to you | OH35 |
| X-ray and ultrasound SR measurements are drawn | AN8 (lost on the branch today, read) | AN8's tests for both OHIF adds | AN8 |
| A text SR is shown as text | the `dicom-sr` module keeps its text branch | `getSopClassHandlerModule.test.ts` (an X-Ray Radiation Dose SR is a text SR); jest of the router | OH36 |
| Tracking off on the basic route: the badge only, no load | unchanged against 5.x | by hand, as in the map round | OH36 |
| `onBeforeSRAddMeasurement`, `onBeforeSRHydration`, `panelMeasurement.disableEditing`, `measurementTrackingMode`, `disableConfirmationPrompts` | call sites unchanged against 5.x | the existing SR jest tests | OH34, OH36 |
| The second dashed look of tracking (an untracked pane dashed) | unchanged against 5.x; the collection level sits above it | `SRHydration` pictures | OH36 |
| The PMAP in `rainbow_2` with its opacity mapping and window 50/100, over its series, as a volume | the PMAP case of the open step | OH37's jest of the mount; by hand on a PMAP study (none is in the test data) | OH37 |
| "Loading Parametric Map..." until the map is ready | the same event | OH37's jest | OH37 |
| The notice | once per open | OH37's jest | OH37 |
| The PMAP pane keeps the pane's orientation and position | the pane's own options; it also keeps the pane's own tool group, so in MPR its crosshairs stay, where 5.x's PMAP viewport dropped to the default group (S30: nothing is lost) | OH37's jest; `CornerstoneCacheService.test.ts` (the PMAP's volume kept) | OH37 |
| The PMAP pane follows no sync group; in longitudinal and usAnnotation it draws measurements solid and sends no tracking event | out of the sync groups while the PMAP is first; the PMAP entry names `cornerstone.viewport` | OH37's jest | OH37 |
| A site's own mode that lists `dicom-pmap`, `dicom-seg` or `dicom-rt` opens studies | the three modules stay | OH37's jest; OH32's check | OH27, OH37, OH32 |

## 6. The order in waves

### 6.1 The wave table

Three agents at most; at most one of them on OHIF. No two packages of one wave edit a file of section 4.4. A wave's gate runs while the next wave works. The table is one feasible order: a schedule check (`plan/scratch/sched/sim7.py` over `packages9.txt`; `sim7.py` is `sim6.py` with OH34 as an OHIF-first fix of AN3 and DP10, and `sim6.py` over the same file gives the same order; rerun on the night of 11 December over `packages10.txt`, which differs only in HS12's size, it gives the same order, wave for wave and link for link, `sched10-sim7.*`) placed every package after its needs, kept hot files apart, moved the link only forward, ran each hard break's OHIF fix next, never let the link pass a library package before its OHIF-first fix, and kept break windows apart. It gave 65 waves with three idle agent slots, all in the last two waves. The first run of the evening put two editors of one file in a wave twice (W21: HS3 and AN6 on `LengthTool.ts` and `UltrasoundPleuraBLineTool.ts`; W23: DY4 and AN5 on `SplineROITool.ts` and `LivewireContourTool.ts`), because the hot-file tags missed those files; two readers found it, the tags were added (`packages9.txt` names each), and this table is the rerun, with no such wave. The five packages that came back on the morning of 11 December run where they move no chain: AN7 and AN8 inside M3's waves (W21 and W27), DY6 before DP10, CO10 after the switch-over window, DY11 among the M7 packages. The two added that afternoon run as early as their needs allow: HS12 at W29, the wave after GT5, and OH33 at W32, on L4's second move; OH33 ends M3. Of the five added that evening, three run early: EF3 at W13, in the slot DP3 had, and OH34 and OH35 at W16 and W18, in OHIF slots on L1; OH36 runs at W46, after OH26, and OH37 at W60, after OH27. Against the plan before the evening, from W13 on, 47 packages run one wave later, 70 two and 8 three (OH7, HS3, HS5, DY4, OH21, OH22, IX6, MP4), while LW5 runs ten waves earlier, LW7 eight, DP5 and LW2 seven, AN7, AN8 and DY6 four, and HS7 one; 54 stay, W1 to W12 among them. The end moves two waves, from W63 to W65. HS3 now runs at W21, after L2, so a lock made in OHIF's panel holds Ctrl+Z only inside M3 (section 8.2). When a package runs long, the orchestrator reruns the check with the new state, takes the next package of a chain of section 4.3 before any filler, and never puts two editors of one file in one wave.

| Wave | Agent 1 | Agent 2 | Agent 3 | Link, gates |
|---|---|---|---|---|
| W1 | K1 (M0) | K2 (M0) | K7 (M0) | step 0 before W1 (the orchestrator): the working copies, and L0, the link moved to `ebf87e893` |
| W2 | K3 (M0) | T4 (M0) | K4 (M0) |  |
| W3 | K6 (M0) | T3 (M0) | K5 (M0) |  |
| W4 | T5 (M0) | T2 (M0) | SP4 (M0) |  |
| W5 | SP3 (M0) | T1 (M0) | SP2 (M0) |  |
| W6 | T6 (M0) | K8 (M0) | OH1 (M0) |  |
| W7 | SP1 (M0) | OH2 (M0) | AN1 (M1) |  |
| W8 | SP5 (M0) | CO3 (M1) | DY5 (M1) | M0 gate |
| W9 | GT1 (M1) | HS4 (M1) | DP1 (M1) |  |
| W10 | DP2 (M1) | DY3 (M1) | EF1 (M1) |  |
| W11 | HS1 (M1) | EF2 (M1) | CO1 (M1) |  |
| W12 | CO2 (M1) | HS8 (M1) | CO4 (M1) |  |
| W13 | OH3 (M1) | PV12 (M1) | EF3 (M1) | M1 gate (library); L1 to the head of W13, a check-only move (M1 ends with OH6, W17) |
| W14 | OH5 (M1) | AN2 (M2) | DP3 (M2) |  |
| W15 | OH4 (M1) | DY1 (M2) | DP6 (M2) |  |
| W16 | OH34 (M1) | DY2 (M2) | DP4 (M2) |  |
| W17 | OH6 (M1) | DP7 (M2) | GT3 (M3) |  |
| W18 | DP13 (M2) | DP9 (M2) | OH35 (M2) | M2 gate (library); L2 to the head of W18 (M2 ends with OH7, W20) |
| W19 | OH19 (M2) | AN3 (M3) | HS2 (M3) |  |
| W20 | OH7 (M2) | AN4 (M3) | GT2 (M3) |  |
| W21 | HS3 (M3) | LW1 (M4) | AN7 (M3) |  |
| W22 | HS5 (M3) | GT4 (M3) | DP5 (M5) |  |
| W23 | DY4 (M3) | HS6 (M3) | GT7 (M3) |  |
| W24 | AN5 (M3) | GT8 (M3) | HS7 (M3) | L3 to the head of W24; OH9 first |
| W25 | OH9 (M3) | HS11 (M3) | CL3 (M3) |  |
| W26 | AN6 (M3) | OH12 (M3) | GT6 (M3) |  |
| W27 | SG1 (M4) | AN8 (M3) | DY6 (M5) |  |
| W28 | GT5 (M3) | CL1 (M3) | SG3 (M4) | L4 to the head of W28; OH8 first |
| W29 | OH8 (M4) | HS12 (M3) | SG2 (M4) | L4's second move, to the head of W29 (OH33); M3 gate (library; M3 ends with OH33, W32) |
| W30 | OH14 (M3) | SG5 (M4) | SG4 (M4) |  |
| W31 | OH10 (M3) | CO5 (M4) | LW5 (M6) |  |
| W32 | OH33 (M3) | SG6 (M4) | CO6 (M4) |  |
| W33 | SG7 (M4) | DC1 (M8) | LW2 (M6) |  |
| W34 | CO7 (M4) | SG8 (M5) | LW7 (M6) |  |
| W35 | CO8 (M4) | LW6 (M4) | DP8 (M5) | M4 gate (library); L4's third move, to the head of W35; OH11 first (M4 ends with OH11, W36) |
| W36 | OH11 (M4) | SG9 (M5) | DP10 (M5) | L5 to the head of W36 (OH17, OH18) |
| W37 | OH17 (M5) | CO9 (M5) | SG10 (M5) | L5's second move, to the head of W37 (OH20, OH24, OH25, OH23, OH26, OH22) |
| W38 | OH18 (M5) | SG11 (M5) | SG12 (M5) |  |
| W39 | OH20 (M5) | SG13 (M5) | SG14 (M8) |  |
| W40 | OH24 (M5) | SG15 (M8) | SG16 (M8) |  |
| W41 | OH25 (M5) | DP12 (M5) | CO10 (M5) | L5's third move, to the head of W41; OH21 first, then OH36 |
| W42 | OH23 (M5) | DP11 (M5) | DY7 (M6) | M5 gate (library; M5 ends with OH36, W46) |
| W43 | OH26 (M5) | HS10 (M6) | DY8 (M6) |  |
| W44 | OH22 (M5) | HS9 (M6) | LW4 (M6) | L6 to the head of W44 (OH13) |
| W45 | OH21 (M5) | CL2 (M6) | CU1 (M6) |  |
| W46 | OH36 (M5) | CU2 (M6) | LW3 (M6) |  |
| W47 | LW8 (M6) | LW9 (M6) | OH13 (M6) | L6's second move, to the head of W47 (OH15, OH16) |
| W48 | OH15 (M6) | WP1 (M6) | IX1 (M7) | M6 gate (library; M6 ends with OH16, W49) |
| W49 | OH16 (M6) | IX4 (M7) | PV1 (M7) |  |
| W50 | IX3 (M7) | IX5 (M7) | PV2 (M7) |  |
| W51 | IX8 (M7) | PV3 (M7) | IX2 (M7) |  |
| W52 | PV5 (M7) | PV6 (M7) | PV8 (M7) |  |
| W53 | PV9 (M7) | IX11 (M7) | IX6 (M7) |  |
| W54 | IX7 (M7) | PV10 (M7) | PV4 (M7) | L7 to the head of W54 (OH29, OH27) |
| W55 | PV7 (M7) | IX10 (M7) | OH29 (M7) |  |
| W56 | PV11 (M7) | IX9 (M7) | OH27 (M7) | L7's second move, to the head of W56 (OH30, OH28) |
| W57 | OH30 (M7) | UT1 (M7) | DY9 (M7) | L7's third move, to the head of W57 (OH31, OH37) |
| W58 | OH28 (M7) | DP14 (M7) | DY10 (M7) |  |
| W59 | OH31 (M7) | DY11 (M7) | PV13 (M7) |  |
| W60 | SG17 (M8) | OH37 (M7) | DC2 (M8) |  |
| W61 | SG18 (M8) | MP1 (M7) | MP2 (M7) | L8 to the head of W61; OH32 next |
| W62 | OH32 (M8) | DC3 (M8) | MP3 (M7) |  |
| W63 | MP4 (M7) | MP5 (M7) | MP6 (M7) |  |
| W64 | MP7 (M7) | WP2 (M8) |  | M7 gate (M7 ends with MP7, W64) |
| W65 | DC4 (M8) |  |  | M8 gate: the release check |

**Filler packages,** which can move by a few waves without moving the end: the tests written first, DP14, CL3, WP1, DC2, AN7, AN8, CO10, DY7 to DY11, and the ports MP1 to MP7 before W61. Not filler: DY6, which DP10 needs; DC1 and SG14 to SG16, which run as soon as they can so that the tail holds only the removal; and DC3, DC4, WP2, SG17 and SG18, which are the tail.

### 6.2 Places, lanes and ports

**Cornerstone.**
- Three persistent lane worktrees, `~/dev/cs6-lanes/a`, `b` and `c`, detached and outside the repository, made in step 0, each with its own `pnpm install` (Cornerstone allows it). Before each package the orchestrator moves a lane to the head (`git checkout --detach <head>`), and installs again only when the lockfile changed.
- A fourth worktree, `~/dev/cs6-lanes/gate`, runs the wave and milestone gates.
- The main checkout `~/dev/cornerstone3D` is the merge target only. Nobody edits there, and your uncommitted `mprFromStack` edit and your untracked files are never staged.

**OHIF.**
- One lane worktree, `~/dev/ohif-lanes/a`, made in step 0 by the recipe of `record/export-ohif.py` (K1 turns it into `kit/ohif-worktree.sh`): a git worktree whose `node_modules` folders are links. No pnpm command runs there: in a copy whose `node_modules` are links, a `pnpm run` installs through them (FX25). jest, tsc and rsbuild run from `node_modules/.bin`, under Node v24.15.0.
- Its Playwright runs only through `kit/ohif-lane.playwright.config.ts` on port 3360, after the served-code probe: the repository's config points at 3335 and reuses a running server, so run plainly it would test the main checkout. Its `testdata` link is never staged (section 8.4).
- The main OHIF checkout is the merge target and runs the OHIF gate. `pnpm install` never runs in OHIF.
- One OHIF lane, never two (R69): the link is one commit for every OHIF lane, and a second lane would add a second set of mirrored links for little gain.

**The link.** Only the orchestrator moves it: L0 in step 0 by the recorded recipe, every later move with `kit/bump-link.sh <commit>`: restore the ten `package.json`, detach at the commit, install there (the only install for OHIF), `build:esm`, set `6.0.0-beta.1` again, and write the commit into `kit/LINK.md`. No OHIF lane runs during a move.

**Notes.** Each lane keeps `plan/lanes/<package>/STATUS.md` and its report, never under `/tmp`. A lane stopped by a rate limit goes on from its STATUS.md.

**Ports.** Lane a 3610-3619, b 3620-3629, c 3630-3639, the gate 3640-3649, the OHIF gate 3335, the OHIF lane 3360. Your trial servers on 3340-3350 and 3530-3532 are left alone. Every port is checked with `lsof` first. A server another session started is never stopped; after a "connection refused", look for the other session (`lsof`, then the parent chain with `ps`) before blaming the code.

### 6.3 The loop for one package

1. Take the next package whose needs are merged, by the order of 6.1 or the rerun check. It may start on a merged head whose wave gate is still running; if that gate goes red, the package is rebased onto the fix, or reverted with its need.
2. Write its brief (6.5) from the ledger and this plan.
3. Move a free lane to the head and start the agent: Opus 5.5 at high effort, with `kit/GROUND_RULES.md` and the brief. At most three agents at once; six exceeded the account's rate limit in the last build.
4. On the report, read the whole diff, and check that:
   - the lane check (7.3) ran, with its numbers;
   - the export snapshot's diff matches the brief's public API;
   - each removed name has its row in `3-api-map.md` (with what to call instead, what it does, and whether it is public), its codemod step or `UNREACHABLE` entry, and its line in `removedNames.jest.js`, in the same diff;
   - each moved or removed test has its row in `v6-test-parity.tsv`.
5. Commit in the lane worktree, one commit per package, staging named paths only (in OHIF never `testdata`): `type(scope)!: what changed (PKG; map items)`, with the attribution line. Cherry-pick it onto the one branch in the main checkout. Conflicts that are only appends (`Events.ts`, `EventTypes.ts`, the index files, the API map, the two TSV and MD ledgers) are merged with `union.py`. Any other conflict goes back to the same lane, which rebases from its STATUS.md and runs its check again.
6. Run the sweep (6.4).
7. When every package of the wave is merged, the wave gate (7.3) runs in the gate worktree while the next wave starts from the merged head. A red gate stops further merges until a fix package or a revert turns it green. A lane's check on a clean cherry-pick counts for the merged head; a merge with conflicts needs its own run.
8. A package that would open a hard break while another break waits for its OHIF fix is held: its commit waits in its lane folder, its agent may take the next package of its chain, and the orchestrator merges it once the window closes (4.2).

### 6.4 The sweep after each merge

1. `removedNames.jest.js` runs on the merged head with the names just removed.
2. **Open lanes.** Every open lane's diff is searched for those names, and each lane that uses one is told to port it. In the last build, parallel lanes wrote tests against names another lane had removed.
3. **This repository.** In the gate worktree, the codemod runner applies each removed name's rule to the examples, tests and docs, and must make no rewrite: under the done rule each package already applied its own rules in its own diff. A rewrite it makes is not committed; it becomes a fix package, and a miss becomes a fixture of its family.
4. **OHIF.** `extensions`, `modes` and `platform` are searched with each pattern of `plan/break-ledger.md`: removed names, and changed fields, options and signatures, since OHIF's tsc does not see its JS files. A new hit becomes a row of the break ledger, naming the OHIF package that fixes it after the next link move.

Already known, from the drafts' checks, the reviews and this plan's: OHIF uses none of `addContourSegmentationAnnotation`, `removeContourSegmentationAnnotation`, `segmentContourAction`, the `AnnotationGroup` class, `hasPreviewData`, `shouldResolvePreviewRequests`, `replaceCurrentMemo`, `undoIf`, `forceInPlaneVectors`, `thresholdSegmentationByRange`, `updateContourPolyline`, `isMultiPartToolActive`, or the grow-cut tools by name; but OHIF's ClickSegment extends `GrowCutBaseTool`, so LW9's gate reaches OHIF (section 4.2). It does call `acceptAutogeneratedInterpolations` with an element, reads `segment.active` in five places and `csRepresentation.active` in one, and types an SR record literal with `isLocked` (section 4.2).

### 6.5 What a brief holds

One page, written by the orchestrator. The agent never reads the 7,600-line proposal whole, only the sections its brief names.

1. **The package:** its id, title, and the map items it holds with their rows in the map; the proposal's sections and the 8.1, 8.2 and 8.3 rows it rests on; this plan's R decisions that apply, which the agent never decides again.
2. **Where it works:** the base commit, the worktree, the ports.
3. **Files:** the files it owns, and the files it must not touch this wave, each with the package that owns it now.
4. **What it uses:** the merged packages it builds on, with the names they export; the resolver slots of GT1's module it may rely on (for example, `getCollectionMode` answers `'edit'` until DP3 fills it).
5. **Its tests,** quoted from the ledger: the rows of "Tests to write first" it flips, the promise rows it owns, the sequences it ports (Appendix B), and each one's harness.
6. **Its removals:** each name it removes or changes, with its row in `3-api-map.md`, its codemod step or `UNREACHABLE` entry, its line in `removedNames.jest.js`, and the export snapshot's change.
7. **Its checks:** the lane check (7.3) with exact commands and the `KARMA_GREP` of its karma files.
8. **Traps:** the risks of its map that touch it, quoted.
9. **Ledgers:** its reserved rows of `v6-open-issues.md`, and of OHIF's M numbers for an OHIF package.
10. **Its budget:** at about 1,000 written lines (added and changed, tests included; lines only deleted do not count) it stops at a coherent point and reports what is left.
11. **The report,** in plain words and in this order: (OHIF) each Cornerstone gap found; what changed, with files and counts; each check with its numbers; what is not done; each decision taken; each baseline picture proposed; each open question.

### 6.6 The rules every agent keeps

From `kit/GROUND_RULES.md`:
- **Code:** no comment inside a function or at the end of a line, only above a function; relative imports inside a package; reuse an existing implementation before writing a second one; no shims, no aliases, with one exception, by R83 and Q7: an OHIF viewport module name that a site's mode may list (`dicom-seg`, `dicom-rt`, `dicom-pmap`) stays registered as an entry that renders the ordinary viewport (OH27, OH37); prefer deleting and documenting a breaking change over proving parity.
- **Work:** no git command that writes; no subagents; no question to you; do not widen the task.
- **The done rule:** a test fails first for each defect; from SG14 on, a new test or example uses `display`, never a 5.x segmentation display call; tsc, jest, lint and every suite the change reaches pass, or each red is named; each changed public name gets a codemod rule, or an `UNREACHABLE` entry when only the app can decide; the package writes its rows in `3-api-map.md` and a guide entry for each change of behaviour; a moved test gets a row in `v6-test-parity.tsv`; no baseline picture is replaced without a candidate and a side-by-side picture.
- **Records:** a small defect found on the way becomes a row of `v6-open-issues.md` in the package's range, and the agent goes on without chasing it. An OHIF agent never works around a Cornerstone gap; it logs an M entry that "waits for Cornerstone", leaves the OHIF code in its simplest honest form, and goes on. The orchestrator turns the entry into a library fix package.
- **Places:** nothing under `/tmp`; Node v24.15.0 from the kit; every server it starts is stopped; ports from its range only.
- **Words:** "dimension group", never "time point" or "phase", in any name, comment, doc or message.

## 7. Tests and gates

### 7.1 Tests written before the code they decide

**Who writes them.** T1 to T6, K6, OH1 and OH2 write the 194 rows of "Tests to write first" in M0, before any package changes the code they describe, and the two rows that the walk through the cuts added on 11 December (the second and third last rows of the table below). OH34 writes the SR round's pins first, at W16, before OH35, OH36 and OH37 change that code (the last row). HS1 writes its own history rows as its first step; the rows that decide HS4 are K6's, so they run before HS4 starts. K2's ledger gives each row one test package and one implementing package.

**How.** A row that decides work is written as a pin of today's behaviour, in jest and in karma alike, named after the row and the package that will change it. The implementing package turns the pin into the 6.0 assertion in the commit that changes the behaviour. A 6.0 assertion that uses a 6.0 name or answer (a `false` return, `CHANGE_REFUSED`, `collections.*`) fails on the base whatever today does, so as `test.failing` it would pass either way and tell nothing; `test.failing` is kept only for the rows that decide nothing. In OHIF, jest pins and Playwright specs marked `fixme`.

**Why first.** 176 of the 194 rows were read in the code and never run, and some of them decide whether a fix is needed at all. **No package starts until the rows that decide its work have run on the base.** A pin that fails on the base means the reading of today was wrong: it goes to the orchestrator, and the package's brief changes before it starts, so nobody fixes what is not broken.

| What today is read to do | Written by | Decides | If the run disagrees |
|---|---|---|---|
| A Length drawn on an axial slice is drawn on the sagittal slice through its first click, in a viewport drawn from its volume (run on 11 December: so on 5.10.0 to 5.29.5 and on the branch, for six tools, since upstream PR #2893; not on 5.9.1; Q6) | T4 | DY1 (the plane fix), DP5 (the position check) | DY1 keeps the hydrate paths and the plane angle only; the guide entry of §5.4 item 11 changes |
| A Probe drawn on axial is not drawn on a sagittal slice through its point; ETDRS, pleura and segment bidirectional pass their first click to the view reference | T4 | the reach of DY1 | DY1's file list changes |
| A Length drawn while a pane drawn from its 4D volume shows group 20 names an image of group 1 | T5 | DY2 (C37 and the four readers it misses) | DY2 goes, and DP7 loses its need on it |
| A viewport that follows its 4D volume stops following it after a labelmap mount, an undo of a drawn item, or `VolumeRotateTool`; `OrientationControllerTool` and `resetViewState()` drop the group | T4 | DY5; the mount half of C38 in EF2 | DY5 shrinks; a tool that turns the view back at each step is parked as a row |
| `BidirectionalTool` swaps its axes after `doneEditMemo`, and the freehand edit loops write the outline after it; the freehand draw loop pushes its step before it builds the outline; the spline fires its completed event at the next render | K6 | HS4 (when a step takes its parts) | the path that already ends its step last leaves HS4's file list |
| Undoing a step of an item drawn on another plane turns a viewport drawn from its images to its volume | K6 | HS6 (the restore's navigation) | HS6 keeps today's navigation |
| After an erase is undone and the erased segment is locked, redo erases it again | K6 | HS9 (the segment check) | HS9 keeps only the id check |
| A cancelled drawing keeps its create step (an arrow with no label, a halted freehand, a cleared livewire) | HS1, as its first tests | HS5 (the cancel rule) | HS5's cancel half goes |
| `undoIf` answers `true` whenever it has called `undo()` | HS1 | the `undoIf` answer in core | HS1 leaves `undoIf` as it is |
| C10's four paths: the erase, the lazy hover, Paint Fill's raw index on a private layer, `viewportContoursToLabelmap` | T2 | EF2 (erase, hover), LW3 (Paint Fill), LW4 (contour fill) | a path that already reads the layer map leaves its package |
| Interpolation of a segment on a private layer; a layer-move step holds a stale segmentation | T2 | LW8, HS8 | the fix with no defect goes |
| `removeSegmentation` with a locked segment; `removeSegment` next to a Contour representation (C22, C67); `setActiveSegmentIndex` with no segment creates one | T2 | LW5, SG4, LW6 | the fix with no defect goes |
| The AI's fill of small holes writes the preview value whatever the voxel holds | T2 | PV12 | PV12 goes |
| `canComputeRequestedRepresentation` answers `true` for a pair with no path; a planar viewport drawn from its images draws a surface whole | T2 | EF2 (C27); SG11 (the cut) | the half with no defect goes |
| An inactive labelmap or contour segmentation is hidden while `renderInactiveSegmentations` is `false` | T2 | SG6 | SG6's default change is restated |
| Scrolling an MPR viewport over contours adds and removes annotations; the eraser and the stroke merge reach MPR cuts | T3 | CO1 | CO1 keeps only the renderer |
| The import of 10,000 contours of 200 points through today's add (8.3: its cost) | T3 | CO7, R32 | above twice today's first draw, you are asked (S5) |
| Two viewports on different groups draw the same group of a 4D Labelmap; a stroke paints the labelmap's group | T5 | DY7 to DY9 (Q4 settled: in 6.0) | the briefs of DY7 to DY9 change |
| `ANNOTATION_ADDED` fires once per viewport for an add with no element; an SR measurement added through `addAnnotation` fires `MEASUREMENT_ADDED` after `RAW_MEASUREMENT_ADDED` | T1, OH2 | AN5, OH9 | OH9's use of `addAnnotations` is reconsidered |
| OHIF: a clear is undone by one Ctrl+Z; an eye writes the lock back; a rename of a locked row changes the record; OHIF's segment step is pushed whatever Cornerstone answers; the stored presentation keeps no visibility (C97); the download's adds start visible (C98); an unregistered sync group gets no synchronizer; the SEG and RT viewports' behaviour | OH1, OH2 | OH12, OH21, OH33, OH10, OH13, OH24, OH23, OH20, OH27 | that package's brief changes |
| OHIF's exact call for an SR measurement on an X-ray: `addAnnotation(annotation)` with no element and `metadata.FrameOfReferenceUID: undefined`, then `getAnnotations(toolName, element)` in a pane drawn from that image, returns nothing on the 6.0 branch (the viewport reads under its made-up name); 5.x's stack viewport returns it and draws it | T1 | AN8, whose 6.0 assertion covers this call and `addAnnotations([annotation], { collectionId })` with no element and `FrameOfReferenceUID: undefined`, the add that OH9 gives OHIF's SR hydration at `IMS:534` (the base has no `addAnnotations`, so the pin uses `addAnnotation` alone); each is read back by a viewport of its image and drawn | if the branch already returns it, AN8 keeps that read and adds only the throw (bad input) for an add with neither a frame of reference nor an image |
| On a three-group single-slice cine shown as a stack, a Length drawn on group 1 is drawn on group 1 only, and a Labelmap over all three images is drawn on each group, as 5.x draws both | T5 | DY6; DP10 and SG10 keep it green | if the branch draws the Length on every group already, the row is the 6.0 assertion that DY6 turns green |
| OHIF's SR display path adds each display item twice when two SR loads run at once or a load follows Untrack; a loaded SCOORD3D point names its display set's volume; the SR pane's dashed look comes from its tool group's style; a PMAP opens in its own viewport with its loading text and a notice at every render; the arrows, No, Enter, text SRs and the SR pane's left button as today | OH34 | OH34's fix, OH35, OH36, OH37 | that package's brief changes |

**Promise rows.** Each of the 75 rows of "Tests that hold the promises" belongs to the package that builds its promise, and is written as part of its work. Three are larger than a package: WP2 closes the write-path tables (promise rows 1 to 5); the writer's source test starts in WP1 and closes in WP2; UT1 is the agreed row on `UNDO_STATE_CHANGED`. A row that a cut retires is marked so in the ledger, with its restated expectation (section 11.4).

### 7.2 The model's 326 sequences as tests of the real classes

1. **The model runs against the library's own modules** (TEST-11). The kit holds one jest config and one test file. The config's `moduleNameMapper` maps the model's modules onto the library's and `@cornerstonejs/*` onto the repositories' sources; the test requires `run.ts` and asserts its "N of N checks passed" line (1,287 of 1,287 in version 36). Node alone cannot load the library's modules (their imports name no extension, and core's events are TS enums), so jest's transform does it. The copy that runs is `plan/model-v37`, which K7 makes in W1 from `undo-model-v36` (`~/cs6-api-backup/overlays/vdp/undo-model-v36`: version 32 with one undo list, the decisions D4 to D9 as far as the model holds them, and the final lock rules of R84; all 1,287 checks pass) with this plan's other rule changes switched on; `run.ts` itself is never edited by an agent other than K7. The model's search for a lock order with a problem (`SEARCH37D=1`, about 20 seconds; 137,256 orders for each of a measurement, a segment and a read, none with a problem) is model-only and adds no sequence.

   | Stage | Model module | Library module | From |
   |---|---|---|---|
   | 1 | `historyMemo.proposed.ts` | core's `HistoryMemo` | HS1 (W11) |
   | 2a | `collections.ts` | the router, through `createCollections(environment)` | HS2 (W19) |
   | 2b | `scope.ts` | the scope grammar, through `createScope(rules)` and its three other exports | DP2 (W10) |

   From HS1 on, every wave gate runs all of the model's checks against the library's class; from DP2 on, also against the grammar; from HS2 on, also against the router. Keeping the factories and the model's whole interface is an acceptance line of HS2, DP2 and DP3: the router returns the model's 15 functions, `scope.ts` exports `createScope`, `SURFACE_MESSAGE`, `GRAMMAR_MESSAGE` and `keysOfValue`, and `display` keeps its scope in one `createScope` instance, so the stage tests the copy the library uses. If a factory must change, the kit's mapping changes in the same package. If the factories were lost, the model would stop checking anything.
2. **Ports.** Each sequence about library behaviour has exactly one owning package (Appendix B), which rewrites it as a test of the real library: jest on K3's real-state page where state is enough; karma where it needs pointer or key events (T6's harness, HS3's Ctrl+Z helper); ai jest with a fake session whose decoder the test resolves (PV9). The test is named with the model's check text, and its expected values come from the model's snapshot strings. 306 sequences are owned by library packages; 118 of them by the seven port packages MP1 to MP7, for features too big to carry their own (section 5.13). The sequences of the final lock rules have one owner each: HS12 owns 508 to 513 and 515, UT1 owns 507, and OH33 owns 514 (Appendix B); a sequence K7 adds in `plan/model-v37` gets its owner in the same way.
3. **OHIF.** 19 sequences are owned by OHIF packages: 18 about OHIF's buttons, focus, cine and keys (OH10, OH27, OH29, OH30, OH31), and 514, OHIF's write-back of a measurement's lock (OH33), as OHIF jest or Playwright, each on a link that holds the library behaviour it needs. OH12, OH13, OH15, OH26 and OH33 run library-owned sequences again through OHIF where their brief says so.
4. **Model only.** Sequence 490 tests the linked-series chip of §6.3, which comes after OHIF's first step. It keeps running through stage 1.
5. **Restated or retired.** Version 34 of the model already restates the checks that the one list and the decisions of 11 December changed: 64 in version 33 for the one list, and 24 in version 34 (17 by value, 7 by name only); sequence 16's two checks pass again with D7. Versions 35 and 36 restate the lock sequences: 81, 126 and 149 as a lock the user makes in OHIF's panel, a step (D6; S12, settled by your "yes lock is a action"), with six more checks, 149 keeping an app's hold in two of them; 504's held direct redo as a drag's (version 36: a lock call on a Length that Ctrl+Z took back changes nothing); and 511's last check, version 35's open case, as option (b), with one more check (version 36). S21 is pinned by 510 and 507's last case, not by a check added to 502, which keeps its two checks. The ports take version 36's values, and those of `plan/model-v37` where K7 restates a sequence. The minimal tool-switch fix (R20) restates sequence 159 and the E half of 158 (K7). K7 also restates sequence 263 for one list: OHIF's Backspace in another reader's pane takes back a node of the drawing in progress and deletes nothing, as Ctrl+Z does (D4 with the agreed row 6044). For S31's default, option (b), K7 restates every check that (b) changes (515's checks of an app's call on a UID, and the reason that the name of 504's restated check gives); it also adds the kept lock to 507's redo check and renames 509's sixth check for rule 15 (section 5.1). Cut point CP1 would restate sequences 123, 165 and 170, and 162 as "N on the last slice accepts the slice", as 5.x does; CP10 would retire 120, 150, 191, 200 and 216, which is why it is yours (section 11.3). Sequence 146, both variants, and sequence 161 stay under CP10: an erase that holds in 5.x must hold in 6.0, and so must a Ctrl+Y after an undo whose move a synchronizer would carry to a linked view (R83). If you choose the change count at S9, sequence 134's third check is restated the same way.
6. **A rule change.** K7 runs this plan's own rule changes on `plan/model-v37` before anything rests on them. Any later change to an 8.2 rule goes the same way: the orchestrator copies the model to the next version in the plan folder, changes the rule there, runs all of its checks, points the kit at the new copy, and only then does an agent port the sequences it touches. Agents never edit the model, except K7 in its copy.

### 7.3 The checks

**The lane check**, inside every package:
- tsc of each package it touched; jest of those packages with its new tests; karma with `KARMA_GREP` for its files, through `kit/karma-one.sh`; vitest when it touched `tests/vitest-browser`; lint of the files it touched;
- the `removedNames` guard, the export snapshot of every published package, and the examples' type-error set (not one error above the base), with the tsconfig the kit writes inside the lane;
- the sequences it ported; `codemods validate` when it changed a public name; the model run when it changed the history class, the router or the grammar.
- An acceptance line that names an OHIF check (for example DP1's `viewportMounts.test.ts:144`) is checked at the next link move, not in the lane, since OHIF's jest loads the built link.
- In OHIF: jest of the extensions it touched; the tsc error set against the stored base (OHIF has thousands of errors, so sets are compared, not counts); the lint budget; the Playwright specs its brief names, through `kit/ohif-lane.playwright.config.ts` on port 3360, after the served-code probe shows that 3360 serves the lane's tree.

**The wave gate**, run by the orchestrator in the gate worktree after the wave's last merge (about 20 minutes, while the next wave works): `build:esm`; all of jest; vitest; lint; `codemods validate` with `check-api-map.mjs`; all of karma; the guard, the snapshot and the examples' error set; the model run; the codemod sweep, which must make no rewrite (section 6.4); the ledger delta (every row the wave promised to flip did flip); Playwright `--next` for each wave that touched drawing, display, contours, gestures or the slice path.

**One full browser suite at a time.** Every full karma run and every full Playwright run, of the gates and of the lanes, takes one lock in the kit: karma drops a silent browser after 30 seconds on a loaded machine, and the last build saw specs fail in parallel that passed alone. A spec that fails in a gate is run again alone before the gate counts as red.

**The milestone gate:** `kit/fullcheck.sh` with every step (build, jest, lint, codemods, karma, the decoders, the three Playwright suites, vitest); K6's count guard; and these added checks:

| Milestone | Added check |
|---|---|
| M2 | the 4D mode by hand in OHIF, by the orchestrator (S7) |
| M3 | the store's scaling: 1,000 lookups and removals flat from 10,000 to 100,000 records |
| M5 | the six timings of §6.2 again (8.3 asks for them); the labelmap mounts in OHIF's MPR with three SEGs |
| M7 | OHIF's memory with three SEGs edited (one undo ring for the page, of the size OHIF sets) |

Then the link move, and the OHIF check.

**The OHIF check**, after each OHIF package and each link move, in the main OHIF checkout: OHIF jest (it resolves `@cornerstonejs/*` through the link's `dist/esm`, so it tests the built link); tsc as error sets; the build; Playwright (257 tests in 106 specs, about 7 minutes, on 3335 with `TEST_ENV=true`); a search with each pattern of the break ledger for every removed or changed name, field, option and signature. Red is measured against `BASE.md`: the base's named failures (section 8.5) and the specs marked `fixme` in the break ledger for the window of section 8.2 do not block a merge; any other failure does.

**Pictures.** A changed picture is a finding, unless the guide names the change; then a candidate baseline goes into the lane folder with a side-by-side picture, the change may land while its candidate waits, and you answer by the next milestone head (S6). A picture you reject becomes a fix package.

**The base.** K1 records the numbers at `ebf87e893` and `db5a0c3e53`, and every gate compares with them. The last whole check on record is of `7d88798af` (27 November); 13 commits came after it, 9 with code.

**Where new tests go.** Karma and jest, which CI runs (`.github/workflows/test.yml` runs `test:unit` and `test:ci`); nothing new goes to `tests/vitest-browser`, which no CI job runs (R6), though the gates run its existing files. No package has an `api-extractor.json`, so K4's export snapshot stands in for the API report.

## 8. OHIF and the link

### 8.1 When the link moves

| Move | When | To | Then, in order | Breaks it closes |
|---|---|---|---|---|
| L0 | step 0, before W1 | `ebf87e893` | OH1, OH2, SP5, OH3 | none |
| L1 | after the M1 library gate (W13) | the head of W13 | a check-only move: M1's library fixes, EF3 among them, reach OHIF; OH5, OH4, OH34, OH6 and OH35 run on it | none |
| L2 | after DP9 and DP13 (W18) | the head of W18 | OH19, then OH7 | DP13's default scope (behaviour) |
| L3 | after AN5 (W24) | the head of W24 | OH9 first, then OH12 | the annotation manager; the element form of the interpolation accept; DY4's statistics key |
| L4 | after SG3 (W28), after HS12 (W29), and after LW6 (W35) | the heads of W28, W29 and W35 | OH8 first (it also lands OHIF's side of SG7), OH14, OH10 (it also lands the `'noTarget'` toast for LW2 and LW9); then OH33; then OH11 first | the `config` input and colour tables; `segment.active` |
| L5 | after SG9 and DP10 (W36), after SG10 (W37), after DP12 (W41) | the heads of W36, W37 and W41 | OH17, OH18; OH20, OH24, OH25, OH23, OH26, OH22; OH21 first, then OH36 | the visibility pair |
| L6 | after HS9 (W44), and after LW3 and LW8 (W47) | the heads of W44 and W47 | OH13; OH15, OH16 | none |
| L7 | after IX11 and IX7 (W54), after PV11 (W56), and after IX9 and UT1 (W57) | the heads of W54, W56 and W57 | OH29, OH27; OH30, OH28; OH31, OH37 | none |
| L8 | after SG18 (W61) | the head of W61 | OH32 | the 5.x segmentation display API |

The link moves on demand inside an L, when the next OHIF package needs a commit it lacks, and always to a head that passed its wave gate. It never passes a library package whose OHIF-first fix has not landed (section 4.2, rule 4). An OHIF commit lands only when it is green against the link it was checked on, where green is measured against `BASE.md` and the break ledger's named `fixme` specs (section 7.3), and OHIF's migration log records that link commit for every entry.

### 8.2 Gaps between link moves

Only milestone heads go to people. Between link moves, two gaps stay inside their milestone; the others stay open at milestone heads and are named there:
- **Every SEG in every pane** (L5 at the head of W36 to OH25 at W41), inside M5. Once drawing follows `getShown`, a SEG in `'default'` shows in every pane of its frame of reference. OH25 gives each SEG and RTSTRUCT its own collection and writes the pane maps. Before L5, the orchestrator marks the SEG and RT hydration specs that show this as `fixme`, each with the exact assertion it expects in the window, and names them in the break ledger, so any other regression in those specs still shows. OH17, OH18, OH20 and OH24 land green on that rule; OH25 turns the specs back on.
- **A lock made in OHIF's panel holds Ctrl+Z** (L3 at the head of W24, which holds HS3 from W21, to OH33 at W32), inside M3: it opens after the M2 head and closes at the M3 head, with OH33, the last package of M3. From HS3, a step of an item that a lock holds waits (the accepted 8.3 row), and until OH33 OHIF's lock icons pass no `recordHistory`, so a lock from the panel acts as an app's lock: Ctrl+Z stops at a step of the locked item, with no toast, until the user unlocks, where 5.x undoes through every lock. From OH33 the panel's lock is a step, and Ctrl+Z takes it back first. OH33 also brings the write-back fix, in the same commit: from HS12, which L4's second move brings to OHIF, every lock call of code ends the list's older lock steps on that lock (R84), so stock OHIF's write-back, which locks with no `recordHistory` after every update, would take a lock the user made with a step over at the next eye click and hold Ctrl+Z again (sequence 514's last two checks). OH33 is the first OHIF package on that link, so no OHIF head runs the Lock as a step without the fix.
- **Only if OH35 runs long past L2:** DP13's scope reads the `volumeId` that today's loader writes into a 3D SR point, so after an MPR of t2_tse_sag has cached its volume, the point is hidden in an MPR of t2_tse_tra; the M2 head then names it (the SR design). OH35 is planned at W18, before L2 is taken at W19.
- **Derived contours of a locked segment or collection not drawn** (GT4 at W22 to CO8 at W35; R11), open at the M3 head. polySeg's derived contours go through the gated public add until CO8 makes them a cache. A locked segmentation drawn as derived contours is rare, and no ungated export is added.
- **A page-level hide beats a viewport's `visible: true`** (DP4 at W16 to DP12 at W41), open at the M2, M3 and M4 heads. The render loops read the page level until DP12. OHIF hides measurements for the page only.
- The limit of section 3 (`getShown` can list a measurement that a pane drawn from its images does not draw, W17 to W36) is open at the M2, M3 and M4 heads too; OHIF's navigation waits for it.
- **An RTSTRUCT whose contours name no image cannot be exported** (CO7 at W34 to CO10 at W41), open at the M4 head. CO7 deletes `handleContourSegmentation.ts`, which on the base, as in 5.x, gives each imported contour its closest image at the first draw (`getClosestImageIdForStackViewport`). CO10 gives such a contour that image at the import, from the segmentation's `referencedImageIds`, which OH11 passes from W36. Until CO10 reaches OHIF with L5's third move (the head of W41), `AnnotationToPointData.ts:10-11` throws for such a contour, so neither a library app nor OHIF can save or download the RTSTRUCT, where 5.x and the base can. Contours that name their images export as in 5.x.
- **A removed or deleted SEG stays on OHIF's page list** (OH25 at W41 to OH28 at W58), open at the M5 and M6 heads. OH25 adds a SEG or RTSTRUCT read to the page list at Yes, and only OH28 takes it off. Until then, Remove from Viewport turns the eye off in the active pane only, and a pane mounted later shows the SEG again, where 5.x keeps it out with the stored `hydrated: false` (which OH24 deletes); a deleted and reloaded SEG shows in every pane before Yes. `isHydrated` stays `false` after both, as in 5.x (OH24). CP9 never cuts OH28's removal half (section 11.3).

### 8.3 OHIF's 22 steps (§5.5)

| Step | What | OHIF packages | Waves |
|---|---|---|---|
| 1 | the SR export finds annotations by UID | OH5 | W14 |
| 2 | a loaded SR measurement is added with `addAnnotations`, and keeps today's create step, as in 5.x (R91) | OH9 | W25 |
| 3 | TMTV's report reads `getAllAnnotations` | OH5 | W14 |
| 4 | a loaded SR is a locked collection of its own (R52); OHIF's own tracking and clear unlock it before they remove, and a measurement the user locked goes with the others at the end of a reading (R90; the SR design's 2.6); Ctrl+Z after Untrack All or a Save brings them back, a locked report's still locked, as in 5.x (S28) | OH26 | W43 |
| 5 | each RTSTRUCT contour keeps its image (required, R31); the RTSTRUCT's segmentation names the referenced images as `referencedImageIds`, so an RTSTRUCT whose contours name no image exports again with CO10 (CONT-17) | OH11 | W36 |
| 6 | the RTSTRUCT's frame of reference | OH3 | W13 |
| 7 | segmentations through collections and `display`; the SR rule of the pane maps (a pane whose first display set is a measurement SR names its stored copy and the page's list, all `'view'`) | OH19 (page defaults, protocols), OH8 (data, and the active flag read from the library), OH17, OH18, OH20 (readers, eye, page list), OH24 (the pane's record), OH25 (pane maps, Yes, a SEG's collection), OH36 (the SR rule), OH27, OH28 (the SEG open, the removal paths) | W19 to W58 |
| 8 | one question in the measurement service; rows; mode exit | OH7, OH10, OH14 | W20, W31, W30 |
| 9 | undo, redo, dialogs, keys, cine, Enter and Esc; the lock icons as undo steps (D6, new), and a measurement's lock written back only when it differs from the library's (OH33) | OH4, OH6, OH12, OH33, OH13, OH29, OH30, OH31 | W15 to W59 |
| 10 | readers of the labelmap fields; the download; the selected segmentation handler | OH3, OH8, OH23 | W13, W29, W42 |
| 11 | TMTV's protocol sets the measurement scope | OH19 | W19 |
| 12 | the SR loader picks one display set per frame of reference, restated by the SR design: the pick feeds OHIF's record and the tracked series, and a 3D point names no series | OH35 (OH1's pin restated) | W18 |
| 13 | the lock icon and the context menu ask `canChange` | OH10, OH21 | W31, W45 |
| 14 | the SR loader's plane only for a measurement with no image | OH5 | W14 |
| 15 | the 4D mode's scope | OH19 | W19 |
| 16 | the 4D Labelmap of the middle group | nothing to build; OH3's `getLabelmapVolume` reads the primary layer | |
| 17 | loads that report success or failure | OH3 | W13 |
| 18 | TMTV's Start and End; labels and colours ask first; `generateContour` | OH8, OH10, OH16 | W29, W31, W49 |
| 19 | `recordHistory` in the panels; the threshold; the segment bidirectional; the ultrasound deletes; the copy button | OH15, OH16 | W48, W49 |
| 20 | navigation asks `explain` | OH22 (measurements), OH20 (contours) | W44, W39 |
| 21 | visibility through `display` | OH21 | W45 |
| 22 | kinds | OH10 | W31 |

The SR and PMAP open of Q9 is work beside the 22 steps: OH34 (W16), OH36 (W46) and OH37 (W60).

### 8.4 OHIF lane rules

- One OHIF package at a time, in the OHIF lane worktree, on the link the orchestrator moved. No pnpm command in it, ever.
- The lane's Playwright runs only through `kit/ohif-lane.playwright.config.ts` on 3360. The repository's own config points at 3335 and reuses a running server, so run plainly it would test the main checkout's code.
- `testdata` is a git submodule; in the lane it is a link to the main checkout's copy, which git sees as a type change. It is never staged: the orchestrator stages named paths only, and the lane worktree sets `skip-worktree` on `testdata` when it is made.
- OHIF's jest loads the built link, so neither its code nor its tests are real until the link holds the package's library needs.
- Each package appends to OHIF's `CORNERSTONE3D_6_MIGRATION_LOG.md` within its reserved M numbers.
- A Cornerstone gap is never worked around in OHIF (6.6).
- When an OHIF package is not ready, its agent slot goes to the library: three library agents run in that wave.

### 8.5 Your open items that the base carries

K1 writes these into `BASE.md`, and every OHIF check measures against them:
- **Ticket #99 (lane O13, `db5a0c3e53`)** is open at your word: its Playwright run has four known failures. Three are OHIF's M107 (`Scoord3dProbe`, and `SRHydrationArrowNavigation` twice): a 3D SR point that names a volume but no image is not shown or reached in a pane drawn from its images (run on 11 December: after the spec's scroll, the row click remounts the pane on its first image, with a warning that the reference is not viewable, and draws nothing; the pane does move, to the wrong place). This build fixes them (Q8; ticket #110 is no longer parked): OH35 stores the point with its frame of reference and no series, so scope places it; EF3 lets a Probe read its value on a stack image other than the first, and gives a point that names no image master's index; DP10 draws the point in a pane drawn from its images. The specs keep master's values, `[151, 173, 5]` and 291 (S27). FX28, the Cornerstone change the ticket named, is not needed for the navigation. The three specs stay named failures in `BASE.md` until L5's first move (the head of W36), which brings DP10 to OHIF; OH22 then verifies them. The fourth is a picture of M103 that waits for your yes or no (candidates in `~/cs6-api-backup/rendering/o13-pictures/`).
- **M106**, the orchestrator's choice of 1 December put to you: no OHIF pane gets a dimension group of its own; a view reference's group goes to the volume.
- **SL1** (`ebf87e893`), which L0 brings into OHIF: a slab of up to 10 mm on the default path is computed on the CPU, which can change OHIF pictures with a slab. K1 names each changed picture in `BASE.md` as a candidate for you (S6).
- The O13b lane folder was under `/tmp` and is gone; OH32 compares with `BASE.md`, not with it.

## 9. Risks, and what the plan does about each

| # | Risk | What the plan does | Where |
|---|---|---|---|
| 1 | **Throughput and rate limits.** 192 sessions at three agents; a rate limit stopped lanes for two to three hours at a time in the last build, once for 13 hours. | Filler packages keep agents busy; a lane resumes from its STATUS.md; the chains of 4.3 go first; cuts (section 11), never one that makes 6.0 worse than 5.x (R83). Before about W57 a delay is absorbed; in the tail it is not. At two agents the build is 97 waves (section 10). | 6.1, 10, 11 |
| 2 | **One OHIF lane, one link.** A break whose fix is not ready stalls the lane; two open breaks can block each other. | Break windows never overlap (4.2, rule 3); fixes that can land first do (OH3, OH4, OH5, OH8, OH10); the link never passes a library package before its OHIF-first fix; a break package is held unmerged until its window can open (6.3, step 8); the schedule check is rerun after every slip. | 4.2, 6.3 |
| 3 | **The switch-over window** (DP10, SG9, SG10 at W36 and W37) is the largest integration: the filter, the renderer and the mounts turn over together. | The position check (DP5) and `getShown` (DP7, DP8) land and are tested unwired first; the 5.x calls become writers of the record (R24), so tests, examples and OHIF keep running; every wave of the window runs Playwright `--next` and all of karma. | 5.10, 5.8 |
| 4 | **Hot files serialize the work.** `AnnotationTool.ts` has 13 editors, `SegmentationStateManager.ts` 13; OHIF's `commandsModule.ts` and `SegmentationService.ts` about 14 and 10. | One editor per file per wave (4.4), enforced by the schedule check's hot-file tags; the OHIF lane is single anyway. | 4.4 |
| 5 | **Parallel lanes write tests against names another lane removes** (seen in the last build). | The guard holds every removed name; after each merge the open lanes are searched and told to port (6.4). | 6.4 |
| 6 | **"Today" readings that were never run.** 176 of the 194 first rows. | Tests first, as pins of today, and no package starts before the rows that decide it have run (7.1). | 7.1 |
| 7 | **`UNDO_STATE_CHANGED` misses a trigger** when OHIF drops its six old ones. Its triggers live in six areas. | HS3 wires the annotation and segment lock triggers, GT5 the collection lock, and core fires the event for a direct push, undo or redo (HS1, R1); a viewport's record is no trigger any more (D4); UT1 fires each trigger of the agreed row before OH31 drops the old triggers; OH12 keeps them until then. | 5.5, 5.6, 5.15 |
| 8 | **Performance.** The filter on every mouse move; `getShown` recomputes; the voxel checks on undo; the writer's checks on a 512 × 512 × 300 `overwrite` threshold; the preview's compose during a drag; the store at 10,000 annotations; one undo ring for the page; up to nine labelmap mounts in OHIF's MPR; a large structure set imported in `addSegmentations`. | SP1 to SP4 measure first, each against a number; K6 puts counts in CI; HS8, LW3, LW8, DP7 and CO7 time their paths; the M3, M5 and M7 gates add the checks of 7.3. A number above its target stops the merge, and you hear of it. | 5.3, 7.3 |
| 9 | **The preview store is bigger than its packages**: about 150 sequences, a compose that must be incremental, and preview values (255) that live in the labelmap's own voxels, where statistics, the SEG export, surfaces and jobs read them today. | SP1 in M0; PV1 may start from its prototype; the large features' sequences go to MP1 to MP6; CP1 cuts the preview rules that rest only on 8.2, and CP10 asks you about the parts that touch agreed rows; PV1 writes a row of `v6-open-issues.md` naming each reader of the value 255 and the store's `committedAt` as the fix; jobs already read under the preview (PV8, LW8). | 5.3, 5.13, 11.3 |
| 10 | **The display layer could feed itself.** The labelmap mount paths write the registry at each scroll, so a mount could trigger a recompute that mounts again. | DP1 skips descriptors with `reference.kind === 'segmentation'`; DP7 recomputes only when the non-layer display sets change; SP4 counts the writes; a CI count asserts zero recomputes per scroll. | 5.10 |
| 11 | **The model stops checking anything** if the router or the grammar loses its factory or a member of the model's interface. | The factories and the interface are acceptance lines of HS2, DP2 and DP3; the model run is a step of every gate, through the kit's jest harness; rule changes go through a versioned copy first. | 7.2 |
| 12 | **Cuts were locked only by `annotation.isLocked`.** If the field went before the cuts left the store, a user could drag, erase or sculpt a cut. | CO1 lands at W11, long before AN6 (W26); GT2 reads the field until AN6 removes it. | 5.9, 5.6 |
| 13 | **Steps hold a stale segmentation.** The state is deep-cloned on every update while seven writers change it in place. | HS8 makes steps re-read their segmentation by id, with a test of a rename between a layer move and its undo; CO5 attaches the index view again after each clone; no check relies on object identity. | 5.5, 5.9 |
| 14 | **A name turns out wrong after the build starts.** | Every name is final before the go (Q3, settled, for the proposal's names; Q10 for this plan's own), so no package waits for a gate; the export snapshot and the guard show every name in each diff; a rename after the go needs your word and costs what section 12.1 says: one S package for a call, a codemod pass for a field, and an OHIF package and a link move once OHIF calls it. | 12 |
| 15 | **OHIF's SEG open meets M108** (the 3D four-up mounts nothing after a SEG) and its sync groups. | SP5 answers on today's link in M0; OH27 carries the fix; CP9 if SP5 says no. | 5.3, 11.3 |
| 16 | **`keepViewPlane` reverses a written rule** of upstream PR #2893 ("never fill an in-plane vector from the camera"), which since 5.10.0 draws a Length, and five other tools, in a pane of another orientation on the slice through its first click (a run of 11 December). | Q6, settled: a measurement is drawn only on its plane; DY1 rewrites the doc in `IViewport.ts` and `updatePlaneRestriction.ts`, and its tests hold the run's case; 5.x gets no fix for now, and the plan contacts nobody. | 13.1 |
| 17 | **Whole checks are flaky under load.** Karma drops a silent browser after 30 seconds; Playwright specs failed in parallel and passed alone; lanes compete for ports. | One kit lock for every full browser suite (karma and every Playwright run); a failed gate spec runs again alone; ports per lane; lanes run only their own karma files. | 6.2, 7.3 |
| 18 | **No 4D study and no PMAP study in OHIF's test data** (15 studies, none 4D, none with a PMAP). | OH19's lane check uses an OHIF jest of the `default4D` protocol; the 4D rows of OHIF are checked by hand at M2's gate (S7); the library's 4D rows run on synthetic volumes in jest and karma. OH37 is checked by its jest of the mount and by hand on a PMAP study. | 13.2, 5.17 |
| 19 | **Import cycles** among the store, the display layer and segmentation state. | One module of resolver slots (GT1), filled at `init()` by DP3 and SG1; no direct imports among the three (R64). | 5.6, 5.7 |
| 20 | **The default scope surprises OHIF users**: a measurement no longer crosses series. | It lands at M2 (W19), so you see it early; TMTV and the 4D mode set their scope in their protocols; the default is a one-line change if you want another. | 2 |
| 21 | **The OHIF lane tests the wrong tree.** OHIF's Playwright config points at 3335 and reuses a running server; `testdata` is a submodule that a careless stage would commit as a link. | The lane's own Playwright config on 3360 with a served-code probe; `testdata` never staged (8.4). | 5.1, 8.4 |
| 22 | **Your picture decisions sit on the chain.** OH27 re-baselines 20 SEG and RT specs just before the tail; DY1 changes MPR pictures at L2. | A picture the guide names lands while its candidate waits; you answer by the next milestone head (S6); a rejected picture becomes a fix package. | 7.3, 13.2 |
| 23 | **Packages run over their size** once their sequence ports are counted. | The nine largest features' ports are packages of their own (MP1 to MP7); IX1, IX11 and PV8 are sized with their ports; deleted lines do not count toward the stop (section 1). | 5.13 |
| 24 | **The base carries your open items**: #99's four failures, three of which this build fixes (Q8), M106's choice, SL1's pictures (section 8.5). | `BASE.md` names each; the OHIF check measures against it; M107's three failures leave it at L5's first move (the head of W36); OH22 (W44) then verifies them. | 8.5 |

## 10. Size, said honestly

- **Packages:** 192, each one agent session: 154 in Cornerstone and 38 in OHIF's lane (37 OHIF packages and the OHIF spike SP5). By size: 69 L, 105 M, 18 S (HS12 went from M to L on the night of 11 December, with the final lock rules). By milestone: M0 21, M1 22, M2 12, M3 28, M4 15, M5 24, M6 18, M7 41, M8 11.
- **Against the first version of this plan** (173): the reviews added K8 (the ledger split in two), the seven port packages MP1 to MP7, and cut DY6 (R79); your walk through the cuts on 11 December brought back five, AN7, AN8, DY6, DY11 and CO10 (Appendix F), and your decisions on undo the same afternoon added two, HS12 and OH33 (Appendix G), and the round on SR and PMAP that evening five, EF3 and OH34 to OH37 (Appendix H). Against the drafts: the orchestration draft had 165; the critical-path draft 148, because it folded the docs and codemod items into each package and merged small items; the risk-first draft 192 (about 175 sessions after pairing small ones) on two library lanes.
- **Waves at three agents** (at most one on OHIF, so two library agents whenever an OHIF package runs): **65**, with three idle agent slots. 192 sessions over three agents need 64 waves, so the end is one wave above the floor: DC4 runs alone in the last wave, MP7 and WP2 share W64, and the 63 waves before them are full.
- **Waves at two agents:** **97** (the schedule check with two slots).
- **Q4 and Q5 are settled** (both stay in 6.0, section 11.2), so no smaller variant is counted.
- **The critical chain:** 25 sessions; 22 in the library alone. None of the five packages that came back, nor the two added the same afternoon, nor the five added that evening, is on it.
- **What bounds the build:**
  1. *Throughput.* 192 sessions at three agents. With unlimited agents the build would take 25 sessions, so more agents would help, if the account allowed them.
  2. *The single OHIF link.* 38 sessions in one lane; break windows run one at a time; from W59 the removal is a chain (OH31, the removal pair SG17 and SG18, OH32 and DC3, then DC4), and the last ports and WP2 beside it set the end.
  3. *Rate limits.* Three agents is what the account holds; six went over the limit in the last build, and the orchestrator's own session draws on the same limit. Each stop costs two to three hours.
- **Time.** A session took 1.5 to 2.5 hours with its checks in the last build; with the merge and the sweep a wave is about three hours. 65 waves is about 195 hours: eight days of nonstop running. With rate-limit stops and your decision points, plan on four to five weeks. At two agents, 97 waves is about 291 hours, about twelve days nonstop, six to eight weeks with stops.
- **What would shorten it:** only cuts, or more agents. Reordering only avoids idle agents. No cut may make 6.0 worse than 5.x (R83).

## 11. Cuts

### 11.1 Cut by this plan

Each rests on a proposed row (8.2) or on no row, and the drafts agree or the cost is small. You went through them one by one on 11 December 2026, and an independent check tested each against released 5.x (5.28.1; the later runs of that day used 5.29.5, which `origin/main` became during the evening). By your rule, a cut that makes 6.0 worse than 5.x comes back, and a cut that loses nothing 5.x has stays (R83). Five came back as packages: ANNO-10 (AN7), ANNO-12 (AN8), DIME-11 (DY11), DIME-10 (DY6) and CONT-17 (CO10); Appendix F says why. The rows below stay cut. You can still bring one back before the wave named in section 13.3, except SEGM-18, which you do not want at all.

| Cut | Rests on | The drafts | What 6.0 loses, against 5.x | Saves |
|---|---|---|---|---|
| SEGM-18, a derived labelmap kept per image grid (R27) | 8.2 | all three | nothing that 5.x has: a labelmap derived from an RTSTRUCT is converted once, on the grid of the first viewport that asks, as in 5.x, and is read-only; another grid samples it in a pane drawn from its volume, and a pane drawn from its images finds no image to pair with, as in 5.x. You want one conversion and no conversion per grid at all (11 December) | one L |
| CONT-18, a renderer for a segmentation's own contours (R29) | no row | all three | nothing visible: the display layer adds the freehand contour tool wherever `getShown` lists contours; an app that removes that tool draws no own contours there, as in 5.x | one or two L |
| INTE-16 in full, a tool switch that ends the held gesture (R20) | 8.2 | all three keep the minimal fix | nothing: after E, B or Z during a drag, the old tool finishes the drag, as in 5.x, now as one step where 5.x records two; sequence 159 and the E half of 158 are restated | about half a session |
| TEST-9 and TEST-10, narrow fixes of C1, C14, C15 and C66 on today's code (R44) | no row | all three | nothing against 5.x, which has the four bugs too; 6.0 fixes them inside the packages that rewrite that code (AN3, HS5, LW8), and only an earlier beta goes without them | two S |
| The 8.2 row "OHIF's SR display path adds with one `addAnnotations` per display set" (R50) | 8.2 | all three | nothing: one `addAnnotation` per display item, as in 5.x. The reason first given here, that it keeps OHIF's SRPoint and SRRectangleROI records reaching its measurement service, was wrong: the SR round ran the display path, and it makes no records (the SR design) | the batch rewrite of the display path |
| The overlay menu's remove with no segmentation id | 8.2 | two drop it | nothing: 5.x's overlay menu never removes without an id, and the one other caller with no id, the RT viewport, is changed by OH20 | none |
| OSP-9, the PMAP of the data overlay menu drawn with the PMAP's own options (the SR map's optional item; its question 7) | no row | the SR design leaves it out | nothing: the overlay menu adds a PMAP as a layer in `hsv` at opacity 0.9, as in 5.x | one S |
| OSP-6's optional 3D half: the arrows of an SR pane step a 3D measurement by its view reference (the SR map's section 8) | no row | the SR design leaves it out: its arrows make no move for a 3D measurement | nothing: the arrows do not move to a 3D point, as in 5.x | part of one S |
| A toast for every refusal reason (OS-15) | the OHIF map, against the proposal's own row | the proposal's row says three reasons | nothing that 5.x shows: the five `ERROR_EVENT` messages of 5.x keep a toast, and OH10 shows every `'noTarget'`, whichever tool fired it (R81), so a brush or ClickSegment press with no segmentation keeps its toast; refusals that 5.x does not have, other than `'changedWhileRunning'`, `'maskPending'` and `'previewShown'`, show no toast, and the row and its lock icon say why (R54) | small |

Public calls that the proposal keeps and this plan would delete are not cuts: they save no work and break callers. Q7 settled them on 11 December: only `utilities.segmentation.thresholdSegmentationByRange` goes (section 12.4).

The proposal already puts §6.3's ReadingService, the avatars, the findings panel and the linked-series chip after OHIF's first step; they are not in this plan.

### 11.2 Agreed rows that only you could move

These rest on 8.1 rows, so the plan asked (Q4 and Q5, section 13.1). Both were settled on 11 December 2026: both stay in 6.0, because moving either would make 6.0 worse than 5.x (R83).

| Work | The agreed rows | Settled | Why it stays in 6.0 |
|---|---|---|---|
| DIME-12 to DIME-15 (DY7 to DY10): the 4D Labelmap per viewport | "Each viewport shows and paints the dimension group it shows of a 4D labelmap, and two viewports on the same group paint into the same voxels"; and decision 8, "the viewport's own group if the app set one … for the mask and for measurements alike", for its Labelmap half | Q4, 11 December: stays in 6.0 | In 5.x, an app's jump with `setViewReference` moves the volume and the 4D Labelmap with it, so image, mask and brush agree; in 6.0 that call gives the group to one pane, and without these packages the pane would show group 20 under the mask of the volume's group, and the brush would paint a group the user does not see. Panes side by side on their own dimension groups are also your goal for 6.0 (DY11). |
| GL-13 (LW9): the grow-cut tools gated, as jobs, with one step | "Every edit that a user makes with a library tool records an undo step"; the jobs row names "the grow-cut tools" | Q5, 11 December: stays in 6.0 | Cutting it would leave a segment that grow-cut paints at a new index with no entry and no binding, since LW6 stops `setActiveSegmentIndex` creating them: not listed, not lockable, not removable; 5.x does all three. OHIF names none of the grow-cut tools, but its ClickSegment extends `GrowCutBaseTool`, so LW9 reaches OHIF (section 4.2). |

### 11.3 Cut points during the build

Each has a moment to decide, before the first package it would cut starts; a trigger; what goes; and what it still saves at that moment. Without its trigger, the work stays in 6.0. A point that rests on an agreed row is your decision; the plan only proposes it. No point may take a part that 5.x already does (R83): the independent check of 11 December narrowed CP1, CP10, CP4, CP5 and CP9, and the part named "Never goes" in their rows stays even when the point is taken.

| Point | Rests on | Decide by | Trigger | What goes | What 6.0 loses | Still saves then | Who decides |
|---|---|---|---|---|---|---|---|
| CP0 | an addition, not a cut | W5, when SP4 reports (DP7 starts at W17) | SP4: `getShown` above 0.5 ms per viewport, or `getShown` with the filtered draw slower than today's draw on SP4's harness | nothing; an index per viewing direction, which §7 of the proposal leaves out on purpose, is added before DP7 | nothing | it costs one M | you |
| CP1 | 8.2 only | W8, when SP1 reports, and again W52 (before PV9 at W53) | SP1 over 4 ms per pointer event, or PV1 to PV3 more than half over their size | the preview rules that rest only on 8.2, by K8's table: N at the press (GL-24), `'maskPending'`, and the pointing rules of GL-22 and GL-23. **Never goes:** N on the last slice accepts the slice's mask, as 5.x does (sequence 162 is restated that way, not as "no accept"); and one of two ways out of a wait for a first mask stays: the decode of a waiting place is asked again when the AI is pointed back to it (GL-23's re-ask), or N scrolls and carries while a first mask waits, as N does in 5.x (the way CP4 leaves, if it is taken too) | N keeps the 250 ms wait of 5.x; Enter and N wait silently while a first mask computes (the wait is agreed, item 73; only its message goes); C91 stays, as in 5.x, except for the way out kept above; sequences 123, 165 and 170 are restated, and 162 as "N on the last slice accepts the slice" | about half a session across PV9 to PV11 | the plan |
| CP10 | 8.2 parts whose sequences carry 8.1 outcomes | W53 (before PV4 at W54 and PV11 at W56) | as CP1 | GL-17's mixed reopen when a viewport has left, and N over synchronized viewports (GL-24). **Never goes:** GL-17's rule "an accept keeps the voxels it decided, against older steps of other places": while an accept is applied, an older preview step of another place cannot show a voxel the accept decided, and undoing the accept gives the voxel back. It is the decided-voxel record in PV4's accept step (`preview/acceptStep.ts`) and the check in PV1's compose that reads it; sequence 146, both variants, stays in MP1. Without it, an erase over an older stroke of another view comes back at Enter, which 5.x keeps erased. **Kept too, on the safe side** (the first reviewer says it must stay, the second that it could go with no loss against 5.x; yours to release if CP10 is ever taken): GL-20's synchronizer hold, in PV7 (`preview/previewHold.ts`): a step whose undo or redo would take a view that a synchronizer moves along to another slice, while that view shows a stroke or a marker change, waits with one `'previewShown'` refusal; sequence 161 stays in MP5. Without it, such an undo moves the linked view, the move settles the view's strokes as a new step, and that push ends the redo, so Ctrl+Y fails where 5.x's Ctrl+Y works | undoing an accept after a viewport left writes back voxel by voxel, with no reopen (5.x writes 255 back with no record); with synchronized views, Ctrl+Z after N may not undo N as a whole, against 8.1's marker row (5.x never undid N as one step, C81); sequences 120, 150, 191, 200 and 216 retire | less than half a session across PV4 and PV11, and part of MP1 and MP5 | you (S2) |
| CP3 | 8.2 | W41 (before DP11 at W42) | the switch-over window (DP10 and SG9 at W36, SG10 at W37) ran more than two waves long | the retirement of `asNearbyProjection` and `imageURI` (DP11's DISP-19 part); `explain`'s `position`, which DP10 already built, stays | two dead public options stay until 7.0 | a third of a session | the plan |
| CP4 | 8.1 | W53 (before PV10 at W54) | PV1 to PV3 more than half over, or K8's table shows the AI's steps cost more than a session each | most of PV10, and PV11: marker changes as undo steps with their masks, Clear Markers as one undo step, N as one step, `'maskPending'`, the fixes of C68, C82 and C91; with them MP6 and MP5's N half. **Never goes:** a slim PV10 (`ai/ONNXSegmentationController.ts`, `ai/MarkerLabelmapTool.ts`) puts the Marker Guided decode's mask into the preview store as the mask of its viewport's place, never as a Labelmap Assist prediction, each new decode replacing the place's mask, as `createLabelmap` does in 5.x. Enter (`segmentation.acceptPreview`, after OH30) and N's accept (`interpolateScroll`, then the tool's `acceptPreview`) write it; Esc (`segmentation.rejectPreview`, after OH30) drops it, as in 5.x; Clear Markers removes the markers and drops it; leaving the slice keeps it for a later Enter, as 5.x does, or accepts it as its own step (the agreed 8.1 rule for a marker place), and never drops it as an untouched prediction. None of GL-22's prediction rules applies to it ("never where a marker was placed", "dropped when untouched at a leave", "Ctrl+Y takes it back first", "a Ctrl+Z of its own"), so one Ctrl+Z after a marker change undoes the marker's annotation step, as in 5.x, and a moved marker's mask is decoded again. OH30 then needs the slim PV10 in place of PV10 and PV11. PV3 removes `MarkerLabelmapTool`'s `shouldResolvePreviewRequests` override in any case | a marker change is undone with its annotation step, as in 5.x; the mask is decoded again after an undone move, not after an undone new marker (C82, as in 5.x); N stays accept, scroll and move, with the 250 ms wait of 5.x; C68, C82 and C91 stay, as in 5.x; about 25 sequences retire, fewer the ones the slim PV10 meets | about two sessions (the slim PV10 costs about one) | you (S2) |
| CP5 | 8.1 | W53 (before IX7 at W54) | the plan more than five waves late | IX7, the livewire's Ctrl+Z one node at a time. **Never goes:** IX6, whole, in `SplineROITool`, which the contour-segmentation spline inherits; by your rule of 11 December (R83) only IX7 may go. While a spline is drawn, Ctrl+Z takes back only the newest node and drawing goes on from the node before; Ctrl+Y puts the node back until a new node is placed. This holds for OHIF's Ctrl+Z, its Undo button and a direct `DefaultHistoryMemo.undo()`. The spline answers the drawing record's `takeBackNode`, `putBackNode` and `canPutBackNode`, and the per-click `doneEditMemo` and `createMemo` pair (`SplineROITool.ts:579-598`) goes, so the drawing is one step with no orphan per-click steps. Its own Backspace and Delete take back one node at any count, and its cancel and its end turn off the drawing's listeners (C92). 5.x takes back one node; a cancel would take back all of them | Ctrl+Z during a livewire contour cancels the drawing, as for other drawings, where 5.x's Ctrl+Z removed only a handle mark and left the path (C84); the livewire's half of C92 stays, as in 5.x; OHIF's Backspace cancels a livewire drawing; OH29 and OH31 then need IX6 but not IX7 | one M (IX7) | you (S3) |
| CP6 | 8.1 | W23 (before HS7 at W24) | M3 more than three waves late | HS7: named parts | an undo of a drag also takes back a later rename (C52), as in 5.x; the edit step keeps the restore of 5.x, read at undo time, with no comparison of data, so a hover or a render write never holds a step (the note in HS5 and HS6) | one L | you (S3) |
| CP7 | 8.1 | W36 (before CO9 at W37) | the plan more than five waves late | CO9's cut per set of contours that pass the scope (CONT-9); the test "a segment hidden in one viewport draws no cut there" stays in CO9's kept part | nothing that 5.x has: 5.x builds a cut from every contour of the segment and draws it wherever the contour representation is. A 4D contour segmentation's cut on another plane shows every group, and a PT pane with contour scope `'displaySet'` still draws the cut of CT contours. It weakens the agreed §5.4 item 37 ("drawn only where one of them passes"), so it stays your decision | part of one L | you (S3) |
| CP8 | 8.1 ("in 6.0") | W24 for CL3, W44 for CL2, W57 for DP14 | the plan more than five waves late at that moment | of CL3, CL2 and DP14 (`copyAnnotations`, `copySegment`, `addScopeKey`), each one not yet started | the accept flows of §4.6 and §4.7 and the cardiology keys of §4.16 wait for 6.1, and 5.x has none of them. OHIF's copy button keeps "add a segment, then copy"; the copy records no step, as in 5.x, and the first Ctrl+Z after a copy is used up by the add-segment step (OH13) with no visible change, where 5.x undoes the step before the copy; the copy cannot be undone in either version. All three are additions, so 6.1 adds them with no break. | one session per package not yet started | you (S3) |
| CP9 | 8.1 | W55 (before OH27 at W56); SP5's answer is known at W8 | SP5 says no, or the plan more than five waves late | OH27 (a SEG or RTSTRUCT opened in an ordinary pane) and the rest of OH28: Esc's drop of the read's preview before the remove (IX11), R48's removal from every pane that carries the SEG as a layer, one writer of `isHydrated`, the overlay menu's add and remove, and the toolbar. **Never goes:** OH28's removal half, for SEG and RTSTRUCT reads: Remove from Viewport (the unhydrate branch of `removeDisplaySetLayer`, `extensions/default/src/commandsModule.ts:203-210`) and the `SEGMENTATION_REMOVED` handler (`setUpSegmentationEventHandlers.ts:78-83`) take the read off the page list with the remove of OH20's `pageReads` helper, and keep `isHydrated = false`, as in 5.x; it then needs OH24 and OH25, not OH27. With OH27 gone, OH37 has no open step to join; what follows is this plan's reading, since the SR design does not treat CP9: OH37 then builds the PMAP open itself in `OHIFCornerstoneViewport` (Esc first, the mount of `[referenced series, PMAP]`, leaving the sync groups while the PMAP is first and joining them after, the loading bar and the missing-series handler), grows from S to about M, and needs OH36 and no longer OH27. OH24 has already removed `updateStoredSegmentationPresentation` and its calls, the kept SEG viewport's among them. Without it, a SEG removed in one pane shows again in every pane mounted later, and a deleted and reloaded SEG shows, editable, in every pane before Yes; 5.x does neither | the two SEG and RT viewports stay through the beta, showing their read through the `display` calls that OH20 and OH25 already use; M108 stays, as on 5.x's master; Remove from Viewport takes the SEG off the active pane and the page list, as in 5.x, and not off other panes that carry it as a layer | about one OHIF session: one and a half, less the half that OH37 then adds (this plan's estimate) | you (S3) |

CP2 is retired: its work, DY6, is in 6.0 and cannot be cut, since the cut makes 6.0 worse than 5.x (R79 reversed; R83).

### 11.4 What each cut retires

K8's ledger marks each row and sequence that a cut leaves without a 6.0 answer, with the expectation that replaces it, and DC3 writes the §5.4 item as "unchanged in 6.0, as in 5.x". The cuts that came back on 11 December retire nothing now: AN8 turns the two tests-first rows on an annotation with no frame of reference and on a slide (proposal 6574, 6575) green, and §5.4 item 5 is a 6.0 change again; DY6 keeps T5's single-slice cine row green; Q4 is settled, so the T5 pin on two viewports at different groups of a 4D Labelmap flips and item 40 is a 6.0 change.

| Cut | Rows of the two test tables | Sequences | §5.4 items |
|---|---|---|---|
| SEGM-18 (R27) | none | none | item 39, its per-grid part: one conversion, as in 5.x |
| INTE-16 in full (R20) | promise row "E, B and Z during a brush stroke, a handle drag and a sculpt": the old tool finishes the drag, as one step | 159 and the E half of 158, restated by K7 | item 83 |
| CP1 | promise row 6772's first half ("a press that waits says why") | 123, 165 and 170 restated; 162 restated as "N on the last slice accepts the slice", as in 5.x | none |
| CP10 | none: promise row 6751 stays whole, its strokes of two views over one voxel with GL-17's decided voxels, and its accept undone from another viewport while the first shows a marker with PV7's hold | 120, 150, 191, 200, 216; 146, both variants, and 161 stay | none |
| CP4 | the marker promise rows, except what the slim PV10 keeps (Enter, Esc, N's accept and Clear Markers reach the mask; a scroll keeps it) | about 25 of PV10's and PV11's, fewer the ones the slim PV10 meets | items 73, 74, 84 to 86 in part |

## 12. Names

### 12.1 Machinery first, names in one place

- **One barrel per namespace.** Each public call is bound in one file: `t/stateManagement/collections/index.ts`, `t/stateManagement/display/index.ts`, `stateManagement/annotation/index.ts`, `stateManagement/segmentation/index.ts`; events in `enums/Events.ts`; core's in `c/utilities/index.ts`. Library code calls the module functions; tests, examples and docs use the public names. The export snapshot (K4) lists every exported name of every published package, so a change shows in each diff.
- **Machinery before naming.** The gate (GT1), the router (HS2), the scope grammar (DP2), the image index (DP1), the places (DP6), the writer (LW1) and the preview store (PV1) land with no public name. Their names are bound by the package that completes the promise they make: GT5 for the lock calls, HS12 for their `recordHistory`, HS3 for the undo event (undo itself is the `DefaultHistoryMemo` of 5.x, D5), DP3 for the record.
- **What a rename would cost.** Every name is final before the build (Q3 for the proposal's names, Q10 for this plan's own), so this is the price of a change you ask for after the go. A call bound in a barrel, before its first OHIF caller: one S package (the barrel line, the library's tests and examples, the docs, the codemod and API-map rows). A field, an option key, a class static or a string value (`annotationKind`, `keepViewPlane`, `sourceRepresentation`, `segmentUID`, `collectionId`, `recordHistory`, `blendMode`, `'changedWhileRunning'`, `'previewShown'`, `'maskPending'`) is bound nowhere: renaming it is a codemod pass over every reader, test and example, priced per name, about one M each. After the first OHIF caller, add an OHIF package and a link move.

### 12.2 The final names (Q3, settled)

Every name of 6.0 is final before the build, as the proposal has it (Q3, settled 11 December), with your five renames: `collections.getItems` to `collections.getContents`; `setCollectionToolStyles(collectionId, styles)` to `setCollectionStyles(collectionId, style)`; `display.getViewportIds(id)` to `display.getViewportIdsWith(id)`; the refusal reason `'itemLocked'` to `'locked'`; `itemValue` in the answer of `display.explain` to `value`. There is no names gate and no freeze during the build: each package binds the name this table gives, and the export snapshot (K4) shows it in its diff. The proposal's seven `collections` undo calls are gone (D5): undo is the `DefaultHistoryMemo` of 5.x. OHIF's own names (`Protocol.display`, `MeasurementService.setCanChange`, `DataRow.canChange`, OHIF's readers) follow OHIF's own review.

"Kind" says what a rename would cost after the go (12.1). "New" marks a name this plan adds that the proposal does not have. Q3 did not cover these, since your "everything is final" was about the proposal's names: the plain "new" rows are final by Q10 (your "yes, next question"). The two rows marked as yours come from your decisions (D6, and the plain form of the collection style).

| Names | Kind | New | Built in | Published in |
|---|---|---|---|---|
| `display.setViewport`, `setDefaults`, `getViewport`, `store` | calls | | DP3 (W14) | DP3 |
| the scope kinds (`measurement`, `labelmap`, `contour`), values (`'displaySet'`, `'frameOfReference'`, `'same'`, `'any'`) and built-in keys (`displaySet`, `dimensionGroup`) | values | | DP2 (W10), DP3 | DP3 |
| `addAnnotation(annotation, { collectionId, viewportId })`, `getAnnotations({ … })`, `acceptAutogeneratedInterpolations({ viewportId })`; `addAnnotations`, `ANNOTATIONS_ADDED` | calls | | AN2 (W14), AN5 (W24) | AN2, AN5 |
| `Annotation.collectionId` | field | | AN2 | AN2 |
| `utilities.HistoryMemo.DefaultHistoryMemo`, with the `undo()`, `redo()`, `canUndo`, `canRedo`, `push`, `startGroupRecording` and `endGroupRecording` of 5.x, unchanged (D5), except that `undo()` and `redo()` now return `true` when something moved and `false` otherwise (S17 (b), the answer taken); a count given to `undo` or `redo` makes up to that many presses through the hook (HS1, by R83) | calls of 5.x | | HS1 (W11, the hooks), HS3 (W21, the library's rules behind them) | unchanged |
| `Events.UNDO_STATE_CHANGED` | event | | HS1 (fired by core, R1), HS3 | HS3 |
| `Segment.color`, `segmentUID`, `Segmentation.collectionId`, `sourceRepresentation`, the flat input of `addSegmentations` | fields | | SG1 (W27) | SG1 |
| `addSegmentations` returns a boolean; `getActiveSegmentation(viewportId)` read for the active flag; `SEGMENTATION_MODIFIED.viewportId` | call, field | | SG1, SG7 (W33) | SG1, SG7 |
| `collections.remove`, `removeAll`, `getContents`, `getCollectionIds`; `COLLECTION_REMOVED` | calls | | CL1 (W28) | CL1 |
| `collections.canChange`, `setLocked`, `isLocked`; `COLLECTION_LOCK_CHANGE`; `CHANGE_REFUSED` | calls | | GT1 (W9) | GT4 (W22), GT5 (W28) |
| `{ recordHistory }` on `annotation.locking.setAnnotationLocked`, `segmentation.segmentLocking.setSegmentIndexLocked` and `collections.setLocked` | option | new: your decision D6 | HS12 (W29) | HS12 |
| the reasons of `CHANGE_REFUSED`: `'locked'`, `'collectionLocked'`, `'view'`, `'hidden'`, `'noEditCollection'`, `'noTarget'`, `'changedWhileRunning'`, `'previewShown'`, `'maskPending'` | values | | GT1 | GT4 |
| `static annotationKind`, `'finding'`, `'toolState'` | static, values | | AN1 (W7) | AN1 |
| `ContourData.referencedImageId`; `Segmentation.activeSegmentIndex` | fields | | CO2 (W12); LW6 (W35) | CO2; LW6 |
| `display.getShown`, `getViewportIdsWith` | calls | | DP7 (W17), DP8 (W35) | DP7 |
| `display.setVisible`, `isVisible`, `setSegmentVisible`, `setRepresentation` | calls | | DP4 (W16) | DP4 |
| `SEGMENTATION_STYLE_MODIFIED`; `LabelmapStyle.blendMode`, `useSliceRendering` | event; fields | | SG6 (W32) | SG6 |
| `display.explain`, whose answer names `value` and `viewportValue` | call | | DP9 (W18) | DP9 |
| `Memo.segments` | field | new | HS9 (W44) | HS9 |
| `recordHistory` of the contour and labelmap utilities; `segmentation.copySegment` | option; call | | CU1, CU2, LW3, LW8 (W45 to W47); CL2 (W45) | the same |
| `setStartEndSlice` | call | | GT8 (W24) | GT8 |
| `collections.cancel` | call | new | IX11 (W53) | IX11 |
| `segmentation.acceptPreview`, `rejectPreview` | calls | | PV2, PV3 (W50, W51) | the same |
| `segmentation.hasPreview` | call | new | PV3 (W51) | PV3 |
| `'changedWhileRunning'`, `'previewShown'`, `'maskPending'` | values | | GT1 (the type); fired by LW7, PV7, PV10 | GT4 |
| `annotation.state.copyAnnotations`, where the proposal has it; `display.addScopeKey`, `removeScopeKey`; `HistoryMemo.undoStep`, `redoStep`, `Memo.canRestore`; the AI's three prompt classes | calls | | CL3, DP14, HS1, AN1 | the same |
| `annotation.config.style.setCollectionStyles(collectionId, style)` | call | new: your plain form, in place of the proposal's `setCollectionToolStyles` | AN7 (W21) | AN7 |
| `keepViewPlane` | option | | DY1 (W15) | DY1 |
| the object forms `getNumberOfAnnotations({ … })` and `removeAnnotations({ … })` | calls | | AN4 (W20) | AN4 |
| `ContourSegmentationData.frameOfReferenceUID`, `referencedImageIds` | fields | | CO6 (W32) | CO6 |
| a new option of `IslandRemoval` | option | | PV12 (W13) | PV12 |
| five fields of the key event details; `ToolAction.repeat` | fields | new | IX2 (W51) | IX2 |
| the optional dimension group of `utilities.getVolumeViewReferenceId` | option | | DY4 (W23) | DY4 |
| `utilities.getViewportDimensionGroup` | call | new | DY3 (W10) | DY3 |
| polySeg's `convertPolylinesToSurface`, the conversion of given polylines to a surface | call | new | CO4 (W12) | CO4 |
| internal: `beforeMove`, `beforeCanMove`, `afterGroupEnds`, `isGroupOpen`, `takeOrder`, `getLastPushOrder`, `getActiveStep`, the router's functions, `deliverHeldInput`, the writer, the job wrapper, the resolver slots, CO1's polylines function of the add-on | internal | | HS1, HS2, IX2, LW1, LW7, GT1, CO1 | never public |

### 12.3 Your six comments

**1. "make sure this is the latest commit on the 6.0 beta right?"** (on "Cornerstone3D at `ebf87e893`")
- It is not. `ebf87e893` is the head of `feat/slice-first-step-1`. `origin/beta` is at `399b742cb`, the 6.0.0-beta.2 version bump. The branch has 60 commits that beta lacks, counted from `1b3b2247e`, whose code is 6.0.0-beta.2 apart from version numbers. Beta's own six commits are two merges of this branch and four version and release bumps.
- Example: `git rev-list --left-right --count ebf87e893...origin/beta` answers `60 6`.
- Settled (Q2). Your words: "It seems like this branch is actually a head, right? So I guess we should do that". It moves no package's content; K1 takes its base numbers there, and DC4 writes the pull-request texts from there. The proposal's line can say "`feat/slice-first-step-1` at `ebf87e893`, 60 commits after `1b3b2247e`, the code of 6.0.0-beta.2".

**2. "i think we can also use it for SR and PMAP too right?"** (on "measurements, labelmaps, contours and surfaces")
- Settled 11 December (Q9). Asked "Should OHIF's special SR viewport be replaced by an ordinary pane in 6.0?", your answer: "yes should be"; asked "Should OHIF's special PMAP viewport also be replaced by an ordinary pane?", your answer: "yes".
- SR: a measurement SR opens in an ordinary pane (OH36). Its stored shapes are a view-only collection of that pane, dashed through `setCollectionStyles`; its loaded measurements are the read that OH26 makes, locked under `disableEditing`. By R83, `SRToolGroup`, `DICOMSRDisplayTool` and the `dicom-sr` module stay (section 5.17).
- PMAP: an image layer, so `display` is not involved and Cornerstone does not change. It opens in an ordinary pane over its series, with its colour map, opacity mapping, window, loading text and notice (OH37); `dicom-pmap` stays as the entry.
- Example: in 6.0, `display.getShown(viewportId).measurement` in an SR pane lists the SR's stored shapes; it lists no PMAP.
- Packages: EF3 and OH34 to OH37; OH9, OH22, OH26 and OH27 change (`sr-round/design.md`).

**3. "maybe this should be through collections api?"** (on `annotation.state.copyAnnotations`)
- Settled 11 December: it stays where it is. Asked "Should the copy call stay where it is?", your answer: "yes". Data calls stay with their data, and `collections` only lists, locks and removes a collection.
- Example: `annotation.state.copyAnnotations(annotationUIDs, { collectionId: 'consensus', recordHistory: true })`, bound by CL3 in the annotation barrel, as the agreed row has it ("`display.addScopeKey`, `segmentation.copySegment` and `annotation.state.copyAnnotations` are in 6.0").

**4. "do we need to deprecate this group key then?"** (on the annotation manager's group key)
- Settled by an agreed row: removed in 6.0, not deprecated. 8.1 decision 7 removes custom annotation managers from the public API, 6.0 is a major release, and OHIF has no manager of its own. A deprecation would keep the manager class alive and add a removal in a 6.x release.
- Example: `getAnnotationManager().getGroupKey(element)` goes; an app reads `getAnnotations({ toolName, FrameOfReferenceUID })`, and puts a group of annotations in a collection.
- Packages it touches: AN3 (the removal), K4 (the guard), DC3 (the guide).

**5. "what is collection redo and undo"** (on `collections.undo({ viewportId: 'right' })`)
- Settled 11 December: there is none. Your words: "I don't think it actually makes any sense. The under should be global, like whatever the pain is. So I would like to have it just undo of the global. I don't care if the last thing was on the pain B. That would cut scope, right?" Asked "Should undo stay the call OHIF makes today?", your answer: "yes".
- Undo and redo are `utilities.HistoryMemo.DefaultHistoryMemo.undo()` and `redo()`, as in 5.x, over one list for the page. The seven calls `collections.undo`, `redo`, `canUndo`, `canRedo`, `push`, `startGroupRecording` and `endGroupRecording` are gone; an app pushes and groups on `DefaultHistoryMemo`, as in 5.x. The library hooks into core, so a direct call honours the locks, takes back a node of a drawing and a step of a preview first, and stops while a button is held (D4, D5).
- Example: two panes, the left one editing `reader-a` and the right one `reader-b`. Reader A draws a Length, reader B an Angle, reader A a Probe. Ctrl+Z in either pane removes the Probe, then the Angle, then the Length.
- Packages it touches: HS1 (core's hooks), HS2 (the router), HS3 (the hooks set at `init()`), OH12, UT1, DC2 (the concept page).

**6. "these are not clear if it is about today or after 6.0"** (on the summary's behaviour changes)
- DC3 writes each of the 99 items of §5.4 as "5.x: … 6.0: …", and an item a cut leaves as "unchanged in 6.0, as in 5.x". This plan's own word "today" means the base, `ebf87e893`, so the guide does not use it.
- The proposal's summary writes its behaviour changes the same way, "5.x: … 6.0: …", as `cut-decisions.md` asks. That is a change to the proposal, not a package: it is made with the proposal's update before step 0, so the agents' briefs quote the rewritten text.

### 12.4 Removals beyond the proposal (Q7, settled)

The proposal keeps each of these public calls; the maps recommended deleting them. Settled 11 December. Asked "Should 6.0 delete six public calls that nothing uses any more?", your answer: "yes if we are sure they won't cause regression". Each was then read in 5.x (`origin/main`), in its examples, docs and tests, and in both OHIF branches. Only one is sure to lose nothing:

| Call | In 5.x | Result | Package |
|---|---|---|---|
| `utilities.segmentation.thresholdSegmentationByRange` | dead for every input: for volumes of one size it never matches a segment index and writes nothing, and for volumes of two sizes it throws; no caller in the library, the examples, the docs or OHIF | deleted in 6.0; the guide names `thresholdVolumeByRange` | LW3 |
| `BrushTool.interpolate`, `BrushStrategy`'s `interpolate`, `StrategyCallbacks.Interpolate` | no composition of the library defines the callback, so with the library's own strategies it does nothing; an app's own brush composition with an interpolate step is still called | kept, since that is not sure; PV3 removes only the `i` and `e` keys | PV3 |
| `HistoryMemo.replaceCurrentMemo` | works; its one library caller (`applyContourStroke.ts:213`) goes with HS10, and an app can call it | kept | HS10 |
| `ViewReferenceSpecifier.forceInPlaneVectors` | works (`updatePlaneRestriction.ts:97` reads it); the library never passes it, and an app can | kept, as the proposal has it: `keepViewPlane` wins over it | DY1 |
| `store.state.isMultiPartToolActive` | works: three input handlers read it, and nothing in the library sets it, so it is a switch for an outside tool | kept: the handlers keep reading it | IX4 |
| polySeg's `createAndAddContourSegmentationsFromClippedSurfaces` | exported; called by the contour display | keeps the proposal's name, since names are final as the proposal has them; its return changes as the proposal says (the polylines, no annotation added) | CO1, CO8 |
| `utilities.contours.updateContourPolyline` | works, with no replacement | kept public, and it asks the locks, as the proposal says | GT7 |

Keeping the six costs almost nothing; the deletions saved no work. `HistoryMemo.undoIf` was never on this list: the proposal keeps it with a fixed answer (§5.3, an 8.2 row), model sequence 19 calls it on the class that every gate swaps in, and keeping it costs nothing once the library stops calling it (R2).

## 13. Decisions

### 13.1 Yours, before the build

**Q1. Go?**
- Nothing starts until you say go: no worktree, no lane, no kit script.
- Example: in step 0 the orchestrator makes the working copies and moves OHIF's link from `323a2a0f7` to `ebf87e893`; then the first wave is K1, K2 and K7. K1 writes the kit into `plan/kit/` and runs both whole checks for `BASE.md`.
- Yes or no. Recommended: yes; the questions of section 13.2 can wait until their moments (Q2 to Q10 are settled).

**Q2. Settled 11 December, by you: build on `feat/slice-first-step-1` at `ebf87e893`, one branch per repository, nothing pushed.** Your words: "It seems like this branch is actually a head, right? So I guess we should do that".
- This answers your comment on the base. `ebf87e893` is the head of `feat/slice-first-step-1`, not of beta. `origin/beta` is at `399b742cb` (the 6.0.0-beta.2 bump of 22 November). The branch has 60 commits that beta lacks, counted from `1b3b2247e`, whose code is 6.0.0-beta.2 apart from version numbers; beta's own six commits are two merges of this branch and four version and release bumps.
- Example: every package is cherry-picked onto `feat/slice-first-step-1` in `~/dev/cornerstone3D`, and onto `feat/cornerstone3d-6` in OHIF; a 6.0.0-beta.3 is cut only when you say so (S8). This is your standing rule of one branch per repository.
- Nothing to answer. What was compared, on the remote, on 11 December: beta has no code the branch lacks (25 files of version numbers); the branch has 415 source files changed that beta lacks, among them the dimension group per planar viewport, `displaySetRegistry` and the mount with no mode, which the proposal builds on; and OHIF's link sits on `323a2a0f7`, which beta does not have.

**Q3. Settled 11 December, by you: every name is final before the build starts, and there is no names gate.** Your words: "I don't want to start and rename again, just we need to finalize all the names first", and, when the walk went group by group: "Yeah, everything is final, I don't know why you're asking me again, just was there anything that I asked you to revisit for the words?"
- Every name is final as the proposal has it, with the five renames you made: `collections.getItems` to `getContents`; `setCollectionToolStyles(collectionId, styles)` to `setCollectionStyles(collectionId, style)`; `display.getViewportIds(id)` to `display.getViewportIdsWith(id)`; the refusal reason `'itemLocked'` to `'locked'`; `itemValue` in the answer of `display.explain` to `value` (section 12.2).
- Example: OH19 runs on L2 as soon as its needs merge, with no gate before it, and HS12 binds `recordHistory` on the three lock calls as section 12.2 names it.
- Nothing to answer. The names this plan adds that the proposal does not have ("New" in section 12.2) were not part of Q3, since your words were about the proposal's names; they were put to you as Q10, which you settled the same evening.

**Q4. Settled 11 December by your no-regression rule (R83): the 4D Labelmap per viewport (DIME-12 to DIME-15; DY7 to DY10) stays in 6.0.**
- Why: moving it would make 6.0 worse than 5.x. In 5.x, an app's jump with `setViewReference` moves the volume and its 4D Labelmap together, so image, mask and brush agree; in 6.0 the call gives the group to one pane, which would then show group 20 under the mask of the volume's group (section 11.2).
- Nothing to answer. DY7 starts at W42.

**Q5. Settled 11 December by your no-regression rule (R83): the grow-cut tools stay gated jobs in 6.0 (GL-13; LW9).**
- Why: cutting them would make 6.0 worse than 5.x. A segment that grow-cut paints at a new index would have no entry and no binding (LW6 stops `setActiveSegmentIndex` creating them), so it would not be listed, lockable or removable; 5.x does all three (section 11.2).
- Nothing to answer. LW9 starts at W47. OHIF names none of the grow-cut tools, but its ClickSegment extends `GrowCutBaseTool`, so LW9 reaches OHIF (section 4.2).

**Q6. Settled 11 December, by you: a measurement is drawn only on the plane it was drawn on.**
- Asked "In 6.0, a drawn measurement shows only on the plane it was drawn on. Is that what you want?", your words: "if it's a measurement, all of our measurements are 2D measurements, we don't have a 3D measurement" … "what is a length tool in sagittal even? That's like a dot, right?" `keepViewPlane` goes in as the proposal has it (DY1). A segmentation is different: it draws in every viewport that may show it. The start and end rectangle tools keep their range of slices.
- The run of 11 December (`scratch/keepplane/`, `workflow7-result.json`): on 5.10.0 to 5.29.5, and on the 6.0 branch, a Length drawn on an axial slice is also drawn in a sagittal and in a coronal pane, on the one slice that passes within half a slice of its first click, and so are a Bidirectional, an Angle, an EllipticalROI, a CircleROI and an ArrowAnnotate; 5.9.1 draws none of them. The cause is upstream PR #2893 (commit `cd7f2799d`, first in 5.10.0). A browser run showed it in the 6.0 OHIF too.
- DY1 closes it in 6.0, and its tests hold that case: a Length drawn on axial is not drawn in a sagittal or a coronal pane through its first point. 5.x gets no fix for now: asked "Should the leak also be fixed in 5.x, as its own small pull request?", your answer: "lets fix it in 6.x for now".
- Nothing to answer. Nothing is asked about telling the PR's author: the plan contacts nobody.

**Q7. Settled 11 December: only `utilities.segmentation.thresholdSegmentationByRange` is deleted.**
- Asked "Should 6.0 delete six public calls that nothing uses any more?", your answer: "yes if we are sure they won't cause regression". Read in 5.x, in its examples, docs and tests, and in both OHIF branches, only this one is sure: it writes nothing or throws, and nothing calls it.
- Kept public: the brush's `interpolate` with its strategy callbacks, `HistoryMemo.replaceCurrentMemo`, `forceInPlaneVectors`, `store.state.isMultiPartToolActive`, and `utilities.contours.updateContourPolyline`, which asks the locks, as the proposal says; polySeg's `createAndAddContourSegmentationsFromClippedSurfaces` keeps the proposal's name, and its return changes as the proposal says (section 12.4). `undoIf` was never on the list.
- Nothing to answer. LW3 deletes the call at W46, and the guide names `thresholdVolumeByRange`.

**Q8. Settled 11 December, by you: the three failing SR specs are fixed in this build.**
- Asked "Should this build fix the three failing SR tests?", your answer: "yes we should fix the sccord3d probe not sure if we can use the scope to have that natively supported and get rid of the scoord3d probe?" `Scoord3dProbe` and `SRHydrationArrowNavigation` (twice) must pass again before 6.0, and ticket #110 is no longer parked.
- How (the SR design): your idea holds. OHIF stores a 3D SR point with its frame of reference, its position and a plane restriction from its points, and no series (OH35), so scope shows it in every pane of its frame of reference, on the slice it lies on; DP10 draws it in a pane drawn from its images; EF3 ports the released 5.x fix that lets a Probe read its value on a stack image other than the first. FX28, the Cornerstone change that #110 named, is not needed for the navigation. `Scoord3dProbe` keeps master's index, `[151, 173, 5]`: a run on OHIF master showed that 5.x reads the same voxel the 6.0 pane reads as place 13, counted the other way, so EF3 writes for a Probe that names no image the place 5.x's volume gives it (S27, settled by that run).
- Nothing to answer. The three specs leave the base's named failures at L5's first move (the head of W36), and OH22 verifies them (section 8.5).

**Q9. Settled 11 December, by you: OHIF's SR viewport and PMAP viewport give way to ordinary panes in 6.0.**
- Asked "Should OHIF's special SR viewport be replaced by an ordinary pane in 6.0?" (the plan had recommended no), your answer: "yes should be"; asked "Should OHIF's special PMAP viewport also be replaced by an ordinary pane?", your answer: "yes".
- The design (`sr-round/design.md`, from the map `maps/ohif-sr-pmap.md`, repaired after two readers): a measurement SR opens in an ordinary pane, its stored shapes a view-only collection dashed through `setCollectionStyles`, and a PMAP opens in an ordinary pane as a colour layer over its series. By R83, `SRToolGroup`, `DICOMSRDisplayTool`, `SRPointTool` and the modules `dicom-sr` and `dicom-pmap` stay, and so do `dicom-seg`, `dicom-rt` and `cornerstone.overlayViewportTools`, which OH27 meant to remove. Cornerstone gets no new name; its one change is EF3.
- Packages: EF3 (section 5.4) and OH34 to OH37 (section 5.17), with the round's "nothing is lost" rows as their acceptance; OH9, OH22, OH26 and OH27 change, and OH1, OH25, OH29 and OH32 take a line each. The round's two questions, S25 and S26, are settled by your "nothing new, just no regression"; its four differences from 5.x, S27 to S30, are settled (S27 by a run, S29 by your "No regression from 5 which means no for sr", S28 by the same words, S30 with nothing lost); its two points that rule R83 settles are R90 and R91.
- Nothing to answer here.

**Q10. Settled 11 December, by you: the six public names this plan adds are final as written.**
- Asked "Are these six new names fine as they are?", your answer: "yes, next question". Q3 made the proposal's names final, with your five renames; these six are the plan's own, from the maps. The first package to bind one is DY3, at W10.
- The names, each with the package that binds it (section 12.2):
  - `collections.cancel({ viewportId })` or `({ collectionId })`, Esc as one call (IX11, R15, R18);
  - `segmentation.hasPreview()` (PV3, R15);
  - `utilities.getViewportDimensionGroup(...)`, which group a viewport shows of a series (DY3);
  - polySeg's `convertPolylinesToSurface`, the conversion of given polylines to a surface (CO4, CONT-8). `getContourPolylinesFromClippedSurfaces` has left this list: Q7 keeps the proposal's polySeg name, and CO1's polylines function is internal;
  - `Memo.segments`, the segments a step declares (HS9, R5);
  - `ctrlKey`, `shiftKey`, `altKey`, `metaKey` and `repeat` on `KeyDownEventDetail` and `KeyUpEventDetail`, and `ToolAction.repeat` (IX2).
- Example: `collections.cancel({ viewportId: 'left' })` does what Esc does in the left pane (R18).
- Nothing to answer.

### 13.2 Yours, at a named stage

| # | Decision | When | Recommended |
|---|---|---|---|
| S1 | Settled 11 December with Q3: there is no names gate. Every name is final before the build, as the proposal has it, with your five renames (section 12.2), and your comments on names are answered (12.3). | — | — |
| S2 | CP4 (Marker Guided steps with their masks, and N as one step; a slim PV10 never goes) and CP10 (the preview parts whose sequences carry agreed outcomes; the decided voxels and the synchronizer hold never go) (8.1). | by W53, only if a trigger fires | keep, unless PV1 to PV3 ran more than half over |
| S3 | CP5 to CP9, each at its moment in section 11.3: the livewire's node by node (W53; the spline's never goes), named parts (W23), the cut per scope (W36), the copies and keys (W24, W44, W57), the SEG open (W55; OH28's removal half never goes) (all 8.1). | each by its moment, only if its trigger fires | keep |
| S4 | Q4: settled on 11 December, the 4D Labelmap per viewport stays in 6.0 (section 11.2). | — | — |
| S5 | The import of contour sets inside `addSegmentations` (8.2; its cost is an open point of 8.3). | at CO7 (W34), only if T3 and CO7 measure more than twice today's first-draw import of 10,000 contours | keep the import there; otherwise nothing is asked (R32) |
| S6 | Baseline pictures that change, each with a side-by-side picture: SL1's in OHIF (L0); DY1's planes in OHIF's MPR specs (L2); OH35's jump to a 3D SR point (the nearest image, 1.69 mm from the first point, where 5.x remounts the pane as a volume and shows the plane through the point; the label stays master's, S27); OH36's `SRHydration`, `ScoordRectangle` and `Scoord3dProbe` pictures where they change; OH27's 20 hydration specs. A picture the guide names lands while its candidate waits. | by the next milestone head: SL1's by W8, DY1's by W20, OH35's and OH36's by W46, OH27's by W59 | accept those the guide names |
| S7 | A 4D study for OHIF's checks: check the 4D rows by hand with the IDC study used in FX27 (idc-index and a local Orthanc), at M2's gate, or provide one outside `testdata/`. | by W19 | by hand |
| S8 | Push the two branches, open the pull requests, cut 6.0.0-beta.3. An earlier beta once the display API is complete (after M5) is possible; the plan does not assume it. | after W65 | decide then; nothing is pushed before |
| S9 | How a running job notices that its segmentation changed. 8.2 proposes a change count, which the library's own writes move; an app's raw voxel write does not, so model sequence 134's third check would be restated, against the agreed rows "its segmentation is edited" and "a change of its segmentation's voxels" stop a job. The model compares a fingerprint of what the segmentation holds: one pass at the job's end. Example: an app paints Liver on its own layer while interpolation runs; with the fingerprint the run is dropped with `'changedWhileRunning'`, with the count alone it lands. | by W33, before LW7 | the count, and the fingerprint pass when the count has not moved: the agreed rows stay whole, for one pass per job |
| S10 | Settled with S22 to S24 on the evening of 11 December. Two 8.2 defaults that change every 3D scene and every 2D pane drawn from its images (R28): (P1) a 3D viewport draws surfaces only unless a representation setting says otherwise, and (P2) a pane drawn from its images draws a surface as its cut. P2 is S24: a surface on a 2D pane shows its cut, whether the pane draws from its images or from its volume. P1 stays the default when nothing is set, narrowed by S22 (`representation: Labelmap` keeps drawing contour and surface data as a Labelmap); this follows from your words "nothing new, just no regression", as `cut-decisions.md` records it. Contour lines over a 3D view go (S23). Example, corrected after the check of 11 December (`workflow8-result.json`): in the proposal's table a Labelmap in a 3D viewport is not drawn without a setting (`explain` answers `'representation'`), so a SEG shows its surface in a 3D pane only when the record sets `representation: Surface`. OHIF's step that gives every 3D pane `representation: Surface` (OH20) is therefore required, not optional: with it OHIF shows the pictures of 5.x, and an RTSTRUCT becomes visible in "3D only", "3D main" and "3D primary", where 5.x and the branch show nothing of it; without it no SEG, Labelmap or RTSTRUCT is drawn in any 3D pane. 10 examples and 6 karma files set `representation`. SG8 and SG11 build it. | — | — |
| S11 | The 3D texture of a hidden labelmap (8.3, the proposal's open decision 9; R26): when the 3D path lets go of a volume, it evicts the texture sets nobody holds, as the planar slice path does. Example: hiding a SEG on a 3D viewport frees its texture; showing it again uploads it again. | by W36, before SG10 | yes |
| S12 | Settled 11 December. Asked "After you lock something, should redo be gone, as after any other new action?", your answer: "yes lock is a action"; by those words and by your decision D6 ("Yes a lock is a undoable action by the user for anything segment measurement whole collection"), OHIF's segment lock icon and measurement Lock pass `recordHistory` (OH33), so a lock or an unlock made in the panel is a step that Ctrl+Z takes back. The model's sequences 81, 126 and 149, which locked "in the panel" with no step, are restated in `undo-model-v35` (kept in version 36) as the user's lock in the panel, a step, with six more checks; 149 keeps an app's hold in two of them. | — | — |
| S13 | A lock call with `recordHistory` that finds the lock already set that way. (a) No step, no event, and redo stays, as 5.x's `setAnnotationLocked` fires its event only for a change; (b) a step that changes nothing: it spends a press and ends redo. Example: sequence 502. | by W28, before HS12 | (a), the answer taken on 11 December, told to you as one of six small edge cases with no objection; you can still change it; HS12 builds (a) |
| S14 | A lock step of the user, for a segment or a measurement inside a read that an app later locks with no step, as at a sign-off. (a) The lock step is not held: Ctrl+Z unlocks the segment inside the signed-off read; the read's lock still refuses every edit, and the read's next step is held; the segment stays unlocked if the read is unlocked later. (b) The lock step is held by its item's collection lock: it names that collection, and Ctrl+Z stops there until the read is unlocked. Sequence 510 of the model pins (a) (`undo-model-v35`, kept in version 36): rule 12 of R84. If the app locks each segment, as OHIF's SEG load does, rather than the read, its call takes the segment's lock over and the user's lock step changes nothing (S21 (b); probed on version 35, not pinned). | by W28, before HS12 | (a), the answer taken on 11 December, told to you as one of six small edge cases with no objection; you can still change it; HS12 builds (a) |
| S15 | Settled 11 December: a lock the user makes ends redo, like any new action (answer (a)). Asked "After you lock something, should redo be gone, as after any other new action?", your answer: "yes lock is a action". In 5.x a lock is no step: draw L1 and L2, Ctrl+Z (L2 goes), lock L1, Ctrl+Y, and L2 comes back. In 6.0 the lock is a push, a push ends every redo (the agreed row 6055), and L2 is gone. The eye, a rename and a lock set by code still end nothing. HS12 builds it, and §5.4 and the guide name it. | — | — |
| S16 | When `collections.remove` takes one read off the page and empties the undo list (D7), the other readers' preview steps (strokes, predictions, markers). (a) Kept: Ctrl+Z still reaches them (sequence 97c); (b) dropped with every preview step at any removal, so nothing is left to undo. | by W27, before CL1 | (a), the answer taken on 11 December, told to you as one of six small edge cases with no objection; you can still change it; CL1 builds (a) |
| S17 | What `DefaultHistoryMemo.undo()` and `redo()` return. (a) Nothing, as in 5.x; `CHANGE_REFUSED` tells an app why a press stopped; (b) `true` when a step, a node or a preview step moved, and `false` otherwise: an addition to core that keeps the agreed row 5996 ("returns `false`") for undo, now that `collections.undo` is gone. | by W10, before HS1 | (b), the answer taken on 11 December, told to you as one of six small edge cases with no objection; you can still change it; HS1 builds (b): `true` when something moved, `false` otherwise (5.x returns nothing, and no 5.x caller reads it) |
| S18 | A background job that ends while an app's group on `DefaultHistoryMemo` is open. (a) Core tells the library whether a group is open (`isGroupOpen`) and when it ends (`afterGroupEnds`), so the job waits and lands as a step of its own; sequence 115 passes because of it; (b) drop the rule: the job joins the open group, as in 5.x. | by W10, before HS1 | (a), the answer taken on 11 December, told to you as one of six small edge cases with no objection; you can still change it; HS1 builds both, as internal names (R3) |
| S19 | How far OHIF's Backspace reaches when it deletes, with no drawing in progress, and where the livewire tool's own Escape acts. (a) The selected measurements of the collections the pane edits, and the livewire's Escape only in the viewport of its contour (sequence 286; IX7); (b) every selected measurement on the page, as Ctrl+Z reaches every step, and the livewire's Escape from any pane. In OHIF's first step every pane edits everything, so nothing differs there. During a drawing nothing is asked: Backspace takes back a node of any drawing on the page and deletes nothing, as Ctrl+Z does (D4 with the agreed row 6044; sequence 263 as K7 restates it). | by W53, before IX7 (W54) and OH29 (W55) | (a), the answer taken on 11 December, told to you as one of six small edge cases with no objection; you can still change it; IX7 and OH29 build (a) |
| S20 | Settled 11 December, answer (b), taken by the same principle as S21, as `cut-decisions.md` records it (not asked). A recorded unlock of an app's lock, then undone: an app locks a read at sign-off with no `recordHistory`; the user unlocks it with `recordHistory`, works, and presses Ctrl+Z back past the unlock, which locks the read again. The lock that Ctrl+Z put back is the app's again, and Ctrl+Z stops at the read's next step, with one refusal, until the app unlocks with no `recordHistory`; Ctrl+Y of that unlock lifts it again only while the app has made no lock call on it since (rule 9 of R84). Run on the model: sequences 508 and 511 (`undo-model-v35`, kept in version 36). Two open cases of version 35 that rest on it are taken by the rules of version 36, with no question: an app whose only unlock passes `recordHistory` keeps its sign-off once Ctrl+Z takes that unlock back, so the guide tells an app whose Reopen must keep older steps reachable to unlock with no `recordHistory` (option (a), rule 16); and the redo of an app's group that holds the user's unlock and an edit waits until the app unlocks (option (a), rule 15). HS12 builds it. | — | — |
| S21 | Settled 11 December, answer (b). Asked "If an app locks a read at sign-off, can the user's Ctrl+Z still unlock it?", your answer: "no". The user locks a read or an item with `recordHistory`; the app then locks it at sign-off with no `recordHistory`: the app's call takes the lock over, so the lock counts as the app's from then on, the user's lock step changes nothing afterwards, and the read's steps wait until the app unlocks. Run on the model: sequence 510 and 507's last case (`undo-model-v35`, kept in version 36). The attack on version 35 found that the step's test "the lock is as I left it" was fooled when the app changed a lock and changed it back, so Ctrl+Y could lift an app's new sign-off and Ctrl+Z could bring back a lock the app had lifted. One rule closes it, and `cut-decisions.md` records it as following from your "no" to S21, made general: every lock call of code, with no `recordHistory`, on an item that is there, whether or not it changes the lock, ends every older lock step of the list on that lock (rule 5 of R84; sequences 512 and 513; version 35's open case in 511 taken as option (b), rule 17). HS12 builds it. | — | — |
| S22 | Settled 11 December, taken from your words "nothing new, just no regression" and not asked again, as `cut-decisions.md` records it: `representation: Labelmap` in a 3D viewport keeps drawing contour data and surface data as a Labelmap through the add-on, as 5.x and the branch do (the 5.x pictures 1 and 4 of the check of 11 December). The proposal's sentence "contour data only as a surface" is narrowed to the default, when nothing is set. Example: an app that passes type Labelmap for an RTSTRUCT on a 3D viewport sees a volume-rendered Labelmap in 5.x, on the branch and in 6.0. SG8 builds it. | — | — |
| S23 | Settled 11 December. Asked "May the contour lines that 5.x sometimes draws over a 3D view go away in 6.0?", your answer: "Yes". 6.0 never draws contour lines in a 3D viewport; contour data shows there as a surface (picture 2). The 5.x picture was a fault: only for contours imported from a set, only with the 3D camera exactly along their normal, the whole set at once, and it could blank the axial pane; OHIF users never see it, and the branch already draws none. SG8 builds it. | — | — |
| S24 | Settled 11 December. Your words: "we don't have any more stacked view ... Everything is a 2D rendering in Cornerstone 6 now." One rule for the one 2D viewport of 6.0: a segmentation drawn as Surface on a 2D pane shows its cut on the slice, whether the pane draws from its images or from its volume (picture 3; P2). The whole unclipped mesh that 5.x's `StackViewport` draws over an image does not come back. Drawing surface data as Contour through the add-on is separate and stays; the branch already does it for a pane drawn from images, where 5.x drew nothing. SG11 draws the cut (W38). | — | — |
| S25 | Settled 11 December. A Length saved in a report as two 3D points has no image and no plane of its own. Asked "Keep today's behaviour for a Length loaded as two 3D points, and just add a test for it?", your answer: "agree nothing new just no regression". Nothing is designed for it: the Length adapter can save it as 3D points, and the report reader loads them and builds the plane restriction from the points, the same in 5.x and on the branch (read, not run). The SR work adds one test that saves such a Length in an SR, loads it and pins where it is drawn; a fault it shows goes to you then (OH35). | — | — |
| S26 | Settled 11 December, taken from the same words and not asked again, as `cut-decisions.md` records it: a loaded SR point keeps the look it has today in stock OHIF, a Probe, a small circle with its pixel position and value. The earlier question about a cross rested on a wrong fact; your "yes" there was to "nothing changes on screen". Example: the prostate report's first point reads "(151, 173, 5) 291", on master and in 6.0 (S27). OH35 keeps the Probe's look. | — | — |
| S27 | Settled 11 December by a run, not by a question, as `cut-decisions.md` records it. The SR design expected 6.0 to show the image's place in the pane, `[151, 173, 13]`, where master shows `[151, 173, 5]`, and had not run 5.x. Run on OHIF master `6fe59945a0` with Cornerstone 5.18.3 (`workflow11-result.json`): after Yes and a click on the first point's row the label reads `(151, 173, 5) 291`, and the second point `(166, 197, 7) 291`, as the spec expects; 5.x remounts the pane as a volume of t2_tse_sag, whose order runs from instance 19 to instance 1, so its third number is 18 minus the 6.0 pane's place: the same voxel. By rule R83, 6.0 shows 5.x's label: for an annotation that names no image, the Probe writes the image's place in the order a volume of the pane's images would take (the existing `sortImageIdsAndGetSpacing`), so the pane and the MPR panes read the same numbers, as the branch's MPR panes already do. EF3 builds it; `Scoord3dProbe` keeps its values. A Probe the user draws on an image keeps the pane's own place, as on a 5.x stack, so on one pane drawn from its images a drawn Probe and a loaded point on the same voxel read 13 and 5; 5.x never shows both on one pane, though it already shows 13 on the stack and 5 in MPR for one voxel (read). The jump picture still changes (the nearest image, where 5.x shows the volume plane through the point) and goes to S6. | — | — |
| S28 | Settled 11 December, as 5.x, not asked: `cut-decisions.md` records that your answer to S29, "No regression from 5 which means no for sr", settles it by the same words. In 5.x, Ctrl+Z after Untrack All or a Save under `panelMeasurement.disableEditing` brings back the user's own measurements and the report's, the report's still locked; 6.0 does the same. The SR design had left the locked report's measurements without a step, since a step under a lock that code set stops Ctrl+Z; that answer is dropped. How OHIF records the removal so that its undo puts the locked measurements back without getting held is worked out on the model first (K7, before OH26 starts at W43): this lock and this step are OHIF's own, so it may record both the unlock and the lock again with `recordHistory` inside its group, and the redo of that group is checked too. The SR design names a second difference for such a report, at the load: R91's exception, under which Ctrl+Z right after Yes takes back the user's own Length where 5.x removes a loaded measurement. `cut-decisions.md` kept that exception on the evening with the SR design's question 4 (settled by R83, not asked); its working rule of the night says a difference the SR design names is not accepted unless you say so, so K7 tries 5.x's behaviour there too and reports, and what cannot match 5.x comes to you by W24, before OH9 starts (W25). | — | — |
| S29 | Settled 11 December, by you, as 5.x. Asked "When you click a measurement's row and the only pane on screen is showing an SR, what should happen?" (the SR design's answer was recommended), your answer: "No regression from 5 which means no for sr". The report stays in the pane, and the pane moves to the measurement's image, as 5.x does; the SR design's fallback, which put the measurement's series into the pane in place of the report, is dropped. The same for a SEG pane before Yes: it keeps the SEG and moves, as 5.x's SEG viewport does. OH22 and OH36 build it; the SR design's text on the jump fallback is rewritten for OH22's brief before W44. | — | — |
| S30 | Settled 11 December, taken with no question, as `cut-decisions.md` records it: nothing is lost. The PMAP pane keeps the pane's own tool group, so in MPR it stays in `mpr` and keeps its crosshairs; 5.x's PMAP viewport passes no tool group, so its pane drops to `default`. In a pane drawn from its images both are `default`. OH37 builds it. | — | — |
| S31 | A lock call on an annotation UID that is not in the store. The final model's rule (R84, rule 4) differs from 5.x there, and by R83 that needs your yes. Example: an app calls `annotation.locking.setAnnotationLocked('L9', true)` and only then adds the Length L9, or an app locks the UID of a Length the user has just deleted, and the user then presses Ctrl+Z. In 5.x the UID goes on the lock list, so L9 arrives (or comes back) locked. In the model the call changes nothing and warns, so L9 arrives (or comes back) unlocked (sequence 515). Stock OHIF does neither: its SR load locks after the add, and its SEG load locks segments that exist. A segment that does not exist, or whose segmentation was removed, is not part of the question: 5.x's `setSegmentIndexLocked` (5.29.5) throws for it, "No segmentation state found" for a removed segmentation and a type error for a missing index, so rule 4's warning loses nothing there and stays either way. (a) Keep R84's rule for a UID and name the difference in the guide, as the model does; (b) keep 5.x's lock-list entry for a UID that is not there, as a lock that holds no step, so an undone delete comes back locked and nothing is held; under (b) an app's unlock of that UID must also lift the entry, or it could never be lifted. | by W28, before HS12 | none given. Until you say yes to (a), HS12 builds (b), 5.x's behaviour, in `setAnnotationLocked`: K7 puts (b) on its copy of the model in W1, behind a switch, with the checks of sequence 515 that (b) changes restated, and a case where (b) cannot match 5.x comes to you with this question. If you say yes to (a), the orchestrator switches (b) off in the next copy of the model (section 7.2, item 6) and reruns every check before HS12 starts (W29); HS12 then builds the model's rule, and the guide names the difference |
| — | CP0, the index per viewing direction, if SP4 misses its budget (section 11.3). | W5 | add it only if SP4 misses |

### 13.3 Taken by this plan

You can reverse each one by naming it. "Last cheap" is the last wave in which reversing it costs no rework. R13, R26, R28 and R73 are no longer the plan's: they are S9, S11, S10 and Q3. R10, R17, R21's method half, R34's rename and R40 were Q7, which you settled on 11 December: of them only R17's deletion is taken. R8, R61, R62, R79, R80 and the second half of R31 were reversed on 11 December 2026, after your walk through the cuts; they keep their numbers (Appendix F). R55 and R56 retired that afternoon with your decisions on undo, and R49 with D8, which follows from your rule R83 and was not asked; R84 to R89 are the rules taken from the check of those decisions (Appendix G). R90 and R91 are the two points of the SR design that your rule R83 settles, with no question (Appendix H). On the night of 11 December, R84 became the seventeen lock rules of the final model, `undo-model-v36`, listed below the table; R89 and R91 changed with it (Appendix I).

| R | Decision | From | Package | Last cheap |
|---|---|---|---|---|
| R1 | Core fires `UNDO_STATE_CHANGED` for a direct push, undo, redo or size change, as it fires `HISTORY_UNDO` today | history D1 | HS1 | W11 |
| R2 | `undoIf` stays, answering whether it undid the step (the proposal's §5.3 and 8.2 row), and skips the library's hooks (R85); the library stops calling it. `replaceCurrentMemo` stays public (Q7) | history D2; model sequence 19, which every gate runs against the library's class | HS1, HS10 | W11 |
| R3 | `beforeMove`, `beforeCanMove`, `afterGroupEnds`, `isGroupOpen`, `takeOrder`, `getLastPushOrder`, `getActiveStep` are internal exports (the second to fourth for D5 and S18) | history D3; the check of your undo decisions | HS1 | W11 |
| R4 | Core's `undo()` asks `Memo.canRestore` (8.3, proposed yes); with one list, a step of an item that code locked holds every older step on the page, in every app (the accepted 8.3 row; D4, D6) | history D4 | HS1 | W11 |
| R5 | An app's own segment step joins the check once per step through a declared `segments` list | history D5 | HS9 | W44 |
| R6 | New browser tests go to karma and jest; the vitest browser suite stays out of CI | history D6; tests D5 | all | W1 |
| R7 | An add of a UID already stored throws; restores use the internal add | annotation-store D1 | AN3 | W19 |
| R8 | Reversed on 11 December 2026: records on images with no frame of reference are in 6.0 (AN8), because the cut left OHIF's X-ray and ultrasound SR measurements undrawn, which 5.x draws | annotation-store D2; your walk through the cuts | AN8 | W27 |
| R9 | The gate rows of 8.2 are built as written: one ask for the whole list, public functions ask and internal ones do not, locks asked again after a gesture | gate-annotations D1 | GT4 | W22 |
| R10 | settled with Q7: `updateContourPolyline` stays public, and asks the locks, as the proposal says | gate-annotations D2; Q7 | GT7 | — |
| R11 | MPR cuts leave the store before the gate (CO1, W11); from GT4 to CO8, polySeg's derived contours go through the gated public add, so a derived contour in a locked segment or collection is not drawn; no ungated export is added | gate-annotations D3 (risk-first P8 not taken) | CO1, GT4, CO8 | W22 |
| R12 | Every labelmap write goes through one writer | gate-labelmaps D1 | LW1 | W21 |
| R13 | moved to S9: how a running job notices its segmentation changed | gate-labelmaps D2 | LW7 | W33 |
| R14 | The active segment index is a field of the segmentation; `Segment.active` goes | gate-labelmaps D3 | LW6, OH11 | W35 |
| R15 | The preview and Esc calls are named `segmentation.acceptPreview`, `rejectPreview`, `hasPreview` and `collections.cancel`; the first two are the proposal's names, final by Q3, and the other two this plan's, final by Q10 | gate-labelmaps D4 | PV2, PV3, PV7, IX11 | step 0 |
| R16 | The writer and the job wrapper reach the ai and labelmap-interpolation packages as internal exports | gate-labelmaps D5 | LW1 | W21 |
| R17 | settled with Q7: `thresholdSegmentationByRange` is deleted, the one call of the list that is sure to lose nothing | gate-labelmaps D6; Q7 | LW3 | — |
| R18 | Esc is one library call, `collections.cancel`, with a `{ collectionId }` form for OHIF's Remove from Viewport | interaction D1 | IX11 | W53 |
| R19 | `deliverHeldInput` is internal | interaction D2 | IX2 | W51 |
| R20 | A tool switch during a held gesture gets the minimal fix: the brush's passive hook pushes nothing during a stroke | interaction D3 | PV3 | W51 |
| R21 | The brush's `i` and `e` keys go, in PV3 (§5.4 item 82); its `interpolate` method and strategy callbacks stay (Q7) | interaction D4 | PV3 | W51 |
| R22 | The removal half of "a drawing in progress is not a finding yet" in IX9; the utility half as one option of the contour index reader, in IX11 | interaction D5 | IX9, IX11 | W53 |
| R23 | A viewport's record, active segmentation, inactive switch and style live until the first `setDisplaySets` of that id shows other data | the proposal (§5.4 item 15; the 8.2 row on a viewport enabled again); three maps (risk-first P7 not taken) | DP4 | W16 |
| R24 | Between SG9 and SG17, the 5.x add, remove and visibility calls write the display record | segmentation-state D2 | SG9 | W36 |
| R25 | Derived surfaces and labelmaps stay in `representationData`, with `sourceRepresentation` naming the source; derived contours become a cache per plane | segmentation-state D3; CONT-10 | SG4, CO8 | W30 |
| R26 | moved to S11: the 3D texture of a hidden labelmap | segmentation-state D4 | SG10 | W36 |
| R27 | SEGM-18 is cut, and stays cut: you want one conversion, on the grid of the first viewport that asks, as in 5.x, and no conversion per grid at all (11 December) | segmentation-state D5; your walk through the cuts | — | — |
| R28 | moved to S10: the two 3D drawing defaults | segmentation-state D6 | SG8, SG11 | W33 |
| R29 | A segmentation's own contours stay drawn by the freehand contour tool; CONT-18 is cut | contours D1 | CO9 | W36 |
| R30 | `annotationUIDsMap` is a read-only view of the outer contours, unaccepted interpolations included | contours D2 | CO5 | W31 |
| R31 | OHIF's step 5 is required. Its second half, the cut of CONT-17's export fallback, was reversed on 11 December 2026: CONT-17 is in 6.0, widened (CO10, OH11), because with the cut an RTSTRUCT whose contours name no image cannot be exported, which 5.x can | contours D3; your walk through the cuts | OH11, CO7, CO10 | W33; W36 for its second half, as R80 |
| R32 | The import inside `addSegmentations` stands if it costs at most twice today's first-draw import; otherwise S5 | contours D4; 8.3 | T3, CO7 | W34 |
| R33 | Surface to Contour stays, and joins the conversion table | contours D5 | EF2, CO8 | W11 |
| R34 | CO1 adds an internal polylines function of the add-on beside `createAndAddContourSegmentationsFromClippedSurfaces`, which keeps feeding derived contours until CO8 gives it the proposal's return; its name stays (Q7) | contours D6; the dependencies review; Q7 | CO1, CO8 | W11 |
| R35 | "Shown" counts the tool group | display-scope D2 | DP7 | W17 |
| R36 | A follower's group change is heard by a tools listener on `DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED`; core gets no new event | dimension-groups D5, over display-scope D3; checked in `PlanarViewport.ts` | DP7 | W17 |
| R37 | Statistics on a 4D series are kept per dimension group shown; OHIF's mappings report the key of the item's own group | dimension-groups D1 (risk-first P4 not taken) | DY4, OH9 | W23 |
| R38 | The 4D labelmap becomes a dynamic volume to core, with a mirrored group that fires no event (Q4 settled: in 6.0) | dimension-groups D2 | DY7 | W42 |
| R39 | A 4D labelmap that covers some groups is read through a group map in core (about 40 lines) (Q4 settled: in 6.0) | dimension-groups D3 | DY8 | W43 |
| R40 | settled with Q7: `forceInPlaneVectors` stays, and `keepViewPlane` wins over it | dimension-groups D4; Q7 | DY1 | — |
| R41 | `setViewReference` keeps a group on a pane that shows no 4D volume, with a migration row | dimension-groups D6 | DY3 | W10 |
| R42 | `keepViewPlane` is built, and the upstream doc rule is rewritten | dimension-groups D7 | DY1 | W15 |
| R43 | The one plane angle lands with `keepViewPlane` | dimension-groups D8 | DY1 | W15 |
| R44 | Step 2's folded fixes ship with their restructures, with no beta between; TEST-9 and TEST-10 are cut | tests D1 | all | W1 |
| R45 | The model stays outside the repositories, and the kit runs it | tests D3 | K1 | W1 |
| R46 | OHIF is checked locally until the pull requests | tests D4 | K1 | W1 |
| R47 | With no pick, the active segmentation counts one hidden only by its eye; this changes the 8.2 row on the active segmentation, and OHIF needs no pick subscriber | ohif-segmentation D1; all three drafts | SG7 | W33 |
| R48 | Remove from Viewport of a SEG also takes it off every pane that carries it as a layer | ohif-segmentation D3 | OH28 | W58 |
| R49 | Retired on 11 December 2026 (afternoon): a restore moves the viewport its step names, as in 5.x, and OHIF's own steps name a pane (D8, R88); undo takes no viewport, so there is no "viewport given to `collections.undo`" | ohif-measurements D1; D8 | HS6 | — |
| R50 | OHIF's SR display path keeps one `addAnnotation` per display item; the cut stays because it loses nothing against 5.x, though the map's reason for it was wrong (the display path makes no records) | ohif-measurements D2; the SR design | — | W24 |
| R51 | Change Color goes off with Rename and Delete on a locked row, and asks before it writes styles | ohif-measurements D3 | OH10 | W31 |
| R52 | Step 4 (a loaded SR as a locked collection) is in 6.0 | ohif-measurements D4 | OH26 | W43 |
| R53 | The unload API (`collections.remove`, `removeAll`, `getContents`, `getCollectionIds`) is built by CL1; no map owned it | ohif-measurements D5 | CL1 | W28 |
| R54 | One refusal listener in OHIF: OH10 shows every `'noTarget'` (R81), and OH31 adds the three reasons of the proposal's row | OS-15 against OM-19 | OH10, OH31 | W31 |
| R55 | Retired on 11 December 2026 (afternoon): with one undo list (D4) there is no routing, so Labelmap steps name their collection from the start, for the collection lock only | history risk 5; D4 | LW1, HS9 | — |
| R56 | Retired on 11 December 2026 (afternoon): OHIF's undo stays `DefaultHistoryMemo.undo()` (D5), which reaches every step whatever its collection, so OH25 no longer waits for OH12; a SEG's collection is still set in OH25, with the pane maps | history risk 6; D5 | OH25 | — |
| R57 | `removeSegment`'s data clearing (C22, C67) is SG4's; C20 is EF2's; LW5 adds the gate, the boolean and the count | GL-8 against SEGM-2 and SEGM-8 | SG4, EF2, LW5 | W11 |
| R58 | The `ContourSegmentationBaseTool` override goes in DP10; SG9 adds the freehand tool per `getShown`; CO9 keeps the rest of CONT-14 | DISP-15 against SEGM-12 and CONT-14 | DP10, SG9, CO9 | W36 |
| R59 | The brush's `i` and `e` keys go in PV3, not IX2, since PV3 owns `BrushTool.ts` then; its `interpolate` method stays (Q7) | INTE-4 against GL-16 | PV3 | W51 |
| R60 | `keepViewPlane` has one owner, DY1; DISP-3 is dropped as the same work | DISP-3 against DIME-3 and DIME-4 | DY1 | W15 |
| R61 | Reversed on 11 December 2026: ANNO-10 is in 6.0 (AN7), in the plain form `annotation.config.style.setCollectionStyles(collectionId, style)`, because you want a collection level of style; the tool group level stays | annotation-store; your walk through the cuts | AN7 | W21 |
| R62 | Reversed on 11 December 2026: DIME-11 is in 6.0 (DY11), because you want panes side by side on their own dimension groups, a MIP among them | dimension-groups; your walk through the cuts | DY11 | W59 |
| R63 | The thin slice comes first, and `display/` reads annotations only through `getAnnotations`, `getAllAnnotations` and `getAnnotation` | the lead's rule 2; this plan | DP7 | W17 |
| R64 | The add-time resolution of a finding's collection moves into AN2; the resolver slots live in one module that GT1 makes, DP3 fills the display slots and SG1 the segmentation slot, and AN2 and HS2 only read them; the store's index by collection stays in AN4 | this plan; the dependencies review | GT1, AN2 | W9 |
| R65 | The gate's calls stay out of the `collections` barrel until GT5; `CHANGE_REFUSED` enters `Events` with GT4 | this plan | GT1, GT4, GT5 | W22 |
| R66 | `display`'s page-level eye is the hidden set of `annotationVisibility.ts` | this plan | DP4 | W16 |
| R67 | The dimension group reader (DY3) lands before scope's places, so the slice has no stub | the dimension-groups map | DY3 | W10 |
| R68 | The findings filter lands in two halves: the shown test in DP13, the position check and the contour branch in DP10 | risk-first P3 | DP13, DP10 | W18 |
| R69 | One OHIF lane, in its own worktree with mirrored `node_modules`, never two | the lead's rule; tests risk 12 | K1 | W1 |
| R70 | The interim Esc and Enter calls over today's internals (risk-first INT-00) are not built | this plan | — | W13 |
| R71 | No input shim: SG1 breaks the `config` input of `addSegmentations`, and OH8 closes it (risk-first P6 not taken) | this plan | SG1, OH8 | W27 |
| R72 | Break windows never overlap; a package that would open a second one is held | the schedule check | the orchestrator | W1 |
| R73 | dropped: it was your Q3, settled on 11 December (every name final before the build) | — | — | — |
| R74 | OHIF's hydrateseg protocol entries leave with the synchronizer in OH20, not with the protocol display in OH19 | risk-first | OH19, OH20 | W19 |
| R75 | OHIF's kind reader (OM-8) moves from OH7 to OH10 (made for the names gate, which went with Q3; it stays, as OH10 reads the kinds) | this plan | OH10 | W20 |
| R76 | OHIF's 4D statistics mapping (R37) lands in OH9, the first OHIF package on the link that carries DY4 | this plan; the dependencies review | OH9 | W24 |
| R77 | Spikes merge no code; PV1 may start from SP1's prototype | risk-first | SP1 to SP5 | W7 |
| R78 | Sequence 490 (the linked-series chip of §6.3) stays model-only | this plan | — | W61 |
| R79 | Reversed on 11 December 2026: DIME-10 is in 6.0 as DY6, because with the cut a Length on one dimension group of a single-slice cine shown as a stack is drawn on every group, where 5.x draws it on its own image only | the dimension-groups map; the owner-fit review; the independent check of 11 December | DY6 | W27 |
| R80 | Reversed on 11 December 2026: CONT-17 is in 6.0, widened to four parts (CO10, OH11, the guide), because 5.x exports a contour set that names no image and 6.0 with the cut threw | the contours map; the coverage review; the independent check of 11 December | CO10, OH11 | W36 |
| R81 | OHIF shows every `'noTarget'`, whichever tool fired it, with the brush's message of 5.x, from OH10 on, so a brush press and a ClickSegment press with no segmentation keep their toasts when LW2 and LW9 replace the `ERROR_EVENT` of 5.x | the dependencies review; the independent check of 11 December; the proposal's OHIF refusal row is 8.2 | OH10 | W31 |
| R82 | The sequences of the nine largest features are ported by seven packages of their own (MP1 to MP7), which touch tests only | the feasibility review | MP1 to MP7 | W60 |
| R83 | No cut and no cut point may make 6.0 worse than released 5.x. A cut that loses something 5.x has comes back; a cut point keeps the part that 5.x already does | you, 11 December 2026: "I don't want any regression so if the cut cause any regression we should have it back if not then I think it's fine" | all | W1 |
| R84 | The lock as a step (D6), as the final model `undo-model-v36` has it: the seventeen rules of "R84 in full" below this table. In short: a lock or an unlock that the user makes passes `recordHistory` and is one step; a lock that code sets, with no `recordHistory`, is code's and holds the steps that list its item or name its collection; an app's lock wins: it takes over a lock the user set (S21 (b)), it comes back as code's when Ctrl+Z takes back the user's unlock of it (S20 (b)), and every lock call of code ends the list's older lock steps on that lock, so a lock step older than the app's last call on that lock changes nothing, whether Ctrl+Z or Ctrl+Y reaches it; a lock the list set holds nothing; a lock call on a segment that is not there changes nothing and warns, where 5.x throws, and the model does the same for an annotation UID that is not there, a difference from 5.x that S31 puts to you, so until you say yes, 6.0 keeps 5.x's lock-list entry for an app's call on it (option (b)); a lock is kept while its item is out of the store; the gate for writes reads every lock | follows from your decision D6 (a step under a lock set with no `recordHistory` waits, for that case only); S21 (your "no") and S20 (by the same principle); the rule that closes the hole the attack on version 35 found, which `cut-decisions.md` records as following from your "no" to S21, made general; version 35's three open cases, taken by version 36's rules with no question; the model's sequences 495 to 515 | HS12 | W29 |
| R85 | `undoIf` is the call for code: it skips the library's hooks and asks only the step's own `canRestore`, so it pops exactly the step its condition names or answers `false`; `DefaultHistoryMemo.undo()` and `redo()` act as Ctrl+Z and Ctrl+Y, and the guide says so; `BaseTool.undo()` and `redo()` keep the signature of 5.x and no longer push the tool's pending step first | the check of the decisions: an app's own `undo()` from code got a spline node, a preview stroke or a refusal where 5.x popped its own step, worse than 5.x (R83) | HS1, HS3 | W11 |
| R86 | The library's hook reads each memo's own `collectionId` and `changes`, so a step an app pushes straight onto `DefaultHistoryMemo` is held as the proposal's `collections.push` would have held it; a memo with neither is applied, as in 5.x | the check of the decisions: with `collections.push` gone, nothing gave an app's own step its lock check | HS2 | W19 |
| R87 | A preview step goes before the list's next step only when it is newer, whether that step is held or not; a held next step stops the press with its one refusal, which OHIF shows for `'previewShown'` | the check of the decisions: a held newest step let older preview strokes go first, where 5.x undid the newest step first (R83); K7 restates the v33 note on sequence 484 | HS2 | W19 |
| R88 | OHIF's own annotation step names the active pane when it is planar and shows the measurement's frame of reference, else the first planar pane that does (5.x's search), else none; the step is recorded in every case, and `triggerCreateAnnotationMemo` keeps its `FrameOfReferenceUID` | D8; the check of the decisions: an active pane that cannot show the measurement moved no view, worse than 5.x (R83) | OH12 | W26 |
| R89 | In OHIF only a click on a lock passes `recordHistory` (the icons pass it by your decision D6 and your "yes lock is a action", which settle S12); the SEG and SR loads, restores, `addSegment`'s `isLocked` and `setSegmentLocked` pass nothing. OHIF's record of a measurement follows `ANNOTATION_LOCK_CHANGE`, so a lock that Ctrl+Z took back is not written back by the next eye click; and its `MEASUREMENT_UPDATED` write-back calls the lock only when OHIF's `isLocked` differs from the library's, then with `recordHistory`, so the Lock is a step and the eye, a rename and a recolour call no lock (rule 14 of R84; sequence 514). Stock OHIF calls it with no `recordHistory` after every update, which under rule 5 would take the user's lock over at every eye click. OHIF records no add step for a segment it adds locked | the check of the decisions; the attack on version 35 (`workflow11-result.json`) | OH33, OH13 | W32 |
| R90 | At the end of a reading (Untrack All, a Save, another report in simplified mode), a measurement the user locked is removed with the others, as in 5.x: before those removals OHIF unlocks it too and records the unlock and the removal as one undo step, so one Ctrl+Z brings it back locked; OHIF's two group commands count how deep they are, so the clear's own group joins that step; nothing new in Cornerstone | your rule R83, not asked (the SR design's question 3): in 5.x the Save clears a locked Length too and a saved report loaded again shows it once, where without this a lock keeps it and the report shows it twice | OH26 | W43 |
| R91 | Right after Yes, Ctrl+Z takes back the loaded measurements one at a time, as in 5.x: OHIF's `RAW_MEASUREMENT_ADDED` listener keeps today's create step for each loaded measurement, except, for now, for a report locked under `panelMeasurement.disableEditing`, which gets no step at the load; at its removal it gets steps, as in 5.x (S28). That load exception is a difference from 5.x that the SR design names; `cut-decisions.md` kept it on the evening with the design's question 4 (settled by R83, not asked), and its working rule of the night says a difference the SR design names is not accepted unless you say so, so K7 tries 5.x's behaviour there with S28's case, and what cannot match 5.x comes to you by W24, before OH9 (S28) | your rule R83, not asked (the SR design's question 4): in 5.x Ctrl+Z after Yes removes the newest loaded measurement, and Ctrl+Y brings it back | OH9 | W25 |

**R84 in full.** The lock rules of `undo-model-v36` (1,287 of 1,287 checks; its search of every order of up to six lock calls, edits, Ctrl+Z and Ctrl+Y finds no order with a problem in 137,256 orders for each of a measurement, a segment and a read). HS12 builds them, OH33 builds rule 14, and the guide carries rules 3, 4, 14 and 16.

1. A lock or unlock that the user makes passes `recordHistory`, as OHIF's segment lock icon and measurement Lock do (S12 (a)); when the call changes the lock it records one step, and a lock it sets belongs to the undo list.
2. A lock call with `recordHistory` that finds the lock already in that state changes nothing: no step, no event, and the redo stays (S13 (a)).
3. A lock call with no `recordHistory` is code's (an app's), as is a lock the page sets directly, and a lock it sets belongs to code.
4. A lock call on an item that does not exist (a UID not in the store, or a segment that does not exist or whose segmentation was removed) changes nothing, records nothing, ends no redo, does not count as a call of code, and warns, with or without `recordHistory`, just as for a contour of a segmentation or a hole. `collections.setLocked` has no missing case, because a lock is kept for a collection id that holds no items. For a segment this loses nothing, since 5.x throws there. 5.x puts a missing UID on its lock list instead; that difference is S31, and until you say yes to it, HS12 builds 5.x's entry for an app's call on a UID (option (b)), which K7 puts on the model in W1. A lock set before its item leaves the store, an annotation removed or a segment removed, is kept, and applies again when that item comes back by Ctrl+Z or Ctrl+Y, as 5.x keeps a UID's lock through a removal and a restore; the model keeps the lock in both cases, since its removals leave the lock sets alone, and K7 pins the spline's case in 507.
5. Every lock call of code on an item that is there, whether or not it changes the lock, ends every older lock step of the list on that lock: from then on those steps change nothing, and a press on one is spent with no refusal. In the model, each lock counts code's calls and each lock step stores the count.
6. A call of code that locks a lock the list set takes it over (S21 (b)): the lock is code's from then on, no lock event fires, and `UNDO_STATE_CHANGED` fires because the lock now holds steps; a call of code that changes nothing fires nothing, since the steps it ends list nothing and `canUndo` and `canRedo` answer as before.
7. A lock step lists no item and names no collection, so no lock holds it, including the lock it takes back; a held button, a drawing and a newer preview step still go before it.
8. A lock step's undo and redo apply only while code has made no lock call on its lock since the step was made, its item is there, and the lock is as the step left it, owner included; otherwise the step changes nothing, then and from then on. The item is known by its UID, its `segmentUID` or its collection id, and a lock step never throws.
9. Ctrl+Z of the user's recorded unlock of a code lock puts code's lock back, and that lock holds the steps under it again (S20 (b)); Ctrl+Y of that unlock lifts it again only while code has made no lock call on it since.
10. Only a lock that code set holds an undo or redo step that lists its item or names its collection: the press fires one `CHANGE_REFUSED` and `canUndo` or `canRedo` says no until code unlocks; a lock the list set holds nothing.
11. The gate for writes reads every lock, whoever set it: strokes, drags, drawings, Enter's accept, putting a preview step back, and a rename (OHIF asks `canChange` before it renames). A lock call asks the gate nothing.
12. A segment's lock step inside a read that an app later locks stays live: Ctrl+Z unlocks the segment, while the read's lock still refuses edits and holds the read's steps (S14 (a)).
13. Rules 5, 8 and 10 together mean that a press held by an app's lock goes on as soon as the app unlocks with no `recordHistory`, and that no lock step older than the app's last call on that lock can change it: an app's lock wins over an older redo, and an older step cannot bring back a lock the app has lifted. A lock step the user makes after that call still changes the lock, as rule 9 says (sequences 508 and 511).
14. OHIF's `MEASUREMENT_UPDATED` write-back (OH33, with R89) calls `setAnnotationLocked` only when OHIF's `isLocked` differs from the library's, and then with `recordHistory`, so only the Lock calls it, as a step, and the eye and a rename never do. The guide says that an app must not call a lock call with no `recordHistory` on every update, because each such call takes the user's lock over and ends the user's lock steps on it.
15. Version 35's open case in sequence 509 (the redo of an app's group that holds the user's unlock of the app's lock and an edit under it) is taken as option (a), unchanged: after the group's undo puts the app's lock back, Ctrl+Y is held until the app unlocks with no `recordHistory`, and the user's own unlock is new work that ends that redo. Version 36 still names 509's sixth check "(not decided)"; K7 renames it in `plan/model-v37`, so the port carries the answer taken.
16. Version 35's open case in sequences 508 and 511 (an app whose only unlock passes `recordHistory`) is taken as option (a): once Ctrl+Z takes that unlock back, the sign-off holds again and the steps under it wait for a code unlock, so the guide tells an app whose Reopen must keep older steps reachable to unlock with no `recordHistory`. Options (b) and (c) would let the user's Ctrl+Z change a signed-off read, against "an app's lock wins".
17. Version 35's open case in sequence 511 (an app that signs off again while Ctrl+Z has given its lock back) is taken as option (b), which rule 5 gives: the app's call ends the reopen's step, Ctrl+Y on it changes nothing, and the next Ctrl+Y is held until the app unlocks.

Rules 15 to 17 follow from the rules of version 36 and were not asked. Rule 5 follows from S21's decision, as `cut-decisions.md` records it. Where each rule is checked: 495 to 503 (rules 1 to 3, 7, 8 and 10), 504 (a direct redo held under an app's lock), 507 (a lock made while a spline is drawn; its last case also checks rule 6, since the takeover turns OHIF's Undo button off, and its redo check, as K7 extends it, rule 4's kept lock), 508 and 511 (rule 9, rule 16), 509 (rule 15), 510 (rules 6 and 12), 511 (rule 17), 512 and 513 (rules 5 and 13), 514 (rule 14) and 515 (rule 4). Rule 11 is checked where a write is refused under a lock: a stroke in 495 and 503, a drag in 496, a new Length in 497 and a rename in 514.

## 14. Lessons from the last build, applied

- **Agents.** Three at most; six went over the account's rate limit. A lane cut by a rate limit resumes from its STATUS.md; one that fails with a pending child run resumes by itself, even after a long limit.
- **Removed names.** After each merge, the open lanes are searched for the names just removed (6.4).
- **Checks.** A lane's check on a clean cherry-pick counts for the merged head; a merge with conflicts gets its own run. A spec that fails while suites run side by side is run again alone before a gate counts as red.
- **Ports.** Before blaming the code for "connection refused", look for another session on the port.
- **Nothing under `/tmp`.** macOS cleans it; the old kit there is gone and `record/fullcheck.sh` still points at it (K1 replaces it). The proposal's own build folder vanished the same way on 7 and 8 December, and so did lane O13b's folder, which OH32 no longer compares with.
- **One branch per repository.** Lane worktrees are detached and leave no branch behind.
- **A fork of a thread** never continues the parent's checks, merges or pushes, and never stops a process it did not start.
- **Design talk is not a go.** Nothing in this plan starts from words that sound like approval; only Q1's plain yes starts step 0 and K1.

## 15. When you say go

Nothing has started: no worktree, no task, no script, no message to another thread. (The only files written for this plan are this file, its copies before the reviews' repair, before the walk through the cuts, before the round on undo, before the third update and before the fourth update, the decisions (`cut-decisions.md`), the SR and PMAP round (`plan/sr-round/`, with its map `plan/maps/ohif-sr-pmap.md`), and the schedule check and the checks' findings in `plan/scratch/`.)

When you say go:
0. **Step 0, the orchestrator, with no agent.** It makes the lane worktrees `~/dev/cs6-lanes/{a,b,c,gate}` with plain git, each installed (Cornerstone allows it); makes `~/dev/ohif-lanes/a` by the recipe of `record/export-ohif.py`, with `skip-worktree` on `testdata`; and moves OHIF's link from `323a2a0f7` to `ebf87e893` by the recipe in `record/` (restore the ten `package.json`, detach, install, `build:esm`, set `6.0.0-beta.1` again). This is L0. Agents never run git writes or installs in the link.
1. **The first package is K1, the kit.** It writes `plan/kit/` with Node v24.15.0 and the pnpm shim on PATH, every `/tmp` path replaced, `bump-link.sh` for the orchestrator's later moves, and the OHIF lane's Playwright config; runs `fullcheck.sh` at `ebf87e893` and `ohif-check.sh` at `db5a0c3e53`; and writes `BASE.md`, with every red named and your open items of section 8.5.
2. **Beside it in W1:** K2 drafts the test ledger from the maps' test columns, and K7 runs this plan's seven rule changes that the final model does not hold, works out S28's case and puts S31's default, option (b), behind a switch, all on a copy of version 36 of the model (`undo-model-v36`, which holds the lock rules of R84). K8 writes the rest of the ledger in W6.
3. **After M0 (W8),** you get: the base numbers and their named failures, the two ledgers, which readings of "today" held, the five spike answers, and the model report. Any spike or reading that changes a package's work shows up there, before that package starts. CP0 is yours at W5 if SP4 misses.
4. **By W10,** a change to S17 or S18, if you want one, before HS1 starts (W11): their answers are taken. **By W28,** S31, a lock call on an annotation UID that is not there, before HS12 starts (W29); until you say yes to the model's rule, HS12 builds 5.x's lock-list entry. S27 to S30 need nothing more: a run settled S27, and S28 to S30 are settled. The names need nothing more: the proposal's are final (Q3), and so are this plan's own (Q10); the proposal's summary is rewritten with the proposal's update (12.3, comment 6).

## Appendix A. Every map item, and where it went

All thirteen maps: 231 items. 226 are held by a package (some split across two or three, as the note says); 5 are cut (section 11.1); none is lost. Five items that were cut came back on 11 December 2026 (Appendix F). The lock as an undo step (HS12, OH33) holds no map item: it is your decision D6 of the same afternoon (Appendix G). The thirteenth map, `ohif-sr-pmap.md`, came with the SR and PMAP round that evening (Appendix H); EF3, the design's port of a released 5.x fix, holds no map item.

**annotation-store** (16 items)

| Item | Package | Note |
|---|---|---|
| ANNO-1 | T1 |  |
| ANNO-2 | AN1 |  |
| ANNO-3 | AN1 |  |
| ANNO-4 | AN2 |  |
| ANNO-5 | AN3 |  |
| ANNO-6 | AN2, AN4 | the add-time resolution in AN2 (R64); the store's index by collection in AN4 |
| ANNO-7 | AN5 |  |
| ANNO-8 | AN6 |  |
| ANNO-9 | EF1 |  |
| ANNO-10 | AN7 | back in 6.0 on 11 December (R61 reversed), in the plain form `setCollectionStyles(collectionId, style)` |
| ANNO-11 | CL3 |  |
| ANNO-12 | AN8 | back in 6.0 on 11 December (R8 reversed), with rule 9's half of DISP-10 |
| ANNO-13 | AN5 |  |
| ANNO-14 | DP12 | with DISP-17 in one sweep |
| ANNO-15 | CL1 |  |
| ANNO-16 | DC3 |  |

**history** (15 items)

| Item | Package | Note |
|---|---|---|
| HIST-1 | HS1 |  |
| HIST-2 | HS1 |  |
| HIST-3 | HS2 | as one list for the page (D4) |
| HIST-4 | HS3 | with the library's hooks behind the undo call of 5.x (D5) |
| HIST-5 | HS4 | the rows that decide it are K6's |
| HIST-6 | HS5 |  |
| HIST-7 | HS7 |  |
| HIST-8 | HS8 |  |
| HIST-9 | HS9 |  |
| HIST-10 | HS10 |  |
| HIST-11 | CU1, CU2 | split by file: CU1 the stroke and operator utilities, CU2 Smooth, Decimate and the hole utilities |
| HIST-12 | HS11 |  |
| HIST-13 | OH4, OH12 | scheduled once, in OHIF: the dialog half in OH4, the commands in OH12 |
| HIST-14 | OH13 | scheduled once, in OHIF (= OM-16) |
| HIST-15 | HS6 |  |

**gate-annotations (GATE-n written GA-n)** (12 items)

| Item | Package | Note |
|---|---|---|
| GA-1 | T1 |  |
| GA-2 | GT1 |  |
| GA-3 | GT2, DP12 | GT2, without the 18 render-loop lines, which DP12 takes |
| GA-4 | GT3 |  |
| GA-5 | GT4 |  |
| GA-6 | GT5 |  |
| GA-7 | GT6 |  |
| GA-8 | HS11, GT7 | GT7; `KeyImageTool.setPoint` and the pleura deletes in HS11 |
| GA-9 | GT6 |  |
| GA-10 | CU1, CU2 | split by file, as HIST-11 |
| GA-11 | GT8 |  |
| GA-12 | GT4, WP1, WP2 | the skeleton in GT4, more rows in WP1, closed in WP2 |

**gate-labelmaps (GATE-n written GL-n)** (28 items)

| Item | Package | Note |
|---|---|---|
| GL-1 | K3, T2 | the layered page in K3, the pins in T2 |
| GL-2 | EF2 |  |
| GL-3 | LW1 |  |
| GL-4 | LW2 |  |
| GL-5 | LW3 |  |
| GL-6 | LW3 |  |
| GL-7 | LW4 |  |
| GL-8 | LW5 |  |
| GL-9 | LW6 |  |
| GL-10 | LW7 |  |
| GL-11 | LW8 |  |
| GL-12 | LW8 |  |
| GL-13 | LW9 | in 6.0 (Q5 settled 11 December) |
| GL-14 | PV1 |  |
| GL-15 | PV2 |  |
| GL-16 | PV3 |  |
| GL-17 | PV4 | its decided-voxel record is never cut (CP10, R83) |
| GL-18 | PV5 |  |
| GL-19 | PV6 |  |
| GL-20 | PV7 | its synchronizer hold is never cut (CP10, R83) |
| GL-21 | PV8 |  |
| GL-22 | PV9 |  |
| GL-23 | PV10 | a slim PV10 is never cut (CP4, R83) |
| GL-24 | PV11 |  |
| GL-25 | PV12 |  |
| GL-26 | PV13 |  |
| GL-27 | WP1, WP2 | the skeleton in WP1, closed in WP2 |
| GL-28 | DC3 |  |

**segmentation-state** (24 items)

| Item | Package | Note |
|---|---|---|
| SEGM-1 | T2 |  |
| SEGM-2 | EF2 |  |
| SEGM-3 | SG1 | with the gate of `addSegmentations` and its boolean |
| SEGM-4 | SG3 |  |
| SEGM-5 | SG2 |  |
| SEGM-6 | SG5 |  |
| SEGM-7 | SG4 | with the gate of a replaced source representation |
| SEGM-8 | SG4 |  |
| SEGM-9 | SG6 |  |
| SEGM-10 | SG7 |  |
| SEGM-11 | SG8 |  |
| SEGM-12 | SG9 |  |
| SEGM-13 | SG10 |  |
| SEGM-14 | SG11 |  |
| SEGM-15 | SG12 |  |
| SEGM-16 | SG11 |  |
| SEGM-17 | SG13 |  |
| SEGM-18 | cut | cut (R27, 8.2); you do not want it at all (11 December) |
| SEGM-19 | SG14 |  |
| SEGM-20 | SG17 |  |
| SEGM-21 | SG18 |  |
| SEGM-22 | SG15 |  |
| SEGM-23 | SG16 |  |
| SEGM-24 | SG17, SG18, DC3 | the concept pages in SG17 and SG18; the guide rows in DC3; the codemod rules in SG1 and SG3 |

**contours** (18 items)

| Item | Package | Note |
|---|---|---|
| CONT-1 | T3 |  |
| CONT-2 | CO2 |  |
| CONT-3 | CO3 |  |
| CONT-4 | CO5 |  |
| CONT-5 | CO6 |  |
| CONT-6 | CO7 |  |
| CONT-7 | CO1, CO8 | CO1; the polySeg function keeps adding derived contours until CO8 gives it the proposal's return, and its name stays (Q7) |
| CONT-8 | CO4 |  |
| CONT-9 | CO9 |  |
| CONT-10 | CO8 |  |
| CONT-11 | HS10 |  |
| CONT-12 | CO2 |  |
| CONT-13 | CO2 |  |
| CONT-14 | CO9 | CO9; the override removal in DP10 and the freehand tool per `getShown` in SG9 (R58) |
| CONT-15 | CO6 |  |
| CONT-16 | DC3 |  |
| CONT-17 | CO10, OH11 | back in 6.0 on 11 December (R80 reversed), widened: the import and the export in CO10, OHIF's `referencedImageIds` in OH11, the guide line in CO10 |
| CONT-18 | cut | cut (R29; no row) |

**display-scope** (21 items)

| Item | Package | Note |
|---|---|---|
| DISP-1 | T4 |  |
| DISP-2 | T5 |  |
| DISP-3 | DY1 | the same work as DIME-3 and DIME-4 (R60) |
| DISP-4 | EF1 |  |
| DISP-5 | DP1 |  |
| DISP-6 | DP2 |  |
| DISP-7 | DP3 |  |
| DISP-8 | DP4 |  |
| DISP-9 | DP5 |  |
| DISP-10 | DP6, AN8 | DP6; rule 9's half for images with no frame of reference in AN8 (R8 reversed) |
| DISP-11 | DP7 |  |
| DISP-12 | DP8 |  |
| DISP-13 | DP8, DP9, DP10 | measurements in DP9, segmentation reasons in DP8, `position` in DP10 |
| DISP-14 | DP14 |  |
| DISP-15 | DP10, DP13 | the findings half in DP13 (the slice), the rest in DP10 |
| DISP-16 | DP11 |  |
| DISP-17 | DP12 |  |
| DISP-18 | DP11 |  |
| DISP-19 | DP11 |  |
| DISP-20 | DP4 |  |
| DISP-21 | DC2 |  |

**dimension-groups** (15 items)

| Item | Package | Note |
|---|---|---|
| DIME-1 | T5 |  |
| DIME-2 | T4 |  |
| DIME-3 | DY1 |  |
| DIME-4 | DY1 |  |
| DIME-5 | DY2 |  |
| DIME-6 | DY4 |  |
| DIME-7 | DY5 |  |
| DIME-8 | DY3 |  |
| DIME-9 | DY5 |  |
| DIME-10 | DY6 | back in 6.0 on 11 December (R79 reversed) |
| DIME-11 | DY11 | back in 6.0 on 11 December (R62 reversed) |
| DIME-12 | DY7 | in 6.0 (Q4 settled 11 December) |
| DIME-13 | DY8 | in 6.0 (Q4 settled 11 December) |
| DIME-14 | DY9 | in 6.0 (Q4 settled 11 December) |
| DIME-15 | DY10 | in 6.0 (Q4 settled 11 December) |

**interaction** (20 items)

| Item | Package | Note |
|---|---|---|
| INTE-1 | T6 |  |
| INTE-2 | IX1 |  |
| INTE-3 | IX2 |  |
| INTE-4 | IX2 | without the brush's `i` and `e` keys, which PV3 removes (R59); the brush's `interpolate` method stays (Q7) |
| INTE-5 | IX3 |  |
| INTE-6 | IX4 |  |
| INTE-7 | IX5 |  |
| INTE-8 | IX6 | never cut (CP5, R83) |
| INTE-9 | IX7 |  |
| INTE-10 | IX8 |  |
| INTE-11 | IX9 |  |
| INTE-12 | IX11 |  |
| INTE-13 | IX10 |  |
| INTE-14 | IX10 |  |
| INTE-15 | IX11 |  |
| INTE-16 | PV3 | the minimal fix in PV3; the full rule cut (R20, 8.2) |
| INTE-17 | OH29 | scheduled once, in OHIF (= OM-17) |
| INTE-18 | OH6 | scheduled once, in OHIF (= OM-5) |
| INTE-19 | OH6 | scheduled once, in OHIF (= OM-6) |
| INTE-20 | DC3 |  |

**ohif-segmentation (OHIF-n written OS-n)** (18 items)

| Item | Package | Note |
|---|---|---|
| OS-1 | OH1 |  |
| OS-2 | OH3 |  |
| OS-3 | OH3 |  |
| OS-4 | OH8, OH11, OH25 | the data in OH8; the active index in OH11; the collection of a SEG or RTSTRUCT in OH25, with the pane maps (R56 retired) |
| OS-5 | OH10 |  |
| OS-6 | OH17 |  |
| OS-7 | OH8, OH18 | the event forwarding and the active flag in OH8 (OHIF first for SG7); the eye and the pick in OH18 |
| OS-8 | OH19, OH20 | the mode-entry page defaults in OH19; the rest in OH20 |
| OS-9 | OH19, OH20 | OH19, except the removal of the hydrateseg entries, which goes with the synchronizer in OH20 (R74) |
| OS-10 | OH24 |  |
| OS-11 | OH25 |  |
| OS-12 | OH27 |  |
| OS-13 | OH28, OH24 | OH24 removes `updateStoredSegmentationPresentation` with its calls, since it deletes the store methods that command uses; the rest in OH28, whose removal half is never cut (CP9, R83) |
| OS-14 | OH23 |  |
| OS-15 | OH15, OH10, OH31 | the commands in OH15; its toast settled as every `'noTarget'` in OH10 (R81) and three reasons in OH31 (R54) |
| OS-16 | OH16 |  |
| OS-17 | OH11 | with CONT-17's third part: the RTSTRUCT's `referencedImageIds` |
| OS-18 | OH32 |  |

**ohif-measurements (OHIF-n written OM-n)** (20 items)

| Item | Package | Note |
|---|---|---|
| OM-1 | OH2 |  |
| OM-2 | OH4 |  |
| OM-3 | OH5 |  |
| OM-4 | OH5 |  |
| OM-5 | OH6 |  |
| OM-6 | OH6 |  |
| OM-7 | OH7, OH10 | the service in OH7; the registration in OH10 |
| OM-8 | OH10 | moved from OH7 to OH10 (R75) |
| OM-9 | OH9 |  |
| OM-10 | OH10 |  |
| OM-11 | OH12, OH31 | part a in OH12; part b (the old triggers go) in OH31 |
| OM-12 | OH21 |  |
| OM-13 | OH20, OH22 | the measurement half in OH22; the contour half in OH20 |
| OM-14 | OH14 |  |
| OM-15 | OH26 |  |
| OM-16 | OH13 |  |
| OM-17 | OH29 |  |
| OM-18 | OH30 |  |
| OM-19 | OH10, OH31 | the listener started in OH10 for every `'noTarget'` (R81); the three reasons in OH31 |
| OM-20 | OH32 |  |

**tests-and-delivery** (15 items)

| Item | Package | Note |
|---|---|---|
| TEST-1 | K1 |  |
| TEST-2 | K2, K8 | the two test tables in K2; the sequences, bugs, §5.4 items, removals and the break ledger in K8 |
| TEST-3 | K3 |  |
| TEST-4 | K4 |  |
| TEST-5 | K4 |  |
| TEST-6 | K5 |  |
| TEST-7 | K6 |  |
| TEST-8 | K6, SP3, OH2 | the CI counts in K6; the base timings in SP3; OHIF's unload time in OH2 |
| TEST-9 | cut | cut (R44) |
| TEST-10 | cut | cut (R44) |
| TEST-11 | HS1, HS2, DP2 | stage 1 in HS1, stage 2a in HS2, stage 2b in DP2 |
| TEST-12 | OH1, OH2 | folded into OH1 and OH2 |
| TEST-13 | DC2 |  |
| TEST-14 | DC1 |  |
| TEST-15 | DC4 |  |

**ohif-sr-pmap (OSP-n)** (9 items; the map of the SR and PMAP round of the evening of 11 December, whose items the SR design changed by R83 and Q7)

| Item | Package | Note |
|---|---|---|
| OSP-1 | OH34 | the pins, written first |
| OSP-2 | OH34 | one add per display item; only the add of a stored UID is skipped, so every field of the measurement is still filled |
| OSP-3 | OH35 | 3D points placed by scope (your idea at Q8) |
| OSP-4 | OH36 | as the design changed it: the SR keeps its `dicom-sr` component, which tells a text SR from a measurement SR, and the pane stays in `SRToolGroup` (R83); the pane names the SR's stored copy and the page's list as `'view'` |
| OSP-5 | OH36, OH26 | as the design changed it: two collections, so Yes removes nothing and clears no style (OH36); the read, its lock and the end of a reading (OH26, R90) |
| OSP-6 | OH34 | nothing to build: the arrows never lived in the SR viewport; OH34 pins them. Held without its optional 3D half: the arrows do not move to a 3D measurement, as in 5.x (the SR map's section 8; section 11.1) |
| OSP-7 | OH36, OH37 | as the design changed it: `SRToolGroup`, `DICOMSRDisplayTool`, the `dicom-sr` module, `createReferencedImageDisplaySet` and `srProtocol` stay (R83, Q7); OH36 removes the KO display set call and the dead code of the SR viewport, OH37 the PMAP viewport component |
| OSP-8 | OH37 | `dicom-pmap` stays as the entry, with the ordinary viewport as its component (Q7) |
| OSP-9 | cut | the data overlay menu keeps adding a PMAP in `hsv` at 0.9, as in 5.x (section 11.1) |

## Appendix B. The model's sequences, by owning package

Each of the 326 sequences of the model (`undo-model-v36`) has one owner, which ports it as a test of the real library or of OHIF (section 7.2): the 305 of the proposal's Appendix B; 495 to 506, which version 34 added for the decisions of 11 December on undo; 507 to 511, which version 35 added for the lock decisions of that evening; and 512 to 515, which version 36 added for the hole that the attack on version 35 found, OHIF's write-back and the missing item (the proposal's update adds all of them). 306 are library-owned (118 of them by the port packages MP1 to MP7), 19 OHIF-owned, 1 model-only. All 326 also run at every gate through the model with the library's class, router and grammar swapped in. HS12 owns 508 to 511, and UT1 507, a spline locked while it is drawn, which needs the drawing record and the spline's node, as the attack on version 35 proposed; HS12 also owns 512, 513 and 515, and OH33 owns 514, OHIF's write-back. The sequence that K7 adds in `plan/model-v37` for S28's case is OH26's. The ledger (K8) starts from this table; where a brief finds a better owner, the ledger moves the row and says why.

| Package | Sequences | Count |
|---|---|---|
| HS1 | 18, 19 | 2 |
| HS8 | 34, 36, 38, 39, 40, 41 | 6 |
| AN1 | 491 | 1 |
| DY3 | 292 | 1 |
| DY5 | 272 | 1 |
| DP2 | 493, 494 | 2 |
| PV12 | 155 | 1 |
| DY2 | 293 | 1 |
| DP3 | 470, 471, 472, 473, 474, 475 | 6 |
| GT4 | 10, 20 | 2 |
| HS2 | 1, 2, 3, 4, 5, 6, 7, 8, 9, 14, 15, 17 | 12 |
| HS3 | 24 | 1 |
| HS5 | 21 | 1 |
| HS6 | 381, 506 | 2 |
| HS7 | 35, 43, 44, 45, 51, 52, 55, 62 | 8 |
| GT6 | 11, 47 | 2 |
| GT8 | 54, 61 | 2 |
| CL1 | 16, 26, 49, 505 | 4 |
| CL3 | 27, 50 | 2 |
| HS12 | 495, 496, 497, 498, 499, 500, 501, 502, 503, 508, 509, 510, 511, 512, 513, 515 | 16 |
| OH10 | 492 | 1 |
| SG7 | 345 | 1 |
| LW2 | 13 | 1 |
| LW5 | 23 | 1 |
| LW7 | 115, 134, 453 | 3 |
| LW8 | 78, 92, 93, 98, 98a, 107, 112, 117 | 8 |
| HS9 | 37, 42, 72, 73 | 4 |
| HS10 | 71, 109 | 2 |
| CU1 | 12, 48, 96 | 3 |
| CU2 | 63, 80, 94 | 3 |
| CL2 | 28, 29, 30, 31, 32, 33 | 6 |
| IX1 | 46, 60, 76, 91, 98c, 119, 141, 143 | 8 |
| IX3 | 344, 380, 410, 411 | 4 |
| IX4 | 58, 110, 131, 232, 234, 281, 284, 340, 444, 447 | 10 |
| IX5 | 209, 210, 420, 421, 422 | 5 |
| IX6 | 56, 100 | 2 |
| IX7 | 57, 59, 346 | 3 |
| IX8 | 116, 144, 176, 233, 290, 301, 442, 485 | 8 |
| IX9 | 79, 90, 95, 99, 113, 114, 139, 157 | 8 |
| IX11 | 98b, 140, 174, 175, 188, 206, 207, 208, 452 | 9 |
| PV1 | 172, 189, 190 | 3 |
| PV2 | 81, 126, 164, 187, 218, 225, 226 | 7 |
| PV3 | 81a, 85, 86, 88, 103, 159 | 6 |
| PV8 | 75, 84, 163, 167, 169 | 5 |
| PV9 | 53, 74, 97 | 3 |
| UT1 | 504, 507 | 2 |
| MP1 | 22, 101, 120, 128, 133, 146, 150, 166, 194, 219, 250, 251, 252, 274, 322 | 15 |
| MP2 | 64, 65, 66, 67, 68, 69, 70, 81b, 82, 83, 89, 97a, 108, 121, 130, 132, 138, 220, 224, 341, 362, 450 | 22 |
| MP3 | 102, 104, 111, 137, 186, 196, 253, 270, 271, 273, 303, 320, 347, 382, 440 | 15 |
| MP4 | 87, 97b, 97c, 106, 127, 129, 135, 142, 149, 152, 185, 198, 222, 448 | 14 |
| MP5 | 105, 122, 145, 147, 160, 161, 162, 165, 168, 173, 191, 195, 199, 200, 201, 205, 216, 217, 223, 482, 484 | 21 |
| MP6 | 25, 77, 81c, 123, 124, 125, 148, 154, 170, 171, 184, 221 | 12 |
| MP7 | 156, 158, 204, 212, 213, 230, 231, 235, 254, 255, 261, 262, 275, 287, 343, 443, 451, 454, 483 | 19 |
| OH27 | 445 | 1 |
| OH29 | 177, 263, 286, 348, 400, 441 | 6 |
| OH30 | 153, 197, 291, 360, 361, 446, 481 | 7 |
| OH31 | 265, 449, 480 | 3 |
| OH33 | 514 | 1 |
| model only | 490 | 1 |

## Appendix C. Where the drafts disagreed, and what settled it

| # | Question | The drafts | Settled | By |
|---|---|---|---|---|
| 1 | The order of the milestones | orchestration: data foundations, then history and the gate, then the display switch-over, then interaction and previews; critical-path: the store, gate and history with most of interaction, then display before the writer; risk-first: a walking skeleton of display first, then undo, the store, planes, segmentation data, drawing, the writer, previews, interaction | the slice first (M2), then the store, gate and history (M3), segmentation data (M4), the switch-over (M5), the writer (M6), drawings, keys and previews (M7), the removal (M8) | the lead's rule 2; the test of section 3; the schedule check |
| 2 | Is the walking skeleton thrown away later? | risk-first: no, it reads through an accessor; the others did not build one | no, with four changes (section 3); INT-00 and the input shim are left out | the code: `getAnnotations` and `getAllAnnotations` exist (`annotationState.ts:42, :60`) and ANNO-5 keeps them; the page-level hidden set exists (`annotationVisibility.ts:13`) |
| 3 | One OHIF lane or two | orchestration: two in some waves, with mirrored `node_modules`; critical-path and risk-first: one | one lane, in its own mirrored worktree | the lead's rule 5; tests-and-delivery risk 12 |
| 4 | How long a viewport's record lives | orchestration (R23) and three maps: until the first `setDisplaySets` shows other data; risk-first (P7): only across a disable and enable in one task | R23 | the proposal's own text (§5.4 item 15; the 8.2 row on a viewport enabled again); the preview places need the same comparison |
| 5 | The old `config` input of `addSegmentations` | risk-first: read with a warning until the removal; the others: removed, with an OHIF fix in the same link move | removed (R71) | the ground rule against shims; the lead's rule 9 |
| 6 | polySeg's derived contours between the gate and their cache | orchestration: through the gated public add (R11); risk-first: a private ungated add until the cache | R11, with no new export | the ground rule against shims; the gap is rare and inside two link moves |
| 7 | How many refusal reasons OHIF shows | orchestration and risk-first: three; critical-path: every reason | three (R54) | the proposal's row at line 5432 says three |
| 8 | Statistics keyed by dimension group | orchestration and critical-path: per group shown; risk-first: no group in the key | per group (R37) | the proposal's text in §3.4 and §4.14 |
| 9 | DIME-9, the cine of a viewport's own group | risk-first: cut; the others: keep | keep, inside DY5 (S) | cheap; C41 fixed |
| 10 | DIME-10, a stack of a 4D series reporting its group | risk-first: cut; critical-path: first to cut; orchestration: keep | cut (R79), then back in 6.0 on 11 December as DY6 | first kept as CP2, cut after the owner-fit review; the independent check of 11 December found the cut worse than 5.x for a single-slice cine shown as a stack (R83) |
| 11 | ANNO-10, a collection level of style | orchestration and risk-first: cut; critical-path: keep | cut (R61), then back in 6.0 on 11 December as AN7, in a plain form | you want it (your walk through the cuts) |
| 12 | The 4D labelmap per viewport | critical-path and risk-first: move to 6.1; orchestration: keep, first to defer | settled 11 December (Q4): stays in 6.0 | an 8.1 row; moving it would make a jump with `setViewReference` worse than 5.x |
| 13 | The grow-cut tools as gated jobs | risk-first: move to 6.1; the others: keep | settled 11 December (Q5): stays in 6.0 | two 8.1 rows rest on it; cutting it would leave a segment painted at a new index unlisted, which 5.x lists; OHIF names none of the grow-cut tools, but its ClickSegment extends `GrowCutBaseTool` |
| 14 | Who removes the brush's `i` and `e` keys (the drafts also removed its `interpolate`) | orchestration: PV3; critical-path and risk-first: the keys package | PV3 (R59); the `interpolate` method and its strategy callbacks stay public (Q7) | PV3 owns `BrushTool.ts` and `BrushStrategy.ts` in its wave |
| 15 | When DIME-8 (the dimension group reader) can land | orchestration: after DIME-5; critical-path: after its test rows | after its test rows (DY3, W10) | the dimension-groups map: "DIME-8 needs DIME-1 (a)" |
| 16 | When the names freeze | all three: before the build | before the build: every name final as the proposal has it, with your five renames (Q3, settled 11 December; the names gate this plan first chose is gone) | your words: "I don't want to start and rename again, just we need to finalize all the names first" |
| 17 | Who reports a follower's dimension group change | display-scope map: a new core event; dimension-groups map and all three drafts: a tools listener | the listener (R36) | the code: `PlanarViewport.ts:843-844` listens to `DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED`, which fires on the global target at the volume's setter |
| 18 | Work no map owned: the unload API, `copySegment`, Esc for one collection, the test of every `UNDO_STATE_CHANGED` trigger | all three add them | CL1, CL2, IX11, UT1 | §2.2 and 8.1 name them |
| 19 | Stale ids: gate-labelmaps cites gate-annotations' GATE-12, 14, 20 and 22, which do not exist (that map has 12 items) | orchestration and risk-first read them as CONT-11 (the merge), GA-10 (the operators) and GA-12 (the table) | as read | the gate-annotations map |
| 20 | Who fixes C20, C22 and C67 | three maps claim them | C20 in EF2; C22 and C67 in SG4; LW5 adds the gate (R57) | the segmentation-state map (SEGM-2, SEGM-8) |
| 21 | HIST-13, HIST-14, INTE-17 to INTE-19, which both OHIF maps also hold | — | scheduled once, as OHIF packages (Appendix A) | — |
| 22 | When a SEG or RTSTRUCT gets its own collection | the OHIF segmentation map: OHIF's first data step; the history map's risk 6: after OHIF's undo moves to `collections` | OH25, with the pane maps (R56 retired on 11 December: OHIF's undo stays `DefaultHistoryMemo.undo()`, so nothing waits for it) | the pane maps that must come with it |
| 23 | Which OHIF package closes `segment.active`'s removal | orchestration: OH8, with the input; critical-path: a later package | OH11 | the schedule check: one closer for both would hold the input break open for six waves |
| 24 | OHIF's kind reader (OM-8) in an early OHIF package | orchestration: OH7, on today's link | OH10 (R75) | it writes the name `annotationKind` into OHIF |
| 25 | The order of DP4 and AN6 on `annotationVisibility.ts` | orchestration: AN6 first; critical-path: AN6 first; risk-first: the setters first | DP4 first | the slice needs the setters; either order works |
| 26 | Where interaction goes | critical-path: with history (M2); orchestration: after display; risk-first: late | M7 | IX11 needs LW7, PV3 and CO5; IX8 needs DP4; the drawings need HS3 and HS5 |
| 27 | Size | 165, 148, 192 packages; 57, 50 and about 70 waves | 192 packages, 65 waves (187 and 63 before the third update; 185 and 63 before the round on undo; 180 and 61 before the walk through the cuts; 173 and 58 before the reviews) | section 10 |

## Appendix D. Facts checked for this plan

Read-only, on 10 December 2026, in both repositories and the plan folder.

- `ebf87e893` is the head of `feat/slice-first-step-1`. `origin/beta` is at `399b742cb` ("chore(version): Update package versions to 6.0.0-beta.2", 22 November). The branch has 60 commits beta lacks; beta has 6 the branch lacks: two merges of `feat/slice-first-step-1` (`1822cde80`, `ddf01ced8`) and four single-parent commits, the release commit of the beta major bump (`719a2e844`) and three version bumps (`c9adb039f`, `7a74d7f5b`, `399b742cb`). Their merge base is `1b3b2247e` (21 November), which `ddf01ced8` merged for beta.2; beta.2 differs from it only in version numbers (21 files, 52 lines).
- The main Cornerstone checkout has one uncommitted edit: `packages/tools/examples/mprFromStack/index.ts`.
- OHIF is at `db5a0c3e53` on `feat/cornerstone3d-6`, clean. The link worktree is at `323a2a0f7`, with ten modified `package.json`.
- `/tmp/cs6-api` no longer exists, and `record/fullcheck.sh` line 17 still puts `/tmp/cs6-api/bin` on PATH.
- `annotationState.ts` defines `getAnnotations` (line 42) and `getAllAnnotations` (line 60). `annotationVisibility.ts` keeps the page-level hidden set `globalHiddenAnnotationUIDsSet` (line 13).
- Esc's reject undoes through `DefaultHistoryMemo.undoIf` (`compositions/preview.ts:119`): the basis of R55, which retired with the one undo list on 11 December, and of R85, which keeps `undoIf` a plain pop.
- `BaseRenderingEngine.ts` disables a viewport id that is already enabled before it enables it again (lines 150-160): the basis of R23's comparison at the first `setDisplaySets`.
- `filterAnnotationsWithinSlice.ts` tests the in-plane vectors with `isEqual(0, dot(...))` at the default tolerance (lines 45 and 51): the basis of R43.
- `PlanarViewport.ts` listens to `DYNAMIC_VOLUME_DIMENSION_GROUP_CHANGED` (lines 843-844; handler at 2174): the basis of R36.
- `.github/workflows/test.yml` runs `test:unit` (jest) and `test:ci` (karma), and no vitest: the basis of R6.
- No package has an `api-extractor.json`: the basis of K4's export snapshot.
- `c/utilities/historyMemo/index.ts` was last changed by `5cfd10ae2` (#2817), so the model's port applies to it as it is.
- OHIF's `extensions`, `modes` and `platform` name none of `RegionSegment`, `WholeBodySegment` or `GrowCut`, but OHIF's ClickSegment tool extends `GrowCutBaseTool` (corrected on 11 December: `ClickSegmentTool.ts:117`; OHIF adds it in `initCornerstoneTools.js:117` and uses it in `modes/segmentation/src/initToolGroups.ts:48`), so LW9's gate reaches OHIF.
- The proposal's Appendix B has 305 sequences, numbered 1 to 494 with gaps and the letter variants 81a to 81c, 97a to 97c and 98a to 98c. The 222 items of the twelve maps were counted from their tables.
- The schedule check, rerun on 11 December after the walk through the cuts (`plan/scratch/sched/sim6.py` over `packages7.txt`; `sim6.py` is `sim5.py` with LW9's OHIF-first edge on OH10; `sim5.py`, `packages6.txt` and the first version's `sim4.py` and `packages.txt` are kept beside it): 185 packages, 63 waves, four idle agent slots, a critical chain of 25 sessions; 93 waves at two agents. Before the walk, `sim5.py` over `packages6.txt` gave 180 packages and 61 waves.
- Checked again for the reviews' repair, read-only:
  - OHIF calls `csTools.utilities.contours.acceptAutogeneratedInterpolations(element, {})` (`cs/utils/setUpAnnotationEventHandlers.ts:9`); the library's function takes an `AnnotationGroupSelector` today, and the event detail carries `viewportId`.
  - OHIF reads `segment.active` at `SS:887` and `SS:1073`, `cs/utils/generateSegmentationCSVReport.ts:70`, `dseg/components/LogicalContourOperationsOptions.tsx:117` and `platform/ui-next/src/components/SegmentationTable/SegmentationSegments.tsx:46`. `SS:1778` reads `active` from the library's representation entry, and `SS:2110-2118` forwards `SEGMENTATION_MODIFIED` with no `viewportId`, while `setUpSelectedSegmentationsForViewportHandler` returns early without one.
  - `cornerstone-dicom-sr/src/utils/addSRAnnotation.ts:105-108` types a record literal `Types.Annotation` with `isLocked: false`.
  - OHIF's `playwright.config.ts` has `baseURL` `http://localhost:3335` and `reuseExistingServer: !process.env.CI`; `testdata` is a submodule (gitlink `160000`).
  - The default `node` is v22.15.0; nvm holds v24.15.0 and v24.21.0.
  - `undo-model-v32/run.ts` imports its modules with a `.ts` extension and calls `page.pageHistory.undoIf(() => true)` in sequence 19 (lines 10587 and 10589); it never calls `replaceCurrentMemo`. The library's `historyMemo/index.ts` imports without extensions.
  - polySeg's `createAndAddContourSegmentationsFromClippedSurfaces` feeds both the MPR cuts (`contourCuts.ts:556`) and derived contours (`contourComputationStrategies.ts:77`).
  - 22 source files hold annotation record literals with `isLocked: `, `isVisible: ` or `isSelected: `, `handleContourSegmentation.ts` among them; 23 files call `triggerAnnotationCompleted` or `triggerContourAnnotationCompleted`.
  - The examples `segmentBidirectionalTool` and `segmentBidirectionalToolStack` call `segmentContourAction`; four core concept pages call `addSegmentationRepresentations` or `addLabelmapRepresentationToViewportMap`; `concepts/cornerstone-tools/annotation/visibility.md` uses the visibility pair.
  - OHIF registers its own `dicom-sr` and `dicom-pmap` viewport modules.
  - OHIF's migration log: M106 (no pane gets a dimension group of its own; "decided in task O13b, for the owner"), M107 (open, waits for Cornerstone; three SR specs fail), M108 (open, OHIF, also on master). Your memory notes: #99 and #110 kept blocked at your word of 1 December (as read on 10 December; #110 is no longer parked, Q8).
- Checked again on 11 December for the walk through the cuts, read-only (the check's findings with files and lines are in `plan/scratch/audit3-findings.txt`):
  - `ToolStyle.ts` asks four levels per property, annotation, viewport, tool group and default; the viewport and tool group levels hold a style per tool and a `global` one, the annotation level an `AnnotationStyle`.
  - The AI controller writes `this.tool._previewData.isDrag` (`ai/src/ONNXSegmentationController.ts:1395`), and `MarkerLabelmapTool` overrides `shouldResolvePreviewRequests` with a call of `hasPreviewData` (`ai/src/MarkerLabelmapTool.ts:64-79`): PV3's removals reach the ai package.
  - On OHIF's branch, `updateStoredSegmentationPresentation` (`cs/commandsModule.ts:590`) uses `addSegmentationPresentationItem` and `setHydrationForSegmentation`, which OH24 deletes; it is called at `cs/commandsModule.ts:378`, by `removeDisplaySetLayer`, by `setUpSegmentationEventHandlers.ts:80`, by `drt/getCommandsModule.ts:20` and by the SEG viewport (`OHIFCornerstoneSEGViewport.tsx:210`). The SEG viewport clears at 136, 217 and 231; the RT viewport removes with no segmentation id at 172.
  - `AnnotationToPointData.ts:10-11` still throws for a contour with no image.
- Checked again on the afternoon of 11 December for the decisions on undo, read-only:
  - `undo-model-v34` differs from `undo-model-v33` in three files only (`run.ts`, `collections.ts`, `historyMemo.proposed.ts`). Run from its folder it prints 1,212 of 1,212 checks passed; with `UNDO37B=0`, 1,158 of 1,160; with `UNDO37B=0 GLOBALUNDO37=0`, 1,160 of 1,160. Its router takes the flags `oneList`, `directMoves`, `lockedReason` and `removeEmptiesList`, and its core class adds `beforeCanMove`, `afterGroupEnds` and `isGroupOpen`.
  - On the branch, `setAnnotationLocked(annotationUID, locked)` and `setSegmentIndexLocked(segmentationId, segmentIndex, locked)` take no option and record no step, and `setSegmentIndexLocked` throws for a segmentation that is gone (`segmentLocking.ts:64-89`). The proposal names no return value for the lock calls.
  - Core's `historyMemo/index.ts` fires its history events by name on core's event target (`'CORNERSTONE_TOOLS_HISTORY_UNDO'`), the way R1 has core fire `UNDO_STATE_CHANGED`.
  - The schedule check, rerun for this round (`plan/scratch/sched/sim6.py`, unchanged, over `packages8.txt`): 187 packages, 63 waves with two idle agent slots, a critical chain of 25 sessions, no order error; 94 waves at two agents.
  - OHIF on its 6.0 branch: `undo` and `redo` call `DefaultHistoryMemo.undo()` and `redo()` (`cmd:2008-2013`). The measurement Lock is `toggleLockMeasurement` (`cmd:968`), which flips OHIF's record, and `IMS:455` writes the lock back with `setAnnotationLocked(uid, isLocked)` on every update. The segment lock icon is `toggleSegmentLockCommand` (`cmd:1789`), through `SS.toggleSegmentLocked` (`SS:1155`) to `_setSegmentLockedStatus` (`SS:2049`), which `setSegmentLocked` and `addSegment`'s `isLocked` (`SS:1012`) share. `triggerCreateAnnotationMemo` (`cmd:2376-2400`) records no step when no pane shows the measurement's frame of reference.

- Checked again on the evening of 11 December for the third update, read-only:
  - `origin/main` is `7a6af7983` ("Update package versions to 5.29.5"); during the evening the harness's own fetch moved it from 5.28.1, which the morning's regression check read (`cut-decisions.md`).
  - `ad00cdf38` ("read ProbeTool value on stack images other than the first", #2968), the fix that EF3 ports, is in `origin/main` and not in `ebf87e893`; the first version bump after it is 5.29.2 (`0ab244852`).
  - The schedule check, rerun for this update: `sim6.py` over `packages9.txt`, and `sim7.py` (sim6 with OH34 as an OHIF-first fix of AN3 and DP10) over the same file, give the same order: 192 packages (154 in Cornerstone, 38 in the OHIF lane), 65 waves with three idle agent slots, 15 link moves, a critical chain of 25 sessions, no order error; 97 waves at two agents. It is the placement of the SR design's own trial (`sr-round/sched/run-c.txt`), with three needs added (OH22 on OH35 and EF3, OH26 on HS12) and one hot tag dropped (HS10's `HM`), none of which moves a package. Two readers then found W21 and W23 each with two editors of one file of section 4.4 (HS3 and AN6; DY4 and AN5); hot tags were added to HS3, DY4, AN6, GT7, AN2 and IX5 (`packages9.txt` names each file), and both scripts, run again, give the same totals and the same order as each other: 63 packages in other waves, all between W21 and W46, and no wave with two editors of one tool file that the packages' Owns cells name (`scratch/third-repair/atoms.py`). The first run is kept as `sched9-before-repair.*`.
  - The table check (`scratch/verify_plan7.py`) over this plan: 192 packages, each in one wave and one row of 4.1; 549 needs, all to earlier waves; no wave with more than three packages or two OHIF packages; PROBLEMS: 0.
- Checked again on the night of 11 December for the fourth update, read-only (nothing was run in a repository, and Python ran with `-I`):
  - `undo-model-v36`, from the model writer's runs in `undo-model-v36/scratch36/`: `final-default.txt` ends "1287 of 1287 checks passed"; `final-d0.txt` (`LOCKS37D=0`) ends "1260 of 1260 checks passed" and is byte for byte version 35's default output (`v35-default.txt`, compared with `cmp`); `final-d0c0.txt` (`LOCKS37D=0 LOCKS37C=0`) ends "1212 of 1212 checks passed" and is byte for byte version 35's output with `LOCKS37C=0` (`v35-locks37c0.txt`), which is version 34's default; `search-v36-final.txt` (`SEARCH37D=1`, about 20 seconds) prints, for a measurement, a segment and a read, "137256 orders ... 0 orders with a problem". The default output names 326 sequences; against version 34's, only the check lines of 81, 126, 149 and 504 differ, and 507 to 515 are new (507: 11 checks, 508: 6, 509: 8, 510: 9, 511: 9, 512: 7, 513: 7, 514: 6, 515: 6). The router's environment in `collections.ts` gains `stepLocks`, the locks a step reads.
  - The run of the Probe's label (`workflow11-result.json`, the "label" part; files in `scratch/probelabel/`): OHIF master `6fe59945a0` with Cornerstone 5.18.3, served from `~/dev/Viewers-base`, reads `(151, 173, 5) 291` after the jump to the prostate report's first point and `(166, 197, 7) 291` for the second, as `Scoord3dProbe` expects; the jump remounts the pane as a volume of t2_tse_sag, whose order runs from instance 19 to instance 1. The branch, given by hand the reference the SR design's loader would write, lands on the nearest image and computes `[151, 173, 13]` and `[166, 197, 11]`, the same voxels, with no value (EF3 is not there). On both servers `sortImageIdsAndGetSpacing` puts instance 14 at place 5 and instance 12 at place 7, and the branch's MPR panes already read `(151, 173, 5) 291` and `(166, 197, 7) 291`. Today's row click on the branch remounts the pane on its first image and draws nothing. `~/dev/Viewers` could not be served: its installed packages are older than its source. Seen on the way: master's first row gains a second line `S: 3` after the jump, which the spec does not check (OH35 compares 6.0's row with it); and, outside this plan, master's overlay says `I:6 (14/19)` where the nearest image is instance 14, and the branch's says `I:19 (1/19)` after its remount.
  - OHIF's `tests/Scoord3dProbe.spec.ts` on the 6.0 branch (`~/dev/Viewers-cs3d-6`) expects `[151, 173, 5]` and 291 after the jump (read).
  - The schedule check, rerun for this update: `sim7.py` and `sim6.py` over `packages10.txt` (`packages9.txt` with HS12 at L) give 192 packages (154 in Cornerstone, 38 in the OHIF lane), 65 waves with three idle agent slots, 15 link moves, a critical chain of 25 sessions and no order error, with the same placement, link moves and link of each OHIF package as `sched9-sim7.json` (`sched10-sim7.json`, `sched10.json`); 97 waves at two agents.
  - The table check (`scratch/verify_plan7.py`) over this plan: 192 packages, each in one wave and one row of 4.1; 549 needs, all to earlier waves; no wave with more than three packages or two OHIF packages; PROBLEMS: 0.

## Appendix E. What the four reviews changed

Four reviews (coverage, dependencies, feasibility, owner fit) attacked the first version of this plan. Each finding was checked against the proposal, the maps and the code before it changed the plan; `plan/implementation-plan.before-repair.md` is the version they read.

- **Kept agreed and proposed rows whole.** `undoIf` stays with its fixed answer, since model sequence 19 calls it on the class every gate swaps in (R2). How a job notices a change of its segmentation is yours (S9), not the plan's, since the count alone would restate an agreed row. CP1 is split: the preview parts whose sequences carry agreed outcomes are CP10, yours. Two 8.2 defaults and the 8.3 texture rule that the plan had settled silently are S10 and S11. Seven deletions of public calls the proposal keeps are Q7, not cuts.
- **Work no package held.** `addSegmentations` and `addRepresentationData` ask the gate (SG1, SG4); locks and records fire `UNDO_STATE_CHANGED` (HS3, GT5); the history rows that decide HS4 run first (K6).
- **OHIF breaks the break table missed.** The interpolation accept's signature (OH9); `isLocked` in a typed SR literal (OH5); the active flag and `SEGMENTATION_MODIFIED`'s viewport (OH8, OHIF first for SG7); three more readers of `segment.active` (OH11); the 4D statistics rows (OH9); the brush's lost toast (OH10, R81).
- **Order.** OHIF's Backspace waits for node-by-node undo (OH29, OH31); OH6's sequence 480 moved to OH31, 291 to OH30, 99 to IX9; SG8 runs before DP8; the polySeg function keeps its adding half until CO8; one resolver module, made by GT1; the removal is the last library break (SG17 after OH31); DY7 to DY10 are ordinary packages with their edges; DC1 and SG14 to SG16 leave the tail; OH22 waits for DP10, because `getShown` can list what a pane drawn from its images does not draw until then.
- **Feasibility.** The OHIF lane gets its own Playwright config and never stages `testdata`; the model runs through a kit jest config, on `model-v33`; the decisive tests-first rows are pins of today; the examples' tsconfig is written per worktree; the export snapshot covers every published package; K1 is split from the orchestrator's step 0, and K2 from K8; spikes have numbers; the nine largest features' ports are seven packages of their own; sizes count written lines; the build is sized at two agents too.
- **For you.** Your open items on the base (#99, #110, M106, SL1) are in `BASE.md` and Q8; SR and PMAP are Q9; the six comments are answered one by one with examples (12.3); a name freezes by one rule (12.2; on 11 December Q3 replaced that rule: the proposal's names are final before the build, and this plan's own are Q10); cut points carry a moment before their work starts (11.3).
- **Cuts.** DY6 (DIME-10) and CONT-17, each resting on no agreed or proposed row (R79, R80). Both were reversed on 11 December (Appendix F).
- **Counts.** 180 packages (147 and 33), 61 waves at three agents, 91 at two, a critical chain of 25 sessions. After the walk through the cuts: 185 packages (152 and 33), 63 waves at three agents, 93 at two, the same chain (Appendix F).

## Appendix F. What the walk through the cuts changed (11 December 2026)

You went through the cuts of section 11.1 one at a time, and an independent check then tested every cut and every cut point against released 5.x (5.28.1; the later runs of that day used 5.29.5). The decisions are in `cut-decisions.md`, the check's findings in `scratch/audit3-findings.txt`. One line per change:

1. **Your rule** (R83): "I don't want any regression so if the cut cause any regression we should have it back if not then I think it's fine." No cut and no cut point may make 6.0 worse than released 5.x.
2. **ANNO-10 back, as AN7** (R61 reversed): one plain style per collection, `annotation.config.style.setCollectionStyles(collectionId, style)`, between the annotation level and the viewport level; the per-tool shape and the name `setCollectionToolStyles` are gone, and the tool group level stays (sections 2, 5.7, 12.2).
3. **ANNO-12 back, as AN8, with rule 9's half of DISP-10** (R8 reversed): an annotation that names an image and no frame of reference is filed by its image id, so OHIF's X-ray and ultrasound SR measurements are drawn, as in 5.x; an add with neither throws (bad input). T1 writes OHIF's exact call first; the proposal's rows 6574 and 6575 must turn green; §5.4 item 5 is a 6.0 change again (sections 4.2, 5.7, 7.1, 11.4).
4. **DIME-11 back, as DY11** (R62 reversed): a 3D viewport holds a dimension group of its own, so a MIP can stay on group 20 while the other panes follow the volume; no copy of the volume (sections 2, 5.11).
5. **DIME-10 back, as DY6** (R79 reversed; the first answer on it, to leave it cut, was the plan's and was overturned by the check): a stack of a 4D series reports its group, so a Length on one group of a single-slice cine shown as a stack stays on that group, as in 5.x. DP10 needs DY6, and T5 writes the cine row first (sections 4.1, 4.2, 5.10, 5.11, 7.1).
6. **CONT-17 back, widened to four parts** (R80 and the second half of R31 reversed): the closest image at import and the export fallback in CO10, OHIF's `referencedImageIds` in OH11 (which now needs CO6), and the guide line in CO10. The import part is in CO10, not in CO7, because CO7 is on the critical chain and already L (sections 4.1, 4.2, 5.9, 5.17, 8.3).
7. **SEGM-18 stays cut, and is not offered back:** you want one conversion, as in 5.x, and no conversion per grid at all (sections 11.1, 13.3).
8. **CONT-18, INTE-16 in full, TEST-9 and TEST-10, OHIF's SR display in one batch, the overlay menu's remove with no id, and a toast per reason stay cut:** each loses nothing that 5.x has; each row of 11.1 now says so against 5.x.
9. **Q4 settled: the 4D Labelmap per viewport stays in 6.0,** because moving it would break a jump with `setViewReference`, which 5.x keeps whole (sections 11.2, 13.1, 13.2).
10. **Q5 settled: the grow-cut tools stay gated jobs in 6.0,** because cutting them would leave a segment painted at a new index unlisted, which 5.x lists (sections 11.2, 13.1).
11. **CP1 narrowed:** N on the last slice still accepts the slice's mask, as 5.x does (sequence 162 restated that way), and a wait for a first mask keeps a way out (section 11.3).
12. **CP10 narrowed:** GL-17's decided voxels never go, so an erase over an older preview stroke of another view stays erased at Enter, as in 5.x; sequence 146 stays in MP1. GL-20's synchronizer hold is kept too, on the safe side (the first reviewer says it must stay, the second that it could go with no loss against 5.x; you have not decided this): an undo whose move a synchronizer would carry to a linked view that shows a preview waits, so nothing is settled that would end the redo, and Ctrl+Y works, as in 5.x; sequence 161 stays in MP5 (sections 5.13, 7.2, 11.3, 11.4, 13.2, Appendix A).
13. **CP4 narrowed:** a slim PV10 never goes; it puts the marker mask into the preview store as the mask of its place, so Enter, Esc, N's accept and Clear Markers reach it, a scroll keeps it, and no prediction rule applies to it. PV3 removes `MarkerLabelmapTool`'s override and the AI controller's write of the old preview record, which the ai package needs anyway (sections 5.13, 11.3).
14. **CP5 narrowed, by your rule (R83):** IX6 never goes, so a spline takes back one node at a time, as in 5.x; only IX7, the livewire's, may go, so CP5's moment is W51, before IX7 (sections 5.14, 11.3, 13.2, Appendix A).
15. **CP9 narrowed:** OH28's removal half never goes, so Remove from Viewport and a delete take a SEG or RTSTRUCT off the page list, as 5.x keeps it out. OH24 now owns the SEG viewport and removes `updateStoredSegmentationPresentation`, whose store methods it deletes; OH20 owns the RT viewport's remove with no id; section 8.2 names the gap from OH25 to OH28 (sections 2, 5.17, 8.2, 11.3).
16. **CP6, CP7 and CP8 reworded:** an edit step keeps the restore of 5.x with no comparison of data (a note in HS5 and HS6); CP7 is not worse than 5.x but weakens item 37, and the hidden-segment cut test stays in CO9; CP8's first Ctrl+Z after a copy is used up by the add-segment step (sections 5.5, 5.9, 11.3).
17. **The toast guards, with no new package:** OH10 shows every `'noTarget'`, whichever tool fired it; LW9 says that `GrowCutBaseTool` fires `'noTarget'` with no active segmentation, with an acceptance line on OHIF's ClickSegment, and lands after OH10 (OHIF first); LW2 keeps the two other brush messages of 5.x; "OHIF uses none of these tools" is corrected wherever it stood, and LW9 has a row in section 4.2 (sections 4.1, 4.2, 5.12, 5.17, 6.4, 13.3, Appendices C and D).
18. **Two tests for SG9 and a note for OH23** (item 6 of the walk): a pane that joins its tool group late still draws its contours, a pane with no tool group still draws its Labelmaps; and the download's hiding of measurements through `display` is a note for OH23's brief, not decided (sections 5.8 and 5.17).
19. **The schedule** (`scratch/sched/sim6.py` over `packages7.txt`): 185 packages, 152 in Cornerstone and 33 in OHIF; 63 waves with four idle agent slots, one above the floor of 62; 93 waves at two agents; the critical chain stays at 25 sessions. M0 to M5 keep their heads (M5's still at W43, with OHIF's segmentation chain on its waves); M6, M7 and M8 end one, one and two waves later; the link moves from L6 on and the cut points' moments after W36 move by one to three waves; S9 moves from W30 to W39, since LW7 now runs at W40 (sections 2, 4.1, 4.3, 4.4, 6.1, 8, 10, 11.3, 12.2, 13).

## Appendix G. What the afternoon of 11 December 2026 changed

After the walk through the cuts, you decided how undo works in 6.0 and that every name is final before the build: D4 to D9 of the last section of `cut-decisions.md`, all yours except D8, which follows from your rule R83 and was not asked (item 5). The check of the one list is in `scratch/undo5-findings.txt`; the model with the decisions is `undo-model-v34` (1,212 of 1,212 checks; with its switch `UNDO37B` off it prints version 33's output, and with `GLOBALUNDO37` off too, version 32's). A reader then attacked the decisions on the model and in both OHIF branches; what it found is in items 9 to 12. `implementation-plan.before-undo-round.md` is the plan before. One line per change:

1. **One undo list for the page (D4).** Your words: "I don't think it actually makes any sense. The under should be global, like whatever the pain is. So I would like to have it just undo of the global. I don't care if the last thing was on the pain B. That would cut scope, right?" No history per collection, no undo by collection, a group is one step, and the pane does not limit what Ctrl+Z undoes. HS2 goes from L to M and HS3 from L to M; HS3 no longer needs DP3; a viewport's record is no trigger of `UNDO_STATE_CHANGED` any more; R55 and R56 retire, and with them the two orders of section 4.2, so OH25 no longer needs OH12 (sections 2, 4.1, 4.2, 5.5, 5.12 to 5.15, 5.17, 13.3; Appendices A and C).
2. **The undo call is the call of 5.x (D5).** Asked "Should undo stay the call OHIF makes today?", your answer: "yes". Undo and redo are `utilities.HistoryMemo.DefaultHistoryMemo.undo()` and `redo()`; the seven calls `collections.undo`, `redo`, `canUndo`, `canRedo`, `push`, `startGroupRecording` and `endGroupRecording` are gone, and an app pushes and groups on `DefaultHistoryMemo`, as in 5.x. HS1 takes core's side (`canUndo` and `canRedo` ask the hook, a move the hook made applies nothing, `isGroupOpen`, `afterGroupEnds`), HS2 the router's direct move and its refusal with no pane, HS3 the hooks set at `init()`; OH12 goes from M to S, keeps OHIF's two calls and reads on `UNDO_STATE_CHANGED` alone; section 12.4's replacement of `replaceCurrentMemo` is `DefaultHistoryMemo.push` (sections 2, 5.5, 5.15, 5.17, 9, 12.2 to 12.4).
3. **A lock the user makes is an undo step (D6).** Your words: "Yes a lock is a undoable action by the user for anything segment measurement whole collection yeah I think that if the app sets is globally it should be not yeah because I understand that we need to have record history or not so that's fine". Two new packages: HS12 (M, W27), the library's part, `{ recordHistory }` on `setAnnotationLocked`, `setSegmentIndexLocked` and `collections.setLocked` and the step whose undo is the opposite (R84), with sequences 495 to 503 as its tests written first; and OH33 (S, W30), OHIF's part: the segment lock icon and the measurement Lock pass it, and OHIF's record follows `ANNOTATION_LOCK_CHANGE` (R89). OH13 records no add step for a segment that OHIF adds locked (sections 2, 4.1, 4.4, 5.5, 5.17, 6.1, 8, 12.2, 13.3).
4. **Removing one read empties the undo list (D7).** Asked "When an app removes one read from the page, should the whole undo list be emptied?", your answer: "yes". CL1 holds it, with sequence 505 and a guide line for an app that replaces its 5.x unload loop (sections 2, 5.15).
5. **A restore moves the pane its step names, as in 5.x (D8).** Not asked: `cut-decisions.md` takes it as following from your rule (R83). R49 goes; HS6 holds the rule with sequence 506, and OH12 has OHIF's own steps name a pane (R88) and needs HS6 (sections 4.1, 5.5, 5.17, 13.3).
6. **Every name is final before the build (D9; Q3 settled).** Your words: "I don't want to start and rename again, just we need to finalize all the names first", and on the names walk: "Yeah, everything is final, I don't know why you're asking me again, just was there anything that I asked you to revisit for the words?" The names gate (S1) and the freeze column go; section 12.2 lists the final names; your renames are applied everywhere in the plan (`display.getViewportIdsWith`, the reason `'locked'`, `value` in `display.explain`; `getContents` and `setCollectionStyles` were in already); R15, R73 and R75 are reworded, risk 14 rewritten, and the names step leaves sections 2, 6.1 and 15 (sections 1, 2, 6.1, 9, 12, 13, 15; Appendix C). When two readers checked this round, they found that Q3 covers the proposal's names only: the public names this plan adds were never put to you, so they are asked as Q10, before step 0.
7. **Your comments, answered** (section 12.3): the copy call stays where it is (asked "Should the copy call stay where it is?", your answer: "yes"); the group key is removed in 6.0, not deprecated, by the agreed row (8.1 decision 7); there is no `collections` undo (D5); the base is settled (Q2).
8. **K7 starts from `undo-model-v34`** (317 sequences, 1,212 checks) and is M now. It runs R20, R23 and R47 as before; R55 leaves its list; it adds the rules of the attack that version 34 does not hold (R84's hold by code locks only, R85, R87, R88, R89), and writes the attack's three stuck cases as sequences. The plan's copy is `plan/model-v35` (sections 2, 5.1, 7.2, 15).
9. **What the attack found worse than 5.x, given its smallest answer by R83:** an app's own `DefaultHistoryMemo.undo()` from code: `undoIf` stays a plain pop and the guide says so (R85; HS1, HS3); OHIF's step on an active pane that cannot show the measurement: OHIF names that pane only when it can, else 5.x's first pane (R88; OH12); a segment that OHIF adds locked: no add step (R89; OH13); a held newest step that let older preview strokes go first: a preview step goes first only when it is newer (R87; HS2). A lock that now ends redo is worse than 5.x too; it is not a cut, so it is yours (S15).
10. **Rules the attack needed** (section 13.3): R84 (the lock step: a step only on a change, lists nothing, applies only while its item and lock are as it left them, and only a lock set by code holds a step), R86 (the hook reads each memo's `collectionId` and `changes`, now that `collections.push` is gone), and R85, R87, R88 and R89 of item 9.
11. **Open, with what each package does until you answer** (section 13.2). S12, OHIF's lock icons, is settled by your decision D6: OH33 passes `recordHistory`, and K7 restates sequences 81, 126 and 149 as an app's lock. Open: S13, a lock already set (no step); S14, a lock step inside a read locked later (not held); S15, a lock that ends redo (accepted until you say otherwise); S16, other readers' preview steps at a removal (kept); S17, what `undo()` returns (nothing, as in 5.x); S18, a job that ends during an app's group (it waits); S19, Backspace's reach when no drawing is in progress and the livewire tool's own Escape (the pane's collections; during a drawing, Backspace takes back a node of any drawing and deletes nothing, as Ctrl+Z does, and K7 restates sequence 263 so); S20, a recorded unlock of an app's lock, undone (the lock put back holds no step, R84); S21, an app's lock on what the user locked with `recordHistory` (it changes nothing, so the user's Ctrl+Z unlocks it). S20 and S21 were added when two readers checked this round: R84 had decided both without asking.
12. **One gap named** (section 8.2): from L2 (the head of W18, which holds HS3) to OH33 (W30), a lock made in OHIF's panel acts as an app's lock and holds Ctrl+Z at a step of the locked item. It is open at the M2 head, where M2's limits name it, and closes inside M3, before the M3 head; section 4.2 has its row.
13. **Sequences and checks:** the model has 317 sequences (the proposal's 305 and 495 to 506) and 1,212 checks; HS12 owns 495 to 503, UT1 504 (and needs IX6), CL1 505 and HS6 506; 298 are library-owned, 18 OHIF-owned and 1 model-only. K7 adds three sequences in `plan/model-v35` for R84: HS12 owns two, and UT1, which now also needs HS12, the spline (sections 5.1, 7.2; Appendix B).
14. **The schedule** (`scratch/sched/sim6.py`, unchanged, over `packages8.txt`): 187 packages, 153 in Cornerstone and 34 in the OHIF lane; by size 68 L, 102 M, 17 S; 63 waves at three agents, which is now the floor (62.3), with two idle slots, both in the last wave; 94 waves at two agents; the critical chain stays at 25 sessions. HS12 runs at W27 and OH33 at W30, on a new move of the link, L4's second, to the head of W27. They push LW2 and LW5 to W40 and W41, so M6 starts at W40, and the OHIF tail and the removal one wave later (OH31 W58, SG17 W59, SG18 W60, OH32 and DC3 W61); the end stays at W63. M3 ends at W31 with AN8, M6 at W48, M7 at W62; L6 moves to the head of W43 and L8 to the head of W60; the cut points' moments, S2, S3, S6, S9 and the last cheap waves move with their packages (sections 2, 4.1 to 4.4, 6.1, 8, 10, 11.3, 12.2, 13). After the readers' check, UT1's need on HS12 and three hot-file tags (LOCK on AN6, KIT on DY1, RESOLVERS on SG1) went into `packages8.txt`; the rerun gives the same totals, with GT2 at W20 and HS6 at W21, the other way round from before.

## Appendix H. What the evening of 11 December 2026 changed

After the afternoon's update you answered Q6 to Q9 and the question on a lock and redo; the SR and PMAP round designed the ordinary panes (`sr-round/design.md`, from the map `maps/ohif-sr-pmap.md`, repaired after two readers); and a check ran what a 3D viewport draws for a segmentation (`workflow8-result.json`). After those three checks you answered Q10 and S20 to S26 (the last section of `cut-decisions.md`, "Answers of the evening of 11 December, after the three checks"). The decisions are in `cut-decisions.md`, from "Q7. Deleting public calls" to its end. Two readers then checked this update and found 18 problems, among them that those answers were not yet in it: items 17 to 19 apply the answers, and items 20 and 21 the rest of the repair. `implementation-plan.before-third-update.md` is the plan before. One line per change:

1. **Q7 settled** (your "yes if we are sure they won't cause regression"): only `utilities.segmentation.thresholdSegmentationByRange` is deleted (LW3). The brush's `interpolate` names, `HistoryMemo.replaceCurrentMemo`, `forceInPlaneVectors`, `store.state.isMultiPartToolActive` and `utilities.contours.updateContourPolyline`, which asks the locks, stay public, and polySeg's `createAndAddContourSegmentationsFromClippedSurfaces` keeps the proposal's name with the proposal's new return (sections 2, 11.1, 12.4, 13.1; HS10, DY1, LW3, GT7, PV3, CO1, CO8, IX4; R2, R10, R17, R21, R34, R40, R59; Appendix A).
2. **Q10 loses `getContourPolylinesFromClippedSurfaces`:** CO1's polylines function is internal to the add-on, and CO8 gives the public function its new return (sections 2, 12.2, 13.1).
3. **HS10 no longer edits core's `historyMemo/index.ts`,** since `replaceCurrentMemo` stays; its hot tag goes, which moves no package (section 4.4; `packages9.txt`).
4. **Q8 settled:** the three failing SR specs are fixed in this build, and ticket #110 is no longer parked. OH35 places a 3D SR point by scope and EF3 ports a released 5.x fix, so FX28 is not needed; the specs stay named failures until L5's first move, and OH22 verifies them (sections 1, 2, 8.5, 9, 13.1).
5. **Q9 settled: OHIF's SR and PMAP viewports give way to ordinary panes.** Five packages from the SR design: EF3 (S, W13, section 5.4), OH34 (M, W16), OH35 (M, W18), OH36 (M, W46) and OH37 (S, W60), with the design's tests and its "nothing is lost" rows as acceptance, in a table after the OHIF packages (sections 2, 4.1, 4.2, 5.4, 5.17, 7.1, 8.1, 8.3, 10, 12.3, 13.1).
6. **Packages that change with the design:** OH9 keeps a create step for each loaded measurement (R91); OH22 needs OH35 and EF3, verifies the three SR specs, and its fallback takes an SR pane or a SEG pane before Yes; OH26 unlocks the reads it locked before OHIF's own removals, owns the end of a reading (R90), needs HS12 and is M; OH27 keeps `dicom-seg`, `dicom-rt`, the SEG and RT panes' tool groups and `cornerstone.overlayViewportTools` (R83, Q7) and removes no name; OH1's pin of step 12 is restated; OH25's module takes the SR rule; OH29 switches OH36's clean-up to OHIF's Esc; OH32 needs OH34 to OH37 and checks that four modules resolve; DY4 keeps EF3's index (sections 4.1, 5.11, 5.17).
7. **OH34 is an OHIF-first fix of AN3 and DP10:** it lands before AN3's throw on a stored UID and DP10's 3D point reach OHIF. `sim7.py` holds that rule and gives the same order as `sim6.py` (sections 4.1, 4.2, 6.1).
8. **R50's reason corrected:** the SR display path makes no records; the cut stays because it loses nothing (sections 11.1, 13.3).
9. **The SR map's nine items:** OSP-1 to OSP-8 are held, as the design changed them, OSP-6 without its optional 3D half (item 20); OSP-9, the overlay menu's PMAP options, is cut and loses nothing. All maps: 231 items, 226 held, 5 cut (section 11.1; Appendix A).
10. **The round's two questions became S25 and S26, which your answers of the same evening settled (item 18), and its four differences from 5.x are open as S27 to S30,** each with what its package does until you answer (sections 5.17, 13.2). Its two points settled by rule R83 are rules of the plan: R90, a measurement the user locked is removed at the end of a reading, as in 5.x; R91, Ctrl+Z right after Yes takes back the loaded measurements one at a time, as in 5.x (section 13.3; OH26, OH9).
11. **Q6 settled:** a measurement is drawn only on the plane it was drawn on, and `keepViewPlane` goes in as the proposal has it (DY1). The run is recorded: 5.10.0 to 5.29.5 and the 6.0 branch draw a Length, a Bidirectional, an Angle, an EllipticalROI, a CircleROI and an ArrowAnnotate in a pane of another orientation on the slice through the first click (PR #2893); DY1's tests hold that case; no fix in 5.x for now; nothing is asked about telling the PR's author, and the plan contacts nobody (sections 2, 7.1, 9, 13.1).
12. **S15 and S12 settled** by your "yes lock is a action": a lock ends redo, like any new action, and OHIF's lock icons pass `recordHistory`; K7 restates sequences 81, 126 and 149 accordingly (sections 5.1, 5.5, 7.2, 13.2).
13. **S13, S14, S16, S17, S18 and S19 take the recommended answers,** told to you on 11 December with no objection (S17: `undo()` and `redo()` return `true` or `false`); they stay listed so that you can change one, and HS1, HS2, HS12, CL1, IX7 and OH29 build them (sections 5, 12.2, 13.2, 13.3).
14. **S10's example corrected:** in the proposal's table a Labelmap in a 3D viewport is not drawn without a setting, so OHIF's step that gives every 3D pane `representation: Surface` is required, not optional, and with it an RTSTRUCT becomes visible in "3D only", "3D main" and "3D primary" (OH20; section 13.2).
15. **The four 5.x pictures that the two 3D defaults would remove were put to you as S22 to S24,** worded as the decisions file words them, and your answers of the same evening settled them (item 18).
16. **5.29.5:** where the plan said the regression check read 5.28.1, it adds that the later runs used 5.29.5 (section 11.1; Appendices D and F).
17. **Q10 settled.** Asked "Are these six new names fine as they are?", your answer: "yes, next question". The six names this plan adds are final, with polySeg's `convertPolylinesToSurface` for CO4's export; Q1 no longer waits for them, and "until you answer Q10" leaves Q1, Q3, section 12.2, R15 and section 15 (sections 2, 5.9, 12.2, 13.1, 13.3, 15).
18. **S25, S26 and S22 to S24 settled, and with them S10.** Asked "Keep today's behaviour for a Length loaded as two 3D points, and just add a test for it?", your answer: "agree nothing new just no regression": nothing is designed for it, and OH35 adds one test that saves such a Length in an SR, loads it and pins where it is drawn, a fault going to you (S25). Taken from the same words and not asked again, as `cut-decisions.md` records them: a loaded SR point keeps the Probe's look (S26), and `representation: Labelmap` in a 3D viewport keeps drawing contour and surface data as a Labelmap, so "contour data only as a surface" is narrowed to the default (S22). Asked "May the contour lines that 5.x sometimes draws over a 3D view go away in 6.0?", your answer: "Yes" (S23). Your words "Everything is a 2D rendering in Cornerstone 6 now": a surface on a 2D pane shows its cut, whether the pane draws from its images or from its volume (S24). S10 follows: P2 is S24, and P1 stays the default when nothing is set, narrowed by S22. SG8 and SG11 build these answers, and S25 and S26 leave section 15's step 4 (sections 2, 5.8, 5.17, 13.1, 13.2, 15).
19. **S21 and S20 settled, answer (b).** Asked "If an app locks a read at sign-off, can the user's Ctrl+Z still unlock it?", your answer: "no" (S21): an app's lock with no `recordHistory` takes over a lock the user made with a step. S20 (b) is taken by the same principle, as `cut-decisions.md` records it: after a recorded unlock of an app's lock is undone, the lock is the app's again and holds the read's steps. R84 is narrowed: a lock that code set stays code's when Ctrl+Z puts it back. Neither has run on a model yet, so K7 runs both on its copy of the model first; HS12 builds them (sections 2, 5.1, 5.5, 13.2, 13.3).
20. **The repair after the two readers:** two waves had two editors of one file of section 4.4 (W21: HS3 and AN6; W23: DY4 and AN5), which the hot-file tags missed, so tags were added and the schedule rerun (item 21); the break table's links follow the rerun (LW2 on L4's third move, LW9 on L6's second move, AN8 and DY6 on L4; AN6 stays on L4); OH7 runs on L2, and OH36 has AN7 on the link since L3; R78's last cheap wave is W61, the wave before OH32 and DC3, as in the earlier versions; risk 24 says that OH22 verifies the three SR specs after L5's first move; the ground rule "no aliases" names its one exception, the module names `dicom-seg`, `dicom-rt` and `dicom-pmap` (R83, Q7; OH27, OH37); CP9 marks as this plan's reading what OH37 does if CP9 is taken, with its saving cut to about one OHIF session; Appendix C's row 14 names the brush's `i` and `e` keys; OSP-6 is held without its optional 3D half, which section 11.1 lists (sections 4.1, 4.2, 4.4, 5.17, 6.1, 6.6, 9, 11.1, 11.3, 13.3; Appendices A and C).
21. **The schedule** (`scratch/sched/sim6.py` and `sim7.py` over `packages9.txt`, rerun with the repair's tags): 192 packages, 154 in Cornerstone and 38 in the OHIF lane; by size 68 L, 106 M, 18 S; 65 waves with three idle slots, one above the floor of 64; 97 waves at two agents; the critical chain stays at 25 sessions. EF3 takes W13, and OH34 and OH35 take OHIF slots at W16 and W18. Against the plan before the evening, from W13 on, 47 packages run one wave later, 70 two and 8 three; LW5 runs ten waves earlier, LW7 eight, DP5 and LW2 seven, AN7, AN8 and DY6 four, and HS7 one; 54 stay, W1 to W12 among them; the end moves from W63 to W65. Against the first run of the evening, 63 packages change wave, all between W21 and W46, AN6 among them from W21 to W26. M1 to M8 end at W17, W20, W32, W36, W46, W49, W64 and W65. L3 moves to the head of W24, L4 to W28, W29 and W35, L5 to W36, W37 and W41; L1, L2 and L6 to L8 stay where the first run put them; OH7 runs on L2 and OH26 on L5's second move. HS3 runs after L2, so a lock made in OHIF's panel holds Ctrl+Z only inside M3, until OH33 at the M3 head. The cut points' moments, the S decisions' deadlines and the last cheap waves move with their packages (sections 2, 4.1 to 4.4, 6.1, 8, 9, 10, 11.3, 12.2, 13).
22. **The table check** (`scratch/verify_plan7.py`) prints PROBLEMS: 0 (Appendix D).

## Appendix I. What the night of 11 December 2026 changed

After the third update, the final lock rules ran on the model (`undo-model-v36`, from version 35 and its attack, `workflow11-result.json`), a run on OHIF master settled the Probe's label, and `cut-decisions.md` recorded the answers that followed ("S27, the Probe's label" to its end). `implementation-plan.before-fourth-update.md` is the plan before. One line per change:

1. **The model is `undo-model-v36`** (`~/cs6-api-backup/overlays/vdp/undo-model-v36`): 326 sequences and 1,287 checks, all passing; with `LOCKS37D=0` it prints version 35's output (1,260 of 1,260), and with `LOCKS37C=0` too, version 34's (1,212 of 1,212). The counts and the path are corrected wherever the plan states them; the plan's copy, which K7 makes in W1, is now `plan/model-v37`, the version after `undo-model-v36`, since the old name, `plan/model-v35`, now belongs to a version made outside the plan (top, sections 1, 5.1, 5.5, 7.2, 15; Appendix B).
2. **R84 is the seventeen lock rules of the final model** (section 13.3, "R84 in full"): a user's lock or unlock passes `recordHistory` and is one step when it changes the lock; a lock call of code is code's; only a lock that code set holds a step; a lock step lists nothing and applies only while code has not called on its lock since, its item is there and the lock is as it left it; the gate reads every lock; OHIF's write-back calls the lock only on a change; version 35's three open cases are taken as (a), (a) and (b).
3. **S20 and S21 are settled with answer (b) and have run on the model** (sequences 508, 510 and 511, and 507's last case): an app's lock wins, from your "no" to S21, and S20 by the same principle (section 13.2).
4. **New rule, made general from S21's decision as `cut-decisions.md` records it:** every lock call of code, with no `recordHistory`, on an item that is there, whether or not it changes the lock, ends the list's older lock steps on that lock, so Ctrl+Y cannot lift an app's new sign-off and Ctrl+Z cannot bring back a lock the app has lifted (rule 5; sequences 512 and 513; sections 2, 5.5, 13.2, 13.3).
5. **In the model, a lock call on an item that is not there changes nothing, records nothing, ends no redo and warns** (rule 4; sequence 515); a collection has no missing case. For a segment the rule loses nothing, since 5.x throws there. For an annotation UID it differs from 5.x, which puts the UID on its lock list, so it is a new question for you, S31, due by W28; by R83, until you say yes to the model's rule, HS12 builds 5.x's entry (option (b)), which K7 puts on its copy of the model in W1, and a yes after W1 goes through the orchestrator's next copy of the model (section 7.2, item 6). A lock set before its item leaves the store is kept and applies again when the item comes back, as 5.x keeps a UID's lock; K7 pins it in 507 (sections 2, 5.1, 5.5, 13.2, 13.3, 15).
6. **HS12 builds the final rules**, with sequences 495 to 503, 508 to 513 and 515 (91 checks) as its tests written first and the guide lines of rules 4, 14 and 16, and goes from M to L; if it reaches 1,000 written lines, the ports of 512, 513 and 515 split off (sections 5.5, 10).
7. **K7 starts from the final model** and no longer runs its lock rules, apart from S31's default: it switches on R20, R23, R47, R85, R87, R88 and R89's segment half, restates sequence 263, works out S28's case on its copy `plan/model-v37` before OH26 starts, puts S31's option (b) behind a switch, adds the kept lock to 507's redo check, and renames 509's sixth check, which version 36 still marks "(not decided)", for rule 15; section 7.2 now says that K7 is the one agent that edits the model, in its copy (sections 5.1, 7.2, 13.3, 15).
8. **Owners of the new sequences** (Appendix B): HS12 keeps 508 to 511 and UT1 keeps 507, as the attack on version 35 proposed; HS12 gets 512, 513 and 515; OH33 gets 514; UT1 keeps 504 with its restated check, a held direct redo that is now a drag's. 306 sequences are library-owned, 19 OHIF-owned, 1 model-only (section 7.2).
9. **The restated sequences are named as the model restates them:** 81, 126 and 149 as the user's lock in OHIF's panel, a step, with six more checks (not as an app's lock with the same values); S21 is pinned by 510 and 507, and 502 keeps its two checks; 511's last check is option (b), with one more check; S14 (a) is pinned by 510 (sections 7.2, 13.2).
10. **OH33 fixes OHIF's write-back of a measurement's lock:** after the Lock, the eye, a rename or a recolour, it calls the lock only when OHIF's value differs from the library's, then with `recordHistory`; its test is sequence 514 as OHIF jest, Lock, two eye clicks and a rename, then Ctrl+Z walks back the lock, the drag and the Length with nothing held. R89 is rewritten to match (sections 2, 5.17, 8.3, 13.3).
11. **OH33's fix lands no later than HS12's rule:** OH33 is the first OHIF package on the first link that holds HS12, with both halves in one commit; section 4.2 gets a row for HS12 against stock OHIF's write-back, and section 8.2 names the case (sections 4.1, 4.2, 8.2).
12. **S27 is settled by a run, not by a question:** OHIF master with Cornerstone 5.18.3 shows `(151, 173, 5) 291` after the jump, the same voxel as the 6.0 pane's place 13. By rule R83, 6.0 shows 5.x's label: EF3 also writes, for a Probe that names no image, the image's place in the order a volume of the pane's images would take (`sortImageIdsAndGetSpacing`), with a test that both points read as on 5.x in the pane and in the MPR panes; `Scoord3dProbe` keeps its values, and EF3 stays S with no new need (sections 2, 4.2, 5.4, 5.11, 5.17, 8.5, 13.1, 13.2).
13. **The design's statements that the run corrected are corrected in the plan's own text:** 5.x was run, and it is the same voxel; the index stays `[151, 173, 5]` wherever the plan wrote `[151, 173, 13]`; today's row click does move the pane, to its first image, and draws nothing; master's row gains a second line `S: 3` after the jump, which OH35 compares (sections 5.17, 8.5, 13.1, 13.2).
14. **S29 is settled by your answer "No regression from 5 which means no for sr":** a row click while the only pane shows an SR, or a SEG before Yes, keeps the SR or the SEG and moves the pane to the measurement's image, as in 5.x; the SR design's fallback is dropped, and its text is rewritten for OH22's brief (sections 2, 5.17, 13.2).
15. **S28 is settled as 5.x, by the same words, as `cut-decisions.md` records it (not asked):** Ctrl+Z after Untrack All or a Save brings back the user's measurements and a locked report's, still locked; K7 works out on the model how OHIF records it with no press held, and OH26 builds it (sections 2, 5.1, 5.17, 13.2).
16. **The load half of a locked report is opened again:** R91's exception (under `disableEditing`, Ctrl+Z right after Yes takes back the user's Length where 5.x removes a loaded measurement) is a difference the SR design names. `cut-decisions.md` kept it on the evening with the design's question 4 (settled by R83, not asked); its working rule of the night says a difference the SR design names is not accepted unless you say so, so K7 tries 5.x's behaviour with S28's case, and what cannot match comes to you by W24, before OH9 starts (sections 2, 5.1, 5.17, 13.2, 13.3).
17. **S30 is taken with no question:** the PMAP pane keeps its own tool group, so in MPR it keeps its crosshairs, where 5.x dropped to the default group; nothing is lost (sections 5.17, 13.2).
18. **The answers already in `cut-decisions.md` were checked:** the six names of Q10 are final; a Length loaded as two 3D points gets one test and nothing new; a loaded SR point keeps the Probe's look; `representation: Labelmap` in 3D keeps drawing contour and surface data as a Labelmap; contour lines are never drawn in a 3D viewport; a surface on a 2D pane shows its cut, always. All six were in the plan; five sentences that described 6.0 with 5.x's stack viewport or a stack scene now say "a pane drawn from its images" (AN8, OH36, a row of section 7.1, S10, S30; sections 5.7, 5.17, 7.1, 13.2).
19. **The schedule** (`sim7.py` and `sim6.py` over `packages10.txt`, which is `packages9.txt` with HS12 at L): no package added and no need changed; the same 65 waves, link moves and wave table; 97 waves at two agents; by size 69 L, 105 M, 18 S (sections 4.1, 4.4, 6.1, 10; Appendix D).
20. **The table check** (`scratch/verify_plan7.py`) prints PROBLEMS: 0 (Appendix D).
