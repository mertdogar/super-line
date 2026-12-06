# Third-party notices

## Tickflare

Parts of this package are ported from [Tickflare](https://github.com/Giamme/tickflare) (commit `2dc0fa0`), by way of
`@super-line/plugin-multiplayer`'s TypeScript ports:

| File in this package | Ported from |
| --- | --- |
| `Runtime/Core/Multiplayer/ServerClock.cs` | `src/client/clock.ts` (`ServerClock`) |
| `Runtime/Core/Multiplayer/Predictor.cs` | `src/client/predict.ts` (`Predictor`) |
| `Runtime/Core/Multiplayer/BufferedInterpolator.cs` | `src/client/buffered.ts` (`BufferedInterpolator`) and `src/client/interpolate.ts` (`Interpolator`, as `Glide`) |
| `Runtime/Core/Multiplayer/StatePatch.cs` | `src/patch.ts` (`applyPatch`) |

```
MIT License

Copyright (c) 2026 Giamme

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
