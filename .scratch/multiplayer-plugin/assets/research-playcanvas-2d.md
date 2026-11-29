# Research: a 2D PlayCanvas arena from npm inside Vite (T01)

Question: what is the smallest correct way to build `examples/game-arena`'s browser half with the PlayCanvas
**engine** from npm (no Editor) in Vite: bootstrap + resize, orthographic top-down camera, circles / walls /
ball, keyboard, update loop, name tags, which installed PlayCanvas skills apply, and what version to pin.

Source key, used on every claim:
- **[d.ts]** `playcanvas@2.24.3` `build/playcanvas.d.ts` (unpacked with `npm pack` into the session scratchpad, line numbers below are from it).
- **[pkg]** that tarball's `package.json` / `README.md`.
- **[ex:<path>]** official engine example at tag `v2.24.3`, `examples/src/examples/<path>/example.mjs`, fetched with `gh api repos/playcanvas/engine/contents/...?ref=v2.24.3`.
- **[skill:<name>]** the PlayCanvas skills installed at `.claude/skills/<name>/SKILL.md` (+ `references/direct-engine.md`).
- **[tsc]** the snippet below compiled clean with the repo's own `tsc` (5.x, `node_modules/.bin/tsc`) against the 2.24.3 declarations, using the repo's strict options (`strict`, `noUncheckedIndexedAccess`, `verbatimModuleSyntax`, `moduleResolution: Bundler`).
- **[derived]** my own reasoning, not observed in a running app. These are flagged; verify with `inspect-runtime`.

## Pin

- `"playcanvas": "2.24.3"` (exact). `npm view playcanvas` on 2026-11-28: `latest` = 2.24.3, published 2026-11-23;
  2.24.0 was 2026-11-09; `beta` = 2.25.0-beta.16; `lts` = 1.77.0. [npm registry]
- Package has only `@types/webxr` and `@webgpu/types` as dependencies, `"sideEffects": false`, ESM. [pkg]
- Export conditions: `development` → `build/playcanvas.dbg/src/index.js` (debug build), `production`/`default` →
  release build. [pkg] So the Vite dev server gets the debug engine; `vite build` (what `wrangler dev` serves in
  this repo's Cloudflare examples) gets the release one. `build/playcanvas.min.mjs` is 2.8 MB on disk (before
  tree-shaking/gzip); not a concern for an example.
- Engine ≥ 2.23 announces itself to the devtools hook that `inspect-runtime` reads (`devtools` defaults to true),
  so 2.24.3 is inside that skill's window. [skill:inspect-runtime] [d.ts AppOptions.devtools]

## Which skills apply, and what they say to avoid

