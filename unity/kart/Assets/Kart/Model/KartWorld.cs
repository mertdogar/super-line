using System;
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
    /// The kart world without prediction rules: every kart, this player's own included, and every crate is drawn from
    /// frames, interpolated a little in the past. An entity id is a player's user id for their kart, or "prop:N".
    /// </summary>
    public sealed class KartWorld : WorldDefinition<KartState, Drive, Pose>
    {
        public const string PropPrefix = "prop:";

        public static string PropId(int i) => PropPrefix + i;

        public override bool IsFast(Drive command) => true;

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
