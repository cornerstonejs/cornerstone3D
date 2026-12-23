---
id: examples
title: Examples
summary: Guide to accessing, debugging, and running Cornerstone3D example applications, with instructions for local development and source code exploration
---

import Link from '@docusaurus/Link';

# Examples

We have written many examples that you can open [here](/docs/examples).
When you click on an example you will be taken to its example page. You can interact
with each example and see how it works.

<Link to="/docs/examples">
    <div id="open-example-button">
        Click here to open examples page
    </div>
</Link>

## Source Code and Debugging

If you are interested in looking into the source code for each example, we have added a link to the source code
when you open the chrome developer tools. You can see the following video to see how to do this. In summary,
after opening the chrome developer tools, click on the `console` and click on the `index.ts` that is
shown in the console.

You can put breakpoints at any line of the code and investigate the variables and functions that are
being called.

<!-- /For some reason vimeo gives CORS errors for embed -->
<div style={{padding:"56.25% 0 0 0", position:"relative"}}>
    <iframe src="https://player.vimeo.com/video/843234360?h=06d45e5a5f&amp;badge=0&amp;autopause=0&amp;player_id=0&amp;app_id=58479&amp;dnt=1"
    frameBorder="0" allow="cross-origin-isolated" allowFullScreen style= {{ position:"absolute",top:0,left:0,width:"100%",height:"100%"}} title="Examples"></iframe>
</div>

## Run Examples Locally

You can also run each example locally. `Cornerstone3D` is a monorepo. The examples
of a package are in its `examples` folder, for example `packages/tools/examples`.
Clone the repository, and give the name of an example to the `example` script. The
name is not case sensitive, and the script suggests a name if you make a typo.

```bash
# from the root of the repository
corepack enable
pnpm install --frozen-lockfile
pnpm run example petct
```

Then open `http://localhost:3000/`.

:::note Important
Use the root of the repository as the working directory when running the example.
Previously, you had to run the example in each package directory. This is no longer the case.
:::

:::danger
In general run `pnpm install` with the `--frozen-lockfile` flag to help avoid
supply chain attacks by enforcing reproducible dependencies. That is, if the
`pnpm-lock.yaml` file is clean and does NOT reference compromised packages, then
no compromised packages should land on your machine by using this flag.
:::
