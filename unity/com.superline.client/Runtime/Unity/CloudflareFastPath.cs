#if !UNITY_WEBGL || UNITY_EDITOR
using System;
using System.Collections;
using System.Collections.Generic;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using SuperLine.Multiplayer;
using Unity.WebRTC;
using UnityEngine;

namespace SuperLine.Unity
{
    /// <summary>
    /// The client half of the Cloudflare Realtime SFU fast path (the server half is @super-line/multiplayer-cloudflare):
    /// one peer connection to the SFU set up from its offer, frames in on one lossy channel, input out on another.
    /// Everything WebRTC runs on the main thread; a send from another thread waits for the next frame.
    /// </summary>
    public sealed class CloudflareFastPath : IFastPathClient
    {
        const int MaxBytesCeiling = 262_144;
        const int Acks = 3;
        const float AckGap = 0.03f;
        const float CloseWait = 2f;
        const float ConnectTimeout = 15f;

        readonly RTCIceServer[] iceServers;

        public CloudflareFastPath(RTCIceServer[] iceServers = null) =>
            this.iceServers = iceServers ?? new[] { new RTCIceServer { urls = new[] { "stun:stun.cloudflare.com:3478" } } };

        public IFastPathLink Open(Func<JToken, Task<JToken>> signal, IFastPathHooks hooks)
        {
            var link = new Link(hooks);
            MainThread.Run(link.Setup(signal, iceServers));
            return link;
        }

        sealed class Link : IFastPathLink
        {
            readonly IFastPathHooks hooks;
            RTCPeerConnection pc;
            RTCDataChannel frame;
            RTCDataChannel input;
            volatile bool ended;
            volatile bool up;
            int? maxBytes;

            public Link(IFastPathHooks hooks) => this.hooks = hooks;

            public int? MaxBytes => maxBytes;

            public void Send(byte[] data)
            {
                if (!up || ended || data.Length > maxBytes) return;
                MainThread.Post(() =>
                {
                    if (ended || input == null || input.ReadyState != RTCDataChannelState.Open) return;
                    try
                    {
                        input.Send(data);
                    }
                    catch
                    {
                        Down();
                    }
                });
            }

            public void Close() => MainThread.Post(() =>
            {
                if (!ended) Release();
            });

            void Down()
            {
                if (ended) return;
                Release();
                hooks.Down();
            }

            void Release()
            {
                ended = true;
                MainThread.Run(Shut());
            }

            /// <summary>Channels first, the peer connection once each reports its close (or after 2 s).</summary>
            IEnumerator Shut()
            {
                var open = new List<RTCDataChannel>();
                foreach (var dc in new[] { frame, input })
                    if (dc != null && dc.ReadyState != RTCDataChannelState.Closed) open.Add(dc);
                var closed = 0;
                foreach (var dc in open)
                {
                    dc.OnClose = () => closed++;
                    dc.Close();
                }
                var until = Time.realtimeSinceStartup + CloseWait;
                while (closed < open.Count && Time.realtimeSinceStartup < until) yield return null;
                pc?.Close();
                frame?.Dispose();
                input?.Dispose();
                pc?.Dispose();
            }

            IEnumerator Ask(Func<JToken, Task<JToken>> signal, JObject payload, string expect, Action<JObject> done)
            {
                Task<JToken> t;
                try
                {
                    t = signal(payload);
                }
                catch (Exception e)
                {
                    t = Task.FromException<JToken>(e);
                }
                while (!t.IsCompleted) yield return null;
                if (ended) yield break;
                if (t.IsFaulted || !(t.Result is JObject r) || (string)r["t"] != expect)
                {
                    Down();
                    yield break;
                }
                done(r);
            }

