using System;

namespace Kart
{
    public readonly struct Vec3
    {
        public readonly double X, Y, Z;
        public Vec3(double x, double y, double z) => (X, Y, Z) = (x, y, z);
        /// <summary>Between the server's right-handed frame and Unity's left-handed one: x flips.</summary>
        public Vec3 Mirrored => new Vec3(-X, Y, Z);
        /// <summary>An axial vector (angular velocity) under the same mirror.</summary>
        public Vec3 MirroredAxial => new Vec3(X, -Y, -Z);
    }

    public readonly struct Quat
    {
        public readonly double X, Y, Z, W;
        public Quat(double x, double y, double z, double w) => (X, Y, Z, W) = (x, y, z, w);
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

        static int I16(byte[] b, int at) => (short)(b[at] | b[at + 1] << 8);
    }
}
