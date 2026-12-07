using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace SuperLine.Tests;

// A client on a scheduler with no threads behind it, as on Unity Web: one context, timers on a manual clock, and a
// transport the test drives. Nothing may complete until the test runs the context or moves the clock.
public sealed class SchedulerTests : IDisposable
{
    sealed class Loop : SynchronizationContext
    {
        readonly Queue<(SendOrPostCallback, object)> queue = new();
        public override void Post(SendOrPostCallback d, object state)
        {
            lock (queue) queue.Enqueue((d, state));
        }

        public void Drain()
        {
            while (true)
            {
                (SendOrPostCallback d, object state) next;
                lock (queue)
                {
                    if (queue.Count == 0) return;
                    next = queue.Dequeue();
                }
                next.d(next.state);
            }
        }
    }

    sealed class ManualScheduler : IScheduler
    {
        sealed class Due : IDisposable
        {
            public double At;
            public Action Action;
            public void Dispose() => Action = null;
        }

        readonly List<Due> timers = new();
        double now;
        public TaskScheduler Tasks { get; } = TaskScheduler.FromCurrentSynchronizationContext();

        public IDisposable After(double ms, Action action)
        {
            var t = new Due { At = now + ms, Action = action };
            timers.Add(t);
            return t;
        }

        public void Advance(double ms)
        {
            now += ms;
            foreach (var t in timers.Where(t => t.At <= now).OrderBy(t => t.At).ToList())
            {
                timers.Remove(t);
                var a = t.Action;
                t.Action = null;
                a?.Invoke();
            }
        }
    }

    sealed class FakeTransport : IClientTransport
    {
        public readonly List<Conn> Opened = new();
        public IRawConnection Connect(IReadOnlyDictionary<string, string> handshakeParams, ITransportHooks hooks)
        {
            var c = new Conn { Hooks = hooks };
            Opened.Add(c);
            return c;
        }

        public sealed class Conn : IRawConnection
        {
            public ITransportHooks Hooks;
            public readonly List<JObject> Sent = new();
            public bool Open;
            public bool Terminated;
            public bool Writable => Open;
            public void Send(string text) => Sent.Add(JObject.Parse(text));
            public void Close(int code = 1000, string reason = "") => Drop(code);
            public void Terminate()
            {
                Terminated = true;
                Drop(1006);
            }

            public void Up()
            {
                Open = true;
                Hooks.OnOpen();
            }

            void Drop(int code)
            {
                if (!Open) return;
                Open = false;
                Hooks.OnClose(code, "");
            }
        }
    }

    readonly SynchronizationContext previous = SynchronizationContext.Current;
    readonly Loop loop = new();
    readonly ManualScheduler scheduler;
    readonly FakeTransport transport = new();
    readonly SuperLineClient client;

    public SchedulerTests()
    {
        SynchronizationContext.SetSynchronizationContext(loop);
        scheduler = new ManualScheduler();
        client = new SuperLineClient(new SuperLineClientOptions
        {
            Transport = transport,
            Role = "user",
            Context = loop,
            Scheduler = scheduler,
            ReconnectBaseMs = 100,
            ReconnectMaxMs = 100,
            KeepaliveMs = 1_000,
        });
        transport.Opened[0].Up();
        loop.Drain();
    }

    public void Dispose() => SynchronizationContext.SetSynchronizationContext(previous);

    FakeTransport.Conn Conn => transport.Opened[^1];

    [Fact]
    public void A_typed_request_resumes_on_the_context_not_the_pool()
    {
        SynchronizationContext.SetSynchronizationContext(loop);
        var t = client.Request<JObject>("echo", new { a = 1 });
        var req = Conn.Sent.Single(f => (string)f["t"] == "req");
        Conn.Hooks.OnMessage(new JObject { ["t"] = "res", ["i"] = req["i"], ["d"] = new JObject { ["a"] = 1 } }.ToString());
        Thread.Sleep(100);
        Assert.False(t.IsCompleted);
        loop.Drain();
        Assert.True(t.IsCompletedSuccessfully);
#pragma warning disable xUnit1031
        Assert.Equal(1, (int)t.Result["a"]);
#pragma warning restore xUnit1031
    }

    [Fact]
    public void A_request_times_out_on_the_scheduler_clock()
    {
        var t = client.Request("slow", null, new CallOptions { TimeoutMs = 500 });
        scheduler.Advance(499);
        loop.Drain();
        Assert.False(t.IsCompleted);
        scheduler.Advance(1);
        loop.Drain();
        var e = Assert.IsType<SuperLineError>(t.Exception?.InnerException);
        Assert.Equal(ErrorCodes.Timeout, e.Code);
    }

    [Fact]
    public void Keepalive_pings_and_then_drops_on_the_scheduler_clock()
    {
        var first = Conn;
        scheduler.Advance(1_000);
        Assert.Contains(first.Sent, f => (string)f["t"] == "ping");
        Assert.False(first.Terminated);
        scheduler.Advance(1_000);
        Assert.True(first.Terminated);
    }

    [Fact]
    public void Reconnect_waits_for_the_scheduler_clock()
    {
        Conn.Close(1006);
        Assert.Single(transport.Opened);
        scheduler.Advance(100);
        Assert.Equal(2, transport.Opened.Count);
    }
}
