// Ported from Tickflare (https://github.com/Giamme/tickflare), src/client/predict.ts, by way of
// @super-line/plugin-multiplayer's src/client/predict.ts. MIT License, Copyright (c) 2026 Giamme; see THIRD_PARTY_NOTICES.md.
using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace SuperLine.Multiplayer
{
    /// <summary>What a predictor reads the world from.</summary>
    internal interface IPredictSource
    {
        string Seat { get; }
        double TickRate { get; }
        double SendRate { get; }
        long Tick { get; }
        /// <summary>The latest server state; its identity says whether it changed.</summary>
        StateNode State { get; }
        double? ServerTick(double now);
    }

    /// <summary>
    /// The latest server state with this player's unconfirmed commands re-applied through the prediction rules, and in a world
    /// that ticks, <c>Step</c> run forward to the tick a command sent now would first show at.
    /// </summary>
    internal sealed class Predictor<TState, TCommand, TEntity>
    {
        sealed class Pending
        {
            public long Seq;
            public TCommand Command;
            public long SentAt;
            public int Link;
            public long? At;
        }

        internal sealed class Made
        {
            public StateNode Base;
            public int Version;
            public long From;
            public long To;
            public TState State;
        }

        const int LeadsKept = 7;
        readonly WorldDefinition<TState, TCommand, TEntity> world;
        readonly IPredictSource source;
        readonly JsonSerializer json;
        List<Pending> pending = new List<Pending>();
        int version;
        int link;
        readonly List<double> leads = new List<double>();

        public Predictor(WorldDefinition<TState, TCommand, TEntity> world, IPredictSource source, JsonSerializer json)
        {
            this.world = world;
            this.source = source;
            this.json = json;
        }

        public double Lead { get; private set; } = 1;
        public int PendingCount => pending.Count;
        public IReadOnlyList<long> PendingSeqs => pending.Select(p => p.Seq).ToList();
        public Made LastMade { get; private set; }

        public void Sent(long seq, TCommand command, double now)
        {
            var clock = source.ServerTick(now);
            var sentAt = Math.Max(source.Tick, clock == null ? source.Tick : (long)Math.Floor(clock.Value));
            pending.Add(new Pending { Seq = seq, Command = command, SentAt = sentAt, Link = link });
            version++;
        }

        public void Applied(long seq, long tick)
        {
            var p = pending.Find(q => q.Seq == seq);
            if (p == null) return;
            p.At = tick + 1;
            if (source.TickRate > 0 && p.Link == link) Learn(p.At.Value - p.SentAt, source.TickRate);
            version++;
        }

        public void Settle(long seq)
        {
            var at = pending.FindIndex(p => p.Seq == seq);
            if (at < 0) return;
            pending.RemoveAt(at);
            version++;
        }

        public void Shown(long? acked)
        {
            if (acked == null) return;
            var kept = pending.Where(p => p.Seq > acked.Value).ToList();
            if (kept.Count == pending.Count) return;
            pending = kept;
            version++;
        }

        public void Reconnected() => link++;

        public void Clear()
        {
            pending = new List<Pending>();
            version++;
        }

        /// <summary>The predicted state at <paramref name="now"/>; the same object until a frame, a command or the tick changes it.</summary>
        public TState Predicted(double now)
        {
            var tick = source.Tick;
            var tickRate = source.TickRate;
            var sendRate = source.SendRate;
            var baseState = source.State;
            var clock = tickRate > 0 ? source.ServerTick(now) : null;
            var from = tick;
            var to = tick;
            if (clock != null)
            {
                var at = (long)Math.Floor(clock.Value);
                var perSend = sendRate > 0 && sendRate < tickRate ? (long)Math.Ceiling(tickRate / sendRate) : 1;
                from = Math.Max(tick, at - Math.Max(perSend + 2, (long)Math.Ceiling(tickRate / 4)));
                to = Math.Max(from, at + (long)Lead);
            }
            var made = LastMade;
            if (made != null && ReferenceEquals(made.Base, baseState) && made.Version == version && made.From == from && made.To == to)
                return made.State;

            var seat = source.Seat;
            var state = baseState.To<TState>(json);
            var next = 0;
            void ApplyDue(double before, long at)
            {
                while (next < pending.Count && (pending[next].At ?? pending[next].SentAt + (long)Lead) <= before)
                {
                    if (world.HasCommand)
                    {
                        var copy = world.Clone(state, json);
                        try
                        {
                            world.OnCommand(copy, pending[next].Command, new PlayerContext { Player = seat, Tick = at });
                            state = copy;
                        }
                        catch
                        {
                        }
                    }
                    next++;
                }
            }
            for (var at = from + 1; at <= to; at++)
            {
                ApplyDue(at, at - 1);
                if (!world.HasStep) continue;
                try
                {
                    world.Step(state, new TickContext { Tick = at, Dt = 1 / tickRate });
                }
                catch
                {
                }
            }
            ApplyDue(double.PositiveInfinity, to);
            LastMade = new Made { Base = baseState, Version = version, From = from, To = to, State = state };
            return state;
        }

        void Learn(double ticks, double tickRate)
        {
            if (double.IsNaN(ticks) || double.IsInfinity(ticks)) return;
            leads.Add(Math.Max(-2 * tickRate, Math.Min(ticks, 2 * tickRate)));
            if (leads.Count > LeadsKept) leads.RemoveAt(0);
            if (leads.Min() > Lead) Lead = leads.Min();
            else if (leads.Max() < Lead) Lead = leads.Max();
        }
    }
}
