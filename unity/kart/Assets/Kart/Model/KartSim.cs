using System;
using System.Collections.Generic;
using Kart.Jolt;

namespace Kart
{
    /// <summary>
    /// The client's Jolt world, built as the server builds its own (examples/game-kart src/sim.ts) in the server's frame:
    /// the static track, this player's kart as a dynamic body, every other kart as a kinematic body where the state puts
    /// it. Crates are not simulated. Not thread-safe; one per world.
    /// </summary>
    public sealed class KartSim : IDisposable
    {
        public const int StepsPerTick = 2;
        const float ConvexRadius = 0.05f;
        const uint MaxBodies = 256;
        const uint LayerStatic = 0;
        const uint LayerMoving = 1;
        const uint TempAllocatorBytes = 10 * 1024 * 1024;
        const uint NoBody = uint.MaxValue;

        IntPtr system, bodies, temp, jobs, meshShape, kartShape, bpInterface, objectFilter, objectVsBroadPhase;
        uint track = NoBody;
        uint own = NoBody;
        string ownKey;
        string ownWritten;
        readonly Dictionary<string, uint> others = new Dictionary<string, uint>();
        readonly List<string> gone = new List<string>();
        readonly CastRay castRay;

        public KartSim(TrackFile file)
        {
            Runtime.Acquire();
            var jobConfig = new JobSystemThreadPoolConfig { NumThreads = 1 };
            jobs = Native.JPH_JobSystemThreadPool_Create(ref jobConfig);
            temp = Native.JPH_TempAllocatorImpl_Create(TempAllocatorBytes);

            objectFilter = Native.JPH_ObjectLayerPairFilterTable_Create(2);
            Native.JPH_ObjectLayerPairFilterTable_EnableCollision(objectFilter, LayerStatic, LayerMoving);
            Native.JPH_ObjectLayerPairFilterTable_EnableCollision(objectFilter, LayerMoving, LayerMoving);
            bpInterface = Native.JPH_BroadPhaseLayerInterfaceTable_Create(2, 2);
            Native.JPH_BroadPhaseLayerInterfaceTable_MapObjectToBroadPhaseLayer(bpInterface, LayerStatic, 0);
            Native.JPH_BroadPhaseLayerInterfaceTable_MapObjectToBroadPhaseLayer(bpInterface, LayerMoving, 1);
            objectVsBroadPhase = Native.JPH_ObjectVsBroadPhaseLayerFilterTable_Create(bpInterface, 2, objectFilter, 2);
            var settings = new PhysicsSystemSettings
            {
                MaxBodies = MaxBodies,
                MaxBodyPairs = 65536,
                MaxContactConstraints = 10240,
                BroadPhaseLayerInterface = bpInterface,
                ObjectLayerPairFilter = objectFilter,
                ObjectVsBroadPhaseLayerFilter = objectVsBroadPhase,
            };
            system = Native.JPH_PhysicsSystem_Create(ref settings);
            bodies = Native.JPH_PhysicsSystem_GetBodyInterface(system);

            var vertices = new Float3[file.Vertices.Count / 3];
            for (var i = 0; i < vertices.Length; i++)
                vertices[i] = new Float3((float)file.Vertices[i * 3], (float)file.Vertices[i * 3 + 1], (float)file.Vertices[i * 3 + 2]);
            var triangles = new IndexedTriangle[file.Indices.Count / 3];
            for (var i = 0; i < triangles.Length; i++)
                triangles[i] = new IndexedTriangle { I1 = (uint)file.Indices[i * 3], I2 = (uint)file.Indices[i * 3 + 1], I3 = (uint)file.Indices[i * 3 + 2] };
            var meshSettings = Native.JPH_MeshShapeSettings_Create2(vertices, (uint)vertices.Length, triangles, (uint)triangles.Length);
            meshShape = Native.JPH_MeshShapeSettings_CreateShape(meshSettings);
            Native.JPH_ShapeSettings_Destroy(meshSettings);
            if (meshShape == IntPtr.Zero)
            {
                Dispose();
                throw new ArgumentException("the track mesh is not a valid Jolt mesh");
            }
            var origin = new Float3();
            var identity = new Float4(0, 0, 0, 1);
            var ground = Native.JPH_BodyCreationSettings_Create3(meshShape, ref origin, ref identity, MotionType.Static, LayerStatic);
            track = Native.JPH_BodyInterface_CreateAndAddBody(bodies, ground, Activation.DontActivate);
            Native.JPH_BodyCreationSettings_Destroy(ground);

            var half = new Float3((float)KartHandling.KartHalfExtents.X, (float)KartHandling.KartHalfExtents.Y, (float)KartHandling.KartHalfExtents.Z);
            kartShape = Native.JPH_BoxShape_Create(ref half, ConvexRadius);
            Native.JPH_PhysicsSystem_OptimizeBroadPhase(system);
            castRay = CastRay;
        }

