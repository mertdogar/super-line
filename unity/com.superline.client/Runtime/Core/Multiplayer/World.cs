using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace SuperLine.Multiplayer
{
    /// <summary>
    /// A command's outcome: <see cref="Applied"/> at <see cref="Tick"/>, rejected with <see cref="Code"/>, or for a fast command
    /// <see cref="Handled"/> (the fast path does not say whether it applied).
    /// </summary>
    public sealed class CommandResult
    {
        public bool Applied { get; set; }
        public bool Handled { get; set; }
        public long? Tick { get; set; }
        public string Code { get; set; }
        public string Reason { get; set; }
    }

    public sealed class WorldFrame<TState>
    {
        public long Tick { get; internal set; }
        public TState State { get; internal set; }
        /// <summary>
        /// The highest command seq the world handled, by seat: every seat's in a frame from the connection, only this
        /// seat's own in a frame that came over the fast path.
        /// </summary>
        public IReadOnlyDictionary<string, long> Acks { get; internal set; }
    }

    /// <summary>Plain numbers about a world handle, cheap enough to read every render frame. Durations are local milliseconds.</summary>
    public sealed class WorldStats
    {
        public double? RttMs;
        public double? ClockErrorMs;
        public double RenderDelayTicks;
        public double RenderDelayMs;
        public double? LatenessMs;
        public double JitterMs;
        public double PredictionLeadTicks;
        public double FramesPerSecond;
        public int FrameBytes;
        public double MsSinceFrame;
        public int PendingCommands;
        public int CommandsSent;
        public int CommandsApplied;
        public int CommandsHandled;
        public int CommandsRejected;
        public int CommandsSuperseded;
        public double? Correction;
        /// <summary>The server's numbers from the latest clock reply, when it runs with <c>stats: true</c>.</summary>
        public JToken Server;
        public bool FastPath;
        public int FastFramesLost;
        public int FastFallbacks;
        public int FastPacketsTrimmed;
        public int FastCommandsTooLarge;
    }

    /// <summary>A seat in one world: the server's state, this player's prediction, entities to draw, and commands to send.</summary>
    public sealed class World<TState, TCommand, TEntity> : ITickSource
    {
        const int Held = 64;
        const int PacketCommands = 32;
        const int MaxBefore = 64;
        const int OpenTimeoutMs = 10_000;

        sealed class Queued
        {
            public TCommand Command;
            public TaskCompletionSource<CommandResult> Done;
        }

        sealed class FastCommand
        {
            public long Seq;
            public TCommand Command;
            public TaskCompletionSource<CommandResult> Done;
        }

        sealed class Link : IFastPathHooks
        {
            public int Id;
            public IFastPathLink Path;
            public bool Up;
            public World<TState, TCommand, TEntity> Owner;
            void IFastPathHooks.Up() => Owner.LinkUp(this);
            void IFastPathHooks.Message(byte[] data) => Owner.LinkMessage(this, data);
            void IFastPathHooks.Down() => Owner.LinkDown(this);
        }

        readonly MultiplayerClient<TState, TCommand, TEntity> owner;
        readonly SuperLineClient client;
        readonly WorldDefinition<TState, TCommand, TEntity> def;
        readonly JsonSerializer json;
        readonly object gate;
        readonly ServerClock clock = new ServerClock();
        readonly Predictor<TState, TCommand, TEntity> predictor;
        readonly BufferedInterpolator<TState, TCommand, TEntity> buffer;
        readonly Glide<TEntity> glide;
        readonly IFastPathClient fastPath;
        readonly int clockEveryMs;

        JObject joined;
        JObject latest;
        StateNode state;
        TState latestTyped;
        bool latestTypedSet;
        string closedReason;
        Queued queued;
        IDisposable flushTimer;
        IDisposable pingTimer;
        bool pinging;
        int sent, applied, handled, rejected, superseded;
        JToken server;
        double? correction;
        TState correctFrom;
        bool hasCorrectFrom;
        double frameAt;
        JObject wire;
        JObject sized;
        int frameBytes;
        int syncing;
        double rateSince;
        int rateFrames;
        double ratePerSecond;
        Link link;
        IDisposable linkTimer;
        IDisposable retryTimer;
        int retries;
        bool unsupported;
        bool fastMode;
        double fastAt;
        long? fastSeen;
        readonly List<FastCommand> fastSent = new List<FastCommand>();
        readonly HashSet<long> viaConn = new HashSet<long>();
        readonly Dictionary<long, StateNode> held = new Dictionary<long, StateNode>();
        readonly Queue<long> heldOrder = new Queue<long>();
        int fastLost, fastFallbacks, fastTrimmed, fastTooLarge;
        object glidedFrom;

        public event Action<WorldFrame<TState>> Frame;
        public event Action<JToken> Message;
        public event Action<string, string> Seat;
        public event Action<long, string, string> Rejected;
        /// <summary>The handle closed: the server's reason (deleted, replaced, lost, removed), "left" or "disconnected", and a detail.</summary>
        public event Action<string, string> Closed;

        internal World(MultiplayerClient<TState, TCommand, TEntity> owner, string id, JObject first)
        {
            this.owner = owner;
            client = owner.Client;
            def = owner.Definition;
            json = client.Json;
            gate = owner.Gate;
            fastPath = owner.FastPath;
            clockEveryMs = owner.ClockEveryMs;
            Id = id;
            joined = first;
            latest = wire = (JObject)first["frame"];
            frameAt = rateSince = LocalClock.Now;
            predictor = new Predictor<TState, TCommand, TEntity>(def, new SendClock(this), json);
            buffer = new BufferedInterpolator<TState, TCommand, TEntity>(def, this);
            glide = new Glide<TEntity>((a, b, t) => def.HasLerp ? def.Lerp(a, b, t) : b, 1000 / (TickRate > 0 ? TickRate : 1));
            Adopt(first);
            if (TickRate > 0) Ping();
            OpenFast();
        }

        public string Id { get; }
        public string SeatId => (string)joined["seat"];
        public double TickRate => (double?)joined["tickRate"] ?? 0;
        public double SendRate => (double?)joined["sendRate"] ?? 0;
        public int MaxPlayers => (int?)joined["maxPlayers"] ?? 0;

        public long Tick
        {
            get
            {
                lock (gate) return (long)latest["tick"];
            }
        }

        /// <summary>The latest server state. Read-only: it is shared with the interpolation buffer.</summary>
        public TState State
        {
            get
            {
                lock (gate) return Typed();
            }
        }

        /// <summary>The latest state with this player's unconfirmed commands re-applied by the prediction rules. Read-only.</summary>
        public TState Predicted => PredictedAt(LocalClock.Now);

        /// <summary>
        /// <see cref="Predicted"/> as of <paramref name="now"/>, a <see cref="LocalClock"/> time. Read the clock once per drawn
        /// frame and pass it to every read of that frame, so all of it is drawn for one moment however long each read takes.
        /// </summary>
        public TState PredictedAt(double now)
        {
            lock (gate) return predictor.Predicted(now);
        }

        /// <summary>Set once the handle closed; a closed handle stays closed.</summary>
        public string ClosedReason
        {
            get
            {
                lock (gate) return closedReason;
            }
        }

        /// <summary>The estimated fractional tick the server is on now; null until a clock reading arrives.</summary>
        public double? ServerTick(double now)
        {
            lock (gate) return clock.Tick(now);
        }

        public double? ServerTickNow => ServerTick(LocalClock.Now);

        /// <summary>
        /// The entity to draw for <paramref name="id"/> now. Your own seat's comes from the prediction, a tick behind it;
        /// everyone else's is drawn a little in the past. False without <c>TryEntity</c> or when the state lacks it.
        /// </summary>
        public bool TryAt(string id, out TEntity entity) => TryAt(id, LocalClock.Now, out entity);

        /// <summary><see cref="TryAt(string, out TEntity)"/> as of <paramref name="now"/>, a <see cref="LocalClock"/> time, as <see cref="PredictedAt"/>.</summary>
        public bool TryAt(string id, double now, out TEntity entity)
        {
            lock (gate)
            {
                if (id != SeatId || !def.HasLerp || !def.HasCommand || !(TickRate > 0)) return buffer.TryAt(id, now, out entity);
                var state = predictor.Predicted(now);
                if (!def.TryEntity(state, id, out var own))
                {
                    entity = default;
                    return false;
                }
                var clock = SendTick(now);
                entity = clock == null ? own : glide.At(own, !ReferenceEquals(state, glidedFrom), clock.Value, now);
                glidedFrom = state;
                return true;
            }
        }

        // ---- clock sources ----

        double? ITickSource.ServerTick(double now) => clock.Tick(now);

        /// <summary>The predictor reads the clock half a tick on: commands leave on tick boundaries, so they land between ticks.</summary>
        sealed class SendClock : IPredictSource
        {
            readonly World<TState, TCommand, TEntity> w;
            public SendClock(World<TState, TCommand, TEntity> w) => this.w = w;
            public string Seat => w.SeatId;
            public double TickRate => w.TickRate;
            public double SendRate => w.SendRate;
            public long Tick => (long)w.latest["tick"];
            public StateNode State => w.state;
            public double? ServerTick(double now) => w.SendTick(now);
        }

        double? SendTick(double now)
        {
            var t = clock.Tick(now);
            return t == null || !(TickRate > 0) ? t : t + 0.5;
        }

        TState Typed()
        {
            if (!latestTypedSet)
            {
                latestTyped = state.To<TState>(json);
                latestTypedSet = true;
            }
            return latestTyped;
        }

        // ---- commands ----

        /// <summary>
        /// Send a command. In a ticking world at most one goes out per tick: a newer Send before the next tick resolves the
        /// queued one as not applied with code SUPERSEDED. Fails NOT_SEATED on a closed handle, DISCONNECTED while offline.
        /// </summary>
        public Task<CommandResult> Send(TCommand command)
        {
            lock (gate)
            {
                if (closedReason != null || !(TickRate > 0)) return Dispatch(command);
                var done = new TaskCompletionSource<CommandResult>(TaskCreationOptions.RunContinuationsAsynchronously);
                if (queued != null)
                {
                    superseded++;
                    queued.Done.TrySetResult(new CommandResult { Applied = false, Code = "SUPERSEDED" });
                }
                queued = new Queued { Command = command, Done = done };
                flushTimer ??= After(UntilNextTick(), Flush);
                return done.Task;
            }
        }

        void Flush()
        {
            flushTimer?.Dispose();
            flushTimer = null;
            var q = queued;
            queued = null;
            if (q == null) return;
            Dispatch(q.Command).ContinueWith(t =>
            {
                if (t.IsFaulted) q.Done.TrySetException(t.Exception.InnerException);
                else q.Done.TrySetResult(t.Result);
            }, client.Scheduler.Tasks);
        }

        double UntilNextTick()
        {
            var msPerTick = 1000 / TickRate;
            var t = SendTick(LocalClock.Now);
            return t == null ? msPerTick : Math.Ceiling((Math.Floor(t.Value) + 1 - t.Value) * msPerTick);
        }

        Task<CommandResult> Dispatch(TCommand command)
        {
            if (closedReason != null) return Task.FromException<CommandResult>(new SuperLineError("NOT_SEATED", $"Not seated in world '{Id}'"));
            if (!client.IsConnected) return Task.FromException<CommandResult>(new SuperLineError(ErrorCodes.Disconnected, "Not connected"));
            var seq = owner.NextSeq();
            predictor.Sent(seq, command, LocalClock.Now);
            sent++;
            if (fastMode && link != null && link.Up && fastSent.Count < MaxBefore && def.IsFast(command))
            {
                if (Fits(seq, command))
                {
                    var done = new TaskCompletionSource<CommandResult>(TaskCreationOptions.RunContinuationsAsynchronously);
                    fastSent.Add(new FastCommand { Seq = seq, Command = command, Done = done });
                    SendPacket();
                    return done.Task;
                }
                fastTooLarge++;
            }
            viaConn.Add(seq);
            var input = new JObject { ["world"] = Id, ["seq"] = seq, ["command"] = client.ToToken(command) };
            var before = fastSent.Take(MaxBefore).Select(c => (JToken)new JArray(c.Seq, client.ToToken(c.Command))).ToList();
            if (before.Count > 0) input["before"] = new JArray(before);
            return client.Request("mpCommand", input).ContinueWith(t =>
            {
                lock (gate)
                {
                    viaConn.Remove(seq);
                    if (t.IsFaulted)
                    {
                        predictor.Settle(seq);
                        throw t.Exception.InnerException;
                    }
                    var r = t.Result;
                    var result = new CommandResult { Applied = (bool?)r["applied"] ?? false, Tick = (long?)r["tick"], Code = (string)r["code"], Reason = (string)r["reason"] };
                    if (result.Applied)
                    {
                        applied++;
                        predictor.Applied(seq, result.Tick ?? 0);
                    }
                    else
                    {
                        rejected++;
                        predictor.Settle(seq);
                        Emit(() => Rejected?.Invoke(seq, result.Code, result.Reason));
                    }
                    return result;
                }
            }, client.Scheduler.Tasks);
        }

        // ---- fast path ----

        bool Fits(long seq, TCommand command)
        {
            var max = link?.Path?.MaxBytes;
            if (max == null) return true;
            const long most = 9007199254740991;
            return FastPacket.Encode((string)latest["epoch"], most, most, new[] { (seq, client.ToToken(command)) }, null)?.data.Length <= max;
        }

        void SendPacket()
        {
            var path = link?.Path;
            var epoch = (string)latest["epoch"];
            if (link == null || !link.Up || path == null || epoch == null) return;
            var limit = viaConn.Count > 0 ? viaConn.Min() : long.MaxValue;
            var commands = new List<(long, JToken)>();
            foreach (var c in fastSent)
            {
                if (c.Seq > limit || commands.Count == PacketCommands) break;
                commands.Add((c.Seq, client.ToToken(c.Command)));
            }
            var n = (long?)latest["n"];
            long? ack = n != null && held.ContainsKey(n.Value) ? n : null;
            var packet = FastPacket.Encode(epoch, ack, fastSeen, commands, path.MaxBytes);
            if (packet == null) return;
            if (packet.Value.commands < commands.Count) fastTrimmed++;
            path.Send(packet.Value.data);
        }

        void Pulse()
        {
            linkTimer?.Dispose();
            linkTimer = After(1000 / SendRate, Pulse);
            if (LocalClock.Now - frameAt > Math.Max(2_000, 3_000 / SendRate))
            {
                DropLink(true);
                return;
            }
            SendPacket();
        }

        void GiveUp()
        {
            foreach (var c in fastSent)
            {
                predictor.Settle(c.Seq);
                c.Done.TrySetResult(new CommandResult { Applied = false, Code = "UNCONFIRMED" });
            }
            fastSent.Clear();
        }

        void LeaveFast()
        {
            if (!fastMode) return;
            fastMode = false;
            fastFallbacks++;
            GiveUp();
        }

        void DropLink(bool retry)
        {
            var l = link;
            if (l == null) return;
            link = null;
            fastSeen = null;
            linkTimer?.Dispose();
            linkTimer = null;
            try
            {
                l.Path?.Close();
            }
            catch
            {
            }
            LeaveFast();
            if (retry && closedReason == null && !unsupported)
                retryTimer = After(Math.Min(30_000, 1_000 * Math.Pow(2, retries++)), OpenFast);
        }

        void OpenFast()
        {
            retryTimer?.Dispose();
            retryTimer = null;
            if (fastPath == null || closedReason != null || unsupported || link != null || !(TickRate > 0) || !client.IsConnected) return;
            var l = new Link { Id = owner.NextLink(), Owner = this };
            link = l;
            linkTimer = After(OpenTimeoutMs, () => DropLink(true));
            Task<JToken> Signal(JToken payload) =>
                client.Request("mpFast", new JObject { ["world"] = Id, ["link"] = l.Id, ["signal"] = payload }).ContinueWith(t =>
                {
                    if (t.IsFaulted)
                    {
                        if (t.Exception.InnerException is SuperLineError e && e.Code == "NO_FAST_PATH")
                            lock (gate) unsupported = true;
                        throw t.Exception.InnerException;
                    }
                    return t.Result;
                }, client.Scheduler.Tasks);
            IFastPathLink path;
            try
            {
                path = fastPath.Open(Signal, l);
            }
            catch
            {
                DropLink(true);
                return;
            }
            if (link == l) l.Path = path;
            else path.Close();
        }

        void LinkUp(Link l)
        {
            lock (gate)
            {
                if (link != l || l.Up) return;
                l.Up = true;
                linkTimer?.Dispose();
                linkTimer = null;
                Pulse();
            }
        }

        void LinkMessage(Link l, byte[] data)
        {
            lock (gate)
                if (link == l) FastFrame(data);
        }

        void LinkDown(Link l)
        {
            lock (gate)
                if (link == l) DropLink(true);
        }

        void FastFrame(byte[] data)
        {
            if (closedReason != null || syncing > 0) return;
            var r = FastPacket.DecodeFrame(data);
            if (r == null) return;
            var n = (long)r["n"];
            fastSeen = Math.Max(fastSeen ?? 0, n);
            var latestN = (long?)latest["n"];
            if (latestN != null && n <= latestN) return;
            StateNode next;
            if (r["patch"] != null)
            {
                if (!held.TryGetValue((long)r["base"], out var from)) return;
                next = from.Apply(r["patch"]);
            }
            else next = StateNode.From(r["state"]);
            if (fastMode && latestN != null) fastLost += (int)(n - latestN.Value - 1);
            fastMode = true;
            fastAt = LocalClock.Now;
            retries = 0;
            var f = new JObject { ["world"] = Id };
            foreach (var p in r.Properties())
                if (p.Name != "base" && p.Name != "patch" && p.Name != "state") f[p.Name] = p.Value;
            wire = sized = f;
            frameBytes = data.Length;
            Accept(f, next);
        }

        // ---- frames ----

        void Hold(JObject f)
        {
            var n = (long?)f["n"];
            if (fastPath == null || n == null) return;
            if (!held.ContainsKey(n.Value)) heldOrder.Enqueue(n.Value);
            held[n.Value] = state;
            while (held.Count > Held && heldOrder.Count > 0) held.Remove(heldOrder.Dequeue());
        }

        void Adopt(JObject j)
        {
            var now = LocalClock.Now;
            joined = j;
            var frame = (JObject)j["frame"];
            latest = wire = frame;
            state = StateNode.From(frame["state"]);
            latestTypedSet = false;
            owner.AtLeastSeq((long?)frame["acks"]?[SeatId] ?? 0);
            clock.Reading((double)frame["tick"], TickRate, (double?)frame["ms"], (string)frame["epoch"], now);
            buffer.Update(Typed(), (double)frame["tick"], now);
            Hold(frame);
        }

        void Accept(JObject f, StateNode next)
        {
            var now = LocalClock.Now;
            var made = predictor.LastMade;
            hasCorrectFrom = def.HasEntity && def.HasCommand && TickRate > 0 && made != null && ReferenceEquals(made.Base, state);
            if (hasCorrectFrom) correctFrom = made.State;
            if ((string)f["epoch"] != (string)latest["epoch"])
            {
                held.Clear();
                heldOrder.Clear();
            }
            latest = f;
            state = next;
            latestTypedSet = false;
            Hold(f);
            if ((string)f["epoch"] != clock.Epoch) clock.Reading((double)f["tick"], TickRate, (double?)f["ms"], (string)f["epoch"], now);
            var acked = (long?)f["acks"]?[SeatId];
            if (acked != null && fastSent.Count > 0)
            {
                var tick = (long)f["tick"] - Math.Max(1, (long)Math.Round((TickRate / SendRate + 1) / 2, MidpointRounding.AwayFromZero));
                while (fastSent.Count > 0 && fastSent[0].Seq <= acked)
                {
                    var c = fastSent[0];
                    fastSent.RemoveAt(0);
                    predictor.Applied(c.Seq, tick);
                    handled++;
                    c.Done.TrySetResult(new CommandResult { Handled = true, Tick = tick });
                }
            }
            predictor.Shown(acked);
            var typed = Typed();
            buffer.Update(typed, (double)f["tick"], now);
            frameAt = now;
            rateFrames++;
            if (now - rateSince >= 1000)
            {
                ratePerSecond = rateFrames * 1000 / (now - rateSince);
                rateSince = now;
                rateFrames = 0;
            }
            EmitFrame(f, typed);
        }

        void EmitFrame(JObject f, TState typed)
        {
            var frame = new WorldFrame<TState>
            {
                Tick = (long)f["tick"],
                State = typed,
                Acks = f["acks"]?.ToObject<Dictionary<string, long>>() ?? new Dictionary<string, long>(),
            };
            Emit(() => Frame?.Invoke(frame));
        }

        /// <summary>A state or patch frame from the connection.</summary>
        internal void OnFrame(JObject received)
        {
            if (closedReason != null) return;
            JObject f;
            StateNode next;
            var n = (long?)received["n"];
            var latestN = (long?)latest["n"];
            if (received["patch"] != null)
            {
                if (syncing > 0 || n <= (latestN ?? -1)) return;
                if (n != (latestN ?? 0) + 1 || latestN == null)
                {
                    Sync();
                    return;
                }
                f = new JObject();
                foreach (var p in received.Properties())
                    if (p.Name != "patch") f[p.Name] = p.Value;
                next = state.Apply(received["patch"]);
            }
            else if (fastPath != null && n != null && (string)received["epoch"] == (string)latest["epoch"] && n <= (latestN ?? -1)) return;
            else
            {
                f = received;
                next = StateNode.From(received["state"]);
            }
            wire = received;
            Accept(f, next);
            if (LocalClock.Now - fastAt > 3_000 / SendRate) LeaveFast();
        }

        internal void OnMessage(JToken message) => Emit(() => Message?.Invoke(message));
        internal void OnSeat(string player, string change) => Emit(() => Seat?.Invoke(player, change));

        void Sync()
        {
            syncing++;
            client.Request("mpJoin", new JObject { ["world"] = Id }).ContinueWith(t =>
            {
                lock (gate)
                {
                    syncing--;
                    if (t.IsFaulted)
                    {
                        if (t.Exception.InnerException is SuperLineError e && e.Code == ErrorCodes.Disconnected) return;
                        Close("disconnected", null);
                        return;
                    }
                    if (closedReason != null) return;
                    Adopt((JObject)t.Result);
                    EmitFrame(latest, Typed());
                    OpenFast();
                }
            }, client.Scheduler.Tasks);
        }

        internal void Rejoin()
        {
            if (closedReason != null) return;
            clock.Reset();
            if (pingTimer == null && TickRate > 0) Ping();
            predictor.Reconnected();
            DropLink(false);
            retryTimer?.Dispose();
            retryTimer = null;
            retries = 0;
            held.Clear();
            heldOrder.Clear();
            Sync();
        }

        void Ping()
        {
            pingTimer?.Dispose();
            pingTimer = client.IsConnected ? After(clockEveryMs, Ping) : null;
            if (pinging || !client.IsConnected) return;
            pinging = true;
            var sentAt = LocalClock.Now;
            client.Request("mpClock", new JObject { ["world"] = Id }).ContinueWith(t =>
            {
                lock (gate)
                {
                    pinging = false;
                    if (t.IsFaulted)
                    {
                        if (t.Exception.InnerException is SuperLineError e && e.Code == ErrorCodes.Disconnected) clock.Reset();
                        return;
                    }
                    if (closedReason != null) return;
                    var now = LocalClock.Now;
                    var r = t.Result;
                    clock.RoundTrip(now - sentAt, now);
                    clock.Reading((double)r["tick"], TickRate, (double?)r["ms"], (string)r["epoch"], now);
                    server = r["stats"];
                }
            }, client.Scheduler.Tasks);
        }

        // ---- stats, leave, close ----

        public WorldStats Stats()
        {
            lock (gate)
            {
                var now = LocalClock.Now;
                if (sized != wire)
                {
                    sized = wire;
                    frameBytes = Encoding.UTF8.GetByteCount(new JObject { ["t"] = "evt", ["e"] = "mp.state", ["d"] = wire }.ToString(Formatting.None));
                }
                if (hasCorrectFrom)
                {
                    var after = predictor.Predicted(now);
                    correction = def.TryEntity(correctFrom, SeatId, out var a) && def.TryEntity(after, SeatId, out var b) ? Distance(a, b) : null;
                    hasCorrectFrom = false;
                    correctFrom = default;
                }
                var elapsed = now - rateSince;
                var msPerTick = TickRate > 0 ? 1000 / TickRate : 0;
                var ticking = msPerTick > 0;
                return new WorldStats
                {
                    RttMs = clock.Rtt,
                    ClockErrorMs = clock.Error,
                    RenderDelayTicks = ticking ? buffer.Delay : 0,
                    RenderDelayMs = ticking ? buffer.Delay * msPerTick : 0,
                    LatenessMs = buffer.Lateness * msPerTick,
                    JitterMs = buffer.Jitter * msPerTick,
                    PredictionLeadTicks = ticking ? predictor.Lead : 0,
                    FramesPerSecond = elapsed >= 2000 ? rateFrames * 1000 / elapsed : ratePerSecond,
                    FrameBytes = frameBytes,
                    MsSinceFrame = now - frameAt,
                    PendingCommands = predictor.PendingCount,
                    CommandsSent = sent,
                    CommandsApplied = applied,
                    CommandsHandled = handled,
                    CommandsRejected = rejected,
                    CommandsSuperseded = superseded,
                    Correction = correction,
                    Server = server,
                    FastPath = fastMode,
                    FastFramesLost = fastLost,
                    FastFallbacks = fastFallbacks,
                    FastPacketsTrimmed = fastTrimmed,
                    FastCommandsTooLarge = fastTooLarge,
                };
            }
        }

        double? Distance(TEntity a, TEntity b)
        {
            var x = client.ToToken(a);
            var y = client.ToToken(b);
            if (x.Type is JTokenType.Integer or JTokenType.Float && y.Type is JTokenType.Integer or JTokenType.Float)
                return Math.Abs((double)x - (double)y);
            if (!(x is JObject xo) || !(y is JObject yo)) return null;
            double sum = 0;
            var found = false;
            foreach (var p in xo.Properties())
            {
                var q = yo[p.Name];
                if (!(p.Value.Type is JTokenType.Integer or JTokenType.Float) || q == null || !(q.Type is JTokenType.Integer or JTokenType.Float)) continue;
                found = true;
                sum += Math.Pow((double)p.Value - (double)q, 2);
            }
            return found ? Math.Sqrt(sum) : (double?)null;
        }

        public async Task Leave()
        {
            lock (gate)
            {
                if (closedReason != null) return;
                Close("left", null);
            }
            try
            {
                await client.Request("mpLeave", new JObject { ["world"] = Id }).Resume(client.Scheduler);
            }
            catch (SuperLineError e) when (e.Code == "NOT_SEATED" || e.Code == ErrorCodes.Disconnected)
            {
            }
        }

        internal void Close(string reason, string detail)
        {
            if (closedReason != null) return;
            closedReason = reason;
            owner.Forget(Id);
            flushTimer?.Dispose();
            pingTimer?.Dispose();
            flushTimer = pingTimer = null;
            DropLink(false);
            retryTimer?.Dispose();
            retryTimer = null;
            var q = queued;
            queued = null;
            q?.Done.TrySetException(new SuperLineError("NOT_SEATED", $"Not seated in world '{Id}'"));
            predictor.Clear();
            buffer.Clear();
            glide.Clear();
            Emit(() => Closed?.Invoke(reason, detail));
        }

        void Emit(Action a) => client.Post(a);

        IDisposable After(double ms, Action a) => client.Scheduler.After(ms, () =>
        {
            lock (gate) a();
        });
    }
}
