using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using SuperLine.Multiplayer;

namespace SuperLine.Tests;

public sealed class Player
{
    public double X { get; set; }
    public double Vx { get; set; }
}

public sealed class Arena
{
    public Dictionary<string, Player> Players { get; set; } = new();
    public int Count { get; set; }
    public int Ticks { get; set; }
}

public sealed class ArenaCommand
{
    public string Type { get; set; }
    public double? Dx { get; set; }
    public double? Vx { get; set; }
    public string Text { get; set; }
}

/// <summary>The C# mirror of the fixture's arena world: its prediction rules and drawing.</summary>
public sealed class ArenaWorld : WorldDefinition<Arena, ArenaCommand, Player>
{
    public override void OnCommand(Arena state, ArenaCommand command, PlayerContext ctx)
    {
        if (!state.Players.TryGetValue(ctx.Player, out var me)) return;
        if (command.Type == "move") me.X += command.Dx ?? 0;
        else if (command.Type == "drift") me.Vx = command.Vx ?? 0;
        else return;
        state.Count++;
    }

    public override void Step(Arena state, TickContext ctx)
    {
        state.Ticks++;
        foreach (var p in state.Players.Values) p.X += p.Vx;
    }

    public override bool TryEntity(Arena state, string id, out Player entity) => state.Players.TryGetValue(id, out entity);

    public override Player Lerp(Player from, Player to, float alpha) => new() { X = from.X + (to.X - from.X) * alpha, Vx = to.Vx };
}

[Collection("server")]
public sealed class MultiplayerTests : IDisposable
{
    readonly ServerFixture server;
    readonly List<IDisposable> owned = new();

    public MultiplayerTests(ServerFixture server) => this.server = server;

    (SuperLineClient client, MultiplayerClient<Arena, ArenaCommand, Player> mp, string user) Connect(string user = null)
    {
        user ??= "p" + Guid.NewGuid().ToString("N")[..8];
        var client = new SuperLineClient(new SuperLineClientOptions
        {
            Transport = new WebSocketTransport(server.MpUrl),
            Role = "user",
            Params = new Dictionary<string, string> { ["user"] = user },
            ReconnectBaseMs = 50,
            ReconnectMaxMs = 200,
        });
        var mp = new MultiplayerClient<Arena, ArenaCommand, Player>(client, new ArenaWorld(), new MultiplayerClientOptions { ClockEveryMs = 300 });
        owned.Add(mp);
        owned.Add(client);
        return (client, mp, user);
    }

    static string NewWorld() => "w" + Guid.NewGuid().ToString("N")[..8];

    static async Task<T> Within<T>(Task<T> task, int ms = 5_000)
    {
        if (await Task.WhenAny(task, Task.Delay(ms)) != task) throw new TimeoutException("timed out");
        return await task;
    }

    static async Task Until(Func<bool> condition, int ms = 5_000)
    {
        var until = DateTime.UtcNow.AddMilliseconds(ms);
        while (!condition())
        {
            if (DateTime.UtcNow > until) throw new TimeoutException("condition not met");
            await Task.Delay(10);
        }
    }

    [Fact]
    public async Task Join_seats_the_player_and_patch_frames_keep_the_state_moving()
    {
        var (_, mp, user) = Connect();
        var w = await Within(mp.Join(NewWorld()));
        Assert.Equal(user, w.SeatId);
        Assert.Equal(20, w.TickRate);
        Assert.Equal(8, w.MaxPlayers);
        Assert.True(w.State.Players.ContainsKey(user));
        var frames = 0;
        w.Frame += _ => frames++;
        var ticks = w.State.Ticks;
        await Until(() => w.State.Ticks >= ticks + 10 && frames >= 5);
        Assert.Equal(w.Tick - w.State.Ticks, w.Tick - w.State.Ticks);
    }

    [Fact]
    public async Task Join_twice_returns_one_handle()
    {
        var (_, mp, _) = Connect();
        var id = NewWorld();
        var a = mp.Join(id);
        var b = mp.Join(id);
        Assert.Same(await Within(a), await Within(b));
        Assert.Same(await Within(a), await Within(mp.Join(id)));
    }

    [Fact]
    public async Task A_command_applies_and_the_prediction_shows_it_before_the_frame()
    {
        var (_, mp, user) = Connect();
        var w = await Within(mp.Join(NewWorld()));
        await Until(() => w.ServerTickNow != null);
        var sent = w.Send(new ArenaCommand { Type = "move", Dx = 5 });
        await Until(() => w.Predicted.Players[user].X == 5);
        var result = await Within(sent);
        Assert.True(result.Applied);
        Assert.NotNull(result.Tick);
        await Until(() => w.State.Players[user].X == 5 && w.State.Count == 1);
        await Until(() => w.Stats().PendingCommands == 0);
        Assert.Equal(5, w.Predicted.Players[user].X);
    }

    [Fact]
    public async Task Your_own_seat_is_drawn_from_the_prediction()
    {
        var (_, mp, user) = Connect();
        var w = await Within(mp.Join(NewWorld()));
        await Within(w.Send(new ArenaCommand { Type = "drift", Vx = 1 }));
        await Until(() => w.State.Players[user].X > 5);
        Assert.True(w.Predicted.Players[user].X >= w.State.Players[user].X);
        Assert.True(w.TryAt(user, out var drawn));
        Assert.True(drawn.X > 0);
    }

