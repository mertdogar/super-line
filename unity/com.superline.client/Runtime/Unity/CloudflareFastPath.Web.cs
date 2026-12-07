#if UNITY_WEBGL && !UNITY_EDITOR
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using AOT;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using SuperLine.Multiplayer;
using UnityEngine;

namespace SuperLine.Unity
{
    /// <summary>
    /// The client half of the Cloudflare Realtime SFU fast path on Unity Web: the browser's own RTCPeerConnection, driven
    /// from SuperLineWeb.jslib with the same signaling, lossy channels, triple ack and close order as on other platforms.
    /// </summary>
    public sealed class CloudflareFastPath : IFastPathClient
    {
        delegate void TextHandler(int id, string text);
        delegate void UpHandler(int id, int maxBytes);
        delegate void BytesHandler(int id, IntPtr data, int length);
        delegate void IdHandler(int id);

        [DllImport("__Internal")] static extern void SuperLineFastInit(TextHandler signal, UpHandler up, BytesHandler message, IdHandler down);
        [DllImport("__Internal")] static extern void SuperLineFastOpen(int id, string iceServersJson);
        [DllImport("__Internal")] static extern void SuperLineFastReply(int id, string json);
        [DllImport("__Internal")] static extern void SuperLineFastSend(int id, byte[] data, int length);
        [DllImport("__Internal")] static extern void SuperLineFastClose(int id);

        static readonly Dictionary<int, Link> links = new Dictionary<int, Link>();
        static bool ready;
        static int next;

        readonly string iceServersJson;

        /// <summary><paramref name="iceServersJson"/>: the browser's <c>RTCIceServer[]</c> as JSON. Default: Cloudflare's STUN server.</summary>
        public CloudflareFastPath(string iceServersJson = null) => this.iceServersJson = iceServersJson ?? "";

        public IFastPathLink Open(Func<JToken, Task<JToken>> signal, IFastPathHooks hooks)
        {
            if (!ready)
            {
                SuperLineFastInit(OnSignal, OnUp, OnMessage, OnDown);
                ready = true;
            }
            var link = new Link(signal, hooks) { Id = ++next };
            links[link.Id] = link;
            SuperLineFastOpen(link.Id, iceServersJson);
            return link;
        }

        sealed class Link : IFastPathLink
        {
            readonly Func<JToken, Task<JToken>> signal;
            readonly IFastPathHooks hooks;
            public int Id;
            bool ended;
            bool up;
            int? maxBytes;

            public Link(Func<JToken, Task<JToken>> signal, IFastPathHooks hooks)
            {
                this.signal = signal;
                this.hooks = hooks;
            }

            public int? MaxBytes => maxBytes;

            public void Send(byte[] data)
            {
                if (!up || ended || data.Length > maxBytes) return;
                SuperLineFastSend(Id, data, data.Length);
            }

            public void Close()
            {
                if (ended) return;
                End();
                SuperLineFastClose(Id);
            }

            void End()
            {
                ended = true;
                links.Remove(Id);
            }

            public async void Ask(string payload)
            {
                string reply = null;
                try
                {
                    reply = (await signal(SuperLineClient.ParseJson(payload)))?.ToString(Formatting.None);
                }
                catch
                {
                }
                if (!ended) SuperLineFastReply(Id, reply);
            }

            public void Up(int max)
            {
                maxBytes = max;
                up = true;
                hooks.Up();
            }

            public void Message(byte[] data) => hooks.Message(data);

            public void Down()
            {
                End();
                hooks.Down();
            }
        }

        [MonoPInvokeCallback(typeof(TextHandler))]
        static void OnSignal(int id, string payload) => With(id, l => l.Ask(payload));

        [MonoPInvokeCallback(typeof(UpHandler))]
        static void OnUp(int id, int maxBytes) => With(id, l => l.Up(maxBytes));

        [MonoPInvokeCallback(typeof(BytesHandler))]
        static void OnMessage(int id, IntPtr data, int length)
        {
            var bytes = new byte[length];
            Marshal.Copy(data, bytes, 0, length);
            With(id, l => l.Message(bytes));
        }

        [MonoPInvokeCallback(typeof(IdHandler))]
        static void OnDown(int id) => With(id, l => l.Down());

        static void With(int id, Action<Link> a)
        {
            try
            {
                if (links.TryGetValue(id, out var l)) a(l);
            }
            catch (Exception e)
            {
                Debug.LogException(e);
            }
        }
    }
}
#endif
