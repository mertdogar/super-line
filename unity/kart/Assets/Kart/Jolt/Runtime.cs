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
