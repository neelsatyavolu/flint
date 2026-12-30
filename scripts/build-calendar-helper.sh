#!/usr/bin/env bash
# Builds FlintCalendars (apps/calendar-helper) as a universal binary in apps/calendar-helper/dist, where electron-builder picks it up.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/apps/calendar-helper"
mkdir -p dist .build
SDK="$(xcrun --sdk macosx --show-sdk-path)"
for arch in arm64 x86_64; do
  swiftc -O -sdk "$SDK" -target "$arch-apple-macos12.0" main.swift -o ".build/$arch" &
done
wait %1; wait %2
lipo -create .build/arm64 .build/x86_64 -output dist/FlintCalendars
echo "==> $(lipo -archs dist/FlintCalendars) dist/FlintCalendars"
dist/FlintCalendars --self-test
