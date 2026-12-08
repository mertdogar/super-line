# Connect a Unity game

`com.superline.client` is a C# client for Unity. It speaks the same wire as the TypeScript client, so a
Unity game joins the same server as your browser players: your server stays TypeScript and doesn't change.

It covers what a game needs:

- requests, events and topics on a plain `SuperLineClient`
- live [row collections](/collections/row-collections), read-only
- sign-in with [`@super-line/plugin-auth`](/how-to/plugin-auth)
- channels and messages of [`@super-line/plugin-chat`](/how-to/plugin-chat)
- [`@super-line/plugin-multiplayer`](/how-to/plugin-multiplayer) worlds, with prediction and interpolation
- the [lossy fast path](/how-to/multiplayer-fast-path) over the Cloudflare Realtime SFU

It does not cover row writes, CRDT documents, chat streaming and resources, or peer rooms. Call your own
requests for those.

::: warning Platforms
Desktop and mobile players use `System.Net.WebSockets` and `com.unity.webrtc`. Web players use the browser's own
`WebSocket` and `RTCPeerConnection` instead; see [Unity Web](#unity-web). Unity 6000.3 or newer.
:::

## Install

In **Window → Package Manager → + → Install package from git URL**, add:

```
https://github.com/mertdogar/super-line.git?path=unity/com.superline.client#unity-v0.4.2
```

Unity installs its two dependencies, `com.unity.nuget.newtonsoft-json` and `com.unity.webrtc`, with it.

The package has two assemblies:

| Assembly | What it holds |
| --- | --- |
| `SuperLine.Core` | The client, auth and multiplayer. No `UnityEngine`; it builds for `netstandard2.1`. |
| `SuperLine.Unity` | `PlayerPrefsTokenStorage`, the `CloudflareFastPath` provider, the `MainThread` helper and the Web player's browser bridge. |

## Connect

```csharp
using SuperLine;

var client = new SuperLineClient(new SuperLineClientOptions
{
    Transport = new WebSocketTransport("ws://localhost:8080/ws"),
    Role = "user",
    Params = new Dictionary<string, string> { ["token"] = token },
    KeepaliveMs = 30_000,
});

var profile = await client.Request<Profile>("getProfile", new { id = "u1" });
using var off = client.On<Chat>("chat", msg => Debug.Log(msg.Text));
var sub = client.Subscribe("scores", data => Debug.Log(data));
await sub.Ready;
```

- Requests and events are named by string, as in your contract. There are no generated types: write C# classes
  for the shapes you use.
- JSON goes through Newtonsoft with camel-case property names, so `Text` in C# is `text` on the wire. Pass your
  own `Json` serializer in the options to change that.
- A failed request throws `SuperLineError`. Its `Code` is the server's code (`ErrorCodes.Forbidden`, …).
- The client reconnects by itself (`Reconnect`, `ReconnectBaseMs`, `ReconnectMaxMs`) and resubscribes its topics.
- `client.Implement(name, handler)` answers a server→client request.
- `client.Disconnected` gives the close code and the close reason, so a game can tell two closes with the same
  code apart: `client.Disconnected += (code, reason) => …`. The reason is `""` when the server sent none.

### Request headers

In the Editor and in desktop and mobile players, the WebSocket upgrade can carry headers. They are read at every
connect, so a token you replace is used by the next reconnect:

```csharp
var transport = new WebSocketTransport("wss://example.com/ws");
transport.Headers["Authorization"] = "Bearer " + token;
```

A Web player sends none of them: a browser sets the headers of a WebSocket itself, and sends the page's cookies
to its own origin.

### Threads

The client captures `SynchronizationContext.Current` when you construct it. Construct it on the main thread (in
`Start`, say) and every event, handler and world callback runs on the main thread, where you can touch
GameObjects. A client built on a worker thread calls back on the thread pool.

## Read a collection

`Collection(name)` reads a row collection of your contract. A subscription gives the rows the server lets this
connection read, then every change as it commits:

```csharp
var users = client.Collection("users").Subscribe(new CollectionQuery
{
    Filter = Q.And(Q.Eq("team", "red"), Q.Gte("score", 10)),
    OrderBy = new[] { new OrderBy("score", descending: true) },
    Limit = 20,
});
users.Changed += change => Debug.Log($"{change.Type} {change.Id}");
await users.Ready;
foreach (JObject row in users.Rows) Debug.Log(row["name"]);
users.Close();
```

- The client has no contract, so name the collection's key field when it is not `id`:
  `client.Collection("userPresence", key: "userId")`.
- `Q` builds the same filters as the TypeScript client: `Eq`, `Neq`, `Lt`, `Lte`, `Gt`, `Gte`, `In`, `Like`,
  `ILike`, `Has`, `And`, `Or`, `Not`.
- `Rows` is ordered and trimmed as the query asks, and stays the same list until something changes. `Changed`
  runs once per row that entered, changed in or left `Rows`; `Updated` runs once after each group of them.
- `Ready` completes when the first snapshot is in `Rows`. It throws the server's refusal, `FORBIDDEN` for a
  collection this connection may not read.
- After a reconnect the subscription asks again and reports only what differs.
- `Collection(name).Query(query)` reads the rows once and leaves no subscription.
- Rows are read-only from Unity. Change them through your own requests.

## Sign in

`AuthClient` mirrors the TypeScript `authClient()`: every change of identity opens a new connection, and the old
one closes only once the new one is confirmed.

```csharp
using SuperLine.Unity;

var auth = new AuthClient(new AuthClientOptions
{
    AuthedRole = "user",
    Storage = new PlayerPrefsTokenStorage(),
    Connect = (role, ps) => new SuperLineClient(new SuperLineClientOptions
    {
        Transport = new WebSocketTransport(serverUrl),
        Role = role,
        Params = ps,
    }),
});

await auth.Ready;
if (auth.State.Status != AuthStatus.Authed)
    await auth.SignIn(email, password);

var client = auth.Client;
auth.Changed += state => Debug.Log($"{state.Status} {state.UserId}");
```

- `auth.Client` changes on every sign-in and sign-out. Read it again after one, and build anything that holds
  a client (a `MultiplayerClient`) again on the new one.
- `PlayerPrefsTokenStorage` keeps the access token between launches. Without `Storage` it lives in memory only.
- `SignUp(email, password, displayName)`, `SignOut()` and `Reauthenticate()` work as in the TypeScript client.
- When your backend vends tokens (after a platform login, say), set `ResolveToken` instead of `Storage`, and
  `TokenParam = "jwt"` for server-minted assertions.

## Chat

`ChatClient` is the client half of [`@super-line/plugin-chat`](/how-to/plugin-chat) for channels and messages:

```csharp
using SuperLine.Chat;

var chat = new ChatClient(auth.Client);
var channels = chat.Channels();
var messages = chat.Messages(channelId, limit: 50);
messages.Changed += () => Redraw(messages.Rows);     // oldest first
await chat.Send(channelId, "hello");

var page = await chat.History(channelId, limit: 50);  // the newest 50, read once
var older = await chat.History(channelId, page.NextCursor, 50);
chat.Close();
```

- A store's rows are `JObject`s shaped as the chat contract's rows (`id`, `channelId`, `authorId`, `content`,
  `createdAt`, …). `Ready` completes with the first snapshot; a store the server refuses stays empty.
- The stores open their subscriptions again whenever the user's channel memberships change, so a store opened
  before the user joined a channel fills once they are a member.
- The client asks the server's `whoami` request for the user's id. On a server without plugin-auth, pass it:
  `new ChatClient(client, new ChatClientOptions { UserId = id })`.
- Everything else in the chat contract (creating channels, joining, members, editing) is a plain request:
  `client.Request("joinChannel", new { channelId })`.
- After a sign-in or sign-out, `auth.Client` is a new client: make a new `ChatClient` on it.

## Join a world

A world's state and commands are your own C# classes. Subclass `WorldDefinition` to tell the client how to
predict and draw:

```csharp
using SuperLine.Multiplayer;

public sealed class ArenaWorld : WorldDefinition<ArenaState, Walk, Point>
{
    public override bool IsFast(Walk command) => true;

    public override void OnCommand(ArenaState state, Walk command, PlayerContext ctx)
    {
        if (!state.Players.TryGetValue(ctx.Player, out var me)) return;
        me.Ix = command.X;
        me.Iy = command.Y;
    }

    public override void Step(ArenaState state, TickContext ctx) { /* the world's onTick, in C# */ }

    public override bool TryEntity(ArenaState state, string id, out Point p) { /* the world's entity */ }

    public override Point Lerp(Point a, Point b, float t) =>
        new Point { X = a.X + (b.X - a.X) * t, Y = a.Y + (b.Y - a.Y) * t };
}
```

Each override mirrors a function of the server's `defineWorld`:

| C# | Server world |
| --- | --- |
| `OnCommand` | `onCommand` |
| `Step` | `predict ?? onTick` |
| `IsFast` | `fast` |
| `TryEntity` | `entity` |
| `Lerp` | `lerp` |

`OnCommand` and `Step` are **prediction rules**: a copy of the server's logic that lets your own player move
before the server confirms it. The server stays authoritative, so a rule that disagrees costs only a visible
correction. Leave `OnCommand` out and the client draws your player from frames, without prediction. Use
`JsonWorld` to read a world as raw JSON with no rules at all.

Then join and play:

```csharp
var mp = new MultiplayerClient<ArenaState, Walk, Point>(auth.Client, new ArenaWorld());
var world = await mp.Join("lobby");
world.Closed += (reason, detail) => Debug.Log($"left: {reason} {detail}");

void Update()
{
    var input = ReadInput();
    if (input != sent)
    {
        sent = input;
        _ = world.Send(new Walk { X = input.x, Y = input.y });
    }
    foreach (var id in world.State.Players.Keys)
        if (world.TryAt(id, out var p)) Place(id, p);
}
```

- `TryAt(id, out entity)` is what you draw each frame: your own seat predicted, everyone else interpolated. When a frame draws several entities, take `LocalClock.Now` once and pass it, `TryAt(id, now, out entity)` and `PredictedAt(now)`, so all of them are read as of one moment.
- `State` is the newest confirmed state, `Predicted` the state with your pending commands run ahead.
- `Send` returns a `CommandResult`: `Applied` with its `Tick`, `Handled` for a fast command a frame confirmed,
  or `Code`/`Reason` when it was refused. In a ticking world one command goes out per tick; a newer `Send`
  supersedes the queued one with `SUPERSEDED`.
- The events are `Frame`, `Message`, `Seat`, `Rejected` and `Closed`. Don't join again from `Closed` when the
  reason is `replaced` or `removed`.
- `Stats()` is cheap enough to read every frame, for a debug overlay.
- `Leave()` gives the seat up. `mp.Dispose()` stops following every world but leaves the seats, which the
  server holds for its grace period.

### Large states

The client keeps each frame's state as a tree that shares everything a patch left alone, so a patch frame
costs memory in proportion to what changed. Your state type is still built from the whole state for each
frame. For a large part your rules never change (a map, a level layout), give that member a converter that
takes it uncopied:

```csharp
sealed class Uncopied : JsonConverter
{
    public override bool CanConvert(Type type) => true;
    public override object ReadJson(JsonReader reader, Type type, object existing, JsonSerializer serializer) =>
        reader is StateReader state ? state.TakeToken() : JToken.Load(reader);
    public override void WriteJson(JsonWriter writer, object value, JsonSerializer serializer) =>
        ((JToken)value).WriteTo(writer);
}

sealed class State
{
    [JsonConverter(typeof(Uncopied))] public JToken Map;
    public Dictionary<string, Player> Players;
}
```

`TakeToken()` returns the same token for every frame in which that part did not change, so treat it as
read-only. To test such a converter, read your state the way the client does:

```csharp
var first = StateNode.From(JToken.Parse(json));
var next = first.Apply(JToken.Parse("{\"players\":{\"ann\":{\"x\":[5]}}}"));
Assert.AreSame(first.To<State>().Map, next.To<State>().Map);
```

Override `Clone` in your `WorldDefinition` as well: its default is a JSON round trip of the whole
state, run once per predicted command.

## Add the fast path

When the server runs a [fast path](/how-to/multiplayer-fast-path), give the client the Cloudflare provider:

```csharp
var mp = new MultiplayerClient<ArenaState, Walk, Point>(auth.Client, new ArenaWorld(), new MultiplayerClientOptions
{
    FastPath = new CloudflareFastPath(),
});
```

- `CloudflareFastPath` takes no SFU credentials: the server creates every session, as with the browser client.
- Pass `RTCIceServer[]` to its constructor to use your own STUN or TURN servers. On Web the constructor takes the
  browser's `RTCIceServer[]` as a JSON string instead.
- Frames and the commands `IsFast` marks travel on lossy WebRTC data channels. Everything else stays on the
  connection, and the world falls back to the connection by itself when the path fails.
- `Stats().FastPath` says whether the path is up right now.

Unity 6000.6 marks `com.unity.webrtc` as deprecated in the Package Manager. It still builds and runs there.

## Unity Web

The same code builds for the Web platform. Your game keeps constructing `WebSocketTransport` and
`CloudflareFastPath`; in a Web player they run on the browser's `WebSocket` and `RTCPeerConnection` through a
JavaScript plug-in that ships in the package. What differs:

- Unity Web has no threads, so `System.Threading` timers and the thread pool never run there. At startup the
  package gives every client a scheduler that checks its timers once per frame and runs its continuations on the
  main thread. Request timeouts, reconnects, keepalive and world clocks therefore move only while the player
  runs frames; a hidden browser tab, which stops frames, holds them until it is shown again.
- In your own code, `await` from the main thread as usual. `ConfigureAwait(false)`, `Task.Run`, `Task.Delay`
  and `ContinueWith` without a scheduler hang a Web player.
- `com.unity.webrtc` is still installed with the package, but it doesn't build for Web and the Web player
  doesn't use it.
- Browsers allow WebRTC, and so the fast path, only on a page served over HTTPS or from `localhost`. A page
  served over HTTPS must also reach the server over `wss://`.
- `PlayerPrefsTokenStorage` saves after every change, and on Web `PlayerPrefs` lives in the browser's
  IndexedDB, so a reload signs back in. Storage is per site: another origin, a private window or cleared site
  data starts signed out.

Web support has been run in headless Chromium on macOS, from `localhost`, against
`examples/game-arena-fast`: sign-up, a reload that signs back in, a join, commands over the connection, and the
fast path. Firefox, Safari, mobile browsers and a page served over HTTPS have not been tried yet.

## Try the sample

The package ships an **Arena** sample that plays [`examples/game-arena-fast`](https://github.com/mertdogar/super-line/tree/main/examples/game-arena-fast):

1. Start the server: `pnpm start` in `examples/game-arena-fast`.
2. Import **Arena** from the package's **Samples** tab in the Package Manager.
3. Add `ArenaGame` to an empty GameObject in an empty scene, and press Play.

Walk with WASD or the arrow keys. Open the browser client (`pnpm dev` there) to play against yourself.
