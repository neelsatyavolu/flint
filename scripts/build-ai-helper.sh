#!/usr/bin/env bash
# Builds FlintIntelligence (apps/ai-helper) as a universal binary in apps/ai-helper/dist, where electron-builder picks it up.
# FoundationModels is linked weakly: on macOS before 26 the helper still starts and says the model is unavailable.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT/apps/ai-helper"
mkdir -p dist .build
SDK="$(xcrun --sdk macosx --show-sdk-path)"
for arch in arm64 x86_64; do
  swiftc -O -sdk "$SDK" -target "$arch-apple-macos12.0" -Xlinker -weak_framework -Xlinker FoundationModels main.swift -o ".build/$arch" &
done
wait %1; wait %2
lipo -create .build/arm64 .build/x86_64 -output dist/FlintIntelligence
echo "==> $(lipo -archs dist/FlintIntelligence) dist/FlintIntelligence"
otool -l dist/FlintIntelligence | grep -B2 -A2 FoundationModels | grep -q LC_LOAD_WEAK_DYLIB || { echo "error: FoundationModels is not weakly linked" >&2; exit 1; }
dist/FlintIntelligence --self-test
