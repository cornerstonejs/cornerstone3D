# Viewport display: collections and scope

A proposal for Cornerstone3D 6.0, the plan to build it, and the record of how it was decided. Nothing in it is built yet. It was written against this branch at `ebf87e893` and OHIF's `feat/cornerstone3d-6` at `db5a0c3e53`. State: 12 December 2026.

## What is here

| File | What it is |
|---|---|
| `viewport-display-proposal.md` | The proposal. Start with its Summary. About 7,960 lines. |
| `viewport-display-proposal.html` | The same text as a page with a contents rail. |
| `viewport-display-overview.html` | A deck of 28 slides: the limits of 5.x against what is proposed, and the 5.x API against the 6.0 API. Five slides hold small demos. |
| `implementation-plan.md` | The plan: 192 work packages in 65 rounds, what blocks what, tests, risks, and what is still open. Start with "The plan in two pages". |
| `implementation-plan.html` | The same plan as a page. |
| `cut-decisions.md` | Every decision of 11 December 2026, in order, with the owner's words, what was run and what was only read. It is the source of truth where the other files disagree. |
| `sr-round/design.md` | The design that replaces OHIF's SR and PMAP viewports by ordinary panes. `cut-decisions.md` corrects it in four places. |
| `maps/` | Thirteen area maps of the code as it is, with the work items the plan is built from. |
| `undo-model-v36/` | A runnable model of the lock and undo rules: 326 sequences, 1,287 checks. |

## Running the model

It needs Node 22.6 or later and nothing else.

```sh
cd undo-model-v36
node --experimental-strip-types --no-warnings run.ts
```

It prints one line per check and ends with `1287 of 1287 checks passed`. Each rule added since the first version sits behind a switch. For example `LOCKS37D=0` gives the rules before the last lock rule (1,260 checks), and `GLOBALUNDO37=0 UNDO37B=0` gives the first design, with one undo history per collection (1,160 checks).

## What to know before reading

- The proposal says what 6.0 is. Its section 8 says what is agreed, what is only proposed and what is open.
- "5.x" means the released line (5.29.5 when this was written). "The 6.0 branch" means this branch. They differ in places, and the documents say which one they mean.
- The plan cites the proposal by line number in some rows. Those numbers were taken before the proposal's last rewrite, so use the section they name, not the line.
- Some files name folders of the machine they were written on (`plan/scratch/...`, `~/cs6-api-backup/...`). Those hold working files that are not in this folder.
- Three questions were still open when this was pushed. They are at the end of `cut-decisions.md`.
