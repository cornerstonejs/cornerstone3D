#!/usr/bin/env bash
# Run on a disposable macOS runner with the selected iOS runtime installed.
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
failed=0
for model in iPhone-16 iPad-Pro-11-inch-M5-12GB; do
  id=$(xcrun simctl create "CS3D-$model" "com.apple.CoreSimulator.SimDeviceType.$model" "com.apple.CoreSimulator.SimRuntime.iOS-${IOS_VERSION:-26-1}")
  xcrun simctl bootstatus "$id" -b
  tablet=0
  if [[ "$model" == iPad* ]]; then tablet=1; fi
  CS_TABLET=$tablet node scripts/ci/mobile/simulator.mjs "$id" mobile-dist "captures/$model" synthetic auto canvas || failed=1
  cleanup
done
exit "$failed"