| Skill | Applies? | What matters for this example |
| --- | --- | --- |
| `build-app` | yes | Input is opt-in: `app.keyboard` is `null` unless passed in options. The engine adds **no** window resize listener; call `app.resizeCanvas()` yourself. `maxPixelRatio` defaults to 1; raise to at most `devicePixelRatio`. `dt` is already clamped by `app.maxDeltaTime` (0.1 s), don't clamp by hand. UI: render from app state, never keep the truth in DOM/UI; a DOM overlay is an accepted option. One owner for app creation / entities / update callbacks / teardown; remove external listeners in the lifecycle that created them. |
| `apply-conventions` | yes | Right-handed, +Y up, metres; cameras look along -Z. Directional lights shine along local **-Y (straight down) by default**. Use `render` components (not `model`), `class X extends Script` (not `createScript`), `Mesh.fromGeometry(device, new BoxGeometry())` (not `createBox`), named imports from `playcanvas`. Call `material.update()` after edits. Verify facing/placement in the running app, not offline. |
| `find-examples` | yes | Examples are recipes to adapt at the installed tag; npm omits `examples/`. Directly relevant at v2.24.3: `misc/hello-world`, `input/keyboard`, `user-interface/world-to-screen` (literally "an arena whose fighters have name tags"), `user-interface/text-emojis` (CanvasFont). |
| `reuse-scripts` | checked, nothing fits | `scripts/esm/` ships camera-controls, first/third-person controllers, grid, water, sky… — no 2D top-down mover. Movement is predicted from server rules anyway, so write it. |
| `inspect-runtime` | for verification | Read live state via `globalThis.__playcanvasApps` (init-script hook), after `frameend`. Use it to confirm camera orientation and tag placement (see risks). |
| `load-assets` | no | No glTF/textures needed; primitives only. Relevant only if a font asset is chosen for tags (it isn't, below). |

## Decisions for the example

1. **Bootstrap: `AppBase` + `AppOptions` + `createGraphicsDevice`**, registering only `Render`, `Camera`,
   `Light` component systems. This is the README's and every v2.24.3 example's pattern [pkg README]
   [ex:misc/hello-world]; the d.ts calls the all-systems `Application` constructor "the legacy Application
   constructor" [d.ts createGraphicsDevice doc]. `createGraphicsDevice` with no `deviceTypes` gives WebGL2;
   WebGL2 is always appended as a fallback [d.ts]. It is async: keep it inside an `async` function rather than
   top-level `await`, so the Vite build target never matters.
2. **Resize**: `setCanvasFillMode(FILLMODE_FILL_WINDOW)` + `setCanvasResolution(RESOLUTION_AUTO)` + own
   `window` `resize` → `app.resizeCanvas()`, removed on `app.on('destroy')`. [ex:misc/hello-world] [skill:build-app]
3. **Camera**: `projection: PROJECTION_ORTHOGRAPHIC`; `orthoHeight` is the **half-height** of the view, default
   10 [d.ts:30540]. Fit the arena on every `device.on('resizecanvas', …)` (event used by
   [ex:user-interface/world-to-screen]): `orthoHeight = max(H/2, (W/2)/aspect)`. Camera above the arena at
   +Y with `setEulerAngles(-90, 0, 0)`. **[derived]** that makes screen-right = +X and screen-up = −Z, so game
   coordinates `(x, y)` with y growing downward map to world `(x, 0, y)` with no sign flips.
4. **Shapes: built-in `render` primitives, no sprites, no assets.** `render` `type` accepts
   `'box' | 'capsule' | 'cone' | 'cylinder' | 'plane' | 'sphere' | 'torus' | 'asset'` [d.ts:56207].
   - Characters: `'cylinder'` (radius 0.5, height 1 along Y by default [d.ts:85673]) — a circle seen from above;
     `setLocalScale(2r, 1, 2r)` for radius `r`.
   - Walls: `'box'` (half-extents 0.5 → unit cube [d.ts:85860]) scaled `(w, 1, h)`.
   - Ball: `'sphere'` (radius 0.5 [d.ts:85741]).
   - Colour: one `StandardMaterial` per colour, `diffuse = new Color(...)`, then `update()`
     [ex:user-interface/world-to-screen] [skill:apply-conventions]. Lighting: one directional light left at its
     default orientation (shines straight down [skill:apply-conventions]) + `app.scene.ambientLight`
     [d.ts:38893]. `StandardMaterial.useLighting` exists [d.ts:37074] for a fully flat look, but I did not find an
     example of an unlit-emissive recipe, so it's unverified — the lit version is the checked one.
5. **Keyboard**: `options.keyboard = new Keyboard(window)` [d.ts:47636 ctor doc example: "attach keyboard
   listeners to the window"], poll `app.keyboard!.isPressed(KEY_W)` etc. in the update handler
   [ex:input/keyboard] [d.ts:47798]. Don't set `preventDefault: true` — it would also swallow typing in the
   sign-in form; instead ignore keys while the form is shown.
6. **Update loop**: `app.on('update', (dt: number) => …)`; `dt` already clamped (0.1 s) [skill:build-app]
   [d.ts AppBase.maxDeltaTime]. The update handler is where to sample input once per frame, but the client sends
   at most one command per server tick (map decision) — accumulate, don't send per frame.
7. **Name tags: a DOM overlay positioned with `camera.worldToScreen`.** `CameraComponent.worldToScreen(world,
   out?, width?, height?)` returns **CSS pixels from the canvas's top-left** (width/height default to the canvas
   CSS size) [d.ts:30840–30855] [ex:user-interface/world-to-screen comment]. One absolutely-positioned `<div>` per
   seat inside a `position:relative` wrapper over the canvas, `transform: translate(x,y) translate(-50%,-100%)`.
   Why DOM, not engine text: engine text needs a `screen` entity + `ElementComponentSystem` + either an MSDF font
   asset (`roboto-bold.json/png` from the examples, glyphs limited to its atlas) or a `CanvasFont` whose atlas must
   be pre-filled with `createTextures`/`updateTextures(chars)` for every new name [d.ts:17576]
   [ex:user-interface/text-emojis]. Account names are arbitrary user text, so the DOM gets every glyph for free,
   needs no asset, and `build-app` lists a DOM overlay as a standard UI route. Fallback if canvas-only screenshots
   ever must include tags: copy [ex:user-interface/world-to-screen] (screen-space `screen` + text element, with
   the `units = canvas.width / canvas.clientWidth / screen.screen.scale` conversion it uses) and a `CanvasFont`.
8. **Teardown**: return `() => app.destroy()`; listeners hang off `app.on('destroy')`. Remove tag divs there too.

## Bootstrap snippet (checked: [tsc] against 2.24.3 + the sources cited above)

```ts
import {
  AppBase, AppOptions, CameraComponentSystem, Color, Entity, FILLMODE_FILL_WINDOW, KEY_A, KEY_D, KEY_S, KEY_W,
  Keyboard, LightComponentSystem, PROJECTION_ORTHOGRAPHIC, RESOLUTION_AUTO, RenderComponentSystem,
  StandardMaterial, Vec3, createGraphicsDevice,
} from 'playcanvas'

const ARENA = { w: 32, h: 18 }

export async function startArena(canvas: HTMLCanvasElement, tags: HTMLElement) {
  const device = await createGraphicsDevice(canvas)
  device.maxPixelRatio = Math.min(window.devicePixelRatio, 2)
  const options = new AppOptions()
  options.graphicsDevice = device
  options.keyboard = new Keyboard(window)
  options.componentSystems = [RenderComponentSystem, CameraComponentSystem, LightComponentSystem]
  const app = new AppBase(canvas)
  app.init(options)
  app.setCanvasFillMode(FILLMODE_FILL_WINDOW)
  app.setCanvasResolution(RESOLUTION_AUTO)
  const resize = () => app.resizeCanvas()
  window.addEventListener('resize', resize)
  app.on('destroy', () => window.removeEventListener('resize', resize))

  const camera = new Entity('camera')
  camera.addComponent('camera', { projection: PROJECTION_ORTHOGRAPHIC, clearColor: new Color(0.1, 0.11, 0.13) })
  camera.setPosition(ARENA.w / 2, 50, ARENA.h / 2)
  camera.setEulerAngles(-90, 0, 0)
  app.root.addChild(camera)
  const fit = () => { camera.camera!.orthoHeight = Math.max(ARENA.h / 2, ARENA.w / 2 / (device.width / device.height)) }
  device.on('resizecanvas', fit)
  fit()

  const light = new Entity('light')
  light.addComponent('light', { type: 'directional' })
  app.root.addChild(light)
  app.scene.ambientLight = new Color(0.4, 0.4, 0.45)

  const material = (r: number, g: number, b: number) => {
    const m = new StandardMaterial()
    m.diffuse = new Color(r, g, b)
    m.update()
    return m
  }
  const shape = (type: 'box' | 'cylinder' | 'sphere', m: StandardMaterial, x: number, y: number, sx: number, sy: number) => {
    const e = new Entity(type)
    e.addComponent('render', { type, material: m })
    e.setLocalScale(sx, 1, sy)
    e.setPosition(x, 0, y)
    app.root.addChild(e)
    return e
  }
  shape('box', material(0.4, 0.42, 0.5), ARENA.w / 2, 0, ARENA.w, 0.5)       // a wall along the top edge
  const me = shape('cylinder', material(1, 0.55, 0.2), 8, 9, 1.2, 1.2)       // a character, r = 0.6
  shape('sphere', material(0.95, 0.95, 0.95), 16, 9, 0.8, 0.8)               // the ball

  const tag = document.createElement('div')
  tag.textContent = 'me'
  tags.append(tag)
  const head = new Vec3()
  const px = new Vec3()
  app.on('update', (dt: number) => {
    const kb = app.keyboard!
    const dx = Number(kb.isPressed(KEY_D)) - Number(kb.isPressed(KEY_A))
    const dy = Number(kb.isPressed(KEY_S)) - Number(kb.isPressed(KEY_W))
    me.translate(dx * 6 * dt, 0, dy * 6 * dt)                                 // demo only: the real client predicts
    head.copy(me.getPosition()).add(new Vec3(0, 0, -1))                       // just above, on screen
    camera.camera!.worldToScreen(head, px)
    tag.style.transform = `translate(${px.x}px, ${px.y}px) translate(-50%, -100%)`
  })
  app.start()
  return () => app.destroy()
}
```

The first ~30 lines (imports → `fit()`) are the bootstrap proper; the rest is one example of each shape, input
and a tag. In the real example, the `update` handler renders from the client half's predicted/interpolated state
instead of moving `me` directly (build-app: keep state in one owner, render from it). Hoist the `new Vec3(0,0,-1)`
offset out of the loop. Tag CSS: wrapper `position:relative`, tag `position:absolute; left:0; top:0;
pointer-events:none; white-space:nowrap`.

## Repo fit (read from `examples/peer-controller` and `examples/cloudflare`)

- Both are `"private": true`, `"type": "module"`, workspace deps as `workspace:*`; `peer-controller` uses
  `vite ^5.4.11`, `cloudflare` uses `vite ^6.0.7` + `typescript ^5.7.2` + `wrangler ^4.151.0` +
  `@cloudflare/workers-types`. Scripts: `"dev": "vite build && wrangler dev"` (cloudflare) /
  `"cf:dev": "vite build && wrangler dev"` (peer-controller) — i.e. `wrangler dev` serves the **built** `dist`.
- `wrangler.jsonc`: `main: ./src/worker.ts`, `assets: { directory: "./dist" }`, one DO binding, a
  `new_sqlite_classes` migration, `compatibility_date`. Worker forwards the socket path to the DO.
- `peer-controller/vite.config.ts` aliases `@super-line/*` to `../../packages/*/src/*.ts` so the browser
  bundle builds from source; game-arena needs the same aliases for core, client, transport-websocket,
  plugin-auth(/client) and plugin-multiplayer(/client). `examples/cloudflare` has no vite config (default root
  `index.html`).
- tsconfig: browser half `extends ../../tsconfig.base.json` with `include: ["src"]`; worker half a separate
  `tsconfig.worker.json` (`types: ["@cloudflare/workers-types/experimental","node"]`, `include: ["src/worker.ts"]`).
  Per CLAUDE.md, `examples/*/src/worker.ts` for cloudflare examples is excluded from the root program and the
  browser half stays in it — game-arena will need to be added to those lists. PlayCanvas pulls
  `@types/webxr`/`@webgpu/types` into the browser program; the snippet compiled under the base options with
  `skipLibCheck`, so no conflict is expected, but run root `pnpm typecheck` once it's added.
- Add `"playcanvas": "2.24.3"` to `examples/game-arena` `dependencies` only.

## Open risks

1. **Camera orientation is derived, not observed.** `setEulerAngles(-90,0,0)` ⇒ screen-up = −Z is from rotation
   math. First run: read `camera.forward`/`up` via `inspect-runtime`, and press W to confirm the character moves up.
2. **Not run in a browser.** The snippet is type-checked and every call is in a v2.24.3 example or the d.ts, but no
   frame was rendered. The example ticket should screenshot once (`verify-pixels`) before building on it.
3. **2.24.3 is five days old** at research time. If the example ticket hits an engine regression, 2.24.2
   (2026-11-18) is the fallback pin.
4. **Keyboard on `window` sees form typing.** Gate movement on "seated" state, not on the engine.
5. DOM tags don't appear in canvas-only captures; the engine-text fallback is documented above.
