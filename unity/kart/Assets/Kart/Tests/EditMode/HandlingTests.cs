using System.Linq;
using Newtonsoft.Json.Linq;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;

namespace Kart.Tests
{
    /// <summary>KartHandling against kartForces in src/kart.ts: `pnpm vectors` in examples/game-kart writes handling-vectors.json.</summary>
    public sealed class HandlingTests
    {
        static Vec3 V(JToken t) => new Vec3((double)t[0], (double)t[1], (double)t[2]);

        /// <summary>The script's fake track: a plane through the origin with normal n, ending at x = edge.</summary>
        static CastRay FakeTrack(Vec3 n, double edge) => (Vec3 origin, Vec3 direction, double length, out RayHit hit) =>
        {
            hit = default;
            if (origin.X > edge) return false;
            var toward = -KartHandling.Dot(n, direction);
            if (toward <= 0) return false;
            var distance = KartHandling.Dot(n, origin) / toward;
            if (distance < 0 || distance > length) return false;
            hit = new RayHit(distance, n);
            return true;
        };

        [Test]
        public void MatchesTheServersHandling()
        {
            var vectors = JArray.Parse(AssetDatabase.LoadAssetAtPath<TextAsset>("Assets/Kart/Tests/EditMode/handling-vectors.json").text);
            Assert.That(vectors.Count, Is.GreaterThanOrEqualTo(40));
            var grounded = 0;
            foreach (var v in vectors)
            {
                var b = v["body"];
                var body = new Body(V(b["position"]), new Quat((double)b["rotation"][0], (double)b["rotation"][1], (double)b["rotation"][2], (double)b["rotation"][3]), V(b["linear"]), V(b["angular"]));
                var input = v["input"].ToObject<Drive>();
                var got = KartHandling.Forces(body, input, FakeTrack(V(v["plane"]["normal"]), (double)v["plane"]["edge"]));
                Assert.That(got.Grounded, Is.EqualTo((int)v["grounded"]));
                grounded += got.Grounded;
                Same(V(v["force"]), got.Force, "force");
                Same(V(v["torque"]), got.Torque, "torque");
            }
            Assert.That(grounded, Is.GreaterThan(0).And.LessThan(4 * vectors.Count), "some wheels hit, some miss");
        }

        static void Same(Vec3 want, Vec3 got, string what)
        {
            var w = new[] { want.X, want.Y, want.Z };
            var g = new[] { got.X, got.Y, got.Z };
            var scale = w.Max(x => System.Math.Abs(x)) + 1;
            Assert.That(g, Is.EqualTo(w).Within(1e-12 * scale), what);
        }
    }
}
