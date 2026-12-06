using System;
using System.Linq;
using Newtonsoft.Json.Linq;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;

namespace Kart.Tests
{
    /// <summary>Against vectors from the server's encoder: `pnpm vectors` in examples/game-kart writes body-vectors.json.</summary>
    public sealed class BodyTests
    {
        const double Exact = 1e-12;

        static JArray Vectors() =>
            JArray.Parse(AssetDatabase.LoadAssetAtPath<TextAsset>("Assets/Kart/Tests/EditMode/body-vectors.json").text);

        static double[] Numbers(JToken t) => t.Select(x => (double)x).ToArray();

        static void Same(double[] want, Vec3 got, string what) =>
            Assert.That(new[] { got.X, got.Y, got.Z }, Is.EqualTo(want).Within(Exact), what);

        [Test]
        public void DecodesWhatTheServerEncodes()
        {
            var vectors = Vectors();
            Assert.That(vectors.Count, Is.GreaterThanOrEqualTo(7));
            foreach (var v in vectors)
            {
                var b = KartBody.Decode((string)v["code"]);
                var d = v["decoded"];
                Same(Numbers(d["position"]), b.Position, "position");
                Assert.That(new[] { b.Rotation.X, b.Rotation.Y, b.Rotation.Z, b.Rotation.W }, Is.EqualTo(Numbers(d["rotation"])).Within(Exact), "rotation");
                Same(Numbers(d["linear"]), b.Linear, "linear");
                Same(Numbers(d["angular"]), b.Angular, "angular");
            }
        }

        [Test]
        public void EncodesAsTheServerEncodes()
        {
            foreach (var v in Vectors())
            {
                var i = v["input"];
                var q = Numbers(i["rotation"]);
                var p = Numbers(i["position"]);
                var l = Numbers(i["linear"]);
                var a = Numbers(i["angular"]);
                var body = new Body(new Vec3(p[0], p[1], p[2]), new Quat(q[0], q[1], q[2], q[3]), new Vec3(l[0], l[1], l[2]), new Vec3(a[0], a[1], a[2]));
                Assert.That(KartBody.Encode(body), Is.EqualTo((string)v["code"]));
            }
        }

        [Test]
        public void KeepsTheRangeLimits()
        {
            var b = KartBody.Decode((string)Vectors()[3]["code"]);
            Assert.That(b.Position.X, Is.EqualTo(8388.607).Within(Exact));
            Assert.That(b.Position.Y, Is.EqualTo(-8388.607).Within(Exact));
            Assert.That(b.Linear.X, Is.EqualTo(32.767).Within(Exact));
            Assert.That(b.Angular.X, Is.EqualTo(-32.767).Within(Exact));
            var saturated = KartBody.Decode((string)Vectors()[4]["code"]);
            Assert.That(saturated.Linear.X, Is.EqualTo(32.767).Within(Exact), "40 m/s saturates");
            Assert.That(saturated.Angular.Y, Is.EqualTo(-32.767).Within(Exact), "-50 rad/s saturates");
        }

        [Test]
        public void MirrorsIntoUnitysFrame()
        {
            var code = (string)Vectors()[1]["code"];
            var jolt = KartBody.Decode(code);
            var unity = KartBody.DecodeUnity(code);
            Assert.That(unity.Position.X, Is.EqualTo(-jolt.Position.X));
            Assert.That(unity.Position.Z, Is.EqualTo(jolt.Position.Z));
            Assert.That(unity.Rotation.Y, Is.EqualTo(-jolt.Rotation.Y));
            Assert.That(unity.Linear.X, Is.EqualTo(-jolt.Linear.X));
            Assert.That(unity.Angular.X, Is.EqualTo(jolt.Angular.X));
            Assert.That(unity.Angular.Y, Is.EqualTo(-jolt.Angular.Y));

            // The server's kart faces +z with its right at -x; turned by this rotation, Unity's +z must land on the
            // mirror of the server's forward.
            var q = jolt.Rotation;
            var serverForward = Rotate(q, 0, 0, 1);
            var drawn = new Quaternion((float)unity.Rotation.X, (float)unity.Rotation.Y, (float)unity.Rotation.Z, (float)unity.Rotation.W) * Vector3.forward;
            Assert.That(drawn.x, Is.EqualTo(-serverForward.x).Within(1e-5));
            Assert.That(drawn.y, Is.EqualTo(serverForward.y).Within(1e-5));
            Assert.That(drawn.z, Is.EqualTo(serverForward.z).Within(1e-5));
        }

        [Test]
        public void RefusesAnythingButTwentySevenBytes()
        {
            Assert.Throws<FormatException>(() => KartBody.Decode(Convert.ToBase64String(new byte[26])));
        }

        static (double x, double y, double z) Rotate(Quat q, double x, double y, double z)
        {
            var tx = 2 * (q.Y * z - q.Z * y);
            var ty = 2 * (q.Z * x - q.X * z);
            var tz = 2 * (q.X * y - q.Y * x);
            return (x + q.W * tx + (q.Y * tz - q.Z * ty), y + q.W * ty + (q.Z * tx - q.X * tz), z + q.W * tz + (q.X * ty - q.Y * tx));
        }
    }
}
