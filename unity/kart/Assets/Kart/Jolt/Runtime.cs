using System;

namespace Kart.Jolt
{
    /// <summary>Jolt's process-wide setup (allocator, factory, type registry), held while any world uses it.</summary>
    public static class Runtime
    {
        static readonly object Gate = new object();
        static int users;

        public static void Acquire()
        {
            lock (Gate)
            {
                if (users++ > 0) return;
                Native.JPH_RegisterDefaultAllocator();
                Native.JPH_CreateFactory();
                Native.JPH_RegisterTypes();
            }
        }

        /// <summary>
        /// A job system for one world, freed with JPH_JobSystem_Destroy. One worker thread on desktop (joltc maps 0 to
        /// every core); on the Web, which has no threads here, every job runs on the calling thread.
        /// </summary>
        public static IntPtr CreateJobSystem()
        {
#if UNITY_WEBGL && !UNITY_EDITOR
            return Native.JPH_JobSystemSingleThreaded_Create(0);
#else
            var config = new JobSystemThreadPoolConfig { NumThreads = 1 };
            return Native.JPH_JobSystemThreadPool_Create(ref config);
#endif
        }

        public static void Release()
        {
            lock (Gate)
            {
                if (users == 0 || --users > 0) return;
                Native.JPH_UnregisterTypes();
                Native.JPH_DestroyFactory();
            }
        }
    }
}
