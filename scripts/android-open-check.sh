#!/usr/bin/env bash
# Installs an apk on the running emulator, opens it, and fails if it is not still on screen after 25 s.
# Usage: android-open-check.sh <file.apk> <package>
set -euo pipefail
apk=$1 pkg=$2
adb install "$apk"
adb logcat -c
adb shell monkey -p "$pkg" -c android.intent.category.LAUNCHER 1
sleep 25
adb exec-out screencap -p > "$pkg.png"
echo "--- text on screen"
adb shell uiautomator dump /sdcard/ui.xml >/dev/null || true
adb shell cat /sdcard/ui.xml | grep -o 'text="[^"]\+"' || true
echo "--- app errors"
adb logcat -d -s AndroidRuntime:E ReactNativeJS:W | tail -60
adb shell pidof "$pkg" || { echo "::error::$pkg is not running: it crashed on start"; exit 1; }
if adb logcat -d -b crash | grep -F "$pkg"; then echo "::error::$pkg crashed"; exit 1; fi
echo "$pkg opened"
