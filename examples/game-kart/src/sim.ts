import initJolt from 'jolt-physics/wasm-compat'
import { decodeBody, encodeBody } from './body.js'
import type { BodyCode } from './body.js'
import {
  KART_ANGULAR_DAMPING,
  KART_FRICTION,
  KART_HALF_EXTENTS,
  KART_MASS,
  KART_RESTITUTION,
  kartForces,
} from './kart.js'
import type { CastRay, KartBody, KartInput } from './kart.js'
import type { Track } from './track.js'

type Jolt = typeof initJolt

export const STEPS_PER_TICK = 2
export const PROP_HALF_EXTENT = 0.4
export const PROP_MASS = 20
export const PROP_FRICTION = 0.5
export const PROP_RESTITUTION = 0.2
const CONVEX_RADIUS = 0.05
const MAX_BODIES = 256
const LAYER_STATIC = 0
const LAYER_MOVING = 1

export interface SimKart {
  input: KartInput
  body: BodyCode
}

/** What the simulation reads from, and writes back to, the world's JSON. */
export interface SimState {
  karts: Record<string, SimKart>
  props: BodyCode[]
}

interface Tracked {
  body: InstanceType<Jolt['Body']>
  written: BodyCode
}

export interface Sim {
  /** Bring the bodies in line with the JSON, run the physics steps of one tick, and write the bodies back. */
  tick(state: SimState, dt: number): void
  free(): void
}

