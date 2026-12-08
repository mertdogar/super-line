// Ported from Tickflare (https://github.com/Giamme/tickflare), src/client/buffered.ts, by way of
// @super-line/plugin-multiplayer's src/client/buffered.ts. MIT License, Copyright (c) 2026 Giamme; see THIRD_PARTY_NOTICES.md.
using System;
using System.Collections.Generic;

namespace SuperLine.Multiplayer
{
    internal interface ITickSource
    {
        double TickRate { get; }
        double SendRate { get; }
        double? ServerTick(double now);
    }

    /// <summary>
    /// Draws entities a little in the past, at the world's pace, from the states of the ticks they belong to. Past the newest
    /// state an entity carries on at its last speed for up to 2 + ticksPerSend ticks, then holds. What is drawn never goes
    /// back in time.
    /// </summary>
    internal sealed class BufferedInterpolator<TState, TCommand, TEntity>
    {
        sealed class Snapshot
        {
            public double Tick;
            public TState State;
        }

        const int MaxSnapshots = 64;
        readonly WorldDefinition<TState, TCommand, TEntity> world;
        readonly ITickSource source;
        readonly List<Snapshot> track = new List<Snapshot>();
        double newestTick = double.NegativeInfinity;
        (double tick, double now)? shown;

        public BufferedInterpolator(WorldDefinition<TState, TCommand, TEntity> world, ITickSource source)
        {
            this.world = world;
            this.source = source;
        }

        public double Delay => (Lateness ?? 0) + 1 + TicksPerSend() + 2 * Jitter;
        public double? Lateness { get; private set; }
        public double Jitter { get; private set; }

        public void Update(TState state, double tick, double now)
        {
            if (tick < newestTick) Clear();
            if (tick > newestTick)
            {
                newestTick = tick;
                Measure(tick, now);
            }
            var last = track.Count > 0 ? track[track.Count - 1] : null;
            if (last != null && last.Tick == tick) last.State = state;
            else track.Add(new Snapshot { Tick = tick, State = state });
            var drawn = shown?.tick ?? double.NegativeInfinity;
            var drop = 0;
            while (drop < track.Count - 2 && track[drop + 1].Tick <= drawn) drop++;
            drop = Math.Max(drop, track.Count - MaxSnapshots);
            if (drop > 0) track.RemoveRange(0, drop);
        }

        public bool TryAt(string id, double now, out TEntity entity)
        {
            entity = default;
            if (!world.HasEntity || track.Count == 0) return false;
            var newest = track[track.Count - 1];
            if (!world.TryEntity(newest.State, id, out var last)) return false;
            entity = last;
            var tick = Moment(now);
            if (tick == null || !world.HasLerp) return true;

            if (tick >= newest.Tick)
            {
                var before = track.Count > 1 ? track[track.Count - 2] : null;
                var ahead = Math.Min(tick.Value - newest.Tick, 2 + TicksPerSend());
                if (before == null || !world.TryEntity(before.State, id, out var from) || ahead <= 0) return true;
                entity = world.Lerp(from, last, (float)(1 + ahead / (newest.Tick - before.Tick)));
                return true;
            }
            var i = track.Count - 1;
            while (i > 0 && track[i - 1].Tick > tick) i--;
            var to = track[i];
            var prev = i > 0 ? track[i - 1] : null;
            TEntity a = default;
            var hasA = prev != null && world.TryEntity(prev.State, id, out a);
            var hasB = world.TryEntity(to.State, id, out var b);
            if (!hasA) entity = hasB ? b : last;
            else if (!hasB) entity = a;
            else entity = world.Lerp(a, b, (float)((tick.Value - prev.Tick) / (to.Tick - prev.Tick)));
            return true;
        }

        public void Clear()
        {
            track.Clear();
            Lateness = null;
            Jitter = 0;
            newestTick = double.NegativeInfinity;
            shown = null;
        }

        double TicksPerSend()
        {
            var tickRate = source.TickRate;
            var sendRate = source.SendRate;
            return sendRate > 0 && sendRate < tickRate ? Math.Ceiling(tickRate / sendRate) : 1;
        }

        double? ClockTick(double now)
        {
            var told = source.ServerTick(now);
            if (told == null || source.ServerTick(now + 1000) == told) return null;
            return told;
        }

        void Measure(double tick, double now)
        {
            if (!(source.TickRate > 0)) return;
            var clock = ClockTick(now);
            if (clock == null) return;
            var late = clock.Value - tick;
            if (Lateness == null)
            {
                Lateness = late;
                return;
            }
            Jitter += (Math.Abs(late - Lateness.Value) - Jitter) / 4;
            Lateness += (late - Lateness.Value) / 8;
        }

        double? Moment(double now)
        {
            if (!(source.TickRate > 0)) return null;
            var clock = ClockTick(now);
            if (clock == null) return null;
            var tick = clock.Value - Delay;
            if (shown != null && now >= shown.Value.now) tick = Math.Max(tick, shown.Value.tick);
            if (shown == null || now >= shown.Value.now) shown = (tick, now);
            return tick;
        }
    }

    /// <summary>
    /// Draws a value that changes once a tick, a tick behind: through each tick it goes from the value the tick before ended
    /// on to the tick's own, by the world's clock, so its pace does not depend on when frames arrive or are drawn. A value
    /// that changes within a tick is a correction, and bends the motion over one tick instead of jumping.
    /// </summary>
    internal sealed class Glide<TEntity>
    {
        readonly Func<TEntity, TEntity, float, TEntity> lerp;
        readonly double durationMs;
        bool has;
        TEntity from;
        TEntity to;
        double tick;
        bool bending;
        TEntity oldFrom;
        TEntity oldTo;
        double oldTick;
        double since;

        public Glide(Func<TEntity, TEntity, float, TEntity> lerp, double durationMs)
        {
            this.lerp = lerp;
            this.durationMs = Math.Max(1, durationMs);
        }

        /// <summary>The value to draw at <paramref name="clock"/>, the world's fractional tick; <paramref name="changed"/> says the target may differ from the last one.</summary>
        public TEntity At(TEntity target, bool changed, double clock, double now)
        {
            var at = Math.Floor(clock);
            if (!has || at < tick)
            {
                from = to = target;
                tick = at;
                has = true;
                bending = false;
            }
            else if (at > tick)
            {
                from = to;
                to = target;
                tick = at;
            }
            else if (changed && !System.Collections.Generic.EqualityComparer<TEntity>.Default.Equals(target, to))
            {
                (oldFrom, oldTo, oldTick, since, bending) = (from, to, tick, now, true);
                to = target;
            }
            var drawn = Along(from, to, clock - tick);
            if (!bending) return drawn;
            var t = (now - since) / durationMs;
            if (t >= 1)
            {
                bending = false;
                return drawn;
            }
            return lerp(Along(oldFrom, oldTo, clock - oldTick), drawn, (float)t);
        }

        TEntity Along(TEntity a, TEntity b, double alpha) => alpha <= 0 ? a : alpha >= 1 ? b : lerp(a, b, (float)alpha);

        public void Clear() => has = bending = false;
    }
}
