using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;
using SuperLine.Chat;

namespace SuperLine.Tests;

[Collection("server")]
public sealed class ChatTests : IDisposable
{
    readonly ServerFixture server;
    readonly List<SuperLineClient> clients = new();

    public ChatTests(ServerFixture server) => this.server = server;

    SuperLineClient Open(string role, Dictionary<string, string> ps = null)
    {
        var c = new SuperLineClient(new SuperLineClientOptions { Transport = new WebSocketTransport(server.AuthUrl), Role = role, Params = ps });
        clients.Add(c);
        return c;
    }

    async Task<(SuperLineClient client, string userId)> SignUp(string name)
    {
        var guest = Open("guest");
        var me = await Within(guest.Request("signUp", new { email = $"p{Guid.NewGuid():N}@example.com", password = "passpass", displayName = name }));
        guest.Close();
        return (Open("user", new Dictionary<string, string> { ["token"] = (string)me["token"] }), (string)me["userId"]);
    }

    static async Task<T> Within<T>(Task<T> task, int ms = 10_000)
    {
        if (await Task.WhenAny(task, Task.Delay(ms)) != task) throw new TimeoutException("timed out");
        return await task;
    }

    static async Task Within(Task task, int ms = 10_000)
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

    static string Texts(IEnumerable<JObject> rows) => string.Join(",", rows.Select(r => (string)r["content"]));

    [Fact]
    public async Task Two_members_see_each_others_messages_live_and_page_through_history()
    {
        var (ann, annId) = await SignUp("Ann");
        var (bob, _) = await SignUp("Bob");
        var annChat = new ChatClient(ann);
        var bobChat = new ChatClient(bob, new ChatClientOptions { MessageLimit = 3 });
        await Within(annChat.Ready);
        await Within(bobChat.Ready);
        Assert.Equal(annId, annChat.UserId);

        var name = "room-" + Guid.NewGuid().ToString("N")[..6];
        var channel = (string)(await Within(ann.Request("createChannel", new { name, visibility = "public" })))["id"];
        var channels = bobChat.Channels();
        await Within(channels.Ready);
        await Until(() => channels.Rows.Any(r => (string)r["id"] == channel));
        await Within(bob.Request("joinChannel", new { channelId = channel }));

        var annMessages = annChat.Messages(channel);
        var bobMessages = bobChat.Messages(channel);
        await Within(annMessages.Ready);
        await Within(bobMessages.Ready);
        var changes = 0;
        annMessages.Changed += () => changes++;

        var sent = await Within(annChat.Send(channel, "one"));
        Assert.Equal(annId, (string)sent["authorId"]);
        Assert.Equal("2026-12-07T10:00:00Z", (string)(await Within(annChat.Send(channel + "", "2026-12-07T10:00:00Z")))["content"]);
        foreach (var text in new[] { "two", "three", "four" }) await Within(bobChat.Send(channel, text));
        await Until(() => Texts(annMessages.Rows) == "one,2026-12-07T10:00:00Z,two,three,four");
        await Until(() => Texts(bobMessages.Rows) == "two,three,four");
        Assert.True(changes >= 5);

        var newest = await Within(annChat.History(channel, limit: 3));
        Assert.Equal("two,three,four", Texts(newest.Messages));
        var older = await Within(annChat.History(channel, newest.NextCursor, 3));
        Assert.Equal("one,2026-12-07T10:00:00Z", Texts(older.Messages));
        Assert.Null(older.NextCursor);

        annChat.Close();
        await Within(bobChat.Send(channel, "five"));
        await Until(() => Texts(bobMessages.Rows) == "three,four,five");
        Assert.Equal("one,2026-12-07T10:00:00Z,two,three,four", Texts(annMessages.Rows));
    }

    [Fact]
    public async Task A_store_opened_before_joining_fills_once_the_user_is_a_member()
    {
        var (ann, _) = await SignUp("Ann");
        var (bob, bobId) = await SignUp("Bob");
        var bobChat = new ChatClient(bob, new ChatClientOptions { UserId = bobId });
        await Within(bobChat.Ready);
        var channel = (string)(await Within(ann.Request("createChannel", new { name = "private-" + Guid.NewGuid().ToString("N")[..6], visibility = "private" })))["id"];
        await Within(ann.Request("sendMessage", new { channelId = channel, content = "hello" }));

        var messages = bobChat.Messages(channel);
        await Within(messages.Ready);
        Assert.Empty(messages.Rows);

        await Within(ann.Request("addMember", new { channelId = channel, userId = bobId }));
        await Until(() => Texts(messages.Rows) == "hello");
    }

    public void Dispose()
    {
        foreach (var c in clients) c.Close();
    }
}
