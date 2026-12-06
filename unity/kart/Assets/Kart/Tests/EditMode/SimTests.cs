using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using Newtonsoft.Json.Linq;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;

namespace Kart.Tests
{
    /// <summary>
    /// The client's Jolt world against the server's own: `pnpm vectors` in examples/game-kart drives one kart through the
    /// server's simulation and writes the input and body of every tick to parity-vectors.json.
    /// </summary>
    public sealed class SimTests
    {
        static TrackFile Oval() => TrackFile.Parse(AssetDatabase.LoadAssetAtPath<TextAsset>("Assets/Kart/Tracks/oval.json").bytes);

        static JArray Drives() => JArray.Parse(AssetDatabase.LoadAssetAtPath<TextAsset>("Assets/Kart/Tests/EditMode/parity-vectors.json").text);

        static KartState OneKart(string body) => new KartState
        {
            Seats = new Dictionary<string, int> { ["p"] = 0 },
            Karts = new Dictionary<string, KartEntry> { ["0"] = new KartEntry { Body = body } },
        };

        sealed class Error
        {
            public double MaxPosition, EndPosition, MaxRotation, EndRotation;
        }

        /// <summary>Replays a drive through KartSim.Step; resetEvery 0 never takes the server's body again (open loop).</summary>
        static readonly List<double> StepMs = new List<double>();

        static Error Replay(KartSim sim, JToken drive, int resetEvery)
        {
            var ticks = (JArray)drive["ticks"];
            var dt = (double)drive["dt"];
            var state = OneKart((string)drive["start"]);
            var kart = state.Karts["0"];
            var e = new Error();
            for (var t = 0; t < ticks.Count; t++)
            {
                if (resetEvery > 0 && t % resetEvery == 0) kart.Body = t == 0 ? (string)drive["start"] : (string)ticks[t - 1]["body"];
                kart.Input = ticks[t]["input"].ToObject<Drive>();
                var started = Stopwatch.GetTimestamp();
                sim.Step(state, "0", dt);
                StepMs.Add((Stopwatch.GetTimestamp() - started) * 1000.0 / Stopwatch.Frequency);
                var want = KartBody.Decode((string)ticks[t]["body"]);
                var got = KartBody.Decode(kart.Body);
                e.EndPosition = Distance(want.Position, got.Position);
                e.EndRotation = Angle(want.Rotation, got.Rotation);
                e.MaxPosition = Math.Max(e.MaxPosition, e.EndPosition);
                e.MaxRotation = Math.Max(e.MaxRotation, e.EndRotation);
            }
            return e;
        }

        static double Distance(Vec3 a, Vec3 b) => Math.Sqrt((a.X - b.X) * (a.X - b.X) + (a.Y - b.Y) * (a.Y - b.Y) + (a.Z - b.Z) * (a.Z - b.Z));

        /// <summary>Degrees.</summary>
        static double Angle(Quat a, Quat b) =>
            2 * Math.Acos(Math.Min(1, Math.Abs(a.X * b.X + a.Y * b.Y + a.Z * b.Z + a.W * b.W))) * 180 / Math.PI;

        [Test]
        public void PredictsTheServersKartWithinTheMeasuredBound()
        {
            StepMs.Clear();
            var lines = new List<string> { "drive, mode: position error max / end (mm), rotation error max / end (deg)" };
            var worst = new Dictionary<int, double>();
            var worstRotation = 0.0;
            using var sim = new KartSim(Oval());
            foreach (var drive in Drives())
                foreach (var every in new[] { 0, 1, 3, 6 })
                {
                    var e = Replay(sim, drive, every);
                    worst[every] = Math.Max(worst.TryGetValue(every, out var w) ? w : 0, e.MaxPosition);
                    if (every > 0) worstRotation = Math.Max(worstRotation, e.MaxRotation);
                    lines.Add($"{drive["name"]}, {(every == 0 ? "open loop" : $"reset every {every}")}: {e.MaxPosition * 1000:F1} / {e.EndPosition * 1000:F1} mm, {e.MaxRotation:F3} / {e.EndRotation:F3} deg");
                }
            lines.Add($"one tick (KartSim.Step, 2 Jolt steps): mean {StepMs.Average():F4} ms, max {StepMs.Max():F4} ms over {StepMs.Count}");
            UnityEngine.Debug.Log("[Kart] parity\n" + string.Join("\n", lines));
            // Measured (unity/kart/README.md): the two builds agree to the millimetre except where the kart touches a wall,
            // where open loop drifted 9.1 mm and 2.8 degrees over 3 s and any reset kept it under 4.2 mm and 1.5 degrees.
            // The bounds allow about twice that.
            Assert.That(worst[0], Is.LessThan(0.025), "open loop");
            foreach (var every in new[] { 1, 3, 6 }) Assert.That(worst[every], Is.LessThan(0.010), $"reset every {every} ticks");
            Assert.That(worstRotation, Is.LessThan(3), "rotation, degrees, any reset");
        }

