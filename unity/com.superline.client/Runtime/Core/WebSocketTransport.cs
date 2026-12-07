using System;
using System.Collections.Generic;
using System.IO;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace SuperLine
{
    /// <summary>The default transport: text JSON frames over a WebSocket, handshake params in the URL query.</summary>
    public sealed class WebSocketTransport : IClientTransport
    {
        readonly Uri url;

        public WebSocketTransport(string url) => this.url = new Uri(url);

        /// <summary>Request headers for the upgrade, read at every connect. Unity Web sends none: a browser sets its own.</summary>
        public IDictionary<string, string> Headers { get; } = new Dictionary<string, string>();

        /// <summary>Opens the socket. Default: <c>System.Net.WebSockets</c>; Unity Web swaps in the browser's WebSocket at startup.</summary>
        public static Func<Uri, IReadOnlyDictionary<string, string>, ITransportHooks, IRawConnection> Open { get; set; } = (uri, headers, hooks) =>
        {
            var conn = new Connection(hooks);
            foreach (var kv in headers) conn.Header(kv.Key, kv.Value);
            _ = conn.Run(uri);
            return conn;
        };

        public IRawConnection Connect(IReadOnlyDictionary<string, string> handshakeParams, ITransportHooks hooks) => Open(BuildUrl(url, handshakeParams), new Dictionary<string, string>(Headers), hooks);

        static Uri BuildUrl(Uri url, IReadOnlyDictionary<string, string> ps)
        {
            if (ps.Count == 0) return url;
            var query = new StringBuilder(url.Query.TrimStart('?'));
            foreach (var kv in ps)
            {
                if (query.Length > 0) query.Append('&');
                query.Append(Uri.EscapeDataString(kv.Key)).Append('=').Append(Uri.EscapeDataString(kv.Value));
            }
            return new UriBuilder(url) { Query = query.ToString() }.Uri;
        }

        sealed class Connection : IRawConnection
        {
            readonly ITransportHooks hooks;
            readonly ClientWebSocket ws = new ClientWebSocket();
            readonly SemaphoreSlim sending = new SemaphoreSlim(1, 1);
            int announced;

            public Connection(ITransportHooks hooks) => this.hooks = hooks;

            public bool Writable => ws.State == WebSocketState.Open;

            public void Header(string name, string value) => ws.Options.SetRequestHeader(name, value);

            void Announce(int code, string reason = "")
            {
                if (Interlocked.Exchange(ref announced, 1) == 0) hooks.OnClose(code, reason ?? "");
            }

            public async Task Run(Uri uri)
            {
                try
                {
                    await ws.ConnectAsync(uri, CancellationToken.None).ConfigureAwait(false);
                }
                catch
                {
                    Announce(1006);
                    ws.Dispose();
                    return;
                }
                hooks.OnOpen();
                var buffer = new byte[16 * 1024];
                var message = new MemoryStream();
                try
                {
                    while (true)
                    {
                        var r = await ws.ReceiveAsync(new ArraySegment<byte>(buffer), CancellationToken.None).ConfigureAwait(false);
                        if (r.MessageType == WebSocketMessageType.Close)
                        {
                            var code = (int?)ws.CloseStatus ?? 1005;
                            var reason = ws.CloseStatusDescription;
                            try
                            {
                                if (ws.State == WebSocketState.CloseReceived)
                                    await ws.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "", CancellationToken.None).ConfigureAwait(false);
                            }
                            catch { }
                            Announce(code, reason);
                            break;
                        }
                        message.Write(buffer, 0, r.Count);
                        if (!r.EndOfMessage) continue;
                        var text = Encoding.UTF8.GetString(message.GetBuffer(), 0, (int)message.Length);
                        message.SetLength(0);
                        hooks.OnMessage(text);
                    }
                }
                catch
                {
                    Announce(1006);
                }
                finally
                {
                    ws.Dispose();
                }
            }

            public void Send(string text)
            {
                if (!Writable) return;
                var bytes = new ArraySegment<byte>(Encoding.UTF8.GetBytes(text));
                _ = SendAsync(bytes);
            }

            async Task SendAsync(ArraySegment<byte> bytes)
            {
                await sending.WaitAsync().ConfigureAwait(false);
                try
                {
                    if (Writable) await ws.SendAsync(bytes, WebSocketMessageType.Text, true, CancellationToken.None).ConfigureAwait(false);
                }
                catch
                {
                    Terminate();
                }
                finally
                {
                    sending.Release();
                }
            }

            public void Close(int code = 1000, string reason = "")
            {
                if (ws.State != WebSocketState.Open) return;
                _ = CloseAsync(code, reason);
            }

            async Task CloseAsync(int code, string reason)
            {
                try
                {
                    await ws.CloseOutputAsync((WebSocketCloseStatus)code, reason, CancellationToken.None).ConfigureAwait(false);
                }
                catch
                {
                    Terminate();
                }
            }

            public void Terminate()
            {
                try
                {
                    ws.Abort();
                }
                catch { }
                Announce(1006);
            }
        }
    }
}
