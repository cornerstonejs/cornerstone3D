---
id: index
title: Upgrade from 5.x to 6.0
summary: What 6.0 is in short, how to upgrade in four steps, and two guides. The one for humans explains why 6.0 changed, and the one for agents runs the codemods and checks the viewer.
---

import GuideCards, { GuideCard } from '@site/src/components/GuideCards';

# Upgrade from 5.x to 6.0

<GuideCards>
  <GuideCard
    to="/docs/migration-guides/6x/for-humans"
    icon="humans"
    title="For humans"
    description="What held Cornerstone back before 6.0, and the decision behind each change."
    action="Read the guide"
  />
  <GuideCard
    to="/docs/migration-guides/6x/for-agents"
    icon="agents"
    title="For agents"
    description="Run the codemods on a 5.x application, resolve the report and check the viewer."
    action="Run the migration"
  />
</GuideCards>

## What 6.0 is, in short

- **One viewport for every 2D view.** It shows the acquired images and any
  reformat, and you never replace it to turn the plane.
- **Display sets in place of image lists.** You register the images once and
  mount them by one id.
- **One set of rules for findings.** Measurements, masks and contours are shown,
  colored, locked and edited in the same way, and a viewport decides which of
  them belong in it.
- **One editor and one undo list.** A brush, a model and your own code change a
  segment in the same way.

## How to upgrade

1. Go to the latest 5.x first, with the [5.x guides](../5x/index.md).
2. Read [what changed and why](./for-humans/index.md), so that you can decide
   what your viewer should do.
3. [Run the codemods](./for-agents/index.md) and work through their report, by
   hand or with a coding agent.
4. [Check the viewer](./for-humans/15-check-after-upgrade.md): numbers that can
   differ, code to remove, and ten things to try.