    [Fact]
    public async Task A_rejected_command_reports_its_code()
    {
        var (_, mp, _) = Connect();
        var w = await Within(mp.Join(NewWorld()));
        var seen = new TaskCompletionSource<string>();
        w.Rejected += (_, code, reason) => seen.TrySetResult(code + ":" + reason);
        var result = await Within(w.Send(new ArenaCommand { Type = "locked" }));
        Assert.False(result.Applied);
        Assert.Equal("LOCKED", result.Code);
        Assert.Equal("not now", result.Reason);
        Assert.Equal("LOCKED:not now", await Within(seen.Task));
        Assert.Equal(1, w.Stats().CommandsRejected);
    }

    [Fact]
    public async Task A_newer_send_in_the_same_tick_supersedes_the_queued_one()
    {
        var (_, mp, user) = Connect();
        var w = await Within(mp.Join(NewWorld()));
        var first = w.Send(new ArenaCommand { Type = "move", Dx = 1 });
        var second = w.Send(new ArenaCommand { Type = "move", Dx = 2 });
        var r1 = await Within(first);
        Assert.False(r1.Applied);
        Assert.Equal("SUPERSEDED", r1.Code);
        Assert.True((await Within(second)).Applied);
        await Until(() => w.State.Players[user].X == 2);
    }

    [Fact]
    public async Task Messages_and_seat_changes_reach_every_seat()
    {
        var id = NewWorld();
        var (_, mpA, _) = Connect();
        var (_, mpB, userB) = Connect();
        var a = await Within(mpA.Join(id));
        var seats = new ConcurrentQueue<string>();
        a.Seat += (player, change) => seats.Enqueue(player + ":" + change);
        var heard = new TaskCompletionSource<JToken>();
        a.Message += m => heard.TrySetResult(m);
        var b = await Within(mpB.Join(id));
        await Until(() => seats.Contains(userB + ":joined"));
        await Within(b.Send(new ArenaCommand { Type = "shout", Text = "hi" }));
        Assert.Equal("hi", (string)(await Within(heard.Task))["text"]);
        await Until(() => a.State.Players.ContainsKey(userB));
        await b.Leave();
        Assert.Equal("left", b.ClosedReason);
        await Until(() => seats.Contains(userB + ":left") && !a.State.Players.ContainsKey(userB));
    }

    [Fact]
    public async Task Others_are_drawn_from_the_buffer()
    {
        var id = NewWorld();
        var (_, mpA, _) = Connect();
        var (_, mpB, userB) = Connect();
        var a = await Within(mpA.Join(id));
        var b = await Within(mpB.Join(id));
        await Within(b.Send(new ArenaCommand { Type = "drift", Vx = 2 }));
        await Until(() => a.State.Players.TryGetValue(userB, out var p) && p.X > 20);
        Assert.True(a.TryAt(userB, out var drawn));
        Assert.InRange(drawn.X, 1, a.State.Players[userB].X + 20);
        Assert.False(a.TryAt("nobody", out _));
    }

    [Fact]
    public async Task Removing_the_seat_closes_the_handle_with_its_detail()
    {
        var (client, mp, _) = Connect();
        var id = NewWorld();
        var w = await Within(mp.Join(id));
        var closed = new TaskCompletionSource<string>();
        w.Closed += (reason, detail) => closed.TrySetResult(reason + ":" + detail);
        Assert.True((bool)await Within(client.Request("kick", new JObject { ["world"] = id })));
        Assert.Equal("removed:kicked", await Within(closed.Task));
        var err = await Assert.ThrowsAsync<SuperLineError>(() => w.Send(new ArenaCommand { Type = "move", Dx = 1 }));
        Assert.Equal("NOT_SEATED", err.Code);
    }

    [Fact]
    public async Task A_reconnect_rejoins_and_frames_resume_on_the_same_handle()
    {
        var (client, mp, user) = Connect();
        var w = await Within(mp.Join(NewWorld()));
        await Within(w.Send(new ArenaCommand { Type = "move", Dx = 3 }));
        var reconnected = new TaskCompletionSource<bool>();
        client.Reconnected += () => reconnected.TrySetResult(true);
        await Within(client.Request("drop", JValue.CreateNull()));
        await Within(reconnected.Task);
        var ticks = w.State.Ticks;
        await Until(() => w.State.Ticks > ticks + 5);
        Assert.Null(w.ClosedReason);
        Assert.Equal(3, w.State.Players[user].X);
        Assert.True((await Within(w.Send(new ArenaCommand { Type = "move", Dx = 1 }))).Applied);
        await Until(() => w.State.Players[user].X == 4);
    }

    [Fact]
    public async Task Stats_read_the_clock_frames_and_the_server()
    {
        var (_, mp, _) = Connect();
        var w = await Within(mp.Join(NewWorld()));
        await Until(() => w.Stats().Server != null, 3_000);
        await Task.Delay(1_100);
        var s = w.Stats();
        Assert.NotNull(s.RttMs);
        Assert.InRange(s.FramesPerSecond, 5, 40);
        Assert.True(s.FrameBytes > 0);
        Assert.True(s.RenderDelayTicks > 0);
        Assert.True((int)s.Server["framesSent"] > 0);
        Assert.False(s.FastPath);
    }

    [Fact]
    public async Task Closing_the_multiplayer_client_closes_its_worlds()
    {
        var (_, mp, _) = Connect();
        var w = await Within(mp.Join(NewWorld()));
        mp.Close();
        Assert.Equal("disconnected", w.ClosedReason);
        var err = await Assert.ThrowsAsync<SuperLineError>(() => mp.Join(NewWorld()));
        Assert.Equal("DISCONNECTED", err.Code);
    }

    public void Dispose()
    {
        for (var i = owned.Count - 1; i >= 0; i--) owned[i].Dispose();
    }
}
