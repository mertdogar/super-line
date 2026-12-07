using System;
using System.Collections;
using System.Collections.Generic;
using System.Linq;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.TestTools;

namespace Kart.Tests
{
    /// <summary>
    /// Needs a running server: `pnpm start` in examples/game-kart (KART_SERVER_URL overrides ws://localhost:8080/ws).
    /// KART_FAST_PATH=1 drives over the fast path when the server has one.
    /// </summary>
    public sealed class RaceTests
    {
        KartGame game;

#if UNITY_EDITOR
        static TextAsset Oval() => UnityEditor.AssetDatabase.LoadAssetAtPath<TextAsset>("Assets/Kart/Tracks/oval.json");
#else
        static TextAsset Oval() => null;
#endif

        void Race(TextAsset track, bool fastPath)
        {
            var go = new GameObject("Game");
            go.SetActive(false);
            game = go.AddComponent<KartGame>();
            game.serverUrl = Environment.GetEnvironmentVariable("KART_SERVER_URL") ?? "ws://localhost:8080/ws";
            game.lobby = false;
            game.email = $"kart-{Guid.NewGuid():N}@example.com";
            game.rememberSignIn = false;
            game.fastPath = fastPath;
            game.trackFile = track;
            go.SetActive(true);
        }

        [UnityTest]
        public IEnumerator ATrackTheServerDoesNotHaveIsRefused()
        {
            Race(new TextAsset(Oval().text.Replace("\"name\":\"oval\"", "\"name\":\"ovam\"")), false);

            var until = Time.realtimeSinceStartup + 20;
            while (game.World == null && (game.Status == null || !game.Status.Contains(":")) && Time.realtimeSinceStartup < until) yield return null;
            Assert.That(game.World, Is.Null);
            Assert.That(game.Status, Does.StartWith("TRACK_MISMATCH"));
        }

        [UnityTest]
        public IEnumerator AKartHeldAtFullThrottleDrivesUpTheTrackAndIsDrawnThere()
        {
            Race(Oval(), Environment.GetEnvironmentVariable("KART_FAST_PATH") == "1");

            var until = Time.realtimeSinceStartup + 20;
            while ((game.World == null || game.OwnKart == null) && Time.realtimeSinceStartup < until) yield return null;
            Assert.That(game.World, Is.Not.Null, $"never joined: {game.Status}");
            Assert.That(game.OwnKart, Is.Not.Null, "the own kart was never drawn");
            until = Time.realtimeSinceStartup + (game.fastPath ? 15 : 1);
            while (Time.realtimeSinceStartup < until && !(game.fastPath && game.World.Stats().FastPath)) yield return null;
            yield return new WaitForSecondsRealtime(1);

            var w = game.World;
            var start = Pose.Of(w.State.KartOf(w.SeatId).Body);
            var drawnStart = game.OwnKart.position;
            game.Autopilot = new Drive { Throttle = 1 };
            yield return new WaitForSecondsRealtime(3);

            var end = Pose.Of(w.State.KartOf(w.SeatId).Body);
            var drawn = game.OwnKart.position;
            var stats = w.Stats();
            Debug.Log($"[Kart] start z {start.Z:F2} → {end.Z:F2}, drawn z {drawnStart.z:F2} → {drawn.z:F2}, rtt {stats.RttMs:F1} ms, {stats.FramesPerSecond:F1} frames/s, {stats.FrameBytes} B, fast path {stats.FastPath}, lost {stats.FastFramesLost}");

            // Every grid spot is on the straight that runs +z, facing up it.
            Assert.That(end.Z - start.Z, Is.GreaterThan(10), "the kart moved up the straight");
            Assert.That(Math.Abs(end.X - start.X), Is.LessThan(2), "the kart kept to its lane");
            Assert.That(drawn.z - drawnStart.z, Is.GreaterThan(10), "the drawn kart followed");
            Assert.That(Vector3.Distance(drawn, new Vector3((float)end.X, (float)end.Y, (float)end.Z)), Is.LessThan(3), "the drawn kart is near the latest frame");
            Assert.That(stats.FramesPerSecond, Is.GreaterThan(20));
        }

