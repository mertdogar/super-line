using System;
using System.Collections.Generic;
using Newtonsoft.Json;
using SuperLine;
using SuperLine.Multiplayer;

namespace Kart
{
    /// <summary>What is drawn for a kart or a crate: Unity's frame. Correction measures the distance between X, Y and Z.</summary>
    public sealed class Pose
    {
        public double X { get; set; }
        public double Y { get; set; }
        public double Z { get; set; }
        public Quat Rotation { get; set; } = Quat.Identity;

        public static Pose Of(string code)
        {
            var b = KartBody.DecodeUnity(code);
            return new Pose { X = b.Position.X, Y = b.Position.Y, Z = b.Position.Z, Rotation = b.Rotation };
        }
    }

    /// <summary>
    /// The kart world. Every kart but this player's own and every crate is drawn from frames, interpolated a little in the
    /// past. This player's own kart is predicted: <see cref="OnCommand"/> and <see cref="Step"/> mirror the server's
    /// onCommand and onTick for that kart, stepping it in <see cref="KartSim"/>. An entity id is a player's user id for
    /// their kart, or "prop:N".
    /// </summary>
    public sealed class KartWorld : WorldDefinition<KartState, Drive, Pose>
    {
        public const string PropPrefix = "prop:";
        /// <summary>Inputs are kept to hundredths, as the server keeps them.</summary>
        const double InputScale = 100;

        public static string PropId(int i) => PropPrefix + i;

        /// <summary>Ticks of earlier predictions kept to compare a new run against.</summary>
        const int HistoryTicks = 64;

        readonly KartSim sim;
        readonly Dictionary<long, Body> history = new Dictionary<long, Body>();
        readonly List<long> old = new List<long>();
        Dictionary<long, Body> run = new Dictionary<long, Body>();
        int runs;
        int taken;

        public KartWorld(KartSim sim) => this.sim = sim;

        /// <summary>This player's user id: whose kart is predicted. Learnt from the first command if not set.</summary>
        public string Player { get; set; }

        public override bool IsFast(Drive command) => true;

        public override void OnCommand(KartState state, Drive command, PlayerContext ctx)
        {
            Player ??= ctx.Player;
            var k = state.KartOf(ctx.Player);
            if (k == null) throw new SuperLineError("NO_KART");
            if (k.Place > 0) throw new SuperLineError("FINISHED", "The kart has finished the race");
            k.Input = new Drive { Steer = Quantize(command.Steer), Throttle = Quantize(command.Throttle), Brake = Quantize(command.Brake) };
        }

        public override void Step(KartState state, TickContext ctx)
        {
            if (Player == null || !state.Seats.TryGetValue(Player, out var seat)) return;
            var key = seat.ToString();
            var basis = state.Karts.TryGetValue(key, out var k) ? k.Body : null;
            if (sim.Step(state, key, ctx.Dt)) Begin(ctx.Tick - 1, KartBody.Decode(basis));
            if (sim.Own is Body b) run[ctx.Tick] = b;
        }

        /// <summary>A run of the prediction from a state at <paramref name="tick"/>: the runs before it become history.</summary>
        void Begin(long tick, Body basis)
        {
            var newest = long.MinValue;
            foreach (var p in run)
            {
                history[p.Key] = p.Value;
                newest = Math.Max(newest, p.Key);
            }
            old.Clear();
            foreach (var t in history.Keys)
                if (t < newest - HistoryTicks) old.Add(t);
            foreach (var t in old) history.Remove(t);
            run = new Dictionary<long, Body> { [tick] = basis };
            runs++;
        }

        /// <summary>
        /// Once per run of the prediction from a state: the own kart at the newest tick both this run (its starting state
        /// included) and an earlier run reached, as the earlier run had it and as this one has it, in the server's frame.
        /// The same body twice when the runs agree.
        /// </summary>
        public bool TryTakeCorrection(out Body before, out Body after)
        {
            before = after = default;
            if (taken == runs) return false;
            taken = runs;
            var newest = long.MinValue;
            foreach (var t in run.Keys)
                if (t > newest && history.ContainsKey(t)) newest = t;
            if (newest == long.MinValue) return false;
            before = history[newest];
            after = run[newest];
            return true;
        }

        public override KartState Clone(KartState state, JsonSerializer json)
        {
            var copy = new KartState { World = state.World, Track = state.Track, Laps = state.Laps, Props = new List<string>(state.Props) };
            foreach (var p in state.Seats) copy.Seats[p.Key] = p.Value;
            foreach (var p in state.Karts)
            {
                var k = p.Value;
                copy.Karts[p.Key] = new KartEntry
                {
                    Name = k.Name,
                    Input = new Drive { Steer = k.Input.Steer, Throttle = k.Input.Throttle, Brake = k.Input.Brake },
                    Next = k.Next,
                    Lap = k.Lap,
                    Place = k.Place,
                    Body = k.Body,
                };
            }
            return copy;
        }

        static double Quantize(double x) => Math.Floor(x * InputScale + 0.5) / InputScale + 0;

        public override bool TryEntity(KartState state, string id, out Pose entity)
        {
            entity = null;
            if (id.StartsWith(PropPrefix, StringComparison.Ordinal))
            {
                if (!int.TryParse(id.Substring(PropPrefix.Length), out var i) || i < 0 || i >= state.Props.Count) return false;
                entity = Pose.Of(state.Props[i]);
                return true;
            }
            var k = state.KartOf(id);
            if (k == null) return false;
            entity = Pose.Of(k.Body);
            return true;
        }

        public override Pose Lerp(Pose a, Pose b, float t) => new Pose
        {
            X = a.X + (b.X - a.X) * t,
            Y = a.Y + (b.Y - a.Y) * t,
            Z = a.Z + (b.Z - a.Z) * t,
            Rotation = Nlerp(a.Rotation, b.Rotation, t),
        };

        static Quat Nlerp(Quat a, Quat b, double t)
        {
            var s = a.X * b.X + a.Y * b.Y + a.Z * b.Z + a.W * b.W < 0 ? -1 : 1;
            var x = a.X + (s * b.X - a.X) * t;
            var y = a.Y + (s * b.Y - a.Y) * t;
            var z = a.Z + (s * b.Z - a.Z) * t;
            var w = a.W + (s * b.W - a.W) * t;
            var n = Math.Sqrt(x * x + y * y + z * z + w * w);
            return new Quat(x / n, y / n, z / n, w / n);
        }
    }
}
