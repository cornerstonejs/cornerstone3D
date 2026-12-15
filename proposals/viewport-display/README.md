# Viewport display, collections and scope

Start with the [Cornerstone3D 6.0 display API](display-api.md).
Compare the [library defaults](display-api.md#default-scope) with the
[OHIF PET/CT settings](display-api.md#ohif-petct-comparison).
The [batch API](batch-api.md) covers changes to several items or panes
and explains why edit and display calls stay separate.
The [contour decision](contour-holes.md) shows how one annotation owns
its holes and how to import drawings that used child annotations.
The [decision audit](review-decisions.md#decision-audit) summarizes
the agreed behavior. See the [full log](review-decisions.md#review-findings)
for the evidence behind each finding.

Use the [migration guide](../../packages/docs/docs/migration-guides/6x/6-display-layer.md)
and the [two-pane example](../../packages/tools/examples/viewportDisplay)
to try the current code. For the integrated build, see the
[performance comparisons](performance-integration.md) and
[mobile rendering checks](mobile.md). The mobile report includes a
[CI smoke test proposal](mobile.md#proposed-mobile-ci-smoke-test).
See [test results](verification.md), [earlier measurements](measurements.md)
and the [OHIF integration plan](ohif-plan.md).
The [earlier design](design.md) describes the reviewed commit.

The files below record the original 6.0 proposal against Cornerstone3D
`ebf87e893` and OHIF `db5a0c3e53`. They preserve the workflow analysis
and earlier decisions. The review log takes precedence over those earlier decisions.

## Design history

| File | What it is |
|---|---|
| `viewport-display-proposal.md` | The proposal. Start with its Summary. About 7,960 lines. |
| `viewport-display-proposal.html` | The same text as a page with a contents rail. |
| `viewport-display-overview.html` | A deck of 28 slides: the limits of 5.x against what is proposed, and the 5.x API against the 6.0 API. Five slides hold small demos. |
| `implementation-plan.md` | The plan: 192 work packages in 65 rounds, what blocks what, tests, risks, and what is still open. Start with "The plan in two pages". |
| `implementation-plan.html` | The same plan as a page. |
| `cut-decisions.md` | Every decision of 11 December 2026, in order, with the owner's words, what was run and what was only read. It records the decisions behind the original proposal. |
| `sr-round/design.md` | The design that replaces OHIF's SR and PMAP viewports by ordinary panes. `cut-decisions.md` corrects it in four places. |
| `maps/` | Thirteen area maps of the code as it is, with the work items the plan is built from. |
| `undo-model-v36/` | A runnable model of the editing and undo rules. The original configuration has 1,287 checks. |

## Running the model

It needs Node 22.6 or later and nothing else.

```sh
cd undo-model-v36
node --experimental-strip-types --no-warnings run.ts
```

The independent lock rules pass 1,273 checks. Run with `INDEPENDENT_LOCKS=0` to replay the original 1,287. The model retains historical function names. The public API and the executable migration examples live in the library.

## What to know before reading

- Section 8 of the proposal describes the status when it was written.
- "5.x" means the released line (5.29.5 when this was written). "The 6.0 branch" means this branch. They differ in places, and the documents say which one they mean.
- The plan cites the proposal by line number in some rows. Those numbers were taken before the proposal's last rewrite, so use the section they name, not the line.
- Some files name folders of the machine they were written on (`plan/scratch/...`, `~/cs6-api-backup/...`). Those hold working files that are not in this folder.
- [Branch API choices](design.md#public-api-choices) covers the questions at the end of `cut-decisions.md`.
