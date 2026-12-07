using System;
using System.Collections;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using UnityEngine;
using UnityEngine.Scripting;

// A game that names only SuperLine.Core types would otherwise have this assembly, and its startup hook, stripped.
[assembly: AlwaysLinkAssembly]

namespace SuperLine.Unity
{
    /// <summary>Runs work on Unity's main thread: the context captured at startup, and a hidden object for coroutines.</summary>
    internal sealed class MainThread : MonoBehaviour
    {
        static SynchronizationContext context;
        static MainThread runner;

        [Preserve]
        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void Capture()
        {
            context = SynchronizationContext.Current;
            runner = null;
#if UNITY_WEBGL && !UNITY_EDITOR
            Scheduler.Default = new PlayerLoopScheduler();
            WebSocketTransport.Open = BrowserWebSocket.Open;
#endif
        }

        public static void Post(Action action)
        {
            if (context == null) throw new InvalidOperationException("SuperLine.Unity is used before Unity started");
            if (SynchronizationContext.Current == context) action();
            else context.Post(_ => action(), null);
        }

        public static void Run(IEnumerator routine) => Post(() => Runner().StartCoroutine(routine));

        static MainThread Runner()
        {
            if (runner == null)
            {
                var go = new GameObject("SuperLine") { hideFlags = HideFlags.HideAndDontSave };
                DontDestroyOnLoad(go);
                runner = go.AddComponent<MainThread>();
            }
            return runner;
        }

        readonly List<Due> timers = new List<Due>();

        sealed class Due : IDisposable
        {
            public double At;
            public Action Action;
            public void Dispose() => Action = null;
        }

        void Update()
        {
            if (timers.Count == 0) return;
            var now = Time.realtimeSinceStartupAsDouble * 1000;
            var due = timers.FindAll(t => t.Action == null || t.At <= now);
            timers.RemoveAll(t => t.Action == null || t.At <= now);
            foreach (var t in due)
            {
                var a = t.Action;
                t.Action = null;
                if (a == null) continue;
                try
                {
                    a();
                }
                catch (Exception e)
                {
                    Debug.LogException(e);
                }
            }
        }

        /// <summary>For a player without threads: timers checked every frame, continuations posted to the main thread.</summary>
        internal sealed class PlayerLoopScheduler : IScheduler
        {
            public TaskScheduler Tasks { get; } = TaskScheduler.FromCurrentSynchronizationContext();

            public IDisposable After(double ms, Action action)
            {
                var t = new Due { At = Time.realtimeSinceStartupAsDouble * 1000 + ms, Action = action };
                Runner().timers.Add(t);
                return t;
            }
        }
    }
}
