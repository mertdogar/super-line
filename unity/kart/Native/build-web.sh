#!/bin/sh
# Builds libjoltc.a for Unity Web into Assets/Plugins/WebGL with the Emscripten bundled in the Unity Editor's Web
# Build Support. Needs git, cmake and ninja. UNITY_EDITOR overrides the Editor folder.
set -eu

JOLTC_COMMIT=add2fadd57f06468c1a5f70d0833ad6cf669a95d
JOLT_COMMIT=1a14e5e68d25c425a70fd1f04dcad21339176615
# 1 compiles Jolt with WebAssembly SIMD (its SSE 4.2 path); 0 keeps it scalar, as the server's Jolt is.
SIMD=${SIMD:-0}

here=$(cd "$(dirname "$0")" && pwd)
work="$here/.build"
out="$here/../Assets/Plugins/WebGL"
version=$(sed -n 's/^m_EditorVersion: //p' "$here/../ProjectSettings/ProjectVersion.txt")
editor=${UNITY_EDITOR:-/Applications/Unity/Hub/Editor/$version}
emsdk="$editor/PlaybackEngines/WebGLSupport/BuildTools/Emscripten"
if [ ! -x "$emsdk/emscripten/emcc" ]; then
  echo "No Emscripten at $emsdk: install Web Build Support for Unity $version" >&2
  exit 1
fi
export EM_CONFIG="$emsdk/.emscripten"
export EMSDK_PYTHON="$emsdk/python/bin/python3"
echo "Emscripten $(cat "$emsdk/emscripten/emscripten-version.txt") from $emsdk"

fetch() {
  if [ ! -d "$work/$1" ]; then git clone -q --filter=blob:none "$2" "$work/$1"; fi
  git -C "$work/$1" fetch -q origin "$3" 2>/dev/null || true
  git -C "$work/$1" checkout -q "$3"
}

mkdir -p "$work" "$out"
fetch joltc https://github.com/amerkoleci/joltc.git "$JOLTC_COMMIT"
fetch JoltPhysics https://github.com/jrouwe/JoltPhysics.git "$JOLT_COMMIT"

# What the Player settings need (Web: Target WebAssembly 2023 on, exceptions on, no native multithreading), less
# -msimd128 -msse4.2 unless SIMD=1.
flags="-fwasm-exceptions -sSUPPORT_LONGJMP=wasm -mbulk-memory -mnontrapping-fptoint -ffp-contract=off"
build="$work/web-scalar"
if [ "$SIMD" = 1 ]; then
  # Jolt's own USE_WASM_SIMD is skipped: joltc's CMAKE_OSX_ARCHITECTURES default sends Jolt.cmake down its arm64 branch.
  flags="$flags -msimd128 -msse4.2"
  build="$work/web-simd"
fi

"$emsdk/emscripten/emcmake" cmake -S "$here/web" -B "$build" -G Ninja \
  -DJOLTC_ROOT="$work/joltc" \
  -DJOLT_PHYSICS_ROOT="$work/JoltPhysics" \
  -DCMAKE_BUILD_TYPE=Distribution \
  -DCMAKE_C_FLAGS="$flags" \
  -DCMAKE_CXX_FLAGS="$flags" \
  -DINTERPROCEDURAL_OPTIMIZATION=OFF \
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
cmake --build "$build" --target joltc Jolt

# One archive holding joltc and Jolt.
jolt=$(find "$build" -name libJolt.a | head -n 1)
rm -f "$build/libjoltc-web.a"
printf 'create %s\naddlib %s\naddlib %s\nsave\nend\n' "$build/libjoltc-web.a" "$build/joltc/libjoltc.a" "$jolt" \
  | "$emsdk/llvm/llvm-ar" -M
"$emsdk/llvm/llvm-ranlib" "$build/libjoltc-web.a"
cp "$build/libjoltc-web.a" "$out/libjoltc.a"
ls -l "$out/libjoltc.a"