        /// <summary>Bodies in the Jolt world, the track's included.</summary>
        public int BodyCount => (int)Native.JPH_PhysicsSystem_GetNumBodies(system);

        /// <summary>
        /// One server tick of <paramref name="ownKey"/>'s kart: take its body from the state unless it is the body this
        /// sim wrote last (so consecutive ticks keep Jolt's full precision, as the server does), place the other karts,
        /// run the handling and the physics steps, and write the body back. True when the body was taken from the state.
        /// </summary>
        public bool Step(KartState state, string ownKey, double dt)
        {
            if (system == IntPtr.Zero) throw new ObjectDisposedException(nameof(KartSim));
            gone.Clear();
            foreach (var key in others.Keys)
                if (key == ownKey || !state.Karts.ContainsKey(key)) gone.Add(key);
            foreach (var key in gone)
            {
                Native.JPH_BodyInterface_RemoveAndDestroyBody(bodies, others[key]);
                others.Remove(key);
            }
            foreach (var pair in state.Karts)
            {
                if (pair.Key == ownKey) continue;
                var b = KartBody.Decode(pair.Value.Body);
                if (others.TryGetValue(pair.Key, out var id))
                {
                    var p = F(b.Position);
                    var r = F(b.Rotation);
                    var zero = new Float3();
                    Native.JPH_BodyInterface_SetPositionAndRotation(bodies, id, ref p, ref r, Activation.DontActivate);
                    Native.JPH_BodyInterface_SetLinearAndAngularVelocity(bodies, id, ref zero, ref zero);
                }
                else others[pair.Key] = Create(b, MotionType.Kinematic);
            }

            if (ownKey != this.ownKey)
            {
                RemoveOwn();
                this.ownKey = ownKey;
            }
            if (ownKey == null || !state.Karts.TryGetValue(ownKey, out var kart))
            {
                RemoveOwn();
                return false;
            }
            var taken = false;
            if (own == NoBody)
            {
                own = Create(KartBody.Decode(kart.Body), MotionType.Dynamic);
                taken = true;
            }
            else if (kart.Body != ownWritten)
            {
                var b = KartBody.Decode(kart.Body);
                var p = F(b.Position);
                var r = F(b.Rotation);
                var v = F(b.Linear);
                var w = F(b.Angular);
                Native.JPH_BodyInterface_SetPositionRotationAndVelocity(bodies, own, ref p, ref r, ref v, ref w);
                Native.JPH_BodyInterface_ActivateBody(bodies, own);
                taken = true;
            }

            for (var s = 0; s < StepsPerTick; s++)
            {
                var forces = KartHandling.Forces(Read(own), kart.Input, castRay);
                var f = F(forces.Force);
                var t = F(forces.Torque);
                Native.JPH_BodyInterface_AddForceAndTorque(bodies, own, ref f, ref t);
                var error = Native.JPH_PhysicsSystem_Update(system, (float)(dt / StepsPerTick), 1, temp, jobs);
                if (error != 0) throw new InvalidOperationException($"Jolt update failed: {error}");
            }
            kart.Body = ownWritten = KartBody.Encode(Read(own));
            return taken;
        }

        /// <summary>The own kart's body at Jolt's precision, server frame.</summary>
        public Body? Own => own == NoBody ? (Body?)null : Read(own);