        [UnityTest]
        public IEnumerator ThePredictedKartAnswersWithinATickAndItsCorrectionIsMeasured()
        {
            Race(Oval(), Environment.GetEnvironmentVariable("KART_FAST_PATH") == "1");

            var until = Time.realtimeSinceStartup + 20;
            while ((game.World == null || game.OwnKart == null) && Time.realtimeSinceStartup < until) yield return null;
            Assert.That(game.World, Is.Not.Null, $"never joined: {game.Status}");
            until = Time.realtimeSinceStartup + (game.fastPath ? 15 : 1);
            while (Time.realtimeSinceStartup < until && !(game.fastPath && game.World.Stats().FastPath)) yield return null;
            yield return new WaitForSecondsRealtime(1);

            var w = game.World;
            Body Predicted() => KartBody.Decode(w.Predicted.KartOf(w.SeatId).Body);
            var before = Predicted();
            game.Autopilot = new Drive { Throttle = 1 };
            // The package sends at most one command per tick, on the tick boundary, so the prediction can answer only then.
            var pressed = Time.realtimeSinceStartup;
            var frames = 0;
            do
            {
                yield return null;
                frames++;
            } while (Predicted().Linear.Z - before.Linear.Z < 0.1 && Time.realtimeSinceStartup - pressed < 1);
            var answeredMs = (Time.realtimeSinceStartup - pressed) * 1000;
            Debug.Log($"[Kart] the predicted kart answered the throttle after {frames} rendered frames, {answeredMs:F1} ms");
            Assert.That(answeredMs, Is.LessThan(1000 / 30f + 25), "within the tick the command leaves on, plus a rendered frame");

            var package = new List<double>();
            var reruns = new List<double>();
            var cost = new List<double>();
            var rerunCost = new List<double>();
            var state = w.State;
            var corrections = game.Corrections;
            var end = Time.realtimeSinceStartup + 10;
            while (Time.realtimeSinceStartup < end)
            {
                var me = Predicted();
                game.Autopilot = new Drive { Throttle = 1, Steer = Steer(me) };
                yield return null;
                var s = w.Stats();
                cost.Add(game.PredictMs);
                if (game.Corrections != corrections) rerunCost.Add(game.PredictMs);
                if (!ReferenceEquals(w.State, state))
                {
                    state = w.State;
                    if (s.Correction.HasValue) package.Add(s.Correction.Value);
                    if (game.Corrections != corrections) reruns.Add(game.LastCorrection);
                }
                corrections = game.Corrections;
            }
            var stats = w.Stats();
            Debug.Log($"[Kart] 10 s drive, {(stats.FastPath ? "fast path" : "WebSocket")}, rtt {stats.RttMs:F1} ms, lead {stats.PredictionLeadTicks} ticks, {stats.FramesPerSecond:F1} frames/s, {cost.Count} rendered frames\n" +
                $"Stats().Correction per frame (m): {Summary(package)}\n" +
                $"re-run correction per frame, same tick (m): {Summary(reruns)}\n" +
                $"own kart drawing per rendered frame (ms): {Summary(cost)}; frames that re-stepped: {Summary(rerunCost)}");
            Assert.That(package.Count, Is.GreaterThan(100), "a correction for most frames");
            Assert.That(Predicted().Position.Z, Is.Not.EqualTo(before.Position.Z), "the kart drove");
        }

        static string Summary(List<double> xs)
        {
            if (xs.Count == 0) return "none";
            var sorted = xs.OrderBy(x => x).ToList();
            return $"n {xs.Count}, mean {xs.Average():F4}, p95 {sorted[(int)Math.Floor(0.95 * (sorted.Count - 1))]:F4}, max {sorted[sorted.Count - 1]:F4}";
        }

        /// <summary>Keyboard-like steering (full left, none or full right) toward the oval's centre line 8 m ahead.</summary>
        static double Steer(Body me)
        {
            const double radius = 25, straight = 60, ahead = 8;
            var length = 2 * straight + 2 * Math.PI * radius;
            (double x, double z) At(double u)
            {
                var half = straight / 2;
                var arc = Math.PI * radius;
                var s = (u % length + length) % length;
                if (s < straight) return (radius, -half + s);
                s -= straight;
                if (s < arc) return (radius * Math.Cos(s / radius), half + radius * Math.Sin(s / radius));
                s -= arc;
                if (s < straight) return (-radius, half - s);
                s -= straight;
                var t = Math.PI + s / radius;
                return (radius * Math.Cos(t), -half + radius * Math.Sin(t));
            }
            var p = me.Position;
            var best = 0.0;
            var bestD = double.MaxValue;
            for (var u = 0.0; u < length; u += 0.5)
            {
                var (x, z) = At(u);
                var d = (x - p.X) * (x - p.X) + (z - p.Z) * (z - p.Z);
                if (d < bestD) (bestD, best) = (d, u);
            }
            var (tx, tz) = At(best + ahead);
            var right = KartHandling.Rotate(me.Rotation, new Vec3(-1, 0, 0));
            var dx = tx - p.X;
            var dz = tz - p.Z;
            var side = (right.X * dx + right.Z * dz) / Math.Sqrt(dx * dx + dz * dz);
            return side > 0.08 ? 1 : side < -0.08 ? -1 : 0;
        }

        [UnityTearDown]
        public IEnumerator LeaveTheRace()
        {
            if (game == null) yield break;
            game.Autopilot = new Drive();
            var leave = game.World?.Leave();
            var until = Time.realtimeSinceStartup + 5;
            while (leave != null && !leave.IsCompleted && Time.realtimeSinceStartup < until) yield return null;
            UnityEngine.Object.Destroy(game.gameObject);
            game = null;
        }
    }
}
