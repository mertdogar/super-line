// Ported from Tickflare (https://github.com/Giamme/tickflare), src/client/clock.ts, by way of
// @super-line/plugin-multiplayer's src/client/clock.ts. MIT License, Copyright (c) 2026 Giamme; see THIRD_PARTY_NOTICES.md.
using System;
using System.Diagnostics;

namespace SuperLine.Multiplayer
{
    /// <summary>A clock that only goes forward, in milliseconds.</summary>
    public static class LocalClock
    {
        static readonly Stopwatch Watch = Stopwatch.StartNew();
        public static double Now => Watch.Elapsed.TotalMilliseconds;
    }

    /// <summary>
    /// Keeps an estimate of which tick a world is on, from the server's clock readings and the round trip. Readings of one
    /// epoch are averaged; a new epoch replaces the estimate.
    /// </summary>
    public sealed class ServerClock
    {
        const double Smoothing = 0.25;
        double tickRate;
        double? baseAt;
        double baseTick;
        double? stopped;

        public double? Rtt { get; private set; }
        public double? Error { get; private set; }
        public string Epoch { get; private set; }

        public void RoundTrip(double ms)
        {
            if (double.IsNaN(ms) || double.IsInfinity(ms) || ms < 0) return;
            Rtt = Rtt == null ? ms : Rtt + (ms - Rtt) / 8;
        }

        /// <summary>The server said tick <paramref name="tick"/> fell due <paramref name="ms"/> before sending; null ms means the world stands still.</summary>
        public void Reading(double tick, double rate, double? ms, string epoch, double now)
        {
            if (ms == null || !(rate > 0))
            {
                stopped = tick;
                baseAt = null;
                Epoch = null;
                return;
            }
            stopped = null;
            var at = now - ms.Value;
            if (baseAt == null || epoch != Epoch || rate != tickRate || tick < baseTick)
            {
                tickRate = rate;
                Epoch = epoch;
                baseTick = tick;
                baseAt = at;
                return;
            }
            var expected = baseAt.Value + (tick - baseTick) * 1000 / rate;
            var off = Math.Abs(at - expected);
            Error = Error == null ? off : Error + (off - Error) / 8;
            baseTick = tick;
            baseAt = expected + (at - expected) * Smoothing;
        }

        /// <summary>Forget the clock, keeping the round trip.</summary>
        public void Reset()
        {
            baseAt = null;
            Epoch = null;
            stopped = null;
        }

        public double? Tick(double now)
        {
            if (stopped != null) return stopped;
            if (baseAt == null) return null;
            var since = now - baseAt.Value + (Rtt ?? 0) / 2;
            return baseTick + since * tickRate / 1000;
        }
    }
}
