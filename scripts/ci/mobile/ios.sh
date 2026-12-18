#!/usr/bin/env bash
# Run on a disposable macOS runner with an iOS simulator runtime installed.
set -euo pipefail
id=''
cleanup() {
  if [[ -n "$id" ]]; then
    xcrun simctl shutdown "$id" || true
    xcrun simctl delete "$id"
    id=''
  fi
}
trap cleanup EXIT
if [[ -n "${IOS_VERSION:-}" ]]; then
  runtime="com.apple.CoreSimulator.SimRuntime.iOS-$IOS_VERSION"
else
  # The newest installed iOS runtime: runner images change which ones they have.
  runtime=$(xcrun simctl list runtimes -j | node -e '
    const { runtimes } = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const ios = runtimes
      .filter((r) => r.platform === "iOS" && r.isAvailable)
      .sort((a, b) => a.version.localeCompare(b.version, "en", { numeric: true }));
    if (!ios.length) throw Error("No iOS simulator runtime");
    console.log(ios.at(-1).identifier);')
fi
echo "Runtime $runtime"
failed=0
for model in iPhone-16 iPad-Pro-11-inch-M5-12GB; do
  id=$(xcrun simctl create "CS3D-$model" "com.apple.CoreSimulator.SimDeviceType.$model" "$runtime")
  xcrun simctl bootstatus "$id" -b
  tablet=0
  if [[ "$model" == iPad* ]]; then tablet=1; fi
  CS_TABLET=$tablet node scripts/ci/mobile/simulator.mjs "$id" mobile-dist "captures/$model" probe synthetic auto canvas || failed=1
  cleanup
done
exit "$failed"