        [Test]
        public void StepTakesTheBodyOnlyWhenItIsNotTheOneItWrote()
        {
            using var sim = new KartSim(Oval());
            var drive = Drives()[1];
            var state = OneKart((string)drive["start"]);
            state.Karts["0"].Input = new Drive { Throttle = 1 };
            Assert.That(sim.Step(state, "0", 1 / 30.0), Is.True, "the first step creates the body from the state");
            Assert.That(sim.Step(state, "0", 1 / 30.0), Is.False, "the next keeps Jolt's own precision");
            state.Karts["0"].Body = (string)drive["start"];
            Assert.That(sim.Step(state, "0", 1 / 30.0), Is.True, "a body from elsewhere is taken");
        }

        [Test]
        public void OtherKartsAreKinematicObstacles()
        {
            using var sim = new KartSim(Oval());
            var start = KartBody.Decode((string)Drives()[1]["start"]);
            var ahead = new Body(new Vec3(start.Position.X, start.Position.Y, start.Position.Z + 4), start.Rotation, new Vec3(0, 0, 0), new Vec3(0, 0, 0));
            var state = OneKart(KartBody.Encode(start));
            state.Karts["1"] = new KartEntry { Body = KartBody.Encode(ahead) };
            state.Karts["0"].Input = new Drive { Throttle = 1 };
            for (var t = 0; t < 60; t++) sim.Step(state, "0", 1 / 30.0);
            Assert.That(sim.BodyCount, Is.EqualTo(3), "track, own kart, other kart");
            Assert.That(KartBody.Decode(state.Karts["0"].Body).Position.Z, Is.LessThan(ahead.Position.Z - 1.5), "stopped behind the other kart");
            Assert.That(state.Karts["1"].Body, Is.EqualTo(KartBody.Encode(ahead)), "the other kart is never written");
            state.Karts.Remove("1");
            sim.Step(state, "0", 1 / 30.0);
            Assert.That(sim.BodyCount, Is.EqualTo(2));
        }

        [Test]
        public void CreatingAndDisposingWorldsDoesNotGrowNativeMemory()
        {
            var track = Oval();
            var start = (string)Drives()[1]["start"];
            void Cycle()
            {
                using var sim = new KartSim(track);
                var state = OneKart(start);
                state.Karts["1"] = new KartEntry { Body = start };
                state.Karts["0"].Input = new Drive { Throttle = 1 };
                for (var t = 0; t < 5; t++) sim.Step(state, "0", 1 / 30.0);
            }
            long Resident()
            {
                GC.Collect();
                GC.WaitForPendingFinalizers();
                using var p = Process.GetCurrentProcess();
                p.Refresh();
                return p.WorkingSet64;
            }
            for (var i = 0; i < 50; i++) Cycle();
            var before = Resident();
            const int cycles = 500;
            for (var i = 0; i < cycles; i++) Cycle();
            var after = Resident();
            UnityEngine.Debug.Log($"[Kart] {cycles} world cycles: resident {before / 1048576.0:F1} → {after / 1048576.0:F1} MB");
            Assert.That(before, Is.GreaterThan(0), "the process reports its resident size");
            // One world holds a 10 MB temp allocator and the track: a leak of one world per cycle would show as gigabytes.
            Assert.That(after - before, Is.LessThan(64L * 1048576));
        }
    }
}
