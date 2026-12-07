# Native: Jolt for the kart client

`Assets/Plugins/macOS/libjoltc.dylib` and `Assets/Plugins/WebGL/libjoltc.a` are [joltc](https://github.com/amerkoleci/joltc)
(MIT), a C API over [Jolt Physics](https://github.com/jrouwe/JoltPhysics) (MIT), built for macOS arm64 by
`build-macos.sh` and for Unity Web by `build-web.sh`. The C# binding over both is `Assets/Kart/Jolt`: the same
functions, from the library `joltc` on macOS and from `__Internal` on the Web.

```bash
./build-macos.sh   # needs git, cmake, ninja and Xcode's clang; clones and builds under .build/ (not in git)
./build-web.sh     # needs git, cmake, ninja and the Editor's Web Build Support; same clones, builds under .build/web-scalar
```

| | |
| --- | --- |
| joltc | `add2fadd57f06468c1a5f70d0833ad6cf669a95d` |
| Jolt | `1a14e5e68d25c425a70fd1f04dcad21339176615` (v5.7.0 and 18 commits): the commit `jolt-physics` 1.1.2, the server's Jolt, is built from |
| Build | `Distribution` (`-O3`, thin LTO), arm64, macOS 11+, stripped: about 1.3 MB |

The flags follow the server's build where an option exists: single precision, not cross-platform deterministic,
32-bit object layers, no asserts, no object stream, no debug renderer or profiler. `USE_FMADD=OFF` compiles with
`-ffp-contract=off`, as Emscripten compiles the server's build, so neither fuses a multiply and an add.

What still differs between the macOS build and the server's Jolt: the server's is WebAssembly without SIMD, this one
uses NEON; and the server runs its jobs on the calling thread, while joltc's thread pool has at least one worker (this
client asks for one). Jolt's results do not depend on the number of threads. The Web build differs in neither.

## Web

`build-web.sh` compiles the same two commits with the Emscripten bundled in the Editor's Web Build Support
(`<Editor>/PlaybackEngines/WebGLSupport/BuildTools/Emscripten`, 4.0.20 for Unity 6000.6.11f1; `UNITY_EDITOR` points
it at another Editor folder), not a separately installed emsdk: Unity links plug-ins with its own LLVM, and an object
file from another LLVM version is not guaranteed to link. A new Editor version means running the script again.

The result is one archive of WebAssembly object files, joltc and Jolt together (about 3.5 MB; about 1 MB of it ends
up in the wasm). Options as the macOS build, plus:

| Flag | Why |
| --- | --- |
| `-fwasm-exceptions -sSUPPORT_LONGJMP=wasm -mbulk-memory -mnontrapping-fptoint` | the project's Web Player settings: Target WebAssembly 2023 on, exceptions on. Change either and rebuild |
| no `-pthread` | Enable Native C/C++ Multithreading is off |
| no `-msimd128 -msse4.2` | Jolt stays scalar, as the server's Jolt is (`SIMD=1 ./build-web.sh` builds the SIMD variant) |
| `-ffp-contract=off` | Jolt sets it for Emscripten anyway; WebAssembly has no fused multiply-add, so nothing could fuse |
| `INTERPROCEDURAL_OPTIMIZATION=OFF` | plain object files, not LLVM bitcode, in the archive |

There are no threads on the Web, and joltc's thread pool always starts at least one worker (it maps 0 to every core),
so `web/jobs.cpp` adds `JPH_JobSystemSingleThreaded_Create`, Jolt's own job system that runs each job on the calling
thread. `Runtime.CreateJobSystem()` uses it on the Web and the one-worker pool elsewhere. It is the only code in the
archive that is not joltc or Jolt.

Measured in headless Chrome 158 on an Apple M1 Max, replaying the server's own drives through this archive: every
tick of every drive (rest, throttle, steer, brake, wall; open loop and restarted every 1, 3 and 6 ticks) ends on
exactly the server's body, millimetre for millimetre. The SIMD variant matched as well on these drives and runs a tick
about 15% faster (0.011 against 0.012 ms); the scalar one is kept because it runs the server's code path.
