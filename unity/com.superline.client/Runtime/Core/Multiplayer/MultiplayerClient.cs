using System;
using System.Collections.Generic;
using System.Threading.Tasks;
using Newtonsoft.Json.Linq;

namespace SuperLine.Multiplayer
{
    public sealed class MultiplayerClientOptions
    {
        /// <summary>How often a ticking world asks the server for its clock. Default 5000.</summary>
        public int ClockEveryMs = 5_000;
        /// <summary>The client half of a fast-path provider; null keeps everything on the connection.</summary>
        public IFastPathClient FastPath;
    }

    /// <summary>Joins worlds of one game over a connected <see cref="SuperLineClient"/> whose server mounts plugin-multiplayer.</summary>
    public sealed class MultiplayerClient<TState, TCommand, TEntity> : IDisposable
    {
        readonly Dictionary<string, World<TState, TCommand, TEntity>> worlds = new Dictionary<string, World<TState, TCommand, TEntity>>();
        readonly Dictionary<string, Task<World<TState, TCommand, TEntity>>> joining = new Dictionary<string, Task<World<TState, TCommand, TEntity>>>();
        readonly List<IDisposable> offs = new List<IDisposable>();
        long nextSeq;
        int nextLink;
        bool detached;

        internal readonly object Gate = new object();
        internal SuperLineClient Client { get; }
        internal WorldDefinition<TState, TCommand, TEntity> Definition { get; }
        internal IFastPathClient FastPath { get; }
        internal int ClockEveryMs { get; }

        public MultiplayerClient(SuperLineClient client, WorldDefinition<TState, TCommand, TEntity> world, MultiplayerClientOptions opts = null)
        {
            opts ??= new MultiplayerClientOptions();
            Client = client;
            Definition = world;
            FastPath = opts.FastPath;
            ClockEveryMs = opts.ClockEveryMs;
            offs.Add(client.On("mp.state", f => Find(f)?.OnFrame((JObject)f)));
            offs.Add(client.On("mp.message", e => Find(e)?.OnMessage(e["message"])));
            offs.Add(client.On("mp.seat", e => Find(e)?.OnSeat((string)e["player"], (string)e["change"])));
            offs.Add(client.On("mp.closed", e => Find(e)?.Close((string)e["reason"], (string)e["detail"])));
            client.Reconnected += Rejoin;
        }

        World<TState, TCommand, TEntity> Find(JToken e)
        {
            lock (Gate) return worlds.TryGetValue((string)e["world"], out var w) ? w : null;
        }

        void Rejoin()
        {
            lock (Gate)
                foreach (var w in new List<World<TState, TCommand, TEntity>>(worlds.Values))
                    w.Rejoin();
        }

        /// <summary>Take a seat in <paramref name="world"/>. Joining a world already joined returns the same handle.</summary>
        public Task<World<TState, TCommand, TEntity>> Join(string world)
        {
            lock (Gate)
            {
                if (detached) return Task.FromException<World<TState, TCommand, TEntity>>(new SuperLineError(ErrorCodes.Disconnected, "Multiplayer client closed"));
                if (worlds.TryGetValue(world, out var held)) return Task.FromResult(held);
                if (joining.TryGetValue(world, out var inFlight)) return inFlight;
                var p = JoinNow(world);
                if (!p.IsCompleted) joining[world] = p;
                return p;
            }
        }

        async Task<World<TState, TCommand, TEntity>> JoinNow(string world)
        {
            try
            {
                var j = (JObject)await Client.Request("mpJoin", new JObject { ["world"] = world }).Resume(Client.Scheduler);
                lock (Gate)
                {
                    if (detached)
                    {
                        _ = Client.Request("mpLeave", new JObject { ["world"] = world }).ContinueWith(_ => { }, Client.Scheduler.Tasks);
                        throw new SuperLineError(ErrorCodes.Disconnected, "Multiplayer client closed");
                    }
                    var w = new World<TState, TCommand, TEntity>(this, world, j);
                    worlds[world] = w;
                    return w;
                }
            }
            finally
            {
                lock (Gate) joining.Remove(world);
            }
        }

        internal long NextSeq() => ++nextSeq;
        internal void AtLeastSeq(long seq) => nextSeq = Math.Max(nextSeq, seq);
        internal int NextLink() => ++nextLink;
        internal void Forget(string world) => worlds.Remove(world);

        /// <summary>Stop following every world. Seats are not left: the server holds them for its grace period.</summary>
        public void Close()
        {
            lock (Gate)
            {
                if (detached) return;
                detached = true;
                foreach (var off in offs) off.Dispose();
                offs.Clear();
                Client.Reconnected -= Rejoin;
                foreach (var w in new List<World<TState, TCommand, TEntity>>(worlds.Values)) w.Close("disconnected", null);
            }
        }

        public void Dispose() => Close();
    }
}
