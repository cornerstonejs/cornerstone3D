# Viewport display, collections and scope

For the current API, start with the [6.0 display guide](../../packages/docs/docs/migration-guides/6x/6-display-layer.md).
For a 5.x application, use the [migration guide](../../packages/docs/docs/migration-guides/6x/7-display-migration.md)
and [codemods](../../packages/codemods/README.md). The
[two-pane example](../../packages/tools/examples/viewportDisplay) shows how to
choose distinct phases of the same data.

The [decision record](review-decisions.md) explains changes in the
[test inventory](../../v6-test-parity.tsv) and maps
[released 5.x fixes](review-decisions.md#reg-01-decision) to their 6.0 checks.

The original proposal below describes the design at `ebf87e893` and OHIF
`db5a0c3e5`. Its APIs and work plan are historical.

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

The independent lock rules exercise 1,273 checks. Use `INDEPENDENT_LOCKS=0`
to replay the original 1,287 checks. This model tests the design. The
[tools tests](../../packages/tools/test) exercise the implementation.
