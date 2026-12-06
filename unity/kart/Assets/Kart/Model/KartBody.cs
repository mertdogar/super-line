using System;
using Newtonsoft.Json;

namespace Kart
{
    public readonly struct Vec3
    {
        public readonly double X, Y, Z;
        public Vec3(double x, double y, double z) => (X, Y, Z) = (x, y, z);
        /// <summary>Between the server's right-handed frame and Unity's left-handed one: x flips.</summary>
        [JsonIgnore]
        public Vec3 Mirrored => new Vec3(-X, Y, Z);
        /// <summary>An axial vector (angular velocity) under the same mirror.</summary>
        [JsonIgnore]
        public Vec3 MirroredAxial => new Vec3(X, -Y, -Z);
    }

    public readonly struct Quat
    {
        public readonly double X, Y, Z, W;
        public Quat(double x, double y, double z, double w) => (X, Y, Z, W) = (x, y, z, w);
        [JsonIgnore]
        public Quat Mirrored => new Quat(X, -Y, -Z, W);
        public static readonly Quat Identity = new Quat(0, 0, 0, 1);
    }

    /// <summary>A rigid body's position, rotation and velocities.</summary>
    public readonly struct Body
    {
        public readonly Vec3 Position;
        public readonly Quat Rotation;
        public readonly Vec3 Linear;
        public readonly Vec3 Angular;

        public Body(Vec3 position, Quat rotation, Vec3 linear, Vec3 angular) =>
            (Position, Rotation, Linear, Angular) = (position, rotation, linear, angular);

        /// <summary>The same body in Unity's frame (or back again: the mirror is its own inverse).</summary>
        [JsonIgnore]
        public Body Mirrored => new Body(Position.Mirrored, Rotation.Mirrored, Linear.Mirrored, Angular.MirroredAxial);
    }

    /// <summary>
    /// The server's body code (examples/game-kart src/body.ts): 27 bytes, base64, little-endian. Position int24 mm,
    /// rotation x, y, z int16 × 32767 with w ≥ 0 rebuilt, linear velocity int16 mm/s, angular velocity int16 mrad/s.
    /// An int24 is its high 16 bits (int16) then its low 8 bits (uint8).
    /// </summary>
    public static class KartBody
    {
        public const int Bytes = 27;
        const double PositionScale = 1000;
        const double RotationScale = 32767;
        const double VelocityScale = 1000;
        const double AngularScale = 1000;

        /// <summary>A body in the server's frame: right-handed, +y up.</summary>
        public static Body Decode(string code)
        {
            var b = Convert.FromBase64String(code);
            if (b.Length != Bytes) throw new FormatException($"a body is {Bytes} bytes");
            double P(int i) => (I16(b, i * 3) * 256 + b[i * 3 + 2]) / PositionScale;
            var x = I16(b, 9) / RotationScale;
            var y = I16(b, 11) / RotationScale;
            var z = I16(b, 13) / RotationScale;
            var w = Math.Sqrt(Math.Max(0, 1 - x * x - y * y - z * z));
            var n = Math.Sqrt(x * x + y * y + z * z + w * w);
            return new Body(
                new Vec3(P(0), P(1), P(2)),
                new Quat(x / n, y / n, z / n, w / n),
                new Vec3(I16(b, 15) / VelocityScale, I16(b, 17) / VelocityScale, I16(b, 19) / VelocityScale),
                new Vec3(I16(b, 21) / AngularScale, I16(b, 23) / AngularScale, I16(b, 25) / AngularScale));
        }

        /// <summary>A body in Unity's frame: left-handed, +y up, +z forward.</summary>
        public static Body DecodeUnity(string code) => Decode(code).Mirrored;

        /// <summary>A body in the server's frame, encoded as the server's encodeBody does (Math.round: halves round up).</summary>
        public static string Encode(Body body)
        {
            var b = new byte[Bytes];
            var q = body.Rotation.W < 0 ? new Quat(-body.Rotation.X, -body.Rotation.Y, -body.Rotation.Z, -body.Rotation.W) : body.Rotation;
            void P(int i, double x)
            {
                var v = Fixed(x, PositionScale, Int24Max);
                Put16(b, i * 3, v >> 8);
                b[i * 3 + 2] = (byte)(v & 0xff);
            }
            P(0, body.Position.X);
            P(1, body.Position.Y);
            P(2, body.Position.Z);
            Put16(b, 9, Fixed(q.X, RotationScale, Int16Max));
            Put16(b, 11, Fixed(q.Y, RotationScale, Int16Max));
            Put16(b, 13, Fixed(q.Z, RotationScale, Int16Max));
            Put16(b, 15, Fixed(body.Linear.X, VelocityScale, Int16Max));
            Put16(b, 17, Fixed(body.Linear.Y, VelocityScale, Int16Max));
            Put16(b, 19, Fixed(body.Linear.Z, VelocityScale, Int16Max));
            Put16(b, 21, Fixed(body.Angular.X, AngularScale, Int16Max));
            Put16(b, 23, Fixed(body.Angular.Y, AngularScale, Int16Max));
            Put16(b, 25, Fixed(body.Angular.Z, AngularScale, Int16Max));
            return Convert.ToBase64String(b);
        }

        const int Int16Max = 32767;
        const int Int24Max = 8388607;

        static int Fixed(double x, double scale, int limit) => (int)Math.Max(-limit, Math.Min(limit, Math.Floor(x * scale + 0.5)));

        static void Put16(byte[] b, int at, int v)
        {
            b[at] = (byte)(v & 0xff);
            b[at + 1] = (byte)((v >> 8) & 0xff);
        }

        static int I16(byte[] b, int at) => (short)(b[at] | b[at + 1] << 8);
    }
}
