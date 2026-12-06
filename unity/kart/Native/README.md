# Native: Jolt for the kart client

`Assets/Plugins/macOS/libjoltc.dylib` is [joltc](https://github.com/amerkoleci/joltc) (MIT), a C API over
[Jolt Physics](https://github.com/jrouwe/JoltPhysics) (MIT), built for macOS arm64 by `build-macos.sh`. The C# binding
over it is `Assets/Kart/Jolt`.

```bash
./build-macos.sh   # needs git, cmake, ninja and Xcode's clang; clones and builds under .build/ (not in git)
```

| | |
| --- | --- |
| joltc | `add2fadd57f06468c1a5f70d0833ad6cf669a95d` |
| Jolt | `1a14e5e68d25c425a70fd1f04dcad21339176615` (v5.7.0 and 18 commits): the commit `jolt-physics` 1.1.2, the server's Jolt, is built from |
| Build | `Distribution` (`-O3`, thin LTO), arm64, macOS 11+, stripped: about 1.3 MB |

The flags follow the server's build where an option exists: single precision, not cross-platform deterministic,
32-bit object layers, no asserts, no object stream, no debug renderer or profiler. `USE_FMADD=OFF` compiles with
`-ffp-contract=off`, as Emscripten compiles the server's build, so neither fuses a multiply and an add.

What still differs from the server's Jolt: the server's is WebAssembly without SIMD, this one uses NEON; and the
server runs its jobs on the calling thread, while joltc's thread pool has at least one worker (this client asks for
one). Jolt's results do not depend on the number of threads.
