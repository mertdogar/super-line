using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Security.Cryptography;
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
            readonly Dictionary<string, string> headers = new Dictionary<string, string>();
            WebSocket ws;
            readonly SemaphoreSlim sending = new SemaphoreSlim(1, 1);
            int announced;

            public Connection(ITransportHooks hooks) => this.hooks = hooks;

            public bool Writable => ws?.State == WebSocketState.Open;

            public void Header(string name, string value) => headers[name] = value;

            void Announce(int code, string reason = "")
            {
                if (Interlocked.Exchange(ref announced, 1) == 0) hooks.OnClose(code, reason ?? "");
            }

            public async Task Run(Uri uri)
            {
                try
                {
                    ws = await Dial(uri, headers).ConfigureAwait(false);
                }
                catch
                {
                    Announce(1006);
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

            /// <summary>
            /// The opening handshake over a socket this dials itself. <c>ClientWebSocket</c> tries a host's addresses one
            /// after another, so where IPv6 is unreachable but not refused (an iPhone on an IPv4-only Wi-Fi) it waits out a
            /// TCP timeout per IPv6 address before it reaches IPv4: minutes. This dials every address at once.
            /// </summary>
            static async Task<WebSocket> Dial(Uri uri, Dictionary<string, string> headers)
            {
                var secure = uri.Scheme == "wss";
                var socket = await Fastest(await Dns.GetHostAddressesAsync(uri.DnsSafeHost).ConfigureAwait(false), uri.Port).ConfigureAwait(false);
                Stream stream = new NetworkStream(socket, true);
                try
                {
                    if (secure)
                    {
                        var tls = new SslStream(stream);
                        stream = tls;
                        await tls.AuthenticateAsClientAsync(uri.DnsSafeHost).ConfigureAwait(false);
                    }
                    var nonce = new byte[16];
                    using (var random = RandomNumberGenerator.Create()) random.GetBytes(nonce);
                    var key = Convert.ToBase64String(nonce);
                    var request = new StringBuilder($"GET {uri.PathAndQuery} HTTP/1.1\r\nHost: {(uri.IsDefaultPort ? uri.Host : uri.Authority)}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n");
                    foreach (var kv in headers) request.Append(kv.Key).Append(": ").Append(kv.Value).Append("\r\n");
                    var bytes = Encoding.ASCII.GetBytes(request.Append("\r\n").ToString());
                    await stream.WriteAsync(bytes, 0, bytes.Length).ConfigureAwait(false);

                    // A byte at a time, so nothing of the first frame is read with the headers.
                    var head = new StringBuilder();
                    var one = new byte[1];
                    while (!(head.Length >= 4 && head.ToString(head.Length - 4, 4) == "\r\n\r\n"))
                    {
                        if (head.Length > 16 * 1024 || await stream.ReadAsync(one, 0, 1).ConfigureAwait(false) == 0) throw new WebSocketException("The server closed the handshake");
                        head.Append((char)one[0]);
                    }
                    var lines = head.ToString().Split(new[] { "\r\n" }, StringSplitOptions.RemoveEmptyEntries);
                    string accept;
                    using (var sha = SHA1.Create()) accept = Convert.ToBase64String(sha.ComputeHash(Encoding.ASCII.GetBytes(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")));
                    var accepted = lines.Skip(1).Any(l => l.StartsWith("Sec-WebSocket-Accept:", StringComparison.OrdinalIgnoreCase) && l.Substring(l.IndexOf(':') + 1).Trim() == accept);
                    if (!lines[0].StartsWith("HTTP/1.1 101") || !accepted) throw new WebSocketException($"The server refused the upgrade: {lines[0]}");
                    return WebSocket.CreateFromStream(stream, false, null, WebSocket.DefaultKeepAliveInterval);
                }
                catch
                {
                    stream.Dispose();
                    throw;
                }
            }

            static async Task<Socket> Fastest(IPAddress[] addresses, int port)
            {
                var sockets = addresses.Select(a => new Socket(a.AddressFamily, SocketType.Stream, ProtocolType.Tcp) { NoDelay = true }).ToList();
                var dials = sockets.Select((s, i) => Reach(s, addresses[i], port)).ToList();
                Socket first = null;
                while (first == null && dials.Count > 0)
                {
                    var done = await Task.WhenAny(dials).ConfigureAwait(false);
                    dials.Remove(done);
                    first = done.Result;
                }
                foreach (var s in sockets)
                    if (s != first) s.Dispose();
                return first ?? throw new SocketException((int)SocketError.HostUnreachable);
            }

            static async Task<Socket> Reach(Socket socket, IPAddress address, int port)
            {
                try
                {
                    await socket.ConnectAsync(address, port).ConfigureAwait(false);
                    return socket;
                }
                catch
                {
                    return null;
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
                if (!Writable) return;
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
                    ws?.Abort();
                }
                catch { }
                Announce(1006);
            }
        }
    }
}
