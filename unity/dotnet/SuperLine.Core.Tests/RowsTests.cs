using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace SuperLine.Tests;

[Collection("server")]
public sealed class RowsTests : IDisposable
{
    readonly ServerFixture server;
    readonly List<SuperLineClient> clients = new();
    readonly string user = "u" + Guid.NewGuid().ToString("N")[..8];

    public RowsTests(ServerFixture server) => this.server = server;

    SuperLineClient Connect(string url = null, Action<WebSocketTransport> tune = null, bool reconnect = true)
    {
        var transport = new WebSocketTransport(url ?? server.Url);
        tune?.Invoke(transport);
        var c = new SuperLineClient(new SuperLineClientOptions
        {
            Transport = transport, Role = "user", Params = new Dictionary<string, string> { ["user"] = user },
            Reconnect = reconnect, ReconnectBaseMs = 50, ReconnectMaxMs = 200,
        });
        clients.Add(c);
        return c;
    }

    static async Task Within(Task task, int ms = 5_000)
    {
        if (await Task.WhenAny(task, Task.Delay(ms)) != task) throw new TimeoutException("timed out");
        await task;
    }

    static async Task Until(Func<bool> ok, int ms = 5_000)
    {
        var deadline = DateTime.UtcNow.AddMilliseconds(ms);
        while (!ok())
        {
            if (DateTime.UtcNow > deadline) throw new TimeoutException("condition not met");
            await Task.Delay(10);
        }
    }

    Task Put(SuperLineClient c, string id, int n, string tag = null) =>
        Within(c.Request("putNote", new JObject { ["id"] = $"{user}-{id}", ["owner"] = user, ["n"] = n, ["tag"] = tag }));

    static string Ids(LiveRows rows) => string.Join(",", rows.Rows.Select(r => ((string)r["id"]).Split('-')[1]));

    [Fact]
    public async Task A_subscription_gives_the_snapshot_then_each_change()
    {
        var c = Connect();
        await Put(c, "a", 1);
        var live = c.Collection("notes").Subscribe();
        var seen = new ConcurrentQueue<string>();
        live.Changed += e => seen.Enqueue($"{e.Type}:{e.Id.Split('-')[1]}:{(int?)e.Row?["n"]}");
        await Within(live.Ready);
        Assert.Equal("a", Ids(live));

        await Put(c, "b", 2);
        await Put(c, "a", 5);
        await Within(c.Request("delNote", new { id = $"{user}-b" }));
        await Until(() => seen.Count == 4);
        Assert.Equal(new[] { "Insert:a:1", "Insert:b:2", "Update:a:5", "Delete:b:" }, seen.ToArray());
        Assert.Equal("a", Ids(live));

        live.Close();
        await Put(c, "c", 3);
        await Task.Delay(200);
        Assert.Equal(4, seen.Count);
    }

    [Fact]
    public async Task A_query_filters_orders_and_limits_and_a_row_that_leaves_the_filter_goes()
    {
        var c = Connect();
        for (var i = 1; i <= 5; i++) await Put(c, "n" + i, i);
        var live = c.Collection("notes").Subscribe(new CollectionQuery
        {
            Filter = Q.And(Q.Gte("n", 2), Q.Not(Q.Eq("tag", "skip"))),
            OrderBy = new[] { new OrderBy("n", descending: true) },
            Limit = 3,
        });
        await Within(live.Ready);
        Assert.Equal("n5,n4,n3", Ids(live));

        await Put(c, "n5", 5, "skip");
        await Until(() => Ids(live) == "n4,n3");
        await Put(c, "n6", 6);
        await Until(() => Ids(live) == "n6,n4,n3");
        await Put(c, "n1", 1, "low");
        await Task.Delay(150);
        Assert.Equal("n6,n4,n3", Ids(live));

        var once = await c.Collection("notes").Query(new CollectionQuery { Filter = Q.In("n", 1, 6), OrderBy = new[] { new OrderBy("n") } });
        Assert.Equal(new[] { 1, 6 }, once.Select(r => (int)r["n"]));
    }

    [Fact]
    public async Task The_servers_read_policy_hides_rows_and_a_collection_without_one_is_refused()
    {
        var c = Connect();
        await Put(c, "seen", 1);
        await Put(c, "kept", 2, "hidden");
        var live = c.Collection("notes").Subscribe();
        await Within(live.Ready);
        Assert.Equal("seen", Ids(live));

        var vault = c.Collection("vault").Subscribe();
        var e = await Assert.ThrowsAsync<SuperLineError>(() => Within(vault.Ready));
        Assert.Equal(ErrorCodes.Forbidden, e.Code);
    }

    [Fact]
    public async Task After_a_reconnect_the_rows_match_the_server_again()
    {
        var c = Connect();
        var other = Connect();
        await Put(c, "a", 1);
        await Put(c, "b", 2);
        var live = c.Collection("notes").Subscribe(new CollectionQuery { OrderBy = new[] { new OrderBy("n") } });
        await Within(live.Ready);
        var seen = new ConcurrentQueue<string>();
        live.Changed += e => seen.Enqueue($"{e.Type}:{e.Id.Split('-')[1]}");

        var down = new TaskCompletionSource<bool>();
        var up = new TaskCompletionSource<bool>();
        c.Disconnected += (_, _) => down.TrySetResult(true);
        c.Reconnected += () => up.TrySetResult(true);
        await Within(c.Request("kick", JValue.CreateNull()));
        await Within(down.Task);
        await Within(other.Request("delNote", new { id = $"{user}-a" }));
        await Put(other, "c", 3);
        await Within(up.Task);
        await Until(() => Ids(live) == "b,c");
        Assert.Contains("Delete:a", seen);
        Assert.Contains("Insert:c", seen);

        await Put(other, "d", 4);
        await Until(() => Ids(live) == "b,c,d");
    }

    [Fact]
    public async Task A_string_that_looks_like_a_date_stays_that_string()
    {
        const string iso = "2026-12-07T10:00:00Z";
        var c = Connect();
        Assert.Equal(iso, (string)await c.Request("echo", iso));
        Assert.Equal(iso, (await c.Request<Dictionary<string, string>>("echo", new { at = iso }))["at"]);
        await Put(c, "a", 1, iso);
        var live = c.Collection("notes").Subscribe(new CollectionQuery { Filter = Q.Eq("tag", iso) });
        await Within(live.Ready);
        Assert.Equal(iso, (string)live.Rows.Single()["tag"]);
        await Put(c, "b", 2, iso);
        await Until(() => live.Rows.Count == 2);
        Assert.All(live.Rows, r => Assert.Equal(JTokenType.String, r["tag"].Type));

        var frame = Multiplayer.FastPacket.DecodeFrame(System.Text.Encoding.UTF8.GetBytes("{\"n\":1,\"state\":{\"at\":\"" + iso + "\"}}"));
        Assert.Equal(iso, (string)frame["state"]["at"]);
    }

    [Fact]
    public async Task A_close_carries_its_reason_and_the_upgrade_its_headers()
    {
        var c = Connect(server.RelayUrl + "/close", t => t.Headers["Authorization"] = "Bearer t0k", reconnect: false);
        var closed = new TaskCompletionSource<(int, string)>();
        c.Disconnected += (code, reason) => closed.TrySetResult((code, reason));
        await Within(closed.Task);
        Assert.Equal((4403, "Bearer t0k"), await closed.Task);
    }

    public void Dispose()
    {
        foreach (var c in clients) c.Close();
    }
}
