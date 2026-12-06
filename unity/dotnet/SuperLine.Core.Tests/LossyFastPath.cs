using System;
using System.Net.WebSockets;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using SuperLine.Multiplayer;

namespace SuperLine.Tests;

/// <summary>How one direction of the path misbehaves. Probabilities from 0 to 1; times in ms.</summary>
public sealed class Weather
{
    public double Drop;
    public double Duplicate;
    public int DelayMs = 1;
    /// <summary>Extra delay drawn from 0 up to this, per packet, so packets overtake each other.</summary>
    public int ReorderMs;
    /// <summary>The largest message the server accepts, as the client link's MaxBytes.</summary>
    public int? MaxBytes;
}

/// <summary>
/// The C# port of plugin-multiplayer's lossy test provider. The wire is a binary WebSocket per link to the fixture's
/// relay; drop, duplicate and reorder happen here, in both directions. Setup takes two signaling round trips.
/// </summary>
public sealed class LossyFastPath : IFastPathClient
{
    readonly string relayUrl;
    readonly Random random;
    readonly object gate = new();
    int tokens;

    public LossyFastPath(string relayUrl, int seed = 1)
    {
        this.relayUrl = relayUrl;
        random = new Random(seed);
    }

    /// <summary>Client to server.</summary>
    public Weather Up = new();
    /// <summary>Server to client.</summary>
    public Weather Down = new();
    public int Oversize;
    public int Opened;
    public int Sent;

    double Next()
    {
        lock (gate) return random.NextDouble();
    }

    void Carry(Weather w, Func<Task> deliver)
    {
        if (Next() < w.Drop) return;
        var copies = Next() < w.Duplicate ? 2 : 1;
        for (var i = 0; i < copies; i++)
        {
            var delay = w.DelayMs + (int)(Next() * w.ReorderMs);
            _ = Task.Delay(delay).ContinueWith(_ => deliver()).Unwrap();
        }
    }

    public IFastPathLink Open(Func<JToken, Task<JToken>> signal, IFastPathHooks hooks)
    {
        var link = new Link(this, hooks);
        Interlocked.Increment(ref Opened);
        _ = link.Run(signal, "t" + Guid.NewGuid().ToString("N")[..8] + Interlocked.Increment(ref tokens));
        return link;
    }

    sealed class Link : IFastPathLink
    {
        readonly LossyFastPath net;
        readonly IFastPathHooks hooks;
        readonly ClientWebSocket socket = new();
        readonly SemaphoreSlim sending = new(1, 1);
        int closed;
        int down;

        public Link(LossyFastPath net, IFastPathHooks hooks)
        {
            this.net = net;
            this.hooks = hooks;
        }

        public int? MaxBytes => net.Up.MaxBytes;

        public async Task Run(Func<JToken, Task<JToken>> signal, string token)
        {
            try
            {
                await socket.ConnectAsync(new Uri($"{net.relayUrl}/?token={token}"), CancellationToken.None);
                var answer = await signal(new JObject { ["step"] = "offer", ["token"] = token });
                if ((string)answer["step"] != "answer") throw new InvalidOperationException("setup failed");
                await signal(new JObject { ["step"] = "done", ["token"] = token });
                if (closed != 0) return;
                hooks.Up();
                var buffer = new byte[1 << 20];
                while (closed == 0)
                {
                    var length = 0;
                    WebSocketReceiveResult r;
                    do
                    {
                        r = await socket.ReceiveAsync(new ArraySegment<byte>(buffer, length, buffer.Length - length), CancellationToken.None);
                        length += r.Count;
                    } while (!r.EndOfMessage && r.MessageType != WebSocketMessageType.Close);
                    if (r.MessageType == WebSocketMessageType.Close) break;
                    var data = buffer.AsSpan(0, length).ToArray();
                    net.Carry(net.Down, () =>
                    {
                        if (closed == 0) hooks.Message(data);
                        return Task.CompletedTask;
                    });
                }
            }
            catch
            {
            }
            Fail();
        }

        void Fail()
        {
            if (closed == 0 && Interlocked.Exchange(ref down, 1) == 0) hooks.Down();
        }

        public void Send(byte[] data)
        {
            if (closed != 0 || socket.State != WebSocketState.Open) return;
            if (data.Length > (net.Up.MaxBytes ?? int.MaxValue))
            {
                Interlocked.Increment(ref net.Oversize);
                return;
            }
            net.Carry(net.Up, async () =>
            {
                await sending.WaitAsync();
                try
                {
                    if (closed == 0 && socket.State == WebSocketState.Open)
                    {
                        await socket.SendAsync(data, WebSocketMessageType.Binary, true, CancellationToken.None);
                        Interlocked.Increment(ref net.Sent);
                    }
                }
                catch
                {
                }
                finally
                {
                    sending.Release();
                }
            });
        }

        public void Close()
        {
            if (Interlocked.Exchange(ref closed, 1) != 0) return;
            try
            {
                socket.Abort();
            }
            catch
            {
            }
        }
    }
}
