#!/bin/sh
# Builds libjoltc.dylib for macOS arm64 into Assets/Plugins/macOS. Needs git, cmake and Xcode's clang.
set -eu

JOLTC_COMMIT=add2fadd57f06468c1a5f70d0833ad6cf669a95d
# The Jolt commit jolt-physics 1.1.2 (the server's Jolt) is built from: v5.7.0 plus 18 commits.
JOLT_COMMIT=1a14e5e68d25c425a70fd1f04dcad21339176615

here=$(cd "$(dirname "$0")" && pwd)
work="$here/.build"
out="$here/../Assets/Plugins/macOS"

fetch() {
  if [ ! -d "$work/$1" ]; then git clone -q --filter=blob:none "$2" "$work/$1"; fi
  git -C "$work/$1" fetch -q origin "$3" 2>/dev/null || true
  git -C "$work/$1" checkout -q "$3"
}

mkdir -p "$work" "$out"
fetch joltc https://github.com/amerkoleci/joltc.git "$JOLTC_COMMIT"
fetch JoltPhysics https://github.com/jrouwe/JoltPhysics.git "$JOLT_COMMIT"

cmake -S "$work/joltc" -B "$work/macos-arm64" -G Ninja \
  -DJOLT_PHYSICS_ROOT="$work/JoltPhysics" \
  -DCMAKE_BUILD_TYPE=Distribution \
  -DCMAKE_OSX_ARCHITECTURES=arm64 \
  -DCMAKE_OSX_DEPLOYMENT_TARGET=11 \
  -DJPH_BUILD_SHARED=ON \
  -DJPH_SAMPLES=OFF \
  -DJPH_INSTALL=OFF \
  -DDOUBLE_PRECISION=OFF \
  -DCROSS_PLATFORM_DETERMINISTIC=OFF \
  -DUSE_FMADD=OFF \
  -DOBJECT_LAYER_BITS=32 \
  -DUSE_ASSERTS=OFF \
  -DGENERATE_DEBUG_SYMBOLS=OFF \
  -DENABLE_OBJECT_STREAM=OFF \
  -DDEBUG_RENDERER_IN_DEBUG_AND_RELEASE=OFF \
  -DDEBUG_RENDERER_IN_DISTRIBUTION=OFF \
  -DPROFILER_IN_DEBUG_AND_RELEASE=OFF \
  -DPROFILER_IN_DISTRIBUTION=OFF \
  -DJPH_USE_DX12=OFF -DJPH_USE_VK=OFF -DJPH_USE_MTL=OFF -DJPH_USE_CPU_COMPUTE=OFF
cmake --build "$work/macos-arm64" --target joltc

cp "$work/macos-arm64/lib/libjoltc.dylib" "$out/libjoltc.dylib"
strip -x "$out/libjoltc.dylib"
ls -l "$out/libjoltc.dylib"
