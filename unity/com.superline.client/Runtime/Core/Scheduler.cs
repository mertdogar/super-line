using System;
using System.Runtime.CompilerServices;
using System.Threading;
using System.Threading.Tasks;

namespace SuperLine
{
    /// <summary>
    /// Where the client's timers and its own continuations run. The default is System.Threading timers and the thread
    /// pool. A platform without threads (Unity Web, where both would hang) installs its own before any client exists.
    /// </summary>
    public interface IScheduler
    {
        /// <summary>Run <paramref name="action"/> once, <paramref name="ms"/> from now. Dispose the result to cancel.</summary>
        IDisposable After(double ms, Action action);

        /// <summary>Runs the client's continuations; <see cref="TaskScheduler.Default"/> is the thread pool.</summary>
        TaskScheduler Tasks { get; }
    }

    public static class Scheduler
    {
        /// <summary>The scheduler a client uses when its options name none.</summary>
        public static IScheduler Default { get; set; } = new ThreadPoolScheduler();

        sealed class ThreadPoolScheduler : IScheduler
        {
            public IDisposable After(double ms, Action action) => new Timer(_ => action(), null, (int)Math.Max(0, ms), Timeout.Infinite);
            public TaskScheduler Tasks => TaskScheduler.Default;
        }

        /// <summary>
        /// Await a task without capturing the caller's context, unless the scheduler is not the pool: an awaited
        /// continuation with no context goes to the pool, which a scheduler like that is there to avoid.
        /// </summary>
        internal static ConfiguredTaskAwaitable Resume(this Task task, IScheduler s) => task.ConfigureAwait(s.Tasks != TaskScheduler.Default);

        internal static ConfiguredTaskAwaitable<T> Resume<T>(this Task<T> task, IScheduler s) => task.ConfigureAwait(s.Tasks != TaskScheduler.Default);
    }
}
