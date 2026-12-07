#if UNITY_WEBGL && !UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using AOT;
using UnityEngine;

namespace SuperLine.Unity
{
    /// <summary>The browser's WebSocket, for Unity Web, where System.Net.WebSockets does not exist. Text frames only.</summary>
    internal sealed class BrowserWebSocket : IRawConnection
    {
        delegate void IdHandler(int id);
        delegate void TextHandler(int id, string text);
        delegate void CloseHandler(int id, int code, string reason);

        [DllImport("__Internal")] static extern void SuperLineWsInit(IdHandler open, TextHandler message, CloseHandler close);
        [DllImport("__Internal")] static extern int SuperLineWsOpen(string url);
        [DllImport("__Internal")] static extern void SuperLineWsSend(int id, string text);
        [DllImport("__Internal")] static extern void SuperLineWsClose(int id, int code, string reason);

        static readonly Dictionary<int, BrowserWebSocket> open = new Dictionary<int, BrowserWebSocket>();
        static bool ready;

        readonly ITransportHooks hooks;
        int id;
        bool writable;
        bool announced;

        BrowserWebSocket(ITransportHooks hooks) => this.hooks = hooks;

        public static IRawConnection Open(Uri url, IReadOnlyDictionary<string, string> headers, ITransportHooks hooks)
        {
            if (!ready)
            {
                SuperLineWsInit(OnOpen, OnMessage, OnClose);
                ready = true;
            }
            var s = new BrowserWebSocket(hooks);
            s.id = SuperLineWsOpen(url.AbsoluteUri);
            open[s.id] = s;
            return s;
        }

        public bool Writable => writable;

        public void Send(string text)
        {
            if (writable) SuperLineWsSend(id, text);
        }

        public void Close(int code = 1000, string reason = "")
        {
            if (announced) return;
            writable = false;
            SuperLineWsClose(id, code, reason ?? "");
        }

        public void Terminate()
        {
            if (announced) return;
            SuperLineWsClose(id, 1000, "");
            Announce(1006);
        }

        void Announce(int code, string reason = "")
        {
            if (announced) return;
            announced = true;
            writable = false;
            open.Remove(id);
            hooks.OnClose(code, reason ?? "");
        }

        [MonoPInvokeCallback(typeof(IdHandler))]
        static void OnOpen(int id) => Guard(() =>
        {
            if (!open.TryGetValue(id, out var s)) return;
            s.writable = true;
            s.hooks.OnOpen();
        });

        [MonoPInvokeCallback(typeof(TextHandler))]
        static void OnMessage(int id, string text) => Guard(() =>
        {
            if (open.TryGetValue(id, out var s)) s.hooks.OnMessage(text);
        });

        [MonoPInvokeCallback(typeof(CloseHandler))]
        static void OnClose(int id, int code, string reason) => Guard(() =>
        {
            if (open.TryGetValue(id, out var s)) s.Announce(code, reason);
        });

        static void Guard(Action a)
        {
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
}
#endif
