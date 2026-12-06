using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace SuperLine.Tests;

[Collection("server")]
public sealed class AuthTests : IDisposable
{
    readonly ServerFixture server;
    readonly List<SuperLineClient> opened = new();

    public AuthTests(ServerFixture server) => this.server = server;

    AuthClient Auth(ITokenStorage storage = null, Func<Task<string>> resolve = null, string tokenParam = "token") => new(new AuthClientOptions
    {
        AuthedRole = "user",
        Storage = storage,
        ResolveToken = resolve,
        TokenParam = tokenParam,
        Connect = (role, ps) =>
        {
            var c = new SuperLineClient(new SuperLineClientOptions { Transport = new WebSocketTransport(server.AuthUrl), Role = role, Params = ps });
            lock (opened) opened.Add(c);
            return c;
        },
    });

    static string Email() => $"p{Guid.NewGuid():N}@example.com";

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

    [Fact]
    public async Task Boots_as_guest_without_a_token()
    {
        var auth = Auth();
        await Within(auth.Ready);
        Assert.Equal(AuthStatus.Guest, auth.State.Status);
        Assert.False(auth.State.Pending);
        Assert.Equal("guest", auth.Client.Role);
        var e = await Assert.ThrowsAsync<SuperLineError>(() => Within(auth.Client.Request("hello", JValue.CreateNull())));
        Assert.Equal(ErrorCodes.NotFound, e.Code);
    }

    [Fact]
    public async Task Sign_up_then_a_new_launch_restores_the_session_from_storage()
    {
        var storage = new MemoryTokenStorage();
        var auth = Auth(storage);
        await Within(auth.Ready);
        var states = new List<AuthState>();
        auth.Changed += states.Add;
        await Within(auth.SignUp(Email(), "secret123", "Ada"));
        Assert.Equal(AuthStatus.Authed, auth.State.Status);
        Assert.Equal("Ada", auth.State.DisplayName);
        Assert.Contains("user", auth.State.Roles);
        Assert.True(states[0].Pending);
        Assert.False(states[^1].Pending);
        Assert.NotNull(storage.Get());
        Assert.Equal($"hello {auth.State.UserId}", (string)await Within(auth.Client.Request("hello", JValue.CreateNull())));

        var relaunch = Auth(storage);
        await Within(relaunch.Ready);
        Assert.Equal(AuthStatus.Authed, relaunch.State.Status);
        Assert.Equal(auth.State.UserId, relaunch.State.UserId);
    }

    [Fact]
    public async Task A_wrong_password_throws_and_stays_guest()
    {
        var email = Email();
        var first = Auth();
        await Within(first.SignUp(email, "secret123", "Bo"));
        var auth = Auth();
        await Within(auth.Ready);
        await Assert.ThrowsAsync<SuperLineError>(() => Within(auth.SignIn(email, "wrong-password")));
        Assert.Equal(AuthStatus.Guest, auth.State.Status);
        Assert.False(auth.State.Pending);
        await Within(auth.SignIn(email, "secret123"));
        Assert.Equal(first.State.UserId, auth.State.UserId);
    }

    [Fact]
    public async Task Sign_out_revokes_the_token()
    {
        var storage = new MemoryTokenStorage();
        var auth = Auth(storage);
        await Within(auth.SignUp(Email(), "secret123", "Cy"));
        var token = storage.Get();
        await Within(auth.SignOut());
        Assert.Equal(AuthStatus.Guest, auth.State.Status);
        Assert.Null(storage.Get());

        var stale = new MemoryTokenStorage();
        stale.Set(token);
        var again = Auth(stale);
        await Within(again.Ready);
        Assert.Equal(AuthStatus.Guest, again.State.Status);
        Assert.NotNull(again.State.Error);
    }

    [Fact]
    public async Task A_server_minted_assertion_connects_through_ResolveToken()
    {
        var owner = Auth();
        await Within(owner.SignUp(Email(), "secret123", "Di"));
        using var http = new HttpClient();
        async Task<string> Mint() => (string)JObject.Parse(await http.GetStringAsync($"{server.AuthHttp}/mint?userId={owner.State.UserId}"))["token"];

        var auth = Auth(resolve: Mint, tokenParam: "jwt");
        await Within(auth.Ready);
        Assert.Equal(AuthStatus.Authed, auth.State.Status);
        Assert.Equal(owner.State.UserId, auth.State.UserId);
        Assert.Equal($"hello {owner.State.UserId}", (string)await Within(auth.Client.Request("hello", JValue.CreateNull())));
    }

    [Fact]
    public async Task Reauthenticate_with_a_refused_token_keeps_the_live_session()
    {
        var token = "";
        var auth = Auth(resolve: () => Task.FromResult(token));
        await Within(auth.Ready);
        Assert.Equal(AuthStatus.Guest, auth.State.Status);

        var storage = new MemoryTokenStorage();
        var signedUp = Auth(storage);
        await Within(signedUp.SignUp(Email(), "secret123", "Ed"));
        token = storage.Get();
        var s = await Within(auth.Reauthenticate());
        Assert.Equal(AuthStatus.Authed, s.Status);
        var live = auth.Client;

        token = "not-a-token";
        s = await Within(auth.Reauthenticate());
        Assert.Equal(AuthStatus.Authed, s.Status);
        Assert.NotNull(s.Error);
        Assert.Same(live, auth.Client);
        Assert.True(live.IsConnected);

        token = null;
        s = await Within(auth.Reauthenticate());
        Assert.Equal(AuthStatus.Guest, s.Status);
        Assert.Null(s.Error);
    }

    [Fact]
    public async Task A_second_transition_in_flight_is_a_CONFLICT()
    {
        var gate = new TaskCompletionSource<string>();
        var auth = Auth(resolve: () => gate.Task);
        var e = await Assert.ThrowsAsync<SuperLineError>(() => auth.Reauthenticate());
        Assert.Equal(ErrorCodes.Conflict, e.Code);
        gate.SetResult(null);
        await Within(auth.Ready);
        Assert.False(auth.State.Pending);
    }

    public void Dispose()
    {
        lock (opened)
            foreach (var c in opened) c.Close();
    }
}
