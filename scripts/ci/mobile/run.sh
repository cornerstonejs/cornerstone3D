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
  fi
  echo "$MOBILE_TARGET complete after $((SECONDS-start))s"
}
trap cleanup EXIT
case "$MOBILE_TARGET" in
  iphone|ipad)
    # The hosted image already provides these models. Only boot a stopped simulator.
    device=$(xcrun simctl list devices available -j | node -e '
      const {devices} = JSON.parse(require("fs").readFileSync(0,"utf8"));
      const model = process.env.MOBILE_TARGET === "ipad" ? "iPad (A16)" : "iPhone 17";
      const runtimes = Object.keys(devices)
        .filter(key => key.includes(".iOS-26-"))
        .sort((a,b)=>a.localeCompare(b,"en",{numeric:true}));
      for (const runtime of runtimes) {
        const found = devices[runtime].find(d => d.name === model && d.state === "Shutdown");
        if (!found) continue;
        console.error("Using",model,"on",runtime);
        console.log(found.udid);
        process.exit(0);
      }
      throw Error("No installed simulator for "+model);')
    xcrun simctl boot "$device"
    xcrun simctl bootstatus "$device"
    xcrun simctl launch "$device" com.apple.mobilesafari
    ;;
  android)
    export PATH="$ANDROID_HOME/platform-tools:$ANDROID_HOME/emulator:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
    [[ -c /dev/kvm ]]
    sudo chgrp "$(id -gn)" /dev/kvm
    sudo chmod g+rw /dev/kvm
    image='system-images;android-36;google_apis_playstore;x86_64'
    sdkmanager --install "emulator" "$image" > "$tmp/install.log" || { tail -10 "$tmp/install.log"; exit 1; }
    emulator -accel-check
    export ANDROID_USER_HOME="$tmp" ANDROID_EMULATOR_HOME="$tmp" ANDROID_AVD_HOME="$tmp/avd"
    mkdir -p "$ANDROID_AVD_HOME"
    avdmanager create avd --name cs6 --package "$image" --device pixel_7 --path "$ANDROID_AVD_HOME/cs6.avd" <<< no
    test -s "$ANDROID_AVD_HOME/cs6.avd/config.ini"
    # SDK versions can use a different location for the AVD index.
    printf 'avd.ini.encoding=UTF-8\npath=%s\ntarget=android-36\n' "$ANDROID_AVD_HOME/cs6.avd" > "$ANDROID_AVD_HOME/cs6.ini"
    emulator -list-avds | grep -Fx cs6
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
