#!/usr/bin/env bash
# For an ephemeral, accelerated Linux runner only. All commands are scoped
# to a fresh emulator with an empty profile. Never select a USB device.
set -euo pipefail
export ANDROID_AVD_HOME="$RUNNER_TEMP/cs3d-avd"
mkdir -p "$ANDROID_AVD_HOME"
image="system-images;android-36;google_apis_playstore;x86_64"
sdkmanager "emulator" "platform-tools" "$image"
echo no | avdmanager create avd -n CS3DPixel -k "$image" -d pixel_9
emulator -avd CS3DPixel -port 5566 -no-window -no-snapshot -no-boot-anim -no-audio -gpu swiftshader_indirect -feature -Vulkan -no-metrics > "$RUNNER_TEMP/emulator.log" 2>&1 &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
serial=emulator-5566
timeout 150 adb -s "$serial" wait-for-device
for i in {1..90}; do
  if adb -s "$serial" shell getprop sys.boot_completed | grep -q 1; then break; fi
  sleep 2
done
adb -s "$serial" shell getprop ro.boot.qemu.avd_name | grep -qx CS3DPixel
adb -s "$serial" shell cmd connectivity airplane-mode enable
adb -s "$serial" shell input keyevent 82
# A fresh Play Store image otherwise ignores Playwright's first-run flags.
adb -s "$serial" shell am set-debug-app --persistent com.android.chrome
node scripts/ci/mobile/simulator.mjs "$serial" mobile-dist captures/android probe synthetic auto canvas
