using System;
using System.Collections;
using System.Threading;
using UnityEngine;

namespace SuperLine.Unity
{
    /// <summary>Runs work on Unity's main thread: the context captured at startup, and a hidden object for coroutines.</summary>
    internal sealed class MainThread : MonoBehaviour
    {
        static SynchronizationContext context;
        static MainThread runner;

        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]
        static void Capture()
        {
            context = SynchronizationContext.Current;
            runner = null;
        }

        public static void Post(Action action)
        {
            if (context == null) throw new InvalidOperationException("SuperLine.Unity is used before Unity started");
            if (SynchronizationContext.Current == context) action();
            else context.Post(_ => action(), null);
        }

        public static void Run(IEnumerator routine) => Post(() =>
        {
            if (runner == null)
            {
                var go = new GameObject("SuperLine") { hideFlags = HideFlags.HideAndDontSave };
                DontDestroyOnLoad(go);
                runner = go.AddComponent<MainThread>();
            }
            runner.StartCoroutine(routine);
        });
    }
}
