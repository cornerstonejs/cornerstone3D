#!/usr/bin/env bash
# The pilot only uses disposable GitHub-hosted machines.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${RUNNER_ENVIRONMENT:-}" == github-hosted ]]
export MOBILE_TARGET="${1:?expected iphone, ipad or android}"
start=$SECONDS
tmp=$(mktemp -d "$RUNNER_TEMP/mobile.XXXXXX")
device=""
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then
    if kill -0 "$pid" 2>/dev/null; then
      adb -s "$device" emu kill || kill "$pid" || true
      wait "$pid" || true
    fi
    tail -20 "$tmp/emulator.log"
  elif [[ -n "$device" && "$MOBILE_TARGET" != android ]]; then
    xcrun simctl shutdown "$device" || true
    xcrun simctl delete "$device" || true
  fi
  echo "$MOBILE_TARGET complete after $((SECONDS-start))s"
}
trap cleanup EXIT
case "$MOBILE_TARGET" in
  iphone|ipad)
    # Select an installed iOS 26 runtime and create a disposable simulator.
    runtime=$(xcrun simctl list runtimes -j | node -e '
      const all = JSON.parse(require("fs").readFileSync(0,"utf8")).runtimes;
      const ios = all.filter(r => r.isAvailable && r.name.startsWith("iOS 26"));
      ios.sort((a,b)=>b.version.localeCompare(a.version,"en",{numeric:true}));
      if(!ios.length) throw Error("No iOS 26 simulator installed");
      console.log(ios[0].identifier);')
    model=iPhone-17
    if [[ "$MOBILE_TARGET" == ipad ]]; then model=iPad-A16; fi
    echo "Using $model on $runtime"
    device=$(xcrun simctl create "Render-$MOBILE_TARGET" "com.apple.CoreSimulator.SimDeviceType.$model" "$runtime")
    xcrun simctl boot "$device"
    xcrun simctl bootstatus "$device"
    ;;
  android)
    export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
    [[ -c /dev/kvm ]]
    sudo chgrp "$(id -gn)" /dev/kvm
    sudo chmod g+rw /dev/kvm
    image='system-images;android-36;google_apis_playstore;x86_64'
    sdkmanager --install "emulator" "$image" > "$tmp/install.log" || { tail -10 "$tmp/install.log"; exit 1; }
    emulator -accel-check
    echo no | avdmanager create avd -n cs6 -k "$image" -d pixel_7
    echo "AVD prepared after $((SECONDS-start))s"
    device=emulator-5554
    adb start-server
    emulator -avd cs6 -port 5554 -accel on -no-window -no-audio -no-boot-anim -no-snapshot -no-metrics -gpu swiftshader -feature -Vulkan >"$tmp/emulator.log" 2>&1 &
    pid=$!
    until [[ "$(adb -s "$device" shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" == 1 ]]; do
      kill -0 "$pid"
      if (( SECONDS-start > 420 )); then echo 'Emulator boot timeout'; exit 1; fi
      sleep 2
    done
    adb -s "$device" shell cmd connectivity airplane-mode enable
    adb -s "$device" shell input keyevent 82
    # Let Playwright pass its launch flags to Chrome on the disposable Play image.
    adb -s "$device" shell am set-debug-app --persistent com.android.chrome
    adb -s "$device" shell dumpsys package com.android.chrome | grep versionName
    ;;
  *) exit 2 ;;
esac
export MOBILE_DEVICE="$device"
ready=$SECONDS
echo "Device ready after $((ready-start))s"
node_modules/.bin/vitest --config scripts/ci/mobile/vitest.config.ts --browser --run \
  --reporter=verbose --reporter=json --outputFile.json="$tmp/result.json"
node - "$tmp/result.json" <<'NODE'
const assert = require('node:assert/strict');
const report = require(process.argv[2]);
assert.equal(report.success,true);
assert.equal(report.numPassedTests,7);
assert.equal(report.numTotalTests,7);
assert.deepEqual(report.testResults.map(f=>f.assertionResults.length).sort(),[3,4]);
NODE
echo "$MOBILE_TARGET passed 7/7 in $((SECONDS-ready))s, device setup $((ready-start))s" | tee -a "$GITHUB_STEP_SUMMARY"
