using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace SuperLine.Tests;

[Collection("server")]
public sealed class ClientTests : IDisposable
{
    readonly ServerFixture server;
    readonly List<SuperLineClient> clients = new();

    public ClientTests(ServerFixture server) => this.server = server;

    SuperLineClient Connect(Dictionary<string, string> ps = null, Action<SuperLineClientOptions> tune = null)
    {
        var p = ps ?? new Dictionary<string, string>();
        if (!p.ContainsKey("user")) p["user"] = "u" + Guid.NewGuid().ToString("N")[..8];
        var opts = new SuperLineClientOptions { Transport = new WebSocketTransport(server.Url), Role = "user", Params = p, ReconnectBaseMs = 50, ReconnectMaxMs = 200 };
        tune?.Invoke(opts);
        var c = new SuperLineClient(opts);
        clients.Add(c);
        return c;
    }

    static async Task<T> Within<T>(Task<T> task, int ms = 5_000)
    {
        if (await Task.WhenAny(task, Task.Delay(ms)) != task) throw new TimeoutException("timed out");
        return await task;
    }

    static async Task Within(Task task, int ms = 5_000)
    {
        if (await Task.WhenAny(task, Task.Delay(ms)) != task) throw new TimeoutException("timed out");
        await task;
    }

    class Vec
    {
        public double X { get; set; }
        public double Y { get; set; }
        public Dictionary<string, int> Scores { get; set; }
    }

    [Fact]
    public async Task Request_round_trips_with_camelCase_and_kept_dictionary_keys()
    {
        var c = Connect();
        var result = await Within(c.Request("echo", new Vec { X = 1.5, Y = -2, Scores = new() { ["PlayerOne"] = 3 } }));
        Assert.Equal(1.5, (double)result["x"]);
        Assert.Equal(3, (int)result["scores"]["PlayerOne"]);
        var typed = await Within(c.Request<Vec>("echo", new Vec { X = 4, Y = 5 }));
        Assert.Equal(4, typed.X);
        Assert.Equal(5, typed.Y);
    }

    [Fact]
    public async Task Server_error_keeps_code_message_and_detail()
    {
        var c = Connect();
        var e = await Assert.ThrowsAsync<SuperLineError>(() => Within(c.Request("fail", new { code = "CONFLICT", message = "taken" })));
        Assert.Equal("CONFLICT", e.Code);
        Assert.Equal("taken", e.Message);
        Assert.True((bool)e.Detail["detail"]);
    }

    [Fact]
    public async Task Unknown_method_is_NOT_FOUND()
    {
        var c = Connect();
        var e = await Assert.ThrowsAsync<SuperLineError>(() => Within(c.Request("nope", null)));
        Assert.Equal(ErrorCodes.NotFound, e.Code);
    }

    [Fact]
    public async Task Request_times_out_and_cancels()
    {
        var c = Connect();
        var e = await Assert.ThrowsAsync<SuperLineError>(() => Within(c.Request("slow", new { ms = 1000 }, new CallOptions { TimeoutMs = 100 })));
        Assert.Equal(ErrorCodes.Timeout, e.Code);
        using var cts = new CancellationTokenSource(100);
        var aborted = await Assert.ThrowsAsync<SuperLineError>(() => Within(c.Request("slow", new { ms = 1000 }, new CallOptions { Cancellation = cts.Token })));
        Assert.Equal(ErrorCodes.BadRequest, aborted.Code);
        Assert.Equal(50, (int)(await Within(c.Request("slow", new { ms = 50 })))["waited"]);
    }

    [Fact]
    public async Task Event_reaches_its_listener()
    {
        var c = Connect();
        var got = new TaskCompletionSource<string>();
        using (c.On("notice", d => got.TrySetResult((string)d["text"])))
        {
            await Within(c.Request("emitNotice", new { text = "hello" }));
            Assert.Equal("hello", await Within(got.Task));
        }
    }

