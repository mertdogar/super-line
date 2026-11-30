import {
  AppBase,
  AppOptions,
  CameraComponentSystem,
  Color,
  Entity,
  FILLMODE_FILL_WINDOW,
  KEY_A,
  KEY_D,
  KEY_DOWN,
  KEY_LEFT,
  KEY_RIGHT,
  KEY_S,
  KEY_UP,
  KEY_W,
  Keyboard,
  LightComponentSystem,
  PROJECTION_ORTHOGRAPHIC,
  RESOLUTION_AUTO,
  RenderComponentSystem,
  StandardMaterial,
  Vec3,
  createGraphicsDevice,
} from 'playcanvas'
import type { AppStats } from 'playcanvas'
import { ARENA, BALL_RADIUS, BORDER, PLAYER_RADIUS } from './world.js'
import type { Point, Wall } from './world.js'

export interface Drawn {
  id: string
  name: string
  x: number
  y: number
  me: boolean
}

export interface View {
  players: Drawn[]
  ball: Point | undefined
  walls: readonly Wall[]
}

/**
 * `frame` runs once per rendered frame with the keyboard's direction and returns what to draw, or nothing.
 * `rendered` runs after each frame is drawn, with the engine's timings.
 */
export async function startArena(
  canvas: HTMLCanvasElement,
  tags: HTMLElement,
  frame: (input: Point) => View | undefined,
  rendered: (stats: AppStats) => void,
): Promise<() => void> {
  const device = await createGraphicsDevice(canvas)
  device.maxPixelRatio = Math.min(window.devicePixelRatio, 2)
  if (device.gpuProfiler) device.gpuProfiler.enabled = true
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

  const camera = new Entity('camera')
  camera.addComponent('camera', { projection: PROJECTION_ORTHOGRAPHIC, clearColor: new Color(0.08, 0.09, 0.11) })
  camera.setPosition(ARENA.w / 2, 50, ARENA.h / 2)
  camera.setEulerAngles(-90, 0, 0)
  app.root.addChild(camera)
  const fit = () => {
    camera.camera!.orthoHeight = Math.max(ARENA.h / 2 + 0.6, (ARENA.w / 2 + 0.6) / (device.width / device.height))
  }
  device.on('resizecanvas', fit)
  fit()

  const light = new Entity('light')
  light.addComponent('light', { type: 'directional', intensity: 0.9 })
  app.root.addChild(light)
  app.scene.ambientLight = new Color(0.45, 0.45, 0.5)

  const material = (r: number, g: number, b: number) => {
    const m = new StandardMaterial()
    m.diffuse = new Color(r, g, b)
    m.update()
    return m
  }
  const shape = (type: 'box' | 'cylinder' | 'sphere', m: StandardMaterial, x: number, y: number, sx: number, sy: number) => {
    const e = new Entity(type)
    e.addComponent('render', { type, material: m })
    e.setLocalScale(sx, type === 'box' ? 0.2 : 1, sy)
    e.setPosition(x, 0, y)
    app.root.addChild(e)
    return e
  }

  const floor = shape('box', material(0.16, 0.18, 0.21), ARENA.w / 2, ARENA.h / 2, ARENA.w, ARENA.h)
  floor.setPosition(ARENA.w / 2, -1, ARENA.h / 2)
  const wallMaterial = material(0.42, 0.45, 0.52)
  let walls: readonly Wall[] | undefined
  let wallEntities: Entity[] = []
  const drawWalls = (next: readonly Wall[]) => {
    for (const e of wallEntities) e.destroy()
    walls = next
    wallEntities = next.map((w) => shape('box', wallMaterial, w.x + w.w / 2, w.y + w.h / 2, w.w, w.h))
  }

  const ball = shape('sphere', material(0.96, 0.96, 0.92), ARENA.w / 2, ARENA.h / 2, BALL_RADIUS * 2, BALL_RADIUS * 2)
  const mine = material(1, 0.55, 0.18)
  const theirs = material(0.3, 0.62, 1)
  const characters = new Map<string, { entity: Entity; tag: HTMLDivElement }>()

  const head = new Vec3()
  const px = new Vec3()
  app.on('update', () => {
    const kb = app.keyboard!
    const held = (...keys: number[]) => Number(keys.some((k) => kb.isPressed(k)))
    const input = {
      x: held(KEY_D, KEY_RIGHT) - held(KEY_A, KEY_LEFT),
      y: held(KEY_S, KEY_DOWN) - held(KEY_W, KEY_UP),
    }
    const view = frame(input)
    // Patch frames keep an unchanged `walls` array identical, so this rebuilds only when the layout changes.
    const nextWalls = view?.walls ?? BORDER
    if (nextWalls !== walls) drawWalls(nextWalls)
    const seen = new Set<string>()
    for (const p of view?.players ?? []) {
      seen.add(p.id)
      let c = characters.get(p.id)
      if (!c) {
        const entity = shape('cylinder', p.me ? mine : theirs, p.x, p.y, PLAYER_RADIUS * 2, PLAYER_RADIUS * 2)
        const tag = document.createElement('div')
        tag.className = p.me ? 'tag me' : 'tag'
        tags.append(tag)
        characters.set(p.id, (c = { entity, tag }))
      }
      c.entity.setPosition(p.x, 0, p.y)
      c.tag.textContent = p.name
      camera.camera!.worldToScreen(head.set(p.x, 0, p.y - PLAYER_RADIUS - 0.15), px)
      c.tag.style.transform = `translate(${px.x}px, ${px.y}px) translate(-50%, -100%)`
    }
    for (const [id, c] of characters) {
      if (seen.has(id)) continue
      c.entity.destroy()
      c.tag.remove()
      characters.delete(id)
    }
    ball.enabled = view?.ball !== undefined
    if (view?.ball) ball.setPosition(view.ball.x, 0, view.ball.y)
  })

  app.on('frameend', () => rendered(app.stats))

  app.on('destroy', () => {
    window.removeEventListener('resize', resize)
    for (const c of characters.values()) c.tag.remove()
  })
  app.start()
  return () => app.destroy()
}
