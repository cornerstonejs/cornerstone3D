# Frozen ICR reference

The three gzip files are losslessly compressed copies of
[`dist/` in ICR PolySeg-WASM 0.4.0](https://bitbucket.org/icrimaginginformatics/polyseg-wasm/src/0fdf4f40e089f57e5ff9927a099a58465891ea90/dist/).
The upstream commit is `0fdf4f40e089f57e5ff9927a099a58465891ea90`.
See [licenses and notices](../../../polyseg-wasm/THIRD_PARTY_NOTICES.txt).

This test-only copy keeps the original binary, Emscripten launcher and
JavaScript wrapper available offline even after the package changes.
`fixtures.json` pins the decompressed file hashes, the eight inputs in
[`test/fixtures`](../../../polyseg-wasm/test/fixtures), and the 58 original
outputs observed in Chrome before the port. The worker results use
Cornerstone's JavaScript worker with the original native module.

`synthetic.json` pins the 63 additional operations. Each entry is the
SHA-256 of the UTF-8 encoding of `JSON.stringify(test.expected)` from a
`--reference` run. Summaries include hashes of mesh buffers or mask voxels
and grid metadata when applicable. The reference worker was built from
the 6.0 development tree based on `2e0c94376` with the PolySeg port.
Current worker JavaScript is still used when running `--reference`.

From the repository root, audit the reference with

```sh
node packages/polymorphic-segmentation/benchmarks/run.mjs --reference --full --output reference.json
```

The benchmark never writes reference hashes. Inspect geometry, input
changes and worker behavior before deliberately revising a fixture. Keep
the original ICR files immutable when evaluating a faster implementation.
