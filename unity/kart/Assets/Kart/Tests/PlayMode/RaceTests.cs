using System;
using System.Collections;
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
