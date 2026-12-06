using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json.Linq;

namespace Kart
{
    public sealed class Placement
    {
        public Vec3 Position;
        public Quat Rotation;
    }

    public sealed class Gate
    {
        public Vec3 Position;
        public Vec3 Forward;
        public double HalfWidth;
        public double HalfHeight;
    }

    /// <summary>
    /// The server's track file (examples/game-kart, format super-line-kart-track version 1), in the server's frame:
    /// right-handed, +y up, triangles counter-clockwise seen from the side a kart drives on.
    /// </summary>
    public sealed class TrackFile
    {
        public const string Format = "super-line-kart-track";
        public const int Version = 1;
        /// <summary>Every number is written to 0.1 mm, so an unchanged scene exports the same bytes.</summary>
        const double Precision = 1e4;

        public string Name;
        public List<double> Vertices = new List<double>();
        public List<int> Indices = new List<int>();
        public List<Placement> Spawns = new List<Placement>();
        public List<Gate> Checkpoints = new List<Gate>();
        public List<Placement> Props = new List<Placement>();

        public static TrackFile Parse(byte[] bytes)
        {
            var o = JObject.Parse(new UTF8Encoding(false, true).GetString(bytes));
            if ((string)o["format"] != Format || (int)o["version"] != Version) throw new FormatException("not a version 1 kart track");
            Vec3 V(JToken t) => new Vec3((double)t[0], (double)t[1], (double)t[2]);
            Quat Q(JToken t) => new Quat((double)t[0], (double)t[1], (double)t[2], (double)t[3]);
            Placement P(JToken t) => new Placement { Position = V(t["position"]), Rotation = Q(t["rotation"]) };
            return new TrackFile
            {
                Name = (string)o["name"],
                Vertices = o["mesh"]["vertices"].Select(t => (double)t).ToList(),
                Indices = o["mesh"]["indices"].Select(t => (int)t).ToList(),
                Spawns = o["spawns"].Select(P).ToList(),
                Checkpoints = o["checkpoints"].Select(t => new Gate
                {
                    Position = V(t["position"]),
                    Forward = V(t["forward"]),
                    HalfWidth = (double)t["halfWidth"],
                    HalfHeight = (double)t["halfHeight"],
                }).ToList(),
                Props = o["props"].Select(P).ToList(),
            };
        }

        /// <summary>The file's bytes: compact JSON in a fixed key order, numbers to 0.1 mm, one trailing newline.</summary>
        public byte[] ToBytes()
        {
            var s = new StringBuilder();
            s.Append("{\"format\":\"").Append(Format).Append("\",\"version\":").Append(Version);
            s.Append(",\"name\":").Append(new JValue(Name).ToString(Newtonsoft.Json.Formatting.None));
            s.Append(",\"mesh\":{\"vertices\":[").Append(string.Join(",", Vertices.Select(Number)));
            s.Append("],\"indices\":[").Append(string.Join(",", Indices.Select(i => i.ToString(CultureInfo.InvariantCulture)))).Append("]}");
            s.Append(",\"spawns\":[").Append(string.Join(",", Spawns.Select(Placed))).Append(']');
            s.Append(",\"checkpoints\":[").Append(string.Join(",", Checkpoints.Select(g =>
                $"{{\"position\":{Array(g.Position)},\"forward\":{Array(g.Forward)},\"halfWidth\":{Number(g.HalfWidth)},\"halfHeight\":{Number(g.HalfHeight)}}}"))).Append(']');
            s.Append(",\"props\":[").Append(string.Join(",", Props.Select(Placed))).Append("]}\n");
            return new UTF8Encoding(false).GetBytes(s.ToString());
        }

        public static string Sha256(byte[] bytes)
        {
            using (var sha = SHA256.Create())
                return string.Concat(sha.ComputeHash(bytes).Select(b => b.ToString("x2")));
        }

        /// <summary>Rounded as JavaScript's Math.round(x * 1e4) / 1e4, written as JSON.stringify writes it.</summary>
        public static string Number(double x)
        {
            var r = Math.Floor(x * Precision + 0.5) / Precision;
            if (r == 0) return "0";
            return r.ToString("R", CultureInfo.InvariantCulture);
        }

        static string Array(Vec3 v) => $"[{Number(v.X)},{Number(v.Y)},{Number(v.Z)}]";

        static string Placed(Placement p) =>
            $"{{\"position\":{Array(p.Position)},\"rotation\":[{Number(p.Rotation.X)},{Number(p.Rotation.Y)},{Number(p.Rotation.Z)},{Number(p.Rotation.W)}]}}";
    }
}
