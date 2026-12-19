# Frozen ICR reference

The three gzip files are losslessly compressed copies of
[`dist/` in ICR PolySeg-WASM 0.4.0](https://bitbucket.org/icrimaginginformatics/polyseg-wasm/src/0fdf4f40e089f57e5ff9927a099a58465891ea90/dist/).
The upstream commit is `0fdf4f40e089f57e5ff9927a099a58465891ea90`.
See [licenses and notices](../../THIRD_PARTY_NOTICES.txt).

This test-only copy keeps the original binary, Emscripten launcher and
JavaScript wrapper available offline even after the package changes.
[`native-equivalence.test.mjs`](../native-equivalence.test.mjs) runs the
original launcher and binary next to the built package and requires the
same output bits. `fixtures.json` pins the decompressed file hashes, which
the test checks before it loads the original module. It also records the
hashes of the eight inputs in [`test/fixtures`](../fixtures) and summaries
of the 58 original outputs observed in Chrome before the port. The worker
results use Cornerstone's JavaScript worker with the original native module.

Keep the original ICR files immutable when evaluating a faster
implementation.