function createSim(J: Jolt, track: Track): Sim {
  const objectFilter = new J.ObjectLayerPairFilterTable(2)
  objectFilter.EnableCollision(LAYER_STATIC, LAYER_MOVING)
  objectFilter.EnableCollision(LAYER_MOVING, LAYER_MOVING)
  const bpStatic = new J.BroadPhaseLayer(0)
  const bpMoving = new J.BroadPhaseLayer(1)
  const bpInterface = new J.BroadPhaseLayerInterfaceTable(2, 2)
  bpInterface.MapObjectToBroadPhaseLayer(LAYER_STATIC, bpStatic)
  bpInterface.MapObjectToBroadPhaseLayer(LAYER_MOVING, bpMoving)
  J.destroy(bpStatic)
  J.destroy(bpMoving)
  const settings = new J.JoltSettings()
  settings.mObjectLayerPairFilter = objectFilter
  settings.mBroadPhaseLayerInterface = bpInterface
  settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(bpInterface, 2, objectFilter, 2)
  settings.mMaxBodies = MAX_BODIES
  const jolt = new J.JoltInterface(settings)
  J.destroy(settings)
  const system = jolt.GetPhysicsSystem()
  const bi = system.GetBodyInterface()

  const v3 = new J.Vec3(0, 0, 0)
  const w3 = new J.Vec3(0, 0, 0)
  const r3 = new J.RVec3(0, 0, 0)
  const quat = new J.Quat(0, 0, 0, 1)

  const vertices = new J.VertexList()
  const { vertices: vs, indices } = track.mesh
  for (let i = 0; i < vs.length; i += 3) {
    const f = new J.Float3(vs[i]!, vs[i + 1]!, vs[i + 2]!)
    vertices.push_back(f)
    J.destroy(f)
  }
  const triangles = new J.IndexedTriangleList()
  for (let i = 0; i < indices.length; i += 3) {
    const t = new J.IndexedTriangle(indices[i]!, indices[i + 1]!, indices[i + 2]!, 0)
    triangles.push_back(t)
    J.destroy(t)
  }
  const materials = new J.PhysicsMaterialList()
  const meshSettings = new J.MeshShapeSettings(vertices, triangles, materials)
  const result = meshSettings.Create()
  if (result.HasError()) throw new Error(`track mesh: ${result.GetError().c_str()}`)
  const meshShape = result.Get()
  meshShape.AddRef()
  J.destroy(result)
  J.destroy(meshSettings)
  J.destroy(vertices)
  J.destroy(triangles)
  J.destroy(materials)
  const ground = new J.BodyCreationSettings(meshShape, r3, quat, J.EMotionType_Static, LAYER_STATIC)
  const trackBody = bi.CreateBody(ground)
  J.destroy(ground)
  bi.AddBody(trackBody.GetID(), J.EActivation_DontActivate)

  v3.Set(...KART_HALF_EXTENTS)
  const kartShape = new J.BoxShape(v3, CONVEX_RADIUS)
  kartShape.AddRef()
  v3.Set(PROP_HALF_EXTENT, PROP_HALF_EXTENT, PROP_HALF_EXTENT)
  const propShape = new J.BoxShape(v3, CONVEX_RADIUS)
  propShape.AddRef()
  system.OptimizeBroadPhase()

  const ray = new J.RRayCast()
  const raySettings = new J.RayCastSettings()
  const collector = new J.CastRayClosestHitCollisionCollector()
  const bpFilter = new J.DefaultBroadPhaseLayerFilter(jolt.GetObjectVsBroadPhaseLayerFilter(), LAYER_MOVING)
  const trackOnly = new J.SpecifiedObjectLayerFilter(LAYER_STATIC)
  const anyBody = new J.BodyFilter()
  const anyShape = new J.ShapeFilter()
  const query = system.GetNarrowPhaseQuery()

  const castRay: CastRay = (origin, direction, length) => {
    ray.mOrigin.Set(origin[0], origin[1], origin[2])
    ray.mDirection.Set(direction[0] * length, direction[1] * length, direction[2] * length)
    collector.Reset()
    query.CastRay(ray, raySettings, collector, bpFilter, trackOnly, anyBody, anyShape)
    if (!collector.HadHit()) return undefined
    const fraction = collector.mHit.mFraction
    const hit = ray.GetPointOnRay(fraction)
    const n = trackBody.GetWorldSpaceSurfaceNormal(collector.mHit.mSubShapeID2, hit)
    return { distance: fraction * length, normal: [n.GetX(), n.GetY(), n.GetZ()] }
  }

  const read = (body: Tracked['body']): KartBody => {
    const p = body.GetPosition()
    const q = body.GetRotation()
    const v = body.GetLinearVelocity()
    const w = body.GetAngularVelocity()
    return {
      position: [p.GetX(), p.GetY(), p.GetZ()],
      rotation: [q.GetX(), q.GetY(), q.GetZ(), q.GetW()],
      linear: [v.GetX(), v.GetY(), v.GetZ()],
      angular: [w.GetX(), w.GetY(), w.GetZ()],
    }
  }

  const place = (b: KartBody): void => {
    r3.Set(...b.position)
    quat.Set(...b.rotation)
    v3.Set(...b.linear)
    w3.Set(...b.angular)
  }

  const create = (json: BodyCode, kart: boolean): Tracked => {
    place(decodeBody(json))
    const cs = new J.BodyCreationSettings(kart ? kartShape : propShape, r3, quat, J.EMotionType_Dynamic, LAYER_MOVING)
    cs.mLinearVelocity = v3
    cs.mAngularVelocity = w3
    cs.mOverrideMassProperties = J.EOverrideMassProperties_CalculateInertia
    cs.mMassPropertiesOverride.mMass = kart ? KART_MASS : PROP_MASS
    cs.mFriction = kart ? KART_FRICTION : PROP_FRICTION
    cs.mRestitution = kart ? KART_RESTITUTION : PROP_RESTITUTION
    cs.mLinearDamping = 0
    if (kart) {
      cs.mAngularDamping = KART_ANGULAR_DAMPING
      cs.mAllowSleeping = false
      cs.mMotionQuality = J.EMotionQuality_LinearCast
    }
    const body = bi.CreateBody(cs)
    J.destroy(cs)
    bi.AddBody(body.GetID(), J.EActivation_Activate)
    return { body, written: json }
  }

  const remove = (t: Tracked): void => {
    bi.RemoveBody(t.body.GetID())
    bi.DestroyBody(t.body.GetID())
  }

  /** The JSON is the truth: a body that differs from what the simulation last wrote is taken from the JSON. */
  const take = (t: Tracked, json: BodyCode): void => {
    if (json === t.written) return
    place(decodeBody(json))
    bi.SetPositionRotationAndVelocity(t.body.GetID(), r3, quat, v3, w3)
    bi.ActivateBody(t.body.GetID())
    t.written = json
  }

  const karts = new Map<string, Tracked>()
  const props: Tracked[] = []

  const sync = (state: SimState): void => {
    for (const [id, t] of karts)
      if (!state.karts[id]) {
        remove(t)
        karts.delete(id)
      }
    for (const id of Object.keys(state.karts).sort()) {
      const json = state.karts[id]!.body
      const t = karts.get(id)
      if (t) take(t, json)
      else karts.set(id, create(json, true))
    }
    while (props.length > state.props.length) remove(props.pop()!)
    state.props.forEach((json, i) => {
      const t = props[i]
      if (t) take(t, json)
      else props.push(create(json, false))
    })
  }

  const writeBack = (t: Tracked, set: (b: BodyCode) => void, current: BodyCode): void => {
    const b = encodeBody(read(t.body))
    t.written = b
    if (b !== current) set(b)
  }

  return {
    tick(state, dt) {
      sync(state)
      const order = [...karts.keys()].sort()
      for (let s = 0; s < STEPS_PER_TICK; s++) {
        for (const id of order) {
          const t = karts.get(id)!
          const { force, torque } = kartForces(read(t.body), state.karts[id]!.input, castRay)
          v3.Set(...force)
          w3.Set(...torque)
          bi.AddForceAndTorque(t.body.GetID(), v3, w3, J.EActivation_Activate)
        }
        jolt.Step(dt / STEPS_PER_TICK, 1)
      }
      for (const id of order) {
        const kart = state.karts[id]!
        writeBack(karts.get(id)!, (b) => (kart.body = b), kart.body)
      }
      props.forEach((t, i) => writeBack(t, (b) => (state.props[i] = b), state.props[i]!))
    },
    free() {
      for (const t of karts.values()) remove(t)
      for (const t of props) remove(t)
      bi.RemoveBody(trackBody.GetID())
      bi.DestroyBody(trackBody.GetID())
      karts.clear()
      props.length = 0
      kartShape.Release()
      propShape.Release()
      meshShape.Release()
      for (const o of [ray, raySettings, collector, bpFilter, trackOnly, anyBody, anyShape, v3, w3, r3, quat, jolt])
        J.destroy(o)
    },
  }
}

