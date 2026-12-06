using System;
using System.Collections.Generic;
using System.Linq;
using SuperLine.Multiplayer;

namespace SuperLine.Samples.Arena
{
    public sealed class Wall
    {
        public double X { get; set; }
        public double Y { get; set; }
        public double W { get; set; }
        public double H { get; set; }
    }

    public sealed class ArenaPlayer
    {
        public string Name { get; set; }
        public double X { get; set; }
        public double Y { get; set; }
        public double Ix { get; set; }
        public double Iy { get; set; }
    }

    public sealed class Ball
    {
        public double X { get; set; }
        public double Y { get; set; }
        public double Vx { get; set; }
        public double Vy { get; set; }
    }

    public sealed class ArenaState
    {
        public Dictionary<string, ArenaPlayer> Players { get; set; } = new Dictionary<string, ArenaPlayer>();
        public Ball Ball { get; set; } = new Ball();
        public List<Wall> Walls { get; set; } = new List<Wall>();
    }

    /// <summary>The walking direction, each axis from -1 to 1.</summary>
    public sealed class Walk
    {
        public double X { get; set; }
        public double Y { get; set; }
    }

    public struct Point
    {
        public double X;
        public double Y;
    }

    /// <summary>
    /// The prediction rules of examples/game-arena-fast's world (src/world.ts), mirrored in C#: the same command handler
    /// and the same step, so this player's own movement shows before the server confirms it.
    /// </summary>
    public sealed class ArenaWorld : WorldDefinition<ArenaState, Walk, Point>
    {
        public const double Width = 32;
        public const double Height = 18;
        public const double PlayerRadius = 0.6;
        public const double BallRadius = 0.45;
        const double Speed = 7;
        const double BallFriction = 0.97;
        const double BallBounce = 0.8;
        const double Kick = 1.3;

        public override bool IsFast(Walk command) => true;

        public override void OnCommand(ArenaState state, Walk command, PlayerContext ctx)
        {
            if (!state.Players.TryGetValue(ctx.Player, out var me)) return;
            me.Ix = command.X;
            me.Iy = command.Y;
        }

        public override void Step(ArenaState s, TickContext ctx)
        {
            var dt = ctx.Dt;
            var players = s.Players.Keys.OrderBy(k => k, StringComparer.Ordinal).Select(k => s.Players[k]).ToList();
            foreach (var p in players)
            {
                var (vx, vy) = Velocity(p);
                p.X += vx * dt;
                p.Y += vy * dt;
            }
            for (var i = 0; i < players.Count; i++)
                for (var j = i + 1; j < players.Count; j++)
                    Separate(players[i], players[j]);
            foreach (var p in players)
                foreach (var wall in s.Walls)
                {
                    double x = p.X, y = p.Y;
                    PushOutOfWall(ref x, ref y, PlayerRadius, wall, out _);
                    p.X = x;
                    p.Y = y;
                }

            var b = s.Ball;
            foreach (var p in players) KickBall(p, b);
            b.X += b.Vx * dt;
            b.Y += b.Vy * dt;
            foreach (var wall in s.Walls)
            {
                double x = b.X, y = b.Y;
                var touched = PushOutOfWall(ref x, ref y, BallRadius, wall, out var n);
                b.X = x;
                b.Y = y;
                if (!touched) continue;
                var into = b.Vx * n.X + b.Vy * n.Y;
                if (into < 0)
                {
                    b.Vx -= (1 + BallBounce) * into * n.X;
                    b.Vy -= (1 + BallBounce) * into * n.Y;
                }
            }
            b.Vx *= BallFriction;
            b.Vy *= BallFriction;
            if (Math.Sqrt(b.Vx * b.Vx + b.Vy * b.Vy) < 0.01) b.Vx = b.Vy = 0;
        }

        /// <summary>A player by id, or the ball for "ball".</summary>
        public override bool TryEntity(ArenaState s, string id, out Point entity)
        {
            if (id == "ball")
            {
                entity = new Point { X = s.Ball.X, Y = s.Ball.Y };
                return true;
            }
            if (s.Players.TryGetValue(id, out var p))
            {
                entity = new Point { X = p.X, Y = p.Y };
                return true;
            }
            entity = default;
            return false;
        }

        public override Point Lerp(Point a, Point b, float t) => new Point { X = a.X + (b.X - a.X) * t, Y = a.Y + (b.Y - a.Y) * t };

        static (double, double) Velocity(ArenaPlayer p)
        {
            var len = Math.Sqrt(p.Ix * p.Ix + p.Iy * p.Iy);
            if (len == 0) return (0, 0);
            var scale = Speed / Math.Max(1, len);
            return (p.Ix * scale, p.Iy * scale);
        }

        static void Separate(ArenaPlayer a, ArenaPlayer b)
        {
            var dx = b.X - a.X;
            var dy = b.Y - a.Y;
            var d = Math.Sqrt(dx * dx + dy * dy);
            if (d >= PlayerRadius * 2) return;
            var nx = d > 0 ? dx / d : 1;
            var ny = d > 0 ? dy / d : 0;
            var half = (PlayerRadius * 2 - d) / 2;
            a.X -= nx * half;
            a.Y -= ny * half;
            b.X += nx * half;
            b.Y += ny * half;
        }

        static bool PushOutOfWall(ref double x, ref double y, double r, Wall wall, out Point normal)
        {
            normal = default;
            var nearX = Math.Min(Math.Max(x, wall.X), wall.X + wall.W);
            var nearY = Math.Min(Math.Max(y, wall.Y), wall.Y + wall.H);
            var dx = x - nearX;
            var dy = y - nearY;
            var d = Math.Sqrt(dx * dx + dy * dy);
            if (d >= r) return false;
            if (d > 0)
            {
                x = nearX + dx / d * r;
                y = nearY + dy / d * r;
                normal = new Point { X = dx / d, Y = dy / d };
                return true;
            }
            var exits = new[]
            {
                (d: x - wall.X, nx: -1.0, ny: 0.0),
                (d: wall.X + wall.W - x, nx: 1.0, ny: 0.0),
                (d: y - wall.Y, nx: 0.0, ny: -1.0),
                (d: wall.Y + wall.H - y, nx: 0.0, ny: 1.0),
            };
            var exit = exits[0];
            foreach (var e in exits)
                if (e.d < exit.d) exit = e;
            x += exit.nx * (exit.d + r);
            y += exit.ny * (exit.d + r);
            normal = new Point { X = exit.nx, Y = exit.ny };
            return true;
        }

        static void KickBall(ArenaPlayer p, Ball b)
        {
            var dx = b.X - p.X;
            var dy = b.Y - p.Y;
            var d = Math.Sqrt(dx * dx + dy * dy);
            var reach = PlayerRadius + BallRadius;
            if (d >= reach) return;
            var nx = d > 0 ? dx / d : 1;
            var ny = d > 0 ? dy / d : 0;
            b.X = p.X + nx * reach;
            b.Y = p.Y + ny * reach;
            var (vx, vy) = Velocity(p);
            var push = Math.Max(0, vx * nx + vy * ny) * Kick;
            var along = b.Vx * nx + b.Vy * ny;
            if (along < push)
            {
                b.Vx += nx * (push - along);
                b.Vy += ny * (push - along);
            }
        }
    }
}