        uint Create(Body b, MotionType motion)
        {
            var p = F(b.Position);
            var r = F(b.Rotation);
            var v = F(b.Linear);
            var w = F(b.Angular);
            var cs = Native.JPH_BodyCreationSettings_Create3(kartShape, ref p, ref r, motion, LayerMoving);
            Native.JPH_BodyCreationSettings_SetLinearVelocity(cs, ref v);
            Native.JPH_BodyCreationSettings_SetAngularVelocity(cs, ref w);
            Native.JPH_BodyCreationSettings_SetOverrideMassProperties(cs, OverrideMassProperties.CalculateInertia);
            var mass = new MassProperties { Mass = (float)KartHandling.KartMass };
            Native.JPH_BodyCreationSettings_SetMassPropertiesOverride(cs, ref mass);
            Native.JPH_BodyCreationSettings_SetFriction(cs, (float)KartHandling.KartFriction);
            Native.JPH_BodyCreationSettings_SetRestitution(cs, (float)KartHandling.KartRestitution);
            Native.JPH_BodyCreationSettings_SetLinearDamping(cs, 0);
            Native.JPH_BodyCreationSettings_SetAngularDamping(cs, (float)KartHandling.KartAngularDamping);
            Native.JPH_BodyCreationSettings_SetAllowSleeping(cs, false);
            Native.JPH_BodyCreationSettings_SetMotionQuality(cs, MotionQuality.LinearCast);
            var id = Native.JPH_BodyInterface_CreateAndAddBody(bodies, cs, Activation.Activate);
            Native.JPH_BodyCreationSettings_Destroy(cs);
            return id;
        }

        Body Read(uint id)
        {
            Native.JPH_BodyInterface_GetPosition(bodies, id, out var p);
            Native.JPH_BodyInterface_GetRotation(bodies, id, out var q);
            Native.JPH_BodyInterface_GetLinearVelocity(bodies, id, out var v);
            Native.JPH_BodyInterface_GetAngularVelocity(bodies, id, out var w);
            return new Body(new Vec3(p.X, p.Y, p.Z), new Quat(q.X, q.Y, q.Z, q.W), new Vec3(v.X, v.Y, v.Z), new Vec3(w.X, w.Y, w.Z));
        }

        bool CastRay(Vec3 origin, Vec3 direction, double length, out RayHit hit)
        {
            var o = F(origin);
            var d = new Float3((float)(direction.X * length), (float)(direction.Y * length), (float)(direction.Z * length));
            var result = new RayCastResult();
            if (!Native.JPH_Shape_CastRay(meshShape, ref o, ref d, ref result))
            {
                hit = default;
                return false;
            }
            var at = new Float3(o.X + d.X * result.Fraction, o.Y + d.Y * result.Fraction, o.Z + d.Z * result.Fraction);
            Native.JPH_Shape_GetSurfaceNormal(meshShape, result.SubShapeId, ref at, out var n);
            hit = new RayHit(result.Fraction * length, new Vec3(n.X, n.Y, n.Z));
            return true;
        }

        void RemoveOwn()
        {
            if (own != NoBody) Native.JPH_BodyInterface_RemoveAndDestroyBody(bodies, own);
            own = NoBody;
            ownWritten = null;
        }

        static Float3 F(Vec3 v) => new Float3((float)v.X, (float)v.Y, (float)v.Z);
        static Float4 F(Quat q) => new Float4((float)q.X, (float)q.Y, (float)q.Z, (float)q.W);

        public void Dispose()
        {
            if (system == IntPtr.Zero) return;
            RemoveOwn();
            foreach (var id in others.Values) Native.JPH_BodyInterface_RemoveAndDestroyBody(bodies, id);
            others.Clear();
            if (track != NoBody) Native.JPH_BodyInterface_RemoveAndDestroyBody(bodies, track);
            track = NoBody;
            if (kartShape != IntPtr.Zero) Native.JPH_Shape_Destroy(kartShape);
            if (meshShape != IntPtr.Zero) Native.JPH_Shape_Destroy(meshShape);
            Native.JPH_PhysicsSystem_Destroy(system);
            Native.JPH_ObjectVsBroadPhaseLayerFilter_Destroy(objectVsBroadPhase);
            Native.JPH_BroadPhaseLayerInterface_Destroy(bpInterface);
            Native.JPH_ObjectLayerPairFilter_Destroy(objectFilter);
            Native.JPH_TempAllocator_Destroy(temp);
            Native.JPH_JobSystem_Destroy(jobs);
            system = bodies = temp = jobs = meshShape = kartShape = bpInterface = objectFilter = objectVsBroadPhase = IntPtr.Zero;
            Runtime.Release();
        }
    }
}