            public IEnumerator Setup(Func<JToken, Task<JToken>> signal, RTCIceServer[] iceServers)
            {
                if (ended) yield break;
                var config = new RTCConfiguration { iceServers = iceServers };
                pc = new RTCPeerConnection(ref config);
                pc.OnConnectionStateChange = s =>
                {
                    if (s == RTCPeerConnectionState.Failed || s == RTCPeerConnectionState.Closed) Down();
                };

                JObject offer = null;
                yield return Ask(signal, new JObject { ["t"] = "open" }, "offer", r => offer = r);
                if (ended) yield break;
                if (offer["sdp"]?.Type != JTokenType.String)
                {
                    Down();
                    yield break;
                }
                var remote = new RTCSessionDescription { type = RTCSdpType.Offer, sdp = (string)offer["sdp"] };
                var setRemote = pc.SetRemoteDescription(ref remote);
                yield return setRemote;
                if (ended) yield break;
                if (setRemote.IsError)
                {
                    Down();
                    yield break;
                }
                var create = pc.CreateAnswer();
                yield return create;
                if (ended) yield break;
                if (create.IsError)
                {
                    Down();
                    yield break;
                }
                var desc = create.Desc;
                var setLocal = pc.SetLocalDescription(ref desc);
                yield return setLocal;
                if (ended) yield break;
                if (setLocal.IsError)
                {
                    Down();
                    yield break;
                }
                var sdp = pc.LocalDescription.sdp;

                JObject answered = null;
                yield return Ask(signal, new JObject { ["t"] = "answer", ["sdp"] = sdp }, "answered", r => answered = r);
                if (ended) yield break;

                var until = Time.realtimeSinceStartup + ConnectTimeout;
                while (!ended && pc.ConnectionState != RTCPeerConnectionState.Connected && Time.realtimeSinceStartup < until) yield return null;
                if (ended) yield break;
                if (pc.ConnectionState != RTCPeerConnectionState.Connected)
                {
                    Down();
                    yield break;
                }

                JObject ch = null;
                yield return Ask(signal, new JObject { ["t"] = "connected" }, "channels", r => ch = r);
                if (ended) yield break;
                if (!IsId(ch["frame"]) || !IsId(ch["input"]))
                {
                    Down();
                    yield break;
                }
                frame = pc.CreateDataChannel("frames", Lossy((int)ch["frame"]));
                input = pc.CreateDataChannel("input", Lossy((int)ch["input"]));
                frame.OnMessage = b =>
                {
                    if (!ended) hooks.Message(b);
                };
                frame.OnClose = Down;
                input.OnClose = Down;

                while (!ended && (frame.ReadyState != RTCDataChannelState.Open || input.ReadyState != RTCDataChannelState.Open))
                {
                    if (frame.ReadyState == RTCDataChannelState.Closed || input.ReadyState == RTCDataChannelState.Closed)
                    {
                        Down();
                        yield break;
                    }
                    yield return null;
                }
                if (ended) yield break;

                // A waitForAck subscription forwards nothing until its subscriber sends; the channel is lossy, so three times.
                for (var i = 0; i < Acks; i++)
                {
                    if (i > 0) yield return new WaitForSecondsRealtime(AckGap);
                    if (ended || frame.ReadyState != RTCDataChannelState.Open) yield break;
                    frame.Send("ack");
                }

                var theirs = ch["maxBytes"]?.Type == JTokenType.Integer && (int)ch["maxBytes"] > 0 ? (int)ch["maxBytes"] : int.MaxValue;
                maxBytes = Math.Min(MaxBytesCeiling, Math.Min(theirs, MaxMessageSize(sdp)));
                up = true;
                hooks.Up();
            }

            static bool IsId(JToken t) => t?.Type == JTokenType.Integer && (int)t >= 0;

            static RTCDataChannelInit Lossy(int id) => new RTCDataChannelInit { negotiated = true, id = id, ordered = false, maxRetransmits = 0 };
        }

        /// <summary>The SDP's <c>a=max-message-size</c>: 64 KiB when absent (RFC 8841), 0 meaning no limit.</summary>
        internal static int MaxMessageSize(string sdp)
        {
            var m = Regex.Match(sdp, @"^a=max-message-size:(\d+)\s*$", RegexOptions.Multiline);
            if (!m.Success) return 65_536;
            var n = long.Parse(m.Groups[1].Value);
            return n == 0 || n > int.MaxValue ? int.MaxValue : (int)n;
        }
    }
}
#endif
