using System;
using System.Collections.Generic;

namespace Kart
{
    public readonly struct RayHit
    {
        /// <summary>Distance from the ray's origin to the hit, metres.</summary>
        public readonly double Distance;
        /// <summary>Unit surface normal at the hit.</summary>
        public readonly Vec3 Normal;
        public RayHit(double distance, Vec3 normal) => (Distance, Normal) = (distance, normal);
    }

    /// <summary>Cast a ray against the track only (never a kart or a prop). <paramref name="direction"/> is a unit vector.</summary>
    public delegate bool CastRay(Vec3 origin, Vec3 direction, double length, out RayHit hit);

    public readonly struct KartForces
    {
        /// <summary>Total force at the centre of mass, N.</summary>
        public readonly Vec3 Force;
        /// <summary>Total torque about the centre of mass, N·m.</summary>
        public readonly Vec3 Torque;
        /// <summary>Wheels touching the track.</summary>
        public readonly int Grounded;
        public KartForces(Vec3 force, Vec3 torque, int grounded) => (Force, Torque, Grounded) = (force, torque, grounded);
    }

    /// <summary>
    /// The server's kart handling (examples/game-kart src/kart.ts), mirrored line by line: same constants, same order of
    /// operations, same math functions. Server frame: right-handed, +y up; a kart's forward is +z, its right −x.
    /// </summary>
    public static class KartHandling
    {
        public static readonly Vec3 KartHalfExtents = new Vec3(0.6, 0.25, 0.9);
        public const double KartMass = 150;
        public const double KartFriction = 0.1;
        public const double KartRestitution = 0.1;
        public const double KartAngularDamping = 0.5;

        /// <summary>Wheel attachment points in the kart's local frame: front left, front right, rear left, rear right.</summary>
        public static readonly Vec3[] Wheels =
        {
            new Vec3(0.5, -0.1, 0.7),
            new Vec3(-0.5, -0.1, 0.7),
            new Vec3(0.5, -0.1, -0.7),
            new Vec3(-0.5, -0.1, -0.7),
        };
        const int FrontWheels = 2;

        public const double SuspensionLength = 0.5;
        public const double SuspensionStiffness = 5000;
        public const double SuspensionDamping = 600;
        public const double TyreFriction = 1.2;
        public const double LateralGrip = 1500;
        public const double DriveForce = 2000;
        public const double ReverseShare = 0.5;
        public const double RollingDamping = 10;
        public const double BrakeDamping = 1500;
        public const double HoldSpeed = 0.5;
        public const double HoldDamping = 1500;
        public const double AirDrag = 4;
        public const double MaxSteer = 0.45;

        public static Vec3 Add(Vec3 a, Vec3 b) => new Vec3(a.X + b.X, a.Y + b.Y, a.Z + b.Z);
        public static Vec3 Sub(Vec3 a, Vec3 b) => new Vec3(a.X - b.X, a.Y - b.Y, a.Z - b.Z);
        public static Vec3 Scale(Vec3 a, double s) => new Vec3(a.X * s, a.Y * s, a.Z * s);
        public static double Dot(Vec3 a, Vec3 b) => a.X * b.X + a.Y * b.Y + a.Z * b.Z;
        public static Vec3 Cross(Vec3 a, Vec3 b) => new Vec3(
            a.Y * b.Z - a.Z * b.Y,
            a.Z * b.X - a.X * b.Z,
            a.X * b.Y - a.Y * b.X);
        public static double Length(Vec3 a) => Math.Sqrt(Dot(a, a));
        public static double Clamp(double x, double lo, double hi) => Math.Min(hi, Math.Max(lo, x));

        /// <summary>Rotate <paramref name="v"/> by the unit quaternion <paramref name="q"/>.</summary>
        public static Vec3 Rotate(Quat q, Vec3 v)
        {
            var u = new Vec3(q.X, q.Y, q.Z);
            var t = Scale(Cross(u, v), 2);
            return Add(Add(v, Scale(t, q.W)), Cross(u, t));
        }

        static bool Along(Vec3 v, Vec3 n, out Vec3 unit)
        {
            var p = Sub(v, Scale(n, Dot(v, n)));
            var len = Length(p);
            unit = len > 1e-6 ? Scale(p, 1 / len) : default;
            return len > 1e-6;
        }

        struct Hit
        {
            public Vec3 R, Normal, Heading;
            public double Load;
        }

        [ThreadStatic] static List<Hit> hits;

        /// <summary>The force and torque to add to a kart before one physics step.</summary>
        public static KartForces Forces(Body body, Drive input, CastRay castRay)
        {
            var steer = Clamp(input.Steer, -1, 1);
            var throttle = Clamp(input.Throttle, -1, 1);
            var brake = Clamp(input.Brake, 0, 1);
            var q = body.Rotation;
            var up = Rotate(q, new Vec3(0, 1, 0));
            var down = Scale(up, -1);
            var angle = -steer * MaxSteer;
            var steered = new Vec3(Math.Sin(angle), 0, Math.Cos(angle));
            var straight = new Vec3(0, 0, 1);

            var force = new Vec3(0, 0, 0);
            var torque = new Vec3(0, 0, 0);
            var grounded = 0;
            var list = hits ??= new List<Hit>(Wheels.Length);
            list.Clear();

            for (var i = 0; i < Wheels.Length; i++)
            {
                var local = Wheels[i];
                var origin = Add(body.Position, Rotate(q, local));
                if (!castRay(origin, down, SuspensionLength, out var hit)) continue;
                grounded++;
                var r = Rotate(q, new Vec3(local.X, 0, local.Z));
                var pointVelocity = Add(body.Linear, Cross(body.Angular, r));
                var compression = SuspensionLength - hit.Distance;
                var load = Math.Max(0, SuspensionStiffness * compression - SuspensionDamping * Dot(pointVelocity, up));
                var push = Scale(up, load);
                force = Add(force, push);
                torque = Add(torque, Cross(Rotate(q, local), push));
                list.Add(new Hit { R = r, Normal = hit.Normal, Load = load, Heading = Rotate(q, i < FrontWheels ? steered : straight) });
            }

            foreach (var h in list)
            {
                if (!Along(h.Heading, h.Normal, out var forward)) continue;
                var side = Cross(h.Normal, forward);
                var pointVelocity = Add(body.Linear, Cross(body.Angular, h.R));
                var limit = TyreFriction * h.Load;
                var slip = Dot(pointVelocity, side);
                var rolling = Dot(pointVelocity, forward);

                var drive = (throttle >= 0 ? throttle : throttle * ReverseShare) * (DriveForce / grounded);
                var holding = throttle == 0 && Math.Abs(rolling) < HoldSpeed;
                var damping = holding ? HoldDamping : RollingDamping + brake * BrakeDamping;
                var longitudinal = Clamp(drive - rolling * damping, -limit, limit);
                var lateral = Clamp(-slip * LateralGrip, -limit, limit);

                var f = Add(Scale(forward, longitudinal), Scale(side, lateral));
                force = Add(force, f);
                torque = Add(torque, Cross(h.R, f));
            }

            var speed = Length(body.Linear);
            force = Add(force, Scale(body.Linear, -AirDrag * speed));
            return new KartForces(force, torque, grounded);
        }
    }
}