const modules = new Map<string, Promise<Jolt>>()
const loaded = new Map<string, Jolt>()
const sims = new Map<string, Sim>()

/** Load a Jolt module for a world, one per world: a module's heap is fixed at 128 MB. */
export function prepareSim(world: string): Promise<Jolt> {
  let pending = modules.get(world)
  if (!pending) {
    const p: Promise<Jolt> = initJolt().then((J) => {
      if (modules.get(world) === p) loaded.set(world, J)
      return J
    })
    p.catch(() => {
      if (modules.get(world) === p) modules.delete(world)
    })
    modules.set(world, (pending = p))
  }
  return pending
}

/** The world's simulation, built on first use; undefined while its Jolt module is still loading. */
export function simOf(world: string, track: Track): Sim | undefined {
  let sim = sims.get(world)
  if (sim) return sim
  const J = loaded.get(world)
  if (!J) {
    prepareSim(world).catch((error: unknown) => console.error(`game-kart: Jolt failed to load for ${world}`, error))
    return undefined
  }
  sims.set(world, (sim = createSim(J, track)))
  return sim
}

/** Free the world's simulation and drop its Jolt module; the next tick builds them again from the JSON. */
export function releaseSim(world: string): void {
  sims.get(world)?.free()
  sims.delete(world)
  loaded.delete(world)
  modules.delete(world)
}

export const simCount = (): number => sims.size
