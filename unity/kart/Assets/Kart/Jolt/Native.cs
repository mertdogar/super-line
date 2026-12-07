using System;
using System.Runtime.InteropServices;

namespace Kart.Jolt
{
    [StructLayout(LayoutKind.Sequential)]
    public struct Float3
    {
        public float X, Y, Z;
        public Float3(float x, float y, float z) => (X, Y, Z) = (x, y, z);
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct Float4
    {
        public float X, Y, Z, W;
        public Float4(float x, float y, float z, float w) => (X, Y, Z, W) = (x, y, z, w);
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct IndexedTriangle
    {
        public uint I1, I2, I3, MaterialIndex, UserData;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct RayCastResult
    {
        public uint BodyId;
        public float Fraction;
        public uint SubShapeId;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct MassProperties
    {
        public float Mass;
        public Float4 Inertia0, Inertia1, Inertia2, Inertia3;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct PhysicsSystemSettings
    {
        public uint MaxBodies;
        public uint NumBodyMutexes;
        public uint MaxBodyPairs;
        public uint MaxContactConstraints;
        uint padding;
        public IntPtr BroadPhaseLayerInterface;
        public IntPtr ObjectLayerPairFilter;
        public IntPtr ObjectVsBroadPhaseLayerFilter;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct JobSystemThreadPoolConfig
    {
        public uint MaxJobs;
        public uint MaxBarriers;
        public int NumThreads;
    }

    public enum MotionType
    {
        Static = 0,
        Kinematic = 1,
        Dynamic = 2,
    }

    public enum Activation
    {
        Activate = 0,
        DontActivate = 1,
    }

    public enum MotionQuality
    {
        Discrete = 0,
        LinearCast = 1,
    }

    public enum OverrideMassProperties
    {
        CalculateMassAndInertia = 0,
        CalculateInertia = 1,
        MassAndInertiaProvided = 2,
    }

    /// <summary>
    /// The few joltc functions the kart needs (joltc by amerkoleci, MIT, over Jolt Physics; see Native/README.md).
    /// Single precision: positions are floats.
    /// </summary>
    public static class Native
    {
#if UNITY_WEBGL && !UNITY_EDITOR
        const string Lib = "__Internal";
#else
        const string Lib = "joltc";
#endif

        [DllImport(Lib)] public static extern void JPH_RegisterDefaultAllocator();
        [DllImport(Lib)] public static extern void JPH_CreateFactory();
        [DllImport(Lib)] public static extern void JPH_DestroyFactory();
        [DllImport(Lib)] public static extern void JPH_RegisterTypes();
        [DllImport(Lib)] public static extern void JPH_UnregisterTypes();

        [DllImport(Lib)] public static extern IntPtr JPH_JobSystemThreadPool_Create(ref JobSystemThreadPoolConfig config);
#if UNITY_WEBGL && !UNITY_EDITOR
        /// <summary>Web only: Jolt's job system that runs every job on the calling thread (Native/web/jobs.cpp).</summary>
        [DllImport(Lib)] public static extern IntPtr JPH_JobSystemSingleThreaded_Create(uint maxJobs);
#endif
        [DllImport(Lib)] public static extern void JPH_JobSystem_Destroy(IntPtr jobSystem);
        [DllImport(Lib)] public static extern IntPtr JPH_TempAllocatorImpl_Create(uint size);
        [DllImport(Lib)] public static extern void JPH_TempAllocator_Destroy(IntPtr allocator);

        [DllImport(Lib)] public static extern IntPtr JPH_BroadPhaseLayerInterfaceTable_Create(uint numObjectLayers, uint numBroadPhaseLayers);
        [DllImport(Lib)] public static extern void JPH_BroadPhaseLayerInterfaceTable_MapObjectToBroadPhaseLayer(IntPtr bpInterface, uint objectLayer, byte broadPhaseLayer);
        [DllImport(Lib)] public static extern IntPtr JPH_ObjectLayerPairFilterTable_Create(uint numObjectLayers);
        [DllImport(Lib)] public static extern void JPH_ObjectLayerPairFilterTable_EnableCollision(IntPtr filter, uint layer1, uint layer2);
        [DllImport(Lib)] public static extern void JPH_BroadPhaseLayerInterface_Destroy(IntPtr bpInterface);
        [DllImport(Lib)] public static extern void JPH_ObjectLayerPairFilter_Destroy(IntPtr filter);
        [DllImport(Lib)] public static extern void JPH_ObjectVsBroadPhaseLayerFilter_Destroy(IntPtr filter);
        [DllImport(Lib)] public static extern IntPtr JPH_ObjectVsBroadPhaseLayerFilterTable_Create(IntPtr bpInterface, uint numBroadPhaseLayers, IntPtr objectLayerPairFilter, uint numObjectLayers);

        [DllImport(Lib)] public static extern IntPtr JPH_PhysicsSystem_Create(ref PhysicsSystemSettings settings);
        [DllImport(Lib)] public static extern void JPH_PhysicsSystem_Destroy(IntPtr system);
        [DllImport(Lib)] public static extern void JPH_PhysicsSystem_OptimizeBroadPhase(IntPtr system);
        [DllImport(Lib)] public static extern int JPH_PhysicsSystem_Update(IntPtr system, float deltaTime, int collisionSteps, IntPtr tempAllocator, IntPtr jobSystem);
        [DllImport(Lib)] public static extern IntPtr JPH_PhysicsSystem_GetBodyInterface(IntPtr system);
        [DllImport(Lib)] public static extern uint JPH_PhysicsSystem_GetNumBodies(IntPtr system);

        [DllImport(Lib)] public static extern IntPtr JPH_MeshShapeSettings_Create2(Float3[] vertices, uint verticesCount, IndexedTriangle[] triangles, uint triangleCount);
        [DllImport(Lib)] public static extern IntPtr JPH_MeshShapeSettings_CreateShape(IntPtr settings);
        [DllImport(Lib)] public static extern void JPH_ShapeSettings_Destroy(IntPtr settings);
        [DllImport(Lib)] public static extern IntPtr JPH_BoxShape_Create(ref Float3 halfExtent, float convexRadius);
        [DllImport(Lib)] public static extern void JPH_Shape_Destroy(IntPtr shape);
        [DllImport(Lib)] [return: MarshalAs(UnmanagedType.I1)]
        public static extern bool JPH_Shape_CastRay(IntPtr shape, ref Float3 origin, ref Float3 direction, ref RayCastResult hit);
        [DllImport(Lib)] public static extern void JPH_Shape_GetSurfaceNormal(IntPtr shape, uint subShapeId, ref Float3 localPosition, out Float3 normal);

        [DllImport(Lib)] public static extern IntPtr JPH_BodyCreationSettings_Create3(IntPtr shape, ref Float3 position, ref Float4 rotation, MotionType motionType, uint objectLayer);
        [DllImport(Lib)] public static extern void JPH_BodyCreationSettings_Destroy(IntPtr settings);
        [DllImport(Lib)] public static extern void JPH_BodyCreationSettings_SetLinearVelocity(IntPtr settings, ref Float3 velocity);
        [DllImport(Lib)] public static extern void JPH_BodyCreationSettings_SetAngularVelocity(IntPtr settings, ref Float3 velocity);
        [DllImport(Lib)] public static extern void JPH_BodyCreationSettings_SetOverrideMassProperties(IntPtr settings, OverrideMassProperties value);
        [DllImport(Lib)] public static extern void JPH_BodyCreationSettings_SetMassPropertiesOverride(IntPtr settings, ref MassProperties massProperties);
        [DllImport(Lib)] public static extern void JPH_BodyCreationSettings_SetFriction(IntPtr settings, float value);
        [DllImport(Lib)] public static extern void JPH_BodyCreationSettings_SetRestitution(IntPtr settings, float value);
        [DllImport(Lib)] public static extern void JPH_BodyCreationSettings_SetLinearDamping(IntPtr settings, float value);
        [DllImport(Lib)] public static extern void JPH_BodyCreationSettings_SetAngularDamping(IntPtr settings, float value);
        [DllImport(Lib)] public static extern void JPH_BodyCreationSettings_SetAllowSleeping(IntPtr settings, [MarshalAs(UnmanagedType.I1)] bool value);
        [DllImport(Lib)] public static extern void JPH_BodyCreationSettings_SetMotionQuality(IntPtr settings, MotionQuality value);

        [DllImport(Lib)] public static extern uint JPH_BodyInterface_CreateAndAddBody(IntPtr bodyInterface, IntPtr settings, Activation activation);
        [DllImport(Lib)] public static extern void JPH_BodyInterface_RemoveAndDestroyBody(IntPtr bodyInterface, uint bodyId);
        [DllImport(Lib)] public static extern void JPH_BodyInterface_SetPositionRotationAndVelocity(IntPtr bodyInterface, uint bodyId, ref Float3 position, ref Float4 rotation, ref Float3 linear, ref Float3 angular);
        [DllImport(Lib)] public static extern void JPH_BodyInterface_SetPositionAndRotation(IntPtr bodyInterface, uint bodyId, ref Float3 position, ref Float4 rotation, Activation activation);
        [DllImport(Lib)] public static extern void JPH_BodyInterface_SetLinearAndAngularVelocity(IntPtr bodyInterface, uint bodyId, ref Float3 linear, ref Float3 angular);
        [DllImport(Lib)] public static extern void JPH_BodyInterface_GetPosition(IntPtr bodyInterface, uint bodyId, out Float3 position);
        [DllImport(Lib)] public static extern void JPH_BodyInterface_GetRotation(IntPtr bodyInterface, uint bodyId, out Float4 rotation);
        [DllImport(Lib)] public static extern void JPH_BodyInterface_GetLinearVelocity(IntPtr bodyInterface, uint bodyId, out Float3 velocity);
        [DllImport(Lib)] public static extern void JPH_BodyInterface_GetAngularVelocity(IntPtr bodyInterface, uint bodyId, out Float3 velocity);
        [DllImport(Lib)] public static extern void JPH_BodyInterface_AddForceAndTorque(IntPtr bodyInterface, uint bodyId, ref Float3 force, ref Float3 torque);
        [DllImport(Lib)] public static extern void JPH_BodyInterface_SetMotionType(IntPtr bodyInterface, uint bodyId, MotionType motionType, Activation activation);
        [DllImport(Lib)] public static extern void JPH_BodyInterface_ActivateBody(IntPtr bodyInterface, uint bodyId);
    }
}