    [Fact]
    public async Task Topic_delivers_after_ready_and_a_refused_topic_faults()
    {
        var c = Connect();
        var got = new TaskCompletionSource<int>();
        var sub = c.Subscribe("tick", d => got.TrySetResult((int)d["n"]));
        await Within(sub.Ready);
        await Within(c.Request("publishTick", new { n = 7 }));
        Assert.Equal(7, await Within(got.Task));
        sub.Unsubscribe();

        var denied = c.Subscribe("secret", _ => { });
        var e = await Assert.ThrowsAsync<SuperLineError>(() => Within(denied.Ready));
        Assert.Equal(ErrorCodes.Forbidden, e.Code);
    }

    [Fact]
    public async Task Server_to_client_request_is_answered()
    {
        var c = Connect();
        c.Implement("ask", input => Task.FromResult<object>(new { a = "re: " + (string)input["q"] }));
        var answer = await Within(c.Request("askMe", new { q = "ping" }));
        Assert.Equal("re: ping", (string)answer["a"]);
    }

    [Fact]
    public async Task Unimplemented_server_request_reaches_the_server_as_NOT_FOUND()
    {
        var c = Connect();
        var e = await Assert.ThrowsAsync<SuperLineError>(() => Within(c.Request("askMe", new { q = "ping" })));
        Assert.Equal(ErrorCodes.NotFound, e.Code);
    }

    [Fact]
    public async Task Env_arrives_and_follows_changes()
    {
        var c = Connect(new() { ["user"] = "envy" });
        await Within(c.EnvReady);
        Assert.Equal("envy", (string)c.Env["user"]);
        var changed = new TaskCompletionSource<int>();
        c.EnvChanged += e => changed.TrySetResult((int)e["level"]);
        await Within(c.Request("setLevel", new { level = 5 }));
        Assert.Equal(5, await Within(changed.Task));
        Assert.Equal(5, (int)c.Env["level"]);
    }

    [Fact]
    public async Task A_refused_credential_closes_with_4401_and_stops()
    {
        var closes = new ConcurrentQueue<int>();
        var c = Connect(new() { ["token"] = "bad" });
        c.Disconnected += (code, _) => closes.Enqueue(code);
        var e = await Assert.ThrowsAsync<SuperLineError>(() => Within(c.Request("echo", 1)));
        Assert.Equal(ErrorCodes.Unauthorized, e.Code);
        await Task.Delay(500);
        Assert.Equal(new[] { 4401 }, closes.ToArray());
        Assert.False(c.IsConnected);
    }

    [Fact]
    public async Task Reconnects_resubscribes_and_sends_what_queued()
    {
        var c = Connect();
        var reconnected = new TaskCompletionSource<bool>();
        c.Reconnected += () => reconnected.TrySetResult(true);
        var ticks = new ConcurrentQueue<int>();
        var sub = c.Subscribe("tick", d => ticks.Enqueue((int)d["n"]));
        await Within(sub.Ready);

        var disconnected = new TaskCompletionSource<bool>();
        c.Disconnected += (_, _) => disconnected.TrySetResult(true);
        await Within(c.Request("kick", JValue.CreateNull()));
        await Within(disconnected.Task);
        var queued = c.Request("echo", "after");
        await Within(reconnected.Task);
        Assert.Equal("after", (string)await Within(queued));

        await Task.Delay(100);
        await Within(c.Request("publishTick", new { n = 42 }));
        var deadline = DateTime.UtcNow.AddSeconds(3);
        while (!ticks.Contains(42) && DateTime.UtcNow < deadline) await Task.Delay(20);
        Assert.Contains(42, ticks);
    }

    [Fact]
    public async Task Handlers_run_on_the_given_context()
    {
        var context = new RecordingContext();
        var c = Connect(tune: o => o.Context = context);
        var got = new TaskCompletionSource<bool>();
        using (c.On("notice", _ => got.TrySetResult(RecordingContext.Inside.Value)))
        {
            await Within(c.Request("emitNotice", new { text = "x" }));
            Assert.True(await Within(got.Task));
        }
    }

    sealed class RecordingContext : SynchronizationContext
    {
        public static readonly AsyncLocal<bool> Inside = new();
        public override void Post(SendOrPostCallback d, object state) => ThreadPool.QueueUserWorkItem(_ =>
        {
            Inside.Value = true;
            d(state);
        });
    }

    public void Dispose()
    {
        foreach (var c in clients) c.Close();
    }
}
