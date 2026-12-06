using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using SuperLine.Multiplayer;

namespace SuperLine.Tests;

public sealed class Dot
{
    public double X { get; set; }
}

public sealed class FastArena
{
    public Dictionary<string, Dot> Players { get; set; } = new();
    public int Shots { get; set; }
}

public sealed class FastCommand
{
    public string Type { get; set; }
    public double? Dx { get; set; }
    public int? Id { get; set; }
}

public sealed class FastArenaWorld : WorldDefinition<FastArena, FastCommand, Dot>
{
    public override bool IsFast(FastCommand command) => command.Type != "fire";

    public override void OnCommand(FastArena state, FastCommand command, PlayerContext ctx)
    {
        if (command.Type == "fire") state.Shots++;
        else if (state.Players.TryGetValue(ctx.Player, out var me)) me.X += command.Dx ?? 0;
    }

    public override bool TryEntity(FastArena state, string id, out Dot entity) => state.Players.TryGetValue(id, out entity);
    public override Dot Lerp(Dot from, Dot to, float alpha) => new() { X = from.X + (to.X - from.X) * alpha };
}

[Collection("server")]
public sealed class FastPathTests : IDisposable
{
    readonly ServerFixture server;
    readonly List<IDisposable> owned = new();

    public FastPathTests(ServerFixture server) => this.server = server;

    (SuperLineClient client, MultiplayerClient<FastArena, FastCommand, Dot> mp, LossyFastPath net, string user) Connect(int seed = 7)
    {
        var user = "f" + Guid.NewGuid().ToString("N")[..8];
        var client = new SuperLineClient(new SuperLineClientOptions
        {
            Transport = new WebSocketTransport(server.FastUrl),
            Role = "user",
            Params = new Dictionary<string, string> { ["user"] = user },
            ReconnectBaseMs = 50,
            ReconnectMaxMs = 200,
        });
        var net = new LossyFastPath(server.RelayUrl, seed);
        var mp = new MultiplayerClient<FastArena, FastCommand, Dot>(client, new FastArenaWorld(), new MultiplayerClientOptions { ClockEveryMs = 300, FastPath = net });
        owned.Add(mp);
        owned.Add(client);
        return (client, mp, net, user);
    }

    static string NewWorld() => "f" + Guid.NewGuid().ToString("N")[..8];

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

    static async Task<int[]> Handled(SuperLineClient client) =>
        (await Within(client.Request("handled", JValue.CreateNull()))).ToObject<int[]>();

    [Fact]
    public async Task Frames_move_to_the_fast_path_once_it_is_up()
    {
        var (_, mp, net, _) = Connect();
        var w = await Within(mp.Join(NewWorld()));
        await Until(() => w.Stats().FastPath);
        await Until(() => w.Stats().Server?["fastFramesSent"] is JToken n && (int)n > 5);
        Assert.Equal(1, (int)w.Stats().Server["fastSeats"]);
        Assert.Equal(1, net.Opened);
        Assert.Equal(0, net.Oversize);
    }

    [Fact]
    public async Task Fast_commands_are_handled_once_through_loss_and_duplicates()
    {
        var (client, mp, net, user) = Connect(3);
        var w = await Within(mp.Join(NewWorld()));
        await Until(() => w.Stats().FastPath);
        net.Up.Drop = 0.3;
        net.Up.Duplicate = 0.5;
        net.Up.ReorderMs = 30;
        net.Down.Drop = 0.2;
        var results = new List<Task<CommandResult>>();
        for (var i = 1; i <= 10; i++)
        {
            results.Add(w.Send(new FastCommand { Type = "move", Dx = 1, Id = i }));
            await Task.Delay(60);
        }
        foreach (var r in await Within(Task.WhenAll(results), 10_000))
        {
            Assert.True(r.Handled);
            Assert.NotNull(r.Tick);
        }
        await Until(() => w.State.Players[user].X == 10);
        Assert.Equal(Enumerable.Range(1, 10).ToArray(), await Handled(client));
        Assert.True(w.Stats().CommandsHandled == 10);
        Assert.True(w.Stats().FastFramesLost > 0);
    }

    [Fact]
    public async Task A_command_not_marked_fast_goes_over_the_connection()
    {
        var (_, mp, _, _) = Connect();
        var w = await Within(mp.Join(NewWorld()));
        await Until(() => w.Stats().FastPath);
        var r = await Within(w.Send(new FastCommand { Type = "fire" }));
        Assert.True(r.Applied);
        await Until(() => w.State.Shots == 1);
    }

    [Fact]
    public async Task A_cut_path_falls_back_to_the_connection_and_comes_back()
    {
        var (client, mp, net, user) = Connect();
        var w = await Within(mp.Join(NewWorld()));
        await Until(() => w.Stats().FastPath);
        Assert.True((bool)await Within(client.Request("cut", JValue.CreateNull())));
        await Until(() => w.Stats().FastFallbacks == 1);
        var r = await Within(w.Send(new FastCommand { Type = "move", Dx = 2, Id = 1 }));
        Assert.True(r.Applied);
        await Until(() => w.State.Players[user].X == 2);
        await Until(() => w.Stats().FastPath && net.Opened == 2, 8_000);
        Assert.True((await Within(w.Send(new FastCommand { Type = "move", Dx = 1, Id = 2 }))).Handled);
        await Until(() => w.State.Players[user].X == 3);
    }

    [Fact]
    public async Task A_command_too_large_for_the_path_goes_over_the_connection()
    {
        var (_, mp, net, user) = Connect();
        var w = await Within(mp.Join(NewWorld()));
        await Until(() => w.Stats().FastPath);
        net.Up.MaxBytes = 40;
        var r = await Within(w.Send(new FastCommand { Type = "move", Dx = 4, Id = 1 }));
        Assert.True(r.Applied);
        Assert.Equal(1, w.Stats().FastCommandsTooLarge);
        Assert.Equal(0, net.Oversize);
        await Until(() => w.State.Players[user].X == 4);
    }

    [Fact]
    public async Task Frames_too_large_for_the_path_come_over_the_connection_and_the_client_falls_back()
    {
        var (client, mp, _, user) = Connect();
        var w = await Within(mp.Join(NewWorld()));
        await Until(() => w.Stats().FastPath);
        await Within(client.Request("downMaxBytes", new JObject { ["bytes"] = 10 }));
        try
        {
            await Until(() => w.Stats().Server?["fastFramesTooLarge"] is JToken n && (int)n > 3);
            var r = await Within(w.Send(new FastCommand { Type = "move", Dx = 1, Id = 1 }));
            Assert.True(r.Applied);
            Assert.False(w.Stats().FastPath);
            Assert.Equal(1, w.Stats().FastFallbacks);
            await Until(() => w.State.Players[user].X == 1);
        }
        finally
        {
            await Within(client.Request("downMaxBytes", new JObject { ["bytes"] = null }));
        }
    }

    public void Dispose()
    {
        for (var i = owned.Count - 1; i >= 0; i--) owned[i].Dispose();
    }
}
