---
id: T01
title: Research: a 2D PlayCanvas app from npm inside Vite
labels: [wayfinder:research]
status: closed
closed: 2026-11-28
assignee: opus subagent 2026-11-28 (T01)
blocked-by: []
---

## Question

What is the smallest correct way to build the example's browser half with the PlayCanvas **engine** from npm (no Editor) in a Vite app: application bootstrap and resize, an orthographic top-down camera, drawing circles, walls and a ball (primitives or sprites), reading keyboard input, the update loop, and text labels above characters (name tags)? Which installed PlayCanvas skills apply (`build-app`, `apply-conventions`, `find-examples`, `reuse-scripts`, `inspect-runtime`), and what do they say to avoid? Pin the engine version the repo should use.

AFK. Findings to `assets/research-playcanvas-2d.md`, with a 30-line bootstrap snippet that was checked against the docs.

## Done when

The example ticket can start without opening PlayCanvas docs again.

## Resolution

Pin `playcanvas` **2.24.3** (latest, 2026-11-23; fallback 2.24.2). Bootstrap with `AppBase` + `AppOptions` + `createGraphicsDevice` (README/example pattern; `Application` is called legacy in the d.ts), registering only Render/Camera/Light systems, `FILLMODE_FILL_WINDOW` + `RESOLUTION_AUTO` + own `resize` → `app.resizeCanvas()`, all inside an async function (no top-level await).
Orthographic camera above the arena, `setEulerAngles(-90,0,0)`, `orthoHeight` (half-height) refit on `device` `resizecanvas`; game `(x,y)` → world `(x,0,y)` (derived — confirm on first run).
Shapes are `render` primitives with no assets: `cylinder` characters, scaled `box` walls, `sphere` ball, one `StandardMaterial` per colour, default directional light (shines straight down) + ambient.
Keyboard via `options.keyboard = new Keyboard(window)` polled with `isPressed` in `app.on('update', dt)`; ignore keys while the sign-in form shows.
Name tags are a DOM overlay placed each frame with `camera.worldToScreen` (CSS px, canvas top-left) — any glyph, no font asset; engine text (screen + CanvasFont, `user-interface/world-to-screen`) is the documented fallback.
Applicable skills: build-app, apply-conventions, find-examples, inspect-runtime (verification); reuse-scripts has no 2D mover; load-assets not needed.
A 72-line snippet type-checks against the 2.24.3 d.ts with the repo's strict options; it was not run in a browser.
Findings: [../assets/research-playcanvas-2d.md](../assets/research-playcanvas-2d.md)
